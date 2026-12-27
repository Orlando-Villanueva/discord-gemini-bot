import { formatCitations } from "./citations.js";
import { parseModelReply } from "./format-reply.js";

const SUBJECT_FORMAT_INSTRUCTION = [
  "Response format:",
  "First output exactly one line in this format: SUBJECT: <a concise 3-8 word topic heading>.",
  "Then output the answer directly, without an Answer label or a repeated question.",
].join("\n");

const SEARCH_CITATION_INSTRUCTION =
  "When citing a web source, make a descriptive phrase in the sentence a Markdown link to the exact page. For example: ‘In its [Laravel Go announcement](URL), Laravel describes the framework as…’ In lists with a named item, link the item name itself: - **[Laravel Go](URL)** — Description. Do not append the same link at the end of the bullet. Link each source page once per answer, even if it supports several sentences. Avoid domain-only labels, standalone parenthetical links, and repeated links.";

export function requestResponse(apiKey, body, fetcher, timeout = 90000, redirect = "follow") {
  return fetcher("https://api.openai.com/v1/responses", {
    method: "POST", redirect,
    headers: { authorization: "Bearer " + apiKey, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
}

export async function generateModelReply(config, prompt, useSearch, fetcher = fetch, history = [], images = []) {
  const userContent = images.length ? [{ type: "input_text", text: prompt },
    ...images.map(image_url => ({ type: "input_image", image_url, detail: "high" }))] : prompt;
  const response = await requestResponse(config.apiKey, {
    model: config.model,
    instructions: [config.systemInstruction, SUBJECT_FORMAT_INSTRUCTION, useSearch && SEARCH_CITATION_INSTRUCTION]
      .filter(Boolean).join("\n\n"),
    input: history.length || images.length ? [...history, { role: "user", content: userContent }] : prompt,
    max_output_tokens: config.maxOutputTokens,
    reasoning: { effort: config.reasoningEffort },
    store: false,
    ...(useSearch ? { tools: [{ type: "web_search" }] } : {}),
  }, fetcher);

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
  const output = formatCitations(parts.filter((part) => part.type === "output_text"));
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
