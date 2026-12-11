const MAX_TURNS = 9; // The original exchange plus eight follow-ups.
const MAX_CONTEXT_BYTES = 16_000;
const MAX_SNAPSHOTS = 256;
const HISTORY_TTL_MS = 30 * 60 * 1000;

export const FOLLOW_UP_BUTTON = "follow-up:";
export const FOLLOW_UP_MODAL = "follow-up-modal:";

export function createFollowUpHistory() {
  const snapshots = new Map();

  return {
    get(id, guildId, channelId) {
      const snapshot = snapshots.get(id);
      if (!snapshot || snapshot.expiresAt <= Date.now()) {
        snapshots.delete(id);
        return undefined;
      }

      if (snapshot.guildId === guildId && snapshot.channelId === channelId) {
        return snapshot;
      }
    },

    save(id, guildId, channelId, previous, prompt, answer, useSearch) {
      const messages = [
        ...(previous?.messages ?? []),
        { role: "user", content: prompt },
        { role: "assistant", content: answer },
      ];
      const bytes = (previous?.bytes ?? 0) + Buffer.byteLength(prompt) + Buffer.byteLength(answer);
      const full = messages.length >= MAX_TURNS * 2 || bytes >= MAX_CONTEXT_BYTES;

      if (snapshots.size >= MAX_SNAPSHOTS) {
        snapshots.delete(snapshots.keys().next().value);
      }

      snapshots.set(id, {
        guildId,
        channelId,
        expiresAt: Date.now() + HISTORY_TTL_MS,
        useSearch,
        full,
        bytes,
        messages: full ? [] : messages,
      });
    },

    remove(id) {
      snapshots.delete(id);
    },
  };
}

export function followUpUnavailable(snapshot, prompt = "") {
  if (!snapshot) {
    return "This conversation’s context has expired. Start a new question with `/ask`.";
  }
  if (snapshot.full || snapshot.bytes + Buffer.byteLength(prompt) >= MAX_CONTEXT_BYTES) {
    return "This branch has reached its context limit. Start a new question with `/ask`.";
  }
  return "";
}
