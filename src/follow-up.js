const MAX_TURNS = 9; // The original exchange plus eight follow-ups.
const MAX_CONTEXT_BYTES = 16_000;
const MAX_SNAPSHOTS = 256;
const HISTORY_TTL_MS = 30 * 60 * 1000;

export const FOLLOW_UP_BUTTON = "follow-up:";
export const FOLLOW_UP_MODAL = "follow-up-modal:";
export const SHARE_ANSWER_BUTTON = "share-answer:";
const MAX_SHARE_BYTES = 32_000;

export function createFollowUpHistory() {
  const snapshots = new Map();
  const remove = id => {
    const snapshot = snapshots.get(id);
    if (snapshot) clearTimeout(snapshot.timer);
    snapshots.delete(id);
  };

  return {
    get(id, guildId, channelId, userId) {
      const snapshot = snapshots.get(id);
      if (!snapshot || snapshot.expiresAt <= Date.now()) {
        remove(id);
        return undefined;
      }

      if (snapshot.guildId === guildId && snapshot.channelId === channelId &&
          (!snapshot.ownerId || snapshot.ownerId === userId)) {
        return snapshot;
      }
    },

    save(id, guildId, channelId, previous, prompt, answer, useSearch, { ownerId, shareChunks } = {}) {
      const messages = [
        ...(previous?.messages ?? []),
        { role: "user", content: prompt },
        { role: "assistant", content: answer },
      ];
      const bytes = (previous?.bytes ?? 0) + Buffer.byteLength(typeof prompt === "string" ? prompt : JSON.stringify(prompt)) + Buffer.byteLength(answer);
      const full = messages.length >= MAX_TURNS * 2 || bytes >= MAX_CONTEXT_BYTES;

      remove(id);
      if (snapshots.size >= MAX_SNAPSHOTS) remove(snapshots.keys().next().value);

      snapshots.set(id, {
        guildId,
        channelId,
        expiresAt: Date.now() + HISTORY_TTL_MS,
        timer: setTimeout(() => remove(id), HISTORY_TTL_MS).unref(),
        useSearch,
        full,
        bytes,
        ownerId,
        shareChunks: ownerId && Array.isArray(shareChunks) &&
          Buffer.byteLength(shareChunks.join("\n")) <= MAX_SHARE_BYTES ? shareChunks.slice() : undefined,
        messages: full ? [] : messages,
      });
    },

    reserveShare(id, guildId, channelId, userId, reservationId) {
      const snapshot = this.get(id, guildId, channelId, userId);
      if (!snapshot?.ownerId || !snapshot.shareChunks?.length || snapshot.shareReservation) return null;
      snapshot.shareReservation = reservationId;
      return snapshot.shareChunks.slice();
    },

    releaseShare(id, guildId, channelId, userId, reservationId) {
      const snapshot = this.get(id, guildId, channelId, userId);
      if (snapshot?.ownerId && snapshot.shareReservation === reservationId) {
        delete snapshot.shareReservation;
      }
    },

    remove(id) {
      remove(id);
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
