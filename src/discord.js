import { createHmac, timingSafeEqual } from "node:crypto";
import {
  ApplicationCommandType,
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags,
  TextInputStyle,
} from "discord.js";
import {
  chunkForDiscord,
  formatMessageContext,
  formatMessageReplyContext,
  formatReplyHeading,
  messageHasAnalyzableContent,
} from "./format-reply.js";
import { generateModelReply } from "./openai.js";

const DISCORD_API = "https://discord.com/api/v10";
const MODAL_LIFETIME_SECONDS = 5 * 60;
const MESSAGE_MODAL_PREFIX = "ask-message:";
const ALLOWED_MENTIONS = { parse: [] };

function messageResponse(content) {
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: { content, flags: MessageFlags.Ephemeral, allowed_mentions: ALLOWED_MENTIONS },
  };
}

function deferResponse(isPrivate) {
  return {
    type: InteractionResponseType.DeferredChannelMessageWithSource,
    ...(isPrivate ? { data: { flags: MessageFlags.Ephemeral } } : {}),
  };
}

function signModal(config, interaction, messageId, expiresAt) {
  return createHmac("sha256", config.discordToken)
    .update(JSON.stringify([
      MESSAGE_MODAL_PREFIX,
      interaction.guild_id,
      interaction.channel_id ?? interaction.channel?.id,
      interaction.member.user.id,
      messageId,
      expiresAt,
    ]))
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

function messageModal(config, interaction, messageId) {
  const expiresAt = Math.floor(Date.now() / 1000) + MODAL_LIFETIME_SECONDS;
  const signature = signModal(config, interaction, messageId, expiresAt);

  return {
    type: InteractionResponseType.Modal,
    data: {
      custom_id: `${MESSAGE_MODAL_PREFIX}${messageId}:${expiresAt}:${signature}`,
      title: "Ask About Message",
      components: [
        {
          type: ComponentType.Label,
          label: "What should I do with this message?",
          component: {
            type: ComponentType.TextInput,
            custom_id: "instruction",
            placeholder: "Examples: summarize it, explain it, rewrite it politely, fact-check it",
            style: TextInputStyle.Paragraph,
            required: true,
            max_length: 1000,
          },
        },
        {
          type: ComponentType.Label,
          label: "Use web search? (yes/no)",
          component: {
            type: ComponentType.TextInput,
            custom_id: "search",
            placeholder: "Optional. Example: yes",
            style: TextInputStyle.Short,
            required: false,
            max_length: 10,
          },
        },
      ],
    },
  };
}

function getModalMessageId(config, interaction) {
  const customId = interaction.data?.custom_id ?? "";
  const match = /^ask-message:(\d{17,20}):(\d{1,12}):([A-Za-z0-9_-]{22})$/.exec(customId);

  if (!match || Number(match[2]) <= Math.floor(Date.now() / 1000)) {
    return null;
  }

  const [, messageId, expiration, signature] = match;
  const expected = signModal(config, interaction, messageId, Number(expiration));
  return timingSafeEqual(Buffer.from(signature), Buffer.from(expected)) ? messageId : null;
}

function modalInput(interaction, customId) {
  for (const component of interaction.data.components ?? []) {
    const inputs = component.components ?? [component.component];
    const input = inputs.find((item) => item?.custom_id === customId);
    if (input) {
      return input.value?.trim() ?? "";
    }
  }

  return "";
}

export function routeInteraction(config, interaction) {
  const { type, data } = interaction;

  if (type === InteractionType.Ping) {
    return { response: { type: InteractionResponseType.Pong } };
  }

  const isCommand = type === InteractionType.ApplicationCommand;
  const isSlashCommand = isCommand && data?.type === ApplicationCommandType.ChatInput;
  if (isSlashCommand && data.name === "ping") {
    return { response: messageResponse("Pong!") };
  }

  const isAsk = isSlashCommand && data.name === "ask";
  const isMessageCommand =
    isCommand && data?.type === ApplicationCommandType.Message && data.name === "Ask About Message";
  const isMessageModal =
    type === InteractionType.ModalSubmit && data?.custom_id?.startsWith(MESSAGE_MODAL_PREFIX);
  if (!isAsk && !isMessageCommand && !isMessageModal) {
    return { response: messageResponse("This interaction is no longer available.") };
  }

  const channelId = interaction.channel_id ?? interaction.channel?.id;
  if (!interaction.guild_id || !channelId || !interaction.member?.user?.id ||
      (config.guildId && interaction.guild_id !== config.guildId)) {
    return { response: messageResponse("This command is only available in the configured server.") };
  }

  if (config.channelId && channelId !== config.channelId) {
    return { response: messageResponse("This command is only available in the configured private channel.") };
  }

  if (isAsk) {
    const prompt = data.options?.find((option) => option.name === "prompt")?.value?.trim();
    const useSearch = data.options?.find((option) => option.name === "search")?.value === true;
    return prompt
      ? { response: deferResponse(false), job: { prompt, useSearch, isPrivate: false } }
      : { response: messageResponse("Enter a question to ask.") };
  }

  if (isMessageCommand) {
    const messageId = data.target_id;
    const message = data.resolved?.messages?.[messageId];
    if (!message || !/^\d{17,20}$/.test(messageId) || !messageHasAnalyzableContent(message)) {
      return { response: messageResponse("That message has no available text or attachments to analyze.") };
    }

    return { response: messageModal(config, interaction, messageId) };
  }

  const messageId = getModalMessageId(config, interaction);
  if (!messageId) {
    return { response: messageResponse("This prompt has expired. Open Ask About Message again.") };
  }

  const instruction = modalInput(interaction, "instruction");
  if (!instruction) {
    return { response: messageResponse("Enter an instruction and try again.") };
  }

  const useSearch = ["yes", "y", "true"].includes(modalInput(interaction, "search").toLowerCase());
  return {
    response: deferResponse(true),
    job: { messageId, channelId, instruction, useSearch, isPrivate: true },
  };
}

async function discordRequest(fetcher, path, { method, data, botToken } = {}) {
  const response = await fetcher(`${DISCORD_API}${path}`, {
    method,
    headers: {
      ...(data ? { "content-type": "application/json" } : {}),
      ...(botToken ? { authorization: `Bot ${botToken}` } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
    signal: AbortSignal.timeout(10_000),
  });

  if (!response.ok) {
    await response.body?.cancel();
    const error = new Error(`Discord HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }

  if (data) {
    await response.arrayBuffer();
  }
  return response;
}

function buildMessagePrompt(message, messageUrl, instruction) {
  return [
    "The user wants help with a Discord message.",
    `User request: ${instruction}`,
    "",
    formatMessageContext(message, messageUrl),
    "",
    "Respond directly to the user's request in plain text.",
    "If the message is ambiguous, say what you can infer and what remains uncertain.",
    "Quote or reference the message when helpful.",
  ].join("\n");
}

export async function completeInteraction(config, interaction, job, fetcher) {
  const webhook = `/webhooks/${config.applicationId}/${encodeURIComponent(interaction.token)}`;
  const editResponse = (content) => discordRequest(fetcher, `${webhook}/messages/@original`, {
    method: "PATCH",
    data: { content, allowed_mentions: ALLOWED_MENTIONS },
  });

  let context;
  let reply;
  try {
    let message;
    let prompt = job.prompt;
    if (job.messageId) {
      const response = await discordRequest(fetcher, `/channels/${job.channelId}/messages/${job.messageId}`, {
        botToken: config.discordToken,
      });
      message = await response.json();
      if (!messageHasAnalyzableContent(message)) {
        await editResponse("That message no longer has available text or attachments to analyze.");
        return;
      }

      const messageUrl = `https://discord.com/channels/${interaction.guild_id}/${job.channelId}/${job.messageId}`;
      prompt = buildMessagePrompt(message, messageUrl, job.instruction);
    }

    reply = await generateModelReply(config.openai, prompt, job.useSearch, fetcher);
    const heading = formatReplyHeading(job.instruction ?? prompt, reply.subject, reply.text);
    context = [heading, message && formatMessageReplyContext(message)].filter(Boolean).join("\n");
  } catch (error) {
    console.error("Could not prepare interaction reply:", error.message);
    let content = "The request failed. Try again in a moment.";
    if (job.messageId && [403, 404].includes(error.status)) {
      content = "I couldn’t read the original message. It may have been deleted or I may lack access.";
    }
    await editResponse(content);
    return;
  }

  const prefix = context ? `${context}\n\n` : "";
  const chunks = chunkForDiscord(reply.text, 1900 - prefix.length);
  await editResponse(`${prefix}${chunks[0]}`);

  for (const content of chunks.slice(1)) {
    await discordRequest(fetcher, webhook, {
      method: "POST",
      data: {
        content,
        allowed_mentions: ALLOWED_MENTIONS,
        ...(job.isPrivate ? { flags: MessageFlags.Ephemeral } : {}),
      },
    });
  }
}
