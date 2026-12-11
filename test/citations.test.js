import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCitations } from "../src/citations.js";

const page = "https://laravel.com/blog/introducing-laravel-for-go";
const citation = { type: "url_citation", title: "Introducing Laravel for Go", url: page };

test("repeated domain citations become a single descriptive source link", () => {
  const text = [
    `Laravel Go adds routing. ([laravel.com](${page}?utm_source=openai))`,
    `It is currently in beta. ([laravel.com](${page}))`,
  ].join("\n\n");
  assert.equal(
    formatCitations([{ text, annotations: [citation, citation] }]),
    `Laravel Go adds routing.\n\nIt is currently in beta.\n\n**Sources**\n- [Introducing Laravel for Go](${page})`,
  );
});

test("keeps the first inline link and preserves distinct pages on the same domain", () => {
  const first = `In its [Laravel Go announcement](${page}), Laravel explains the framework.`;
  const second = `See the [announcement](${page}#examples) and the [installation guide](https://laravel.com/docs/install).`;
  assert.equal(
    formatCitations([{ text: first, annotations: [citation] }, { text: second }]),
    `${first}\nSee the announcement and the [installation guide](https://laravel.com/docs/install).`,
  );
});
