import { authority, search } from "./evidence.js";
import { previewLead } from "./preview.js";

export async function handoff(matches, observedAt, env = process.env, fetcher = fetch) {
  if (matches.length !== 1 || matches[0].ambiguous) return "ambiguous-club-fixture";
  const lead = previewLead(matches[0], observedAt);
  if (!lead) return "unsupported-club-fixture";
  const { MATCHDAY_CLOCK: clock, MATCHDAY_SECRET: secret, OPENAI_API_KEY: key } = env;
  if (!/^https:\/\/radar-matchday-clock\.[a-z0-9-]+\.workers\.dev$/.test(clock) ||
      !secret || secret.length < 32 || !key) return "missing-configuration";
  async function request(path, value) {
    const response = await fetcher(clock + path, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
      body: JSON.stringify(value),
    });
    if (!response.ok) return "clock-rejected";
    const { decision } = await response.json();
    return typeof decision === "string" && /^[a-z-]{1,32}$/.test(decision) ? decision : "invalid-clock-response";
  }
  let failure = "clock-unavailable";
  try {
    const decision = await request("/preview", lead);
    if (decision !== "verify") return decision;
    failure = "organizer-unavailable";
    const verified = await search("discover", [authority[lead.competition]], key, fetcher, lead, observedAt);
    if (!verified) return "organizer-unverified";
    failure = "confirmation-unavailable";
    return await request("/preview-confirm", verified);
  } catch {
    return failure;
  }
}
