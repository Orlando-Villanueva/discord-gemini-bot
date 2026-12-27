const QUESTION_PREVIEW_MAX_LENGTH = 240;
const MESSAGE_PREVIEW_MAX_LENGTH = 180;
const SUBJECT_MAX_LENGTH = 120;

export function chunkForDiscord(text, maxLength = 1900) {
  function findSplitIndex(segment) {
    const minimumSplit = Math.floor(maxLength * 0.6);
    const breakCandidates = [
      segment.lastIndexOf("\n\n", maxLength - 1),
      segment.lastIndexOf("\n", maxLength - 1),
      segment.lastIndexOf(". ", maxLength - 1),
      segment.lastIndexOf("! ", maxLength - 1),
      segment.lastIndexOf("? ", maxLength - 1),
      segment.lastIndexOf("; ", maxLength - 1),
      segment.lastIndexOf(", ", maxLength - 1),
      segment.lastIndexOf(" ", maxLength - 1),
    ];

    const viableBreak = breakCandidates.find((index) => index >= minimumSplit);

    if (viableBreak !== undefined) {
      return viableBreak + 1;
    }

    const splitsSurrogatePair = /[\uD800-\uDBFF]/.test(segment[maxLength - 1]);
    return splitsSurrogatePair && maxLength > 1 ? maxLength - 1 : maxLength;
  }

  function splitLongSegment(segment) {
    const segments = [];
    let remaining = segment.trim();

    while (remaining.length > maxLength) {
      const splitIndex = findSplitIndex(remaining);
      segments.push(remaining.slice(0, splitIndex).trim());
      remaining = remaining.slice(splitIndex).trim();
    }

    if (remaining) {
      segments.push(remaining);
    }

    return segments;
  }

  const chunks = [];
  const paragraphs = text.trim().split(/\n{2,}/).filter(Boolean);
  let currentChunk = "";

  for (const paragraph of paragraphs) {
    if (paragraph.length > maxLength) {
      if (currentChunk) {
        chunks.push(currentChunk.trim());
        currentChunk = "";
      }

      chunks.push(...splitLongSegment(paragraph));
      continue;
    }

    const nextChunk = currentChunk
      ? `${currentChunk}\n\n${paragraph}`
      : paragraph;

    if (nextChunk.length <= maxLength) {
      currentChunk = nextChunk;
      continue;
    }

    if (currentChunk) {
      chunks.push(currentChunk.trim());
    }

    currentChunk = paragraph;
  }

  if (currentChunk) {
    chunks.push(currentChunk.trim());
  }

  return chunks.length > 0 ? chunks : ["OpenAI returned an empty response."];
}

function cleanSubject(value) {
  return compactText(value, SUBJECT_MAX_LENGTH)
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/[.!?]+$/, "")
    .trim();
}

export function parseModelReply(text) {
  const subjectMatch = text.match(/^\s*SUBJECT\s*:\s*(.+?)(?:\r?\n|$)/i);

  if (!subjectMatch) {
    return { subject: "", text };
  }

  const subject = cleanSubject(subjectMatch[1]);
  const answer = text.slice(subjectMatch[0].length).trim();

  if (!subject || !answer) {
    return { subject: "", text };
  }

  return { subject, text: answer };
}

function getMessageAuthorName(message) {
  return (
    message.author?.global_name ||
    message.author?.username ||
    "Unknown author"
  );
}

function compactText(value, maxLength) {
  const normalized = value?.trim().replace(/\s+/g, " ") || "";

  if (normalized.length <= maxLength) {
    return normalized;
  }

  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function escapeDiscordText(value) {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/([`*_~|])/g, "\\$1")
    .replace(/[<>]/g, "\\$&");
}

// Only pass Discord-hosted/proxied images that belong to the selected message.
// Never pass an arbitrary message link as an image or fetch it on the server.
function discordImageUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    if (!["cdn.discordapp.com", "media.discordapp.net", "images-ext-1.discordapp.net",
      "images-ext-2.discordapp.net"].includes(url.hostname)) return null;
    return url.href;
  } catch { return null; }
}

export function messageImageUrls(message) {
  const candidates = [];
  for (const a of (message.attachments ?? []).slice(0, 5)) {
    if (/^image\/(png|jpeg|webp)$/i.test(a.content_type ?? "") &&
        Number.isSafeInteger(a.size) && a.size > 0 && a.size <= 10 * 1024 * 1024) {
      candidates.push(discordImageUrl(a.url) ?? discordImageUrl(a.proxy_url));
    }
  }
  for (const e of (message.embeds ?? []).slice(0, 5)) {
    const image = e.image ?? e.thumbnail;
    if (image && Object.values(image).some(Boolean)) {
      candidates.push(discordImageUrl(image.proxy_url) ?? discordImageUrl(image.url));
    }
  }
  return [...new Set(candidates.filter(Boolean))].slice(0, 2);
}

function embedText(embed) {
  const fields = (embed.fields ?? []).slice(0, 10).map(f => [f.name, f.value].filter(Boolean).join(": "));
  return [embed.author?.name, embed.title, embed.description, ...fields, embed.footer?.text, embed.url]
    .filter(value => typeof value === "string" && value.trim()).join("\n");
}

export function formatMessageContext(message, messageUrl) {
  const authorName = getMessageAuthorName(message);
  const content = message.content?.trim() || "[No text content]";
  const attachments = (message.attachments ?? []).slice(0, 5)
    .map(a => [a.filename, a.url].filter(Boolean).join(" "));
  const embeds = (message.embeds ?? []).slice(0, 5).map(embedText).filter(Boolean);
  const images = messageImageUrls(message);
  return [
    `Message author: ${authorName}`,
    `Message link: ${messageUrl}`,
    "Message content:",
    content,
    "Link previews / embeds:",
    embeds.length ? embeds.join("\n---\n") : "- None",
    "Attachments (filenames and links; files are not opened unless supplied as images):",
    attachments.length ? attachments.map(a => "- " + a).join("\n") : "- None",
    `Images supplied for visual analysis: ${images.length} (up to two). Do not claim to have seen other images or opened links unless available through search.`,
  ].join("\n");
}

export function messageHasAnalyzableContent(message) {
  return Boolean(message.content?.trim()) || (message.attachments?.length ?? 0) > 0 ||
    (message.embeds ?? []).some(e => embedText(e)) || messageImageUrls(message).length > 0;
}

export function formatReplyHeading(prompt, subject, text) {
  if (text.length < 500) {
    return "";
  }

  const heading =
    cleanSubject(subject) ||
    compactText(prompt, QUESTION_PREVIEW_MAX_LENGTH) ||
    "[No subject provided]";

  return `## ${escapeDiscordText(heading)}`;
}

export function formatMessageReplyContext(message) {
  const messagePreview = compactText(
    message.content || (message.embeds ?? []).map(embedText).find(Boolean),
    MESSAGE_PREVIEW_MAX_LENGTH,
  );
  const attachmentCount = message.attachments?.length ?? 0;
  const attachmentLabel = `${attachmentCount} attachment${
    attachmentCount === 1 ? "" : "s"
  }`;
  const about = messagePreview
    ? `${getMessageAuthorName(message)} — ${messagePreview}${
        attachmentCount > 0 ? ` (${attachmentLabel})` : ""
      }`
    : `${getMessageAuthorName(message)} — [${attachmentCount ? attachmentLabel : "image preview"}]`;

  return `**About:** ${escapeDiscordText(about)}`;
}
