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

export function formatMessageContext(message, messageUrl) {
  const authorName = getMessageAuthorName(message);
  const content = message.content?.trim() || "[No text content]";
  const attachments = (message.attachments ?? [])
    .slice(0, 5)
    .map((attachment) => attachment.url);
  const attachmentsBlock =
    attachments.length > 0
      ? `Attachments:\n${attachments.map((url) => `- ${url}`).join("\n")}`
      : "Attachments:\n- None";

  return [
    `Message author: ${authorName}`,
    `Message link: ${messageUrl}`,
    "Message content:",
    content,
    attachmentsBlock,
  ].join("\n");
}

export function messageHasAnalyzableContent(message) {
  return Boolean(message.content?.trim()) || (message.attachments?.length ?? 0) > 0;
}

export function formatQuestionContext(prompt, subject) {
  const heading =
    cleanSubject(subject) ||
    compactText(prompt, QUESTION_PREVIEW_MAX_LENGTH) ||
    "[No subject provided]";

  return `## ${escapeDiscordText(heading)}`;
}

export function formatMessageReplyContext(message, instruction, subject) {
  const heading =
    cleanSubject(subject) ||
    compactText(instruction, QUESTION_PREVIEW_MAX_LENGTH) ||
    "[No subject provided]";
  const messagePreview = compactText(
    message.content,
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
    : `${getMessageAuthorName(message)} — [${attachmentLabel}]`;

  return [
    `## ${escapeDiscordText(heading)}`,
    `**About:** ${escapeDiscordText(about)}`,
  ].join("\n");
}
