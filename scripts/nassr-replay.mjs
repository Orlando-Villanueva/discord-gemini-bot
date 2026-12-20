import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { config, room, kickoff, samples } from "./nassr-data.mjs";

const storage = mkdtempSync(tmpdir() + "/nassr-clock-");
const start = (directory = storage) => new Miniflare({
  modules: ["nassr/worker", "nassr/pilot", "nassr/ronaldo", "plan", "fixture"].map(name =>
    ({ type: "ESModule", path: "matchday/" + name + ".js" })),
  compatibilityDate: "2025-09-01", bindings: { MODE: "offline-replay" },
  durableObjects: { NASSR_CLOCK: { className: "NassrClock", useSQLite: true } },
  durableObjectsPersist: directory, outboundService: () => { throw Error("Network disabled"); },
});
let mf = start();
const call = async (action, now, status) => {
  const res = await mf.dispatchFetch("https://offline.invalid/", { method: "POST",
    body: JSON.stringify({ config, room, action, now, rows: status ? samples(status, now) : [] }) });
  assert.equal(res.status, 200);
  return res.json();
};
try {
  let result = await call("discover", kickoff - 6 * 3600000, "scheduled");
  assert.equal(result.decision, "accepted");
  for (const [phase, status, offset] of [["preview", null, -120], ["xi", "confirmed_xi", -85], ["ft", "ft", 105]]) {
    assert.equal(result.alarm.phase, phase);
    const at = result.alarm.at;
    assert.equal(at, kickoff + offset * 60000);
    const replies = await Promise.all([call("tick", at, status), call("tick", at, status)]);
    assert.equal(replies.filter(r => r.message).length, 1);
    result = replies.find(r => r.message);
    assert.match(result.message.content.split("\n")[0], /^🟡 .*Al Nassr/);
    assert.ok(result.message.key.endsWith(":" + phase));
    console.log("SIMULATED", phase, new Date(at).toISOString(), "one delivery");
    await mf.dispose();
    mf = start();
    assert.equal((await call("tick", at, status)).message, null);
  }
  assert.equal(result.alarm, null);
  await mf.dispose();
  mf = start(mkdtempSync(tmpdir() + "/nassr-alarms-"));
  const now = kickoff - 6 * 3600000;
  const res = await mf.dispatchFetch("https://offline.invalid/", { method: "POST", body: JSON.stringify({
    action: "discover", now, config, room, rows: samples("scheduled", now),
    samples: { xi: samples("confirmed_xi", kickoff - 85 * 60000), ft: samples("ft", kickoff + 105 * 60000) },
  }) });
  assert.equal((await res.json()).decision, "accepted");
  let events = [];
  for (let i = 0; i < 50 && events.length < 3; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    events = await call("inspect", now);
  }
  assert.deepEqual(events.map(e => e.phase), ["preview", "xi", "ft"]);
  console.log("PASS accelerated workerd alarms in the shared simulated room");
} finally { await mf.dispose(); }
