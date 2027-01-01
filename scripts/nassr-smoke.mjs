// No outbound network. Only calls the loopback server and local workerd.
// Supply the two reviewed destination IDs for intercepted delivery scenarios.
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { PermissionFlagsBits } from "discord.js";
import { origin } from "../nassr/clock.js";
import { createInteractionServer } from "../src/server.js";

const guildId = process.env.DISCORD_GUILD_ID;
const channel = process.env.NASSR_TEST_CHANNEL_ID;
const config = { guildId, publicKey: "11".repeat(32), discordToken: "mock", applicationId: "4".repeat(18),
  openai: { apiKey: "mock-model" } };
const secret = "local-test-only-".repeat(3);
const authorization = "Bearer " + secret;
const kickoff = "2027-01-01T16:30:00Z";
const offset = Number(process.env.NASSR_SMOKE_OFFSET ?? 40);
const now = Date.parse(kickoff) - offset * 60000;
const path = "nassr/clock.js";
const source = readFileSync(path, "utf8").replace("const now = Date.now();", "const now = " + now + ";")
  .replace("Math.max(slot.at, now + 500)", "Date.now() + Math.max(150, slot.at - now)");
const fixture = { id: 42, date: kickoff, round: "Regular Season - 17", state: { description: "Not started" },
  homeTeam: { id: 2501873, name: "Al-Nassr" }, awayTeam: { id: 2495916, name: "Al-Hilal Saudi" },
  league: { id: 262041, name: "Pro League", season: 2026 } };

async function run(scenario) {
  const env = { NASSR_TEST_MODE: "off", NASSR_TEST_SECRET: secret, NASSR_TEST_CHANNEL_ID: channel,
    NASSR_TEST_SEARCH: "true", NASSR_TEST_FIXTURE_ID: scenario === "wrong-fixture" ? "43" : String(fixture.id),
    NASSR_TEST_KICKOFF_UTC: scenario === "wrong-kickoff" ? "2027-01-01T17:30:00Z" : kickoff, HIGHLIGHTLY_API_KEY: "mock-provider" };
  const outOfScope = ["wrong-fixture", "wrong-kickoff"].includes(scenario);
  let mf, resolve, reject;
  const done = new Promise((yes, no) => { resolve = yes; reject = no; });
  const posts = [];
  let calls = 0, searches = 0, discord = 0;
  const xi = [..."ABCDEFGHIJK"].map((n, i) => ({ name: "Sample " + n, id: i + 1, number: i + 1 }));
  if (scenario === "starter") xi[6] = { name: "Cristiano Ronaldo", id: 140868, number: 7 };
  const fetcher = async (url, opts) => {
    if (url.startsWith(origin + "/")) return mf.dispatchFetch(url, { ...opts, redirect: "manual" });
    if (url.startsWith("https://soccer.highlightly.net/matches?")) {
      const current = scenario === "changed" && searches ? { ...fixture, date: "2027-01-01T16:15:00Z" } : fixture;
      const data = url.includes("homeTeamId") ? [current] : [];
      return Response.json({ data, pagination: { totalCount: data.length } });
    }
    if (url === "https://soccer.highlightly.net/lineups/42") return Response.json({
      homeTeam: { ...fixture.homeTeam, formation: "4-4-2", substitutes: [],
        initialLineup: [xi.slice(0, 1), xi.slice(1, 5), xi.slice(5, 9), xi.slice(9)].map(group => group.map(p =>
          scenario === "metadata-refresh" && searches ? { ...p, updatedAt: now } :
            scenario === "changed-player" && searches && p.id === xi[0].id ? { ...p, id: 100 } : p)) }, awayTeam: fixture.awayTeam,
    });
    if (url === "https://api.openai.com/v1/responses") {
      searches++;
      const body = JSON.parse(opts.body);
      assert.equal(body.max_tool_calls, 1);
      assert.ok(!body.input.includes("Sample"));
      const report = { home: "Al Nassr", away: "Al Hilal", competition: "Saudi Pro League", kickoffUTC: kickoff,
        publishedUTC: "2027-01-01T15:35:00Z", status: scenario === "predicted" ? "predicted" : "confirmed_xi",
        source: "https://www.spl.com.sa/test/synthetic", label: "Official starting XI",
        starters: xi.map(p => ({ name: p.name, shirt: p.number })) };
      if (["official-social", "spoofed-social"].includes(scenario)) {
        report.source = "https://x.com/AlNassrFC_EN/status/" +
          ((BigInt(Date.parse(report.publishedUTC)) - 1288834974657n) << 22n).toString();
        report.label = "Our XI against AlHilal";
        report.publishedUTC = "";
      }
      return Response.json({ status: "completed", output: [
        { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url: report.source }] } },
        { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify({ reports: [report] }) }] },
      ] });
    }
    if (url.startsWith("https://publish.x.com/oembed?")) {
      const id = new URL(url).searchParams.get("url").split("/").at(-1);
      const author = scenario === "spoofed-social" ? "FanAccount" : "AlNassrFC_EN";
      return Response.json({ type: "rich", author_url: "https://twitter.com/" + author,
        url: "https://twitter.com/" + author + "/status/" + id });
    }
    discord++;
    const route = "https://discord.com/api/v10/channels/" + channel;
    if (url === route) return Response.json({ guild_id: guildId, id: channel, type: 0,
      name: scenario === "renamed" && searches ? "renamed-test" : "test-chat", permission_overwrites: [] });
    if (url === "https://discord.com/api/v10/guilds/" + guildId + "/members/" + config.applicationId)
      return Response.json({ user: { id: config.applicationId }, roles: [] });
    if (url === "https://discord.com/api/v10/guilds/" + guildId + "/roles") {
      const { ViewChannel, ReadMessageHistory, SendMessages } = PermissionFlagsBits;
      const allowed = scenario !== "empty-no-permission" && !(scenario === "empty-permission-revoked" && searches);
      return Response.json([{ id: guildId,
        permissions: (ViewChannel | SendMessages | (allowed ? ReadMessageHistory : 0n)).toString() }]);
    }
    if (url === "https://discord.com/api/v10/users/@me") return Response.json({ bot: true, id: config.applicationId });
    if (url === route + "/messages?limit=100") {
      if (scenario.startsWith("empty")) return Response.json([]);
      const duplicate = scenario === "duplicate" || (scenario === "late-duplicate" && searches);
      return Response.json([{ timestamp: new Date(now).toISOString(),
        author: { id: config.applicationId }, content: duplicate ?
          "🟡 **Al Nassr vs Al Hilal | Al Nassr Starting XI**" : "Other" }]);
    }
    if (url === route + "/messages" && opts.method === "POST") {
      posts.push(JSON.parse(opts.body));
      if (scenario === "lost") throw Error("Lost acknowledgement");
      return Response.json({ channel_id: channel, author: { id: config.applicationId } });
    }
    throw Error("Unexpected request");
  };
  const app = createInteractionServer(config, { fetcher, matchdayClock: () => now, nassrEnv: env });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const relay = headers => fetch("http://127.0.0.1:" + app.address().port + "/internal/nassr-test", { method: "POST", headers });
  const call = action => mf.dispatchFetch(origin + "/" + action, { method: "POST", headers: { authorization } });
  try {
    assert.equal((await relay({})).status, 404);
    env.NASSR_TEST_MODE = scenario === "dry-run" || scenario === "predicted" ? "dry-run" : "test-chat";
    // The handler binds mode at startup. Recreate the local server with the selected mode.
    await new Promise(res => app.close(res));
    const active = createInteractionServer(config, { fetcher, matchdayClock: () => now, nassrEnv: env });
    active.listen(0, "127.0.0.1");
    await once(active, "listening");
    const send = headers => fetch("http://127.0.0.1:" + active.address().port + "/internal/nassr-test", { method: "POST", headers });
    try {
      assert.equal((await send({})).status, 403);
      assert.equal((await send({ authorization })).status, 409);
      mf = new Miniflare({
        modules: [{ type: "ESModule", path: "nassr/worker.js" }, { type: "ESModule", path, contents: source }], compatibilityDate: "2025-10-01",
        bindings: { NASSR_TEST_SECRET: secret },
        durableObjects: { NASSR_TEST: { className: "NassrClock", useSQLite: true } },
        outboundService: async req => {
          try {
            calls++;
            const headers = Object.fromEntries(req.headers);
            const r = await send(headers);
            const expected = calls === 1 ? 204 : ["predicted", "changed", "changed-player", "spoofed-social"].includes(scenario) ? 422 :
              ["lost", "renamed", "empty-no-permission", "empty-permission-revoked"].includes(scenario) ? 503 : 204;
            assert.equal(r.status, expected);
            assert.equal((await send(headers)).status, 409);
            if (calls === 2 || (outOfScope && calls === 1)) resolve();
            return new Response(null, { status: r.status });
          } catch (error) { reject(error); return new Response(null, { status: 500 }); }
        },
      });
      assert.equal((await call("arm")).status, 204);
      assert.equal((await call("arm")).status, 204);
      await Promise.race([done, new Promise((_, fail) => setTimeout(() => fail(Error("timeout")), 8000).unref())]);
      const state = await (await call("status")).json();
      if (outOfScope) {
        assert.equal(state.fixture, null);
        assert.equal(state.next.kind, "discover");
      } else if (scenario === "changed") {
        assert.equal(state.fixture, null);
        assert.equal(state.next.kind, "discover");
        assert.equal(state.next.at, now + 60000);
      } else {
        assert.equal(!!state.record.done, !["predicted", "renamed", "empty-no-permission", "empty-permission-revoked", "changed-player", "spoofed-social"].includes(scenario));
      }
      assert.equal(searches, outOfScope || ["duplicate", "empty-no-permission"].includes(scenario) ? 0 : 1);
      if (env.NASSR_TEST_MODE === "dry-run") assert.equal(discord, 0);
      assert.equal(posts.length, ["starter", "absent", "lost", "empty", "official-social", "metadata-refresh"].includes(scenario) ? 1 : 0);
      if (posts.length) {
        assert.ok(posts[0].enforce_nonce);
        assert.deepEqual(posts[0].allowed_mentions.parse, []);
        assert.equal(posts[0].content.split("\n")[3], scenario === "starter" ?
          "**Cristiano Ronaldo starts**" : "Ronaldo is not starting");
      }
      await call("stop");
      assert.equal((await (await call("status")).json()).next, null);
      console.log("PASS", scenario, "intercepted posts", posts.length);
    } finally { active.close(); }
  } finally { await mf?.dispose(); if (app.listening) app.close(); }
}
for (const scenario of ["dry-run", "predicted", ...(channel && guildId ? ["starter", "absent", "duplicate", "lost", "empty", "empty-no-permission", "empty-permission-revoked", "renamed", "late-duplicate", "changed", "wrong-fixture", "wrong-kickoff", "official-social", "spoofed-social", "metadata-refresh", "changed-player"] : [])])
  await run(scenario);
