import assert from "node:assert/strict";
import { test } from "node:test";
import { createMessageSnapshots } from "../src/message-snapshots.js";
import { messageImageUrls, messageHasAnalyzableContent } from "../src/format-reply.js";

test("snapshot is bounded, consumed once and expires", () => {
  let now = 1;
  const snapshots = createMessageSnapshots({ now: () => now, maxEntries: 2 });
  snapshots.save("one", { content: "A", token: "not retained" }, 100);
  snapshots.save("two", { content: "B" }, 100);
  snapshots.save("three", { content: "C" }, 100);
  assert.equal(snapshots.take("one"), null);
  const snapshot = snapshots.take("two");
  assert.equal(snapshot.content, "B");
  assert.equal(snapshot.token, undefined);
  assert.equal(snapshots.take("two"), null);
  now = 101;
  assert.equal(snapshots.take("three"), null);
});

test("vision only uses bounded Discord-hosted images, not arbitrary image URLs", () => {
  const message = { attachments: [
    { url: "https://cdn.discordapp.com/attachments/test/a.png", content_type: "image/png", size: 100 },
    { url: "https://example.org/private.png", content_type: "image/png", size: 100 },
    { url: "https://cdn.discordapp.com/attachments/test/b.png", content_type: "image/png", size: 99 * 1024 * 1024 },
    { url: "https://cdn.discordapp.com/attachments/test/c.webp", content_type: "image/webp", size: 200 },
    { url: "https://cdn.discordapp.com/attachments/test/d.jpeg", content_type: "image/jpeg", size: 200 },
  ] };
  assert.deepEqual(messageImageUrls(message), [message.attachments[0].url, message.attachments[3].url]);
  assert.equal(messageHasAnalyzableContent({ content: "", attachments: [], embeds: [{ description: "A preview" }] }), true);
  assert.equal(messageHasAnalyzableContent({ content: "", attachments: [], embeds: [{ image: { url: "http://127.0.0.1/internal" } }] }), false);
});
