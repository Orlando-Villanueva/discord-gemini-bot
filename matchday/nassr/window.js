import { offsets } from "../plan.js";

export const kickoff = Date.parse("2026-12-27T16:00:00Z");
export const clock = "https://radar-nassr-2683601.orlandovillanueva11.workers.dev";
// No verified pair of pre-match XI adapters yet. Never wake Node for unsupported reads.
export const xiReady = false;
export const slots = [-120, ...offsets.filter(x => x < 0).slice(0, 16),
  ...offsets.filter(x => x > 0).slice(0, 6)].map(offset => ({
  at: kickoff + offset * 60000, phase: offset === -120 ? "preview" : offset < 0 ? "xi" : "ft",
}));
export function pending(state, now) {
  if (!state?.enabled) return null;
  return slots.find(s => (xiReady || s.phase !== "xi") && s.at > state.last &&
    !state.sent[s.phase] && now < s.at + 60000) ?? null;
}
