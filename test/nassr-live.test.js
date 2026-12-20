import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { saved, simulation } from "../scripts/nassr-check.mjs";
import { readPair } from "../matchday/nassr/sources.js";
import { afcUrl, fetchPage } from "../matchday/nassr/afc.js";
import { handleAlarm, clockStore } from "../matchday/nassr/delivery.js";
import { namespace, next, reconcile } from "../matchday/nassr/pilot.js";

const id = "2683601";
const checked = Date.parse("2026-12-24T12:00Z");
async function run() {
  const state = { records: {} };
  const rows = await readPair(id, "preview", saved, () => checked);
  assert.equal(reconcile(state, rows, checked), "accepted");
  const now = () => next(state, checked)?.phase === "preview" ? Date.parse("2026-12-27T14:00Z") : checked;
  const at = now();
  const mock = simulation(state, () => at, (key, phase) => readPair(key, phase, saved, () => at));
  return { state, mock, rows };
}

test("offline CLI replays captured kickoff, historical XI and two automatic FT sources", () => {
  const out = execFileSync(process.execPath, ["scripts/nassr-check.mjs"], { encoding: "utf8" });
  for (const text of ["Schedule accepted", "Simulated preview sent", "Automatic pair xi blocked", "**Ronaldo starts**",
    "Automatic pair ft 🟡 **Full Time | AL GHARAFA SC 1–3 Al Nassr**", "Ayoub Al Oui 72′", "João Félix 89′", "Rakan Al Ghamdi\n"])
    assert.ok(out.includes(text), text);
  assert.doesNotMatch(out, /90\+|Cristiano Ronaldo · 1 goal/);
});

test("wrong team, false final, stale page, unreviewed ID and unrelated scoreboards denied", async () => {
  const alter = (from, to) => async url => new Response((await saved(url).text()).replace(from, to));
  assert.equal((await readPair(id, "preview", alter("57jcqe38hakh2hfit2zsogsb", "other")))[0], null);
  assert.equal((await readPair("2683658", "ft", alter(">FT<", ">HT<")))[1], null);
  assert.equal((await readPair("2683658", "ft", alter("> Al Gharafa <", "> Other <")))[1], null);
  await assert.rejects(fetchPage(afcUrl(id), () => new Response("x", { headers: { age: "601" } })));
  assert.throws(() => afcUrl("other"));
  assert.deepEqual(await readPair(id, "xi", saved), [null, null]);
});

test("authentication and pinned shared room precede delivery", async () => {
  const { mock } = await run();
  assert.equal(await handleAlarm({ ...mock, authorization: "Bearer wrong" }), "forbidden");
  assert.equal(await handleAlarm({ ...mock, env: { ...mock.env, AL_NASSR_ENABLED: "" } }), "disabled");
  mock.room.name = "test-chat";
  assert.equal(await handleAlarm(mock), "wrong-channel");
  assert.equal(mock.posts.length, 0);
});

test("concurrent deliveries, lost acknowledgement and store reload preserve one reservation", async () => {
  const { mock, state } = await run();
  await Promise.all([handleAlarm(mock), handleAlarm(mock)]);
  assert.equal(mock.posts.length, 1);
  assert.ok(mock.posts[0].enforce_nonce);
  assert.deepEqual(mock.posts[0].allowed_mentions.parse, []);
  const second = await run();
  const tx = { get: key => key === namespace && structuredClone(second.state),
    put: (_, s) => Object.assign(second.state, structuredClone(s)) };
  const store = clockStore({ ...tx, transaction: fn => fn(tx) });
  await assert.rejects(handleAlarm({ ...second.mock, store, transport: async (url, opts) => {
    if (opts.method === "POST") throw Error("lost response");
    return second.mock.transport(url, opts);
  } }), /lost response/);
  assert.equal(await handleAlarm({ ...second.mock, store }), "idle");
  assert.ok(state.records[state.active].sent.preview);
});

test("fresh kickoff disagreement and unavailable XI suppress posts", async () => {
  const { mock, state } = await run();
  const pair = await mock.lookup(id, "preview");
  pair[1].utc = "2026-12-27T17:00:00Z";
  assert.equal(await handleAlarm({ ...mock, lookup: () => pair }), "unverified");
  const xi = next(state, mock.now() + 600000);
  assert.equal(xi.phase, "xi");
  assert.equal(await handleAlarm({ ...mock, now: () => xi.at }), "unverified");
  assert.equal(mock.posts.length, 0);
});

test("previous meetings below the main scoreboard do not replace the upcoming fixture", async () => {
  const fetcher = async url => url.includes("sportsmole") ?
    new Response(await saved(url).text() + await saved("archive_264147.html").text().then(s => s.split("</script>")[1])) : saved(url);
  assert.equal((await readPair(id, "preview", fetcher))[1]?.utc, "2026-12-27T16:00:00Z");
});

test("one-match clock has no unverified XI wakes, no late posts and six bounded FT attempts", async () => {
  const { pending, slots, kickoff } = await import("../matchday/nassr/window.js");
  const state = { enabled: true, sent: {}, last: 0 };
  const events = [];
  for (let slot = pending(state, 0); slot; slot = pending(state, state.last)) {
    state.last = slot.at;
    events.push(slot.phase);
  }
  assert.deepEqual(events, ["preview", ...Array(6).fill("ft")]);
  state.last = 0;
  assert.equal(pending(state, kickoff).phase, "ft");
  assert.equal(pending(state, slots.at(-1).at + 60000), null);
  state.sent.ft = true;
  assert.equal(pending(state, kickoff), null);
});
