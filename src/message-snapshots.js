// Discord's signed message-command payload includes selected content even when a
// later bot-token GET is redacted. Keep only the selected message's context for
// the short lifetime of the signed modal; never collect channel history.
const MAX_ENTRIES = 128;
const text = (value, limit = 2048) => typeof value === "string" ? value.slice(0, limit) : "";
const list = (value, limit) => Array.isArray(value) ? value.slice(0, limit) : [];

export function snapshotMessage(message) {
  const image = value => value && ({
    url: text(value.url, 4096), proxy_url: text(value.proxy_url, 4096),
  });
  return {
    content: text(message.content, 4000),
    author: { global_name: text(message.author?.global_name, 128), username: text(message.author?.username, 128) },
    attachments: list(message.attachments, 5).map(a => ({
      filename: text(a.filename, 256), url: text(a.url, 4096), proxy_url: text(a.proxy_url, 4096),
      content_type: text(a.content_type, 80), size: Number.isSafeInteger(a.size) ? a.size : null,
    })),
    embeds: list(message.embeds, 5).map(e => ({
      title: text(e.title, 256), description: text(e.description, 4096), url: text(e.url, 4096),
      author: { name: text(e.author?.name, 256) }, footer: { text: text(e.footer?.text, 512) },
      fields: list(e.fields, 10).map(f => ({ name: text(f.name, 256), value: text(f.value, 1024) })),
      image: image(e.image), thumbnail: image(e.thumbnail),
    })),
  };
}

export function createMessageSnapshots({ now = Date.now, maxEntries = MAX_ENTRIES } = {}) {
  const entries = new Map();
  const remove = key => {
    const entry = entries.get(key);
    if (entry) clearTimeout(entry.timer);
    entries.delete(key);
  };
  return {
    save(key, message, expiresAtMs) {
      if (expiresAtMs <= now() || maxEntries <= 0) return;
      remove(key);
      while (entries.size >= maxEntries) remove(entries.keys().next().value);
      const timer = setTimeout(() => remove(key), expiresAtMs - now()).unref();
      entries.set(key, { message: snapshotMessage(message), expiresAtMs, timer });
    },
    take(key) {
      const entry = entries.get(key);
      remove(key);
      return entry?.expiresAtMs > now() ? entry.message : null;
    },
  };
}
