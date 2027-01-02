import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInteractionServer } from "../src/server.js";
import { discover, grid, match } from "../getafe/feed.js";
import { GetafeClock, slots, origin, next, kickoff } from "../getafe/clock.js";

const fixture = { id: 1336504794, date: new Date(kickoff).toISOString(), round: "Regular Season - 18",
  league: { name: "La Liga", season: 2026, id: 119924 }, state: { description: "Not started" },
  homeTeam: { name: "Real Madrid", id: 461175 }, awayTeam: { name: "Getafe", id: 465430 } };
const page = (...data) => ({ data, pagination: { totalCount: data.length } });
const xi = [..."ABCDEFGHIJK"].map((n, i) => ({ name: "Sample " + n, id: i + 1, number: i + 1 }));
const lineup = { homeTeam: { ...fixture.homeTeam, formation: "4-4-2", substitutes: [],
  initialLineup: [xi.slice(0, 1), xi.slice(1, 5), xi.slice(5, 9), xi.slice(9)] }, awayTeam: fixture.awayTeam };

test("unique fixture and unambiguous grid", () => {
  assert.ok(discover(page(fixture)));
  assert.ok(!discover(page(fixture, fixture)));
  for (const change of [{ date: match.kickoffUTC.replace("15:15", "16:15") }, { league: { id: 1 } },
    { id: 4 }, { state: { description: "Postponed" } }, { homeTeam: fixture.awayTeam }])
    assert.ok(!discover(page({ ...fixture, ...change })));
  assert.deepEqual(grid(lineup), xi);
  for (const change of [{ predicted: true }, { confirmed: false }, { substitutes: [xi[1]] },
    { initialLineup: [[xi[0]], ...lineup.homeTeam.initialLineup.slice(1, 3)] }])
    assert.equal(grid({ ...lineup, homeTeam: { ...lineup.homeTeam, ...change } }), null);
});

test("dated slots skip missed checks, stop after two searches and reserve once", async t => {
  let time = slots[0] - 1, state;
  t.mock.method(Date, "now", () => time);
  const storage = { transaction: fn => fn(storage), get: () => state, put: (_, s) => { state = s; },
    setAlarm() {}, deleteAlarm() {} };
  const clock = new GetafeClock({ storage }, {});
  const call = async path => (await clock.fetch(new Request(origin + "/" + path,
    { headers: { "x-job": "token" } }))).status;
  assert.equal(await call("arm"), 204);
  assert.equal(next(state, slots[0] + 60000), slots[1]);
  assert.equal(next(state, kickoff), null);
  for (const at of slots) {
    time = at;
    state.last = at;
    state.job = { token: "token" };
    assert.equal(await call("claim"), 200);
    assert.equal(await call("claim"), 409);
    assert.equal(await call("search"), at === slots[2] ? 409 : 204);
    assert.equal(await call("search"), 409);
  }
  assert.equal(await call("reserve"), 409);
  state.job.search = true;
  assert.equal(await call("reserve"), 204);
  assert.equal(await call("reserve"), 409);
  assert.equal(await call("arm"), 409);
});

const guildId = process.env.DISCORD_GUILD_ID;
const channel = process.env.GETAFE_CHANNEL_ID;
const secret = "local-only-".repeat(4);
const headers = { authorization: "Bearer " + secret, "x-job": "a".repeat(36) };
const config = { guildId, applicationId: "7".repeat(18), publicKey: "11".repeat(32),
  discordToken: "mock", openai: { apiKey: "mock-model" } };
for (const scenario of ["off", "observe", "wrong-channel", "send", "changed", "duplicate", "late", "lost",
  "disagree", "predicted", "undated", "renamed", "no-reservation"]) {
  const local = ["off", "observe", "wrong-channel"].includes(scenario);
  test("Getafe HTTP · " + scenario, { skip: !local && !(guildId && channel) }, async t => {
    const getafeEnv = { GETAFE_SECRET: secret, GETAFE_CHANNEL_ID: scenario === "wrong-channel" ? "1" : channel,
      GETAFE_MODE: local && scenario !== "wrong-channel" ? scenario : "test-chat",
      HIGHLIGHTLY_API_KEY: "mock-provider", GETAFE_SEARCH: "true" };
    let now = slots[0], posts = 0, searches = 0, claimed = false, reserved = false, discord = 0;
    const fetcher = async (url, opts) => {
      if (url === origin + "/claim") {
        if (claimed) return new Response(null, { status: 409 });
        claimed = true;
        return Response.json({ at: slots[0] });
      }
      if (url === origin + "/reserve") reserved = scenario !== "no-reservation";
      if (url.startsWith(origin + "/")) return new Response(null, {
        status: url.endsWith("/reserve") && !reserved ? 409 : 204 });
      if (url.startsWith("https://soccer.highlightly.net/matches?"))
        return Response.json(scenario === "changed" && searches ? page() : page(fixture));
      if (url === "https://soccer.highlightly.net/lineups/1336504794")
        return Response.json({ ...lineup, predicted: scenario === "predicted" });
      if (url === "https://api.openai.com/v1/responses") {
        searches++;
        if (scenario === "late") now += 60000;
        const report = { ...match, status: "confirmed_xi", title: "Once inicial",
          source: "https://www.realmadrid.com/es/once-inicial-real-madrid-getafe-" +
            (scenario === "undated" ? "03-01-2026" : "03-01-2027"),
          starters: xi.map(p => ({ name: p.name, shirt: p.number })) };
        if (scenario === "disagree") report.starters[0].shirt = 80;
        return Response.json({ status: "completed", usage: { input_tokens: 55 }, output: [
          { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url: report.source }] } },
          { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify(report) }] },
        ] });
      }
      discord++;
      const author = { id: config.applicationId };
      const timestamp = new Date(now).toISOString();
      if (url.endsWith("/users/@me")) return Response.json({ ...author, bot: true });
      if (url.endsWith("/channels/" + channel)) return Response.json({ id: channel, guild_id: guildId,
        type: 0, name: scenario === "renamed" ? "other" : "test-chat" });
      if (url.endsWith("/messages?limit=100")) return Response.json([{ author, timestamp,
        content: scenario === "duplicate" ? "**Highlightly pilot · Real Madrid vs Getafe · Starting XI**" : "Other" }]);
      posts++;
      assert.ok(reserved);
      const body = JSON.parse(opts.body);
      assert.deepEqual(body.allowed_mentions.parse, []);
      assert.ok(body.enforce_nonce && body.content.startsWith("**Highlightly pilot"));
      if (scenario === "lost") throw Error("Lost acknowledgement");
      return Response.json({ id: "receipt", author, timestamp, channel_id: channel });
    };
    const app = createInteractionServer(config, { getafeEnv, fetcher, matchdayClock: () => now });
    app.listen(0, "127.0.0.1");
    t.after(() => app.close());
    await once(app, "listening");
    const send = () => fetch("http://127.0.0.1:" + app.address().port + "/internal/getafe-2027", { method: "POST", headers });
    const r = await send();
    if (["off", "wrong-channel"].includes(scenario)) {
      assert.equal(r.status, 404);
      assert.ok(!claimed);
      return;
    }
    const result = await r.json();
    assert.equal((await send()).status, 409);
    if (scenario === "observe") assert.equal(discord, 0);
    assert.equal(searches, ["observe", "duplicate", "predicted", "renamed"].includes(scenario) ? 0 : 1);
    assert.equal(posts, ["lost", "send"].includes(scenario) ? 1 : 0);
    if (scenario === "send") {
      assert.equal(result.receipt.id, "receipt");
      assert.equal(result.response.usage.input_tokens, 55);
      assert.ok(result.agree);
    }
  });
}

import { compare } from "../getafe/report.js";

test("comparison separates time, delivery, exact membership and unattributed cost", () => {
  const names = xi.map(p => p.name);
  const published = new Date(slots[0] - 300000).toISOString();
  const posted = new Date(slots[0] + 35000).toISOString();
  const report = compare({ attempts: [{ result: { xi, gridAt: slots[0], requestAt: slots[0] } },
    { result: { xi, receipt: { timestamp: posted }, response: { calls: ["completed", "searching"] } } }] },
  { official: { source: "official", published, names }, production: { posted, names: [...names].reverse() } });
  assert.equal(report.officialPublished, published);
  assert.equal(report.pilotPosted, posted);
  assert.ok(report.pilotMatchesProduction && report.firstGridMatchesOfficial);
  assert.equal(report.pilotSearchCalls, null);
  assert.equal(report.pilotCompletedSearchesObserved, 1);
  assert.equal(report.productionBilledUSD, null);
  assert.equal(compare({}).pilotPosted, null);
});
