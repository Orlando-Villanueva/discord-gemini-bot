// Real workerd alarm + persistent SQLite + actual localhost Radar route.
// Only the passage of time, calendar, OpenAI responses, and Discord responses are simulated.
import { Miniflare, Response as WorkerResponse } from "miniflare";
import { randomBytes } from "node:crypto";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { once } from "node:events";
import assert from "node:assert/strict";
import { createInteractionServer } from "../src/server.js";

const secret = randomBytes(32).toString("hex");
const storage = mkdtempSync(tmpdir() + "/matchday-smoke-");
const origin = "https://radar-matchday-clock.example.workers.dev";
const game = { team: "men-first", competition: "ucl", round: "league", leg: 0, home: "Arsenal", away: "Real Madrid",
  kickoffUTC: "2030-12-11T20:00:00Z" };
const phases = [];
const posts = [];
const preview = process.argv.includes("--preview");
const move = process.argv.includes("--move");
let moved = false;
let searches = 0;
let calendars = 0;
let mf;
let now;
const fetcher = async (url, opts) => {
  if (url.startsWith(origin + "/")) return mf.dispatchFetch(url, { method: "POST", body: opts.body, headers: opts.headers });
  if (url === "https://cal.fixcals.com/esp-real-madrid.ics") {
    calendars++;
    return new Response([
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FixCals//esp-real-madrid//ES",
      "BEGIN:VEVENT", "UID:arsenal", moved ? "DTSTART:20301211T201500Z" : "DTSTART:20301211T200000Z", "STATUS:CONFIRMED",
      "SUMMARY:Arsenal - Real Madrid", "DESCRIPTION:UEFA Champions League - Jornada 6",
      "END:VEVENT", "END:VCALENDAR",
    ].join("\r\n"));
  }
  if (url === "https://api.openai.com/v1/responses") {
    searches++;
    const body = JSON.parse(opts.body);
    const primary = body.tools[0].filters.allowed_domains.includes("uefa.com");
    const phase = phases.at(-1);
    const change = move && phase === "xi" && !moved;
    if (change) moved = true;
    const lookup = body.text.format.schema.properties.listing !== undefined;
    const name = phase === "xi" ? "lineup" : "report";
    const source = "https://" + (primary ? "uefa.com" : "as.com") + "/football/arsenal-real-madrid-" + name;
    const m = { ...game, kickoffUTC: moved ? "2030-12-11T20:15:00Z" : game.kickoffUTC, title: "Arsenal Real Madrid " + name, source, listing: moved ? "Arsenal Real Madrid 21:15" : "Arsenal Real Madrid 21:00",
      status: change ? "changed" : lookup ? "scheduled" : { xi: "confirmed_xi", ft: "ft" }[phase],
      confirmation: "XI titular", starters: Array.from("ABCDEFGHIJK", (v, i) => ({ name: "Test " + v, shirt: primary ? i + 1 : -1 })),
      homeGoals: 0, awayGoals: 0, homePens: -1, awayPens: -1, goals: [], outcome: "unknown" };
    if (preview && searches === 1) m.status = "unknown";
    return Response.json({ status: "completed", output: [
      { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url: source }] } },
      { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify(m) }] },
    ] });
  }
  assert.ok(url.startsWith("https://discord.com/api/v10/"));
  if (url.endsWith("@me")) return Response.json({ id: config.applicationId, bot: true });
  if (url.endsWith(channel)) return Response.json({ id: channel, guild_id: config.guildId, type: 0, name: "real-madrid👑" });
  if (url.includes("limit=")) return Response.json([{ author: { id: "other" }, timestamp: new Date(now).toISOString() }]);
  posts.push(JSON.parse(opts.body));
  return Response.json({ id: "mock" });
};
const channel = "2".repeat(18);
const config = { publicKey: "ab".repeat(32), applicationId: "1".repeat(18), guildId: "3".repeat(18),
  discordToken: "mock", openai: { apiKey: "mock" } };
process.env.MATCHDAY_SECRET = secret;
process.env.MATCHDAY_CLOCK = origin;
process.env.DISCORD_MATCHDAY_CHANNEL_ID = channel;
const server = createInteractionServer(config, { fetcher, matchdayClock: () => now });
server.listen(0, "127.0.0.1");
await once(server, "listening");
function start(fast) {
  let source = readFileSync("matchday/worker.js", "utf8");
  if (fast) source = source
    .replace("const now = Date.now();", 'const now = this.simTime ?? Date.parse("2030-12-11T09:00:00Z");')
    .replace("const now = Date.now();", "const now = this.simTime = nextSlot(s, this.simTime ?? 0).at;")
    .replace("Math.max(now + 1000, next.at)", 'Date.now() + (next.phase === "discover" && state.discovered ? 60000 : 1400)')
    .replace('"X-Job": job.id', '"X-Test-Time": String(job.started), "X-Job": job.id');
  if (preview && fast) source = source.replace("2030-12-11T09:", "2030-12-11T14:");
  return new Miniflare({
    modules: [{ type: "ESModule", path: "matchday/worker.js", contents: source },
      { type: "ESModule", path: "matchday/preview.js" }, { type: "ESModule", path: "matchday/plan.js" }, { type: "ESModule", path: "matchday/fixture.js" }],
    compatibilityDate: "2026-12-01", durableObjectsPersist: storage,
    durableObjects: { CLOCK: { className: "MatchdayClock", useSQLite: true } },
    bindings: { MATCHDAY_SECRET: secret },
    outboundService: async (req) => {
      assert.equal(req.url, "https://discord-ai-bot-production-8gsboz.laravel.cloud/internal/matchday");
      now = Number(req.headers.get("x-test-time"));
      phases.push(req.headers.get("x-phase"));
      const r = await fetch("http://127.0.0.1:" + server.address().port + "/internal/matchday", {
        method: "POST", headers: Object.fromEntries(["authorization", "x-job", "x-phase"].map((k) => [k, req.headers.get(k)])),
      });
      return new WorkerResponse(null, { status: r.status });
    },
  });
}
mf = start(true);
const call = (path, key = secret) => mf.dispatchFetch(origin + path, { method: "POST", headers: { authorization: "Bearer " + key } });
try {
  assert.equal((await call("/arm", "wrong")).status, 403);
  const initial = await (await call("/arm")).json();
  assert.ok(initial.enabled);
  assert.deepEqual(await (await call("/arm")).json(), initial);
  if (preview) {
    await new Promise(resolve => setTimeout(resolve, 2400));
    assert.equal((await (await call("/status")).json()).active, null);
    const { handoff } = await import("../matchday/handoff.js");
    const matches = [{ id: "123", home: game.home, away: game.away, competition: "Champions League",
      matchday: "6", kickoff: new Date(game.kickoffUTC) }];
    const check = () => handoff(matches, now, { MATCHDAY_SECRET: secret, MATCHDAY_CLOCK: origin, OPENAI_API_KEY: "mock" }, fetcher);
    assert.equal(await check(), "scheduled");
    assert.equal(await check(), "already-scheduled");
  }
  await new Promise((resolve) => setTimeout(resolve, move ? 8000 : 6500));
  assert.deepEqual(phases, move ? ["discover", "xi", "xi", "ft"] : ["discover", "xi", "ft"]);
  assert.equal(calendars, move ? 2 : 1);
  assert.equal(searches, (move ? 7 : 5) + Number(preview));
  assert.equal(posts.length, 2);
  assert.match(posts[0].content, /Starting XI vs Arsenal/);
  assert.match(posts[1].content, /Arsenal 0–0 Real Madrid/);
  await mf.dispose();
  mf = start(false);
  const restored = await (await call("/arm")).json();
  assert.equal(restored.active.f.kickoffUTC, move ? "2030-12-11T20:15:00Z" : game.kickoffUTC);
  assert.deepEqual(restored.active.used, { xi: move ? 4 : 2, ft: 2 });
  assert.deepEqual(restored.active.sent, { xi: true, ft: true });
  assert.equal((await (await call("/stop")).json()).alarm, null);
  assert.equal((await (await call("/arm")).json()).enabled, false);
  console.log("PASS discovery -> XI -> FT, one each, restart and stop");
} finally { await mf.dispose(); server.close(); }
