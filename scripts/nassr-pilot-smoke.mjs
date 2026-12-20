// No external transport. The only socket target is the loopback Node server.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { createInteractionServer } from "../src/server.js";
import { clock, slots } from "../matchday/nassr/window.js";
import { saved, simulation } from "./nassr-check.mjs";

const preview = slots[0].at;
const finish = slots.find(s => s.phase === "ft").at;
let now = preview;
const mock = simulation({}, () => now);
const env = mock.env;
const authorization = mock.authorization;
let calls = 0;
let attempts = 0;
const transport = async (url, opts) => {
  if (url.startsWith(clock + "/")) return mf.dispatchFetch(url, { ...opts, redirect: "manual" });
  if (url.startsWith("https://discord.com/")) return mock.transport(url, opts);
  calls++;
  assert.equal(opts.headers, undefined);
  const page = await saved(url).text();
  if (now === preview) return new Response(page);
  // Synthetic goalless FT to exercise transport only. This is not a real result.
  return new Response(page.replace('"scheduled"', '"played"')
    .replace('<div class="result"> </div>', '<div class="result"><div class="value">0</div><div class="value">0</div></div>')
    .replace(" Al-Awwal Park ", "FT"));
};
const app = createInteractionServer({ publicKey: "11".repeat(32) },
  { fetcher: transport, pilotEnv: env, matchdayClock: () => now });
app.listen(0, "127.0.0.1");
await once(app, "listening");
const relay = headers => fetch("http://127.0.0.1:" + app.address().port + "/internal/al-nassr", { method: "POST", headers });
const start = (at, send) => {
  // Translate between a virtual fixture instant and workerd's real alarm time.
  const path = "matchday/nassr/clock.js";
  const source = readFileSync(path, "utf8").replaceAll("const now = Date.now();", "const now = " + at + ";")
    .replace("Math.max(now + 100, slot.at)", "Date.now() + Math.max(100, slot.at - now)");
  return new Miniflare({
    modules: [{ type: "ESModule", path, contents: source },
      ...["nassr/window", "plan", "fixture"].map(name => ({ type: "ESModule", path: "matchday/" + name + ".js" }))],
    compatibilityDate: "2025-09-01", bindings: { AL_NASSR_SECRET: env.AL_NASSR_SECRET },
    durableObjects: { NASSR_CLOCK: { className: "PilotClock", useSQLite: true } },
    outboundService: send,
  });
};
let mf;
const call = action => mf.dispatchFetch(clock + "/" + action, { method: "POST", headers: { authorization } });
try {
  assert.equal((await relay({})).status, 404);
  env.AL_NASSR_SOURCE_APPROVAL = "afc-sportsmole-2683601";
  assert.equal((await relay({})).status, 403);
  assert.equal((await relay({ authorization })).status, 409);
  assert.equal((await relay({ authorization, "x-slot": String(slots[1].at), "x-job": "a".repeat(36) })).status, 409);
  for (const at of [preview, finish]) {
    now = at;
    let resolve, reject;
    const done = new Promise((yes, no) => { resolve = yes; reject = no; });
    mf = start(at, async req => {
      try {
        attempts++;
        const headers = Object.fromEntries(req.headers);
        const response = await relay(headers);
        assert.equal(response.status, 204);
        assert.equal((await relay(headers)).status, 409);
        resolve();
        return new Response(null, { status: 204 });
      } catch (e) { reject(e); return new Response(null, { status: 500 }); }
    });
    assert.equal((await call("arm")).status, 204);
    assert.equal((await call("arm")).status, 204);
    await Promise.race([done, new Promise((_, fail) => setTimeout(() => fail(Error("timeout")), 7000).unref())]);
    const status = await (await call("status")).json();
    assert.equal(status.next?.at, at === preview ? finish : undefined);
    assert.equal(status.sent[at === preview ? "preview" : "ft"], true);
    await call("stop");
    assert.equal((await call("arm")).status, 409);
    await mf.dispose();
    mf = null;
  }
  mf = start(slots.at(-1).at + 60000, () => { throw Error("Expired"); });
  assert.equal((await call("arm")).status, 409);
  assert.equal(calls, 4);
  assert.equal(attempts, 2);
  assert.equal(mock.posts.length, 2);
  assert.match(mock.posts[0].content, /Matchday/);
  assert.match(mock.posts[1].content, /Full Time/);
  console.log("PASS local alarm -> Node -> claim/reserve -> captured preview and synthetic FT, replay denied, stop and expiry");
} finally {
  await mf?.dispose();
  app.close();
}
