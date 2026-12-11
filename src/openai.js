import { parseModelReply } from "./format-reply.js";

const SUBJECT_FORMAT_INSTRUCTION = [
  "Response format:",
  "First output exactly one line in this format: SUBJECT: <a concise 3-8 word topic heading>.",
  "Then output the answer directly, without an Answer label or a repeated question.",
].join("\n");

function insertCitations(text, annotations = []) {
  const citations = annotations
    .filter((annotation) => annotation.type === "url_citation")
    .sort((first, second) => second.end_index - first.end_index);

  // Citation offsets refer to the original text, so insert from right to left.
  for (const { url, end_index: end } of citations) {
    if (!/^https?:\/\//i.test(url) || /[\s<>]/.test(url) || text.includes(url)) {
      continue;
    }

    const destination = url.replace(/\(/g, "%28").replace(/\)/g, "%29");
    text = `${text.slice(0, end)} [source](${destination})${text.slice(end)}`;
  }

  return text;
}

export async function generateModelReply(config, prompt, useSearch, fetcher = fetch, history = []) {
  const response = await fetcher("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: {
      authorization: `Bearer ${config.apiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: config.model,
      instructions: `${config.systemInstruction}\n\n${SUBJECT_FORMAT_INSTRUCTION}`,
      input: history.length ? [...history, { role: "user", content: prompt }] : prompt,
      max_output_tokens: config.maxOutputTokens,
      reasoning: { effort: config.reasoningEffort },
      store: false,
      ...(useSearch ? { tools: [{ type: "web_search" }] } : {}),
    }),
    signal: AbortSignal.timeout(90_000),
  });

  if (!response.ok) {
    throw new Error(`OpenAI HTTP ${response.status}`);
  }

  const result = await response.json();
  if (result.status !== "completed" && result.status !== "incomplete") {
    throw new Error("OpenAI did not complete the response.");
  }

  const parts = (result.output ?? [])
    .filter((item) => item.type === "message" && item.role === "assistant")
    .flatMap((item) => item.content ?? []);
  const output = parts
    .filter((part) => part.type === "output_text")
    .map((part) => insertCitations(part.text, part.annotations))
    .join("\n")
    .trim();
  const reply = parseModelReply(output);

  if (result.status === "incomplete" && result.incomplete_details?.reason === "max_output_tokens") {
    const note = "OpenAI reached the response token limit. Try a shorter request.";
    return { ...reply, text: reply.text ? `${reply.text}\n\n${note}` : note };
  }

  if (result.status === "incomplete") {
    return { subject: "", text: "OpenAI could not complete the reply. Try rephrasing the request." };
  }

  const refusal = parts.find((part) => part.type === "refusal");
  return {
    ...reply,
    text: reply.text || refusal?.refusal || "OpenAI returned an empty response. Try again.",
  };
}
