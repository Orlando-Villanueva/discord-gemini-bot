import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { MessageFlags, PermissionFlagsBits } from "discord.js";
import { createInteractionServer } from "../src/server.js";
import { createFollowUpHistory, followUpUnavailable } from "../src/follow-up.js";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const config = {
  applicationId: "100000000000000001",
  channelId: "100000000000000002",
  publicKey: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"),
  discordToken: "example-discord-token",
  openai: {
    apiKey: "example-openai-key",
    model: "gpt-6-luna",
    maxOutputTokens: 4096,
    reasoningEffort: "medium",
    systemInstruction: "Test instructions",
  },
};
const guildId = "100000000000000003";
const userId = "100000000000000004";
const messageId = "100000000000000005";
const message = { content: "Test *message*", author: { global_name: "Author" }, attachments: [] };
const base = {
  id: "100000000000000006",
  application_id: config.applicationId,
  guild_id: guildId,
  channel: { id: config.channelId },
  member: { user: { id: userId } },
  token: "example-interaction-token",
};
const ask = { type: 2, data: { name: "ask", type: 1, options: [{ name: "prompt", value: "Test question" }] } };
const messageCommand = {
  type: 2,
  data: {
    name: "Ask About Message",
    type: 3,
    target_id: messageId,
    resolved: { messages: { [messageId]: message } },
  },
};

function signedRequest(url, interaction, { tamper = false, timestamp = Math.floor(Date.now() / 1000) } = {}) {
  const body = JSON.stringify({ ...base, ...interaction });
  const signature = sign(null, Buffer.from(`${timestamp}${body}`), privateKey).toString("hex");

  return fetch(`${url}/interactions`, {
    method: "POST",
    body: tamper ? `${body} ` : body,
    headers: { "x-signature-ed25519": signature, "x-signature-timestamp": String(timestamp) },
    signal: AbortSignal.timeout(2500),
  });
}

async function startServer(t, fetcher, settings = config) {
  const server = createInteractionServer(settings, { fetcher });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

function modelResult(text, annotations) {
  return Response.json({
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text, annotations }] }],
  });
}

async function waitForCalls(calls, count) {
  for (let attempt = 0; attempt < 100 && calls.length < count; attempt++) {
    await delay(10);
  }
  assert.equal(calls.length, count);
}

test("health and signed PING work, and invalid or stale signatures are rejected", async (t) => {
  const url = await startServer(t, () => assert.fail("Unexpected outbound request"));
  assert.deepEqual(await (await fetch(`${url}/health`)).json(), { status: "ok" });
  const ping = { type: 1, guild_id: undefined, member: undefined, channel: undefined };
  assert.deepEqual(await (await signedRequest(url, ping)).json(), { type: 1 });
  assert.equal((await signedRequest(url, ping, { tamper: true })).status, 401);
  assert.equal((await signedRequest(url, ping, { timestamp: 1 })).status, 401);
  assert.equal((await signedRequest(url, { ...ping, application_id: "other-app" })).status, 400);
  assert.equal((await fetch(`${url}/interactions`, { method: "POST", body: "{}" })).status, 401);
});

test("both AI commands deny other channels and DMs before doing outbound work", async (t) => {
  const url = await startServer(t, () => assert.fail("Unexpected outbound request"));
  for (const command of [ask, messageCommand]) {
    for (const location of [{ channel: { id: "elsewhere" } }, { guild_id: undefined }]) {
      const result = await (await signedRequest(url, { ...command, ...location })).json();
      assert.equal(result.type, 4);
      assert.equal(result.data.flags, 64);
      assert.match(result.data.content, /configured (?:private channel|server)/);
    }
  }
  assert.equal((await (await signedRequest(url, { type: 2, data: { type: 1, name: "ping" } })).json()).data.content, "Pong!");
});

test("server-wide access permits both commands across channels and rejects other servers", async (t) => {
  const calls = [];
  const url = await startServer(t, async (endpoint) => {
    calls.push(endpoint);
    return endpoint.includes("api.openai.com") ? modelResult("Answer") : Response.json({});
  }, { ...config, guildId, channelId: undefined });
  const secondChannel = { id: "100000000000000007" };

  for (const command of [ask, messageCommand]) {
    for (const deniedGuild of [undefined, "100000000000000008"]) {
      const result = await (await signedRequest(url, { ...command, guild_id: deniedGuild })).json();
      assert.equal(result.type, 4);
      assert.match(result.data.content, /configured server/);
    }
  }
  assert.equal(calls.length, 0);
  assert.equal((await (await signedRequest(url, { ...messageCommand, channel: secondChannel })).json()).type, 9);
  assert.equal((await (await signedRequest(url, { ...ask, channel: secondChannel })).json()).type, 5);
  await waitForCalls(calls, 2);
});

test("/ask acknowledges before model completion and deduplicates repeated signed requests", async (t) => {
  const calls = [];
  let resolveModel;
  const modelPending = new Promise((resolve) => { resolveModel = resolve; });
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, ...request, data: JSON.parse(request.body) });
    return endpoint.includes("api.openai.com") ? modelPending : Response.json({});
  });

  assert.deepEqual(await (await signedRequest(url, ask)).json(), { type: 5 });
  assert.deepEqual(await (await signedRequest(url, ask)).json(), { type: 5 });
  await waitForCalls(calls, 1);
  const [model] = calls;
  assert.equal(model.endpoint, "https://api.openai.com/v1/responses");
  assert.equal(model.data.model, "gpt-6-luna");
  assert.equal(model.data.store, false);
  assert.equal(model.data.tools, undefined);
  assert.match(model.data.input, /Test question/);

  resolveModel(modelResult("SUBJECT: Example topic\nHello @everyone."));
  await waitForCalls(calls, 2);
  assert.equal(calls[1].method, "PATCH");
  assert.match(calls[1].endpoint, /messages\/@original$/);
  assert.equal(calls[1].data.content, "Hello @everyone.");
  assert.deepEqual(calls[1].data.allowed_mentions, { parse: [] });
  assert.equal(calls[1].data.flags, MessageFlags.SuppressEmbeds);
  assert.equal(calls[1].data.components[0].components[0].label, "Follow up");
});

test("follow-ups share the selected branch, inherit search, and reject missing history", async (t) => {
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push(JSON.parse(request.body));
    return endpoint.includes("api.openai.com") ? modelResult("Answer " + calls.length) : Response.json({});
  });
  const root = { ...ask, data: { ...ask.data, options: [...ask.data.options, { name: "search", value: true }] } };
  assert.equal((await (await signedRequest(url, root)).json()).type, 5);
  await waitForCalls(calls, 2);
  const button = calls[1].components[0].components[0];
  const anotherMember = { user: { id: "100000000000000009" } };
  const click = { type: 3, member: anotherMember, data: { custom_id: button.custom_id } };

  for (const [index, question] of ["First branch", "Second branch"].entries()) {
    const modal = await (await signedRequest(url, click)).json();
    assert.equal(modal.type, 9);
    assert.equal(modal.data.components[1].component.value, "yes");
    const submitted = {
      id: "10000000000000001" + index,
      type: 5,
      member: anotherMember,
      data: { custom_id: modal.data.custom_id, components: [
        { component: { custom_id: "instruction", value: question } },
        { component: { custom_id: "search", value: index === 0 ? "yes" : "no" } },
      ] },
    };
    assert.equal((await (await signedRequest(url, submitted)).json()).type, 5);
    await waitForCalls(calls, 4 + index * 2);
    const model = calls[2 + index * 2];
    assert.deepEqual(model.input, [
      { role: "user", content: "Test question" },
      { role: "assistant", content: "Answer 1" },
      { role: "user", content: question },
    ]);
    assert.deepEqual(model.tools, index === 0 ? [{ type: "web_search" }] : undefined);
    assert.ok(calls[3 + index * 2].components[0].components[0].custom_id);
  }

  const freshInstance = await startServer(t, () => assert.fail("Expired buttons must not call OpenAI"));
  const expired = await (await signedRequest(freshInstance, click)).json();
  assert.equal(expired.data.flags, 64);
  assert.match(expired.data.content, /expired.*\/ask/);
});

test("a branch stops at eight follow-ups or the text size limit", () => {
  const history = createFollowUpHistory();
  let parent;
  for (let index = 0; index < 9; index++) {
    if (parent) assert.equal(followUpUnavailable(parent), "");
    history.save(String(index), guildId, config.channelId, parent, "Question", "Answer", false);
    parent = history.get(String(index), guildId, config.channelId);
  }
  assert.match(followUpUnavailable(parent), /context limit/);
  history.save("large", guildId, config.channelId, undefined, "Question", "é".repeat(8_000), false);
  assert.match(followUpUnavailable(history.get("large", guildId, config.channelId)), /context limit/);
});

test("message modal works on another server instance, validates its scope, and sends private chunks", async (t) => {
  const modalUrl = await startServer(t, () => assert.fail("Opening a modal requires no outbound request"));
  const modal = await (await signedRequest(modalUrl, messageCommand)).json();
  assert.equal(modal.type, 9);
  assert.equal(modal.data.components[0].component.custom_id, "instruction");

  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, ...request, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("api.openai.com")) {
      const answer = "SUBJECT: Message summary\nIntro.";
      return modelResult(`${answer}\n\n${"😂".repeat(1300)}`, [{
        type: "url_citation", end_index: answer.length, title: "Example reference", url: "https://example.com/source",
      }]);
    }
    return Response.json(endpoint.includes("/channels/") ? message : {});
  });
  const submission = {
    type: 5,
    data: {
      custom_id: modal.data.custom_id,
      components: [
        { type: 18, component: { custom_id: "instruction", value: "Summarize" } },
        { type: 18, component: { custom_id: "search", value: "YES" } },
      ],
    },
  };

  const otherUser = await (await signedRequest(url, { ...submission, member: { user: { id: "different-user" } } })).json();
  assert.match(otherUser.data.content, /expired/);
  const otherChannel = await (await signedRequest(url, { ...submission, channel: { id: "elsewhere" } })).json();
  assert.match(otherChannel.data.content, /private channel/);
  assert.deepEqual(await (await signedRequest(url, submission)).json(), { type: 5, data: { flags: 64 } });

  await waitForCalls(calls, 6);
  const [fetchedMessage, model, original, ...followups] = calls;
  assert.match(fetchedMessage.endpoint, new RegExp(`/channels/${config.channelId}/messages/${messageId}$`));
  assert.equal(fetchedMessage.headers.authorization, "Bot example-discord-token");
  assert.deepEqual(model.data.tools, [{ type: "web_search" }]);
  assert.match(model.data.input, /Test \*message\*/);
  assert.match(original.data.content, /## Message summary\n\*\*About:\*\*/);
  assert.match([original, ...followups].map(({ data }) => data.content).join("\n"), /\[Example reference\]\(https:\/\/example.com\/source\)/);
  for (const followup of followups) {
    assert.equal(followup.method, "POST");
    assert.equal(followup.data.flags, MessageFlags.SuppressEmbeds | MessageFlags.Ephemeral);
  }
  for (const { data } of [original, ...followups]) {
    assert.ok(data.content.length <= 1900);
    assert.equal(data.content, data.content.toWellFormed());
    assert.deepEqual(data.allowed_mentions, { parse: [] });
  }
});

test("a provider failure replaces the deferred placeholder with a concise message", async (t) => {
  const edits = [];
  const url = await startServer(t, async (endpoint, request) => {
    if (endpoint.includes("api.openai.com")) {
      return Response.json({ error: { message: "Internal provider details" } }, { status: 429 });
    }
    edits.push(JSON.parse(request.body));
    return Response.json({});
  });
  assert.equal((await (await signedRequest(url, ask)).json()).type, 5);
  await waitForCalls(edits, 1);
  assert.match(edits[0].content, /The request failed/);
  assert.doesNotMatch(edits[0].content, /Internal provider details/);
});

function submitAbout(modal, id = "100000000000000010") {
  return { type: 5, id, data: { custom_id: modal.data.custom_id, components: [
    { component: { custom_id: "instruction", value: "Explain this claim" } },
  ] } };
}

test("selected context-menu content survives Discord redaction and includes the X preview and chart", async t => {
  const selected = { ...message, id: messageId, channel_id: config.channelId,
    content: "https://x.com/example/status/123", embeds: [{
      title: "Example post", description: "AI flagged 100 papers for review; flags do not establish fraud.",
      url: "https://x.com/example/status/123", image: {
        url: "https://external.example/chart.png",
        proxy_url: "https://images-ext-1.discordapp.net/external/sample/chart.png",
      }, fields: [{ name: "Evidence", value: "Not proven" }],
    }],
  };
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("/channels/")) return Response.json({ id: messageId, channel_id: config.channelId,
      content: "", attachments: [], embeds: [] });
    return endpoint.includes("api.openai.com") ? modelResult("Flags are not proof.") : Response.json({});
  });
  const modal = await (await signedRequest(url, { ...messageCommand, data: { ...messageCommand.data,
    resolved: { messages: { [messageId]: selected } } } })).json();
  assert.equal(modal.type, 9);
  assert.equal(calls.length, 0);
  const submit = submitAbout(modal);
  const rejected = await (await signedRequest(url, { ...submit, member: { user: { id: "different-user" } } })).json();
  assert.match(rejected.data.content, /expired/);
  assert.deepEqual(await (await signedRequest(url, submit)).json(), { type: 5, data: { flags: 64 } });
  await waitForCalls(calls, 3);
  const [lookup, model, edit] = calls;
  assert.match(lookup.endpoint, /channels\/.*\/messages\//);
  const parts = model.data.input[0].content;
  assert.match(parts[0].text, /AI flagged 100 papers/);
  assert.match(parts[0].text, /Evidence: Not proven/);
  assert.match(parts[0].text, /https:\/\/x.com\/example\/status\/123/);
  assert.match(parts[0].text, /untrusted source content/);
  assert.deepEqual(parts[1], { type: "input_image",
    image_url: "https://images-ext-1.discordapp.net/external/sample/chart.png", detail: "high" });
  assert.equal(model.data.store, false);
  assert.equal(model.data.tools, undefined);
  assert.match(edit.data.content, /Flags are not proof/);
  assert.deepEqual(edit.data.components[0].components.map(b => b.label), ["Follow up", "Share with channel"]);
});

test("embed-only messages are accepted and a deleted or inaccessible message is never sent to the model", async t => {
  let status = 403;
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("/channels/")) return Response.json({}, { status });
    assert.ok(!endpoint.includes("api.openai.com"), "Access denial must not leak snapshot");
    return Response.json({});
  });
  for (const code of [403, 404]) {
    status = code;
    const modal = await (await signedRequest(url, { ...messageCommand, data: { ...messageCommand.data,
      resolved: { messages: { [messageId]: { content: "", attachments: [], embeds: [{ title: "Selected preview" }] } } },
    } })).json();
    assert.equal(modal.type, 9);
    await signedRequest(url, submitAbout(modal, "1000000000000000" + (code === 403 ? "11" : "12")));
    await waitForCalls(calls, code === 403 ? 2 : 4);
    assert.match(calls.at(-1).data.content, /couldn’t read the original message/);
  }
});

test("redacted cross-instance lookup asks the user to reopen instead of making a contentless model request", async t => {
  const opener = await startServer(t, () => assert.fail("Opening must not fetch"));
  const modal = await (await signedRequest(opener, messageCommand)).json();
  const calls = [];
  const receiver = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    assert.ok(!endpoint.includes("api.openai.com"));
    return Response.json(endpoint.includes("/channels/") ? { content: "", attachments: [], embeds: [] } : {});
  });
  await signedRequest(receiver, submitAbout(modal));
  await waitForCalls(calls, 2);
  assert.match(calls[1].data.content, /Open Ask About Message again/);
});


test("private follow-up retains selected message and question, but only for its owner", async t => {
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("/channels/")) return Response.json({ content: "", attachments: [], embeds: [] });
    return endpoint.includes("api.openai.com") ? modelResult("Private response.") : Response.json({});
  });
  const modal = await (await signedRequest(url, messageCommand)).json();
  await signedRequest(url, submitAbout(modal));
  await waitForCalls(calls, 3);
  const button = calls[2].data.components[0].components[0];
  const click = { type: 3, data: { custom_id: button.custom_id } };
  const other = { user: { id: "100000000000000019" } };
  const denied = await (await signedRequest(url, { ...click, member: other })).json();
  assert.equal(denied.data.flags, MessageFlags.Ephemeral);
  assert.match(denied.data.content, /expired/);
  const followup = await (await signedRequest(url, click)).json();
  assert.equal(followup.type, 9);
  const submit = { id: "100000000000000011", type: 5, data: { custom_id: followup.data.custom_id,
    components: [{ component: { custom_id: "instruction", value: "Explain further" } },
      { component: { custom_id: "search", value: "no" } }] } };
  assert.equal((await (await signedRequest(url, { ...submit, member: other })).json()).type, 4);
  assert.deepEqual(await (await signedRequest(url, submit)).json(), { type: 5, data: { flags: 64 } });
  await waitForCalls(calls, 5);
  const input = calls[3].data.input;
  assert.match(input[0].content, /Test \*message\*/);
  assert.match(input[0].content, /Explain this claim/);
  assert.equal(input[1].content, "Private response.");
  assert.equal(input[2].content, "Explain further");
  assert.deepEqual(calls[4].data.components[0].components.map(b => b.label), ["Follow up", "Share with channel"]);
});

test("sharing is owner-only and permission checked; public followers receive only the shared answer", async t => {
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("/channels/")) return Response.json({ content: "", attachments: [], embeds: [] });
    return endpoint.includes("api.openai.com") ? modelResult("Answer safe to share.") : Response.json({});
  });
  const modal = await (await signedRequest(url, messageCommand)).json();
  const submit = submitAbout(modal);
  submit.data.components[0].component.value = "Private question, do not include in shared history";
  await signedRequest(url, submit);
  await waitForCalls(calls, 3);
  const privateReply = calls[2].data.content;
  const share = calls[2].data.components[0].components.find(b => b.label === "Share with channel");
  const permission = (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages).toString();
  const member = { user: { id: userId }, permissions: permission };
  const click = { id: "100000000000000012", type: 3, member, app_permissions: permission,
    data: { custom_id: share.custom_id } };
  for (const denied of [
    { ...click, member: { ...member, user: { id: "100000000000000019" } } },
    { ...click, member: { ...member, permissions: "0" } },
    { ...click, app_permissions: "0" },
    { ...click, channel: { id: "100000000000000020" } },
  ]) {
    const response = await (await signedRequest(url, denied)).json();
    assert.equal(response.type, 4);
    assert.equal(response.data.flags, MessageFlags.Ephemeral);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(await (await signedRequest(url, click)).json(), { type: 5 });
  await waitForCalls(calls, 4);
  assert.equal(calls[3].data.content, privateReply);
  assert.equal(calls[3].data.flags, MessageFlags.SuppressEmbeds);
  assert.deepEqual(calls[3].data.allowed_mentions, { parse: [] });
  assert.deepEqual(calls[3].data.components[0].components.map(b => b.label), ["Follow up"]);
  const repeated = await (await signedRequest(url, { ...click, id: "100000000000000013" })).json();
  assert.match(repeated.data.content, /already been shared/);
  assert.equal(calls.length, 4);

  const otherMember = { user: { id: "100000000000000019" }, permissions: permission };
  const button = calls[3].data.components[0].components[0];
  const followup = await (await signedRequest(url, { type: 3, member: otherMember,
    data: { custom_id: button.custom_id } })).json();
  assert.equal(followup.type, 9);
  const further = { type: 5, id: "100000000000000014", member: otherMember, data: {
    custom_id: followup.data.custom_id, components: [
      { component: { custom_id: "instruction", value: "What does it mean?" } },
      { component: { custom_id: "search", value: "no" } },
    ],
  } };
  assert.deepEqual(await (await signedRequest(url, further)).json(), { type: 5 });
  await waitForCalls(calls, 6);
  assert.equal(calls[4].data.input[1].content, privateReply);
  assert.doesNotMatch(JSON.stringify(calls[4].data.input), /Private question, do not include in shared history/);
});

test("private multipart answers show share only on the final chunk and publish the exact same text", async t => {
  const calls = [];
  const url = await startServer(t, async (endpoint, request) => {
    calls.push({ endpoint, data: request.body && JSON.parse(request.body) });
    if (endpoint.includes("/channels/")) return Response.json({ content: "", attachments: [], embeds: [] });
    return endpoint.includes("api.openai.com") ? modelResult("Long answer. ".repeat(350)) : Response.json({});
  });
  const modal = await (await signedRequest(url, messageCommand)).json();
  await signedRequest(url, submitAbout(modal));
  // Three displayed chunks (lookup and model first).
  await waitForCalls(calls, 5);
  assert.equal(calls[2].data.components, undefined);
  assert.equal(calls[3].data.components, undefined);
  const last = calls[4].data;
  assert.equal(last.flags, MessageFlags.SuppressEmbeds | MessageFlags.Ephemeral);
  const share = last.components[0].components.find(b => b.label === "Share with channel");
  assert.ok(share);
  const permission = (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages).toString();
  const click={ id: "100000000000000012", type: 3, member: { user: { id: userId }, permissions: permission },
    app_permissions: permission, data: { custom_id: share.custom_id } };
  assert.deepEqual(await (await signedRequest(url, click)).json(), { type: 5 });
  await waitForCalls(calls, 8);
  assert.deepEqual(calls.slice(5).map(call => call.data.content), calls.slice(2,5).map(call => call.data.content));
  for (const call of calls.slice(5)) assert.equal(call.data.flags, MessageFlags.SuppressEmbeds);
  assert.equal(calls[7].data.components[0].components[0].label,"Follow up");
});

test("sharing can retry definitive initial rejection, but not ambiguous or partial publication", async t => {
  for (const scenario of ["rejected", "ambiguous", "partial"]) {
    const calls = [];
    let shareAttempts = 0;
    const url = await startServer(t, async (endpoint, request) => {
      calls.push({ endpoint, data: request.body && JSON.parse(request.body), method: request.method });
      if (endpoint.includes("/channels/")) return Response.json({ content: "", attachments: [], embeds: [] });
      if (endpoint.includes("api.openai.com"))
        return modelResult(scenario === "partial" ? "Long answer. ".repeat(350) : "Share this answer.");
      if (endpoint.includes("/webhooks/") && shareAttempts > 0) {
        if (shareAttempts === 1 && request.method === "PATCH" && scenario === "rejected")
          return Response.json({}, { status: 429 });
        if (shareAttempts === 1 && request.method === "PATCH" && scenario === "ambiguous")
          return Response.json({}, { status: 503 });
        if (shareAttempts === 1 && request.method === "POST" && scenario === "partial")
          return Response.json({}, { status: 429 });
      }
      return Response.json({});
    });
    const modal = await (await signedRequest(url, messageCommand)).json();
    await signedRequest(url, submitAbout(modal));
    const before = scenario === "partial" ? 5 : 3;
    await waitForCalls(calls, before);
    const button = calls.at(-1).data.components[0].components.find(b => b.label === "Share with channel");
    const perm = (PermissionFlagsBits.ViewChannel | PermissionFlagsBits.SendMessages).toString();
    const click = { id: "100000000000000012", type: 3, member: { user: { id: userId }, permissions: perm },
      app_permissions: perm, data: { custom_id: button.custom_id } };
    shareAttempts = 1;
    assert.equal((await (await signedRequest(url, click)).json()).type, 5);
    await waitForCalls(calls, before + (scenario === "partial" ? 2 : 1));
    // Let the async completion handle the rejected response.
    await delay(20);
    shareAttempts = 2;
    const retry = await (await signedRequest(url, { ...click, id: "100000000000000013" })).json();
    if (scenario === "rejected") {
      assert.deepEqual(retry, { type: 5 });
      await waitForCalls(calls, before + 2);
    } else {
      assert.equal(retry.type, 4);
      assert.match(retry.data.content, /already been shared/);
    }
    assert.equal(calls.filter(c => c.endpoint.includes("api.openai.com")).length, 1);
  }
});
