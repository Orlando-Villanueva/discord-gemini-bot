import test from "node:test";
import assert from "node:assert/strict";
import { dueStages, stages, verifyPairing, runCopaDraws } from "../src/copa-draw.js";

const [stage, , , final] = stages;
const now = new Date("2026-12-18T12:15:00Z");
const source = "https://www.realmadrid.com/es-ES/noticias/futbol/primer-equipo/actualidad/sorteo-octavos-copa-del-rey-18-12-2026";
const html = (title, desc) => '<meta name="description" content="' + desc + '"><h1>' + title + '</h1>';
const valid = html("Antequera CF-Real Madrid en los octavos de final de la Copa del Rey",
  "El Real Madrid se medirá al Antequera CF tras el sorteo.");
const config = {
  openaiKey: "test", openaiModel: "test-model", token: "test",
  app: "10000000000000001", guild: "10000000000000002", channel: "10000000000000003",
};
const msgId = "10000000000000004";
function mock({ body = valid, history = [], wrongChannel, withSource = true, failedPost = false } = {}) {
  const calls = [];
  let posted;
  const json = (x, status = 200) => new Response(JSON.stringify(x), { status });
  return { calls, fetch: async (url, opts) => {
    calls.push([url, opts.method ?? "GET", opts.body && JSON.parse(opts.body)]);
    if (url.endsWith("/users/@me")) return json({ bot: true, id: config.app });
    if (url.endsWith("/channels/" + config.channel)) return json({
      id: config.channel, guild_id: wrongChannel ? "wrong" : config.guild, type: 0, name: "real-madrid👑",
    });
    if (url.endsWith("/messages?limit=100")) return json(history);
    if (url.endsWith("/responses")) return json({ status: "completed", output: [
      { type: "web_search_call", status: "completed", action: { type: "search", sources: withSource ? [{ type: "url", url: source }] : [] } },
      { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify({ url: source }) }] },
    ] });
    if (url === source) return new Response(body, { headers: { "content-type": "text/html" } });
    if (url.endsWith("/messages") && opts.method === "POST") {
      if (failedPost) return json({}, 503);
      posted = JSON.parse(opts.body);
      return json({ id: msgId });
    }
    if (url.endsWith("/messages/" + msgId)) return json({
      id: msgId, content: posted.content, author: { id: config.app }, channel_id: config.channel,
    });
    throw new Error("Unexpected request: " + url);
  } };
}

test("checks after the official R16 draw begins and never before", () => {
  assert.deepEqual(dueStages(new Date("2026-12-18T11:59:00Z")), []);
  assert.deepEqual(dueStages(now).map(s => s.key), ["r16"]);
  assert.deepEqual(dueStages(new Date("2027-01-09T12:15:00Z")).map(s => s.key), ["qf"]);
  assert.deepEqual(dueStages(new Date("2027-01-20T12:15:00Z")).map(s => s.key), ["sf"]);
  assert.deepEqual(dueStages(new Date("2027-03-04T12:15:00Z")).map(s => s.key), ["final"]);
  assert.deepEqual(dueStages(new Date("2027-04-24T11:15:00Z")), []);
});

test("requires an exact published club pairing and preserves home/away", () => {
  assert.deepEqual(verifyPairing(valid, source, stage, now), { home: "Antequera CF", away: "Real Madrid", source });
  const reverse = html("Real Madrid – Antequera CF en los octavos de la Copa del Rey", "Tras el sorteo, Real Madrid y Antequera CF se medirán.");
  assert.equal(verifyPairing(reverse, source, stage, now).home, "Real Madrid");
  const finalURL = source.replace("18-12-2026", "04-03-2027");
  const finalHtml = html("Real Madrid-Antequera CF en la final de la Copa del Rey", "El Real Madrid se medirá al Antequera CF en la final.");
  assert.equal(verifyPairing(finalHtml, finalURL, final, new Date("2027-03-04T12:15Z")).away, "Antequera CF");
});

test("rejects an announcement, a historical source, a pre-draw prediction and untrusted URLs", () => {
  for (const bad of [
    html("Estos son los posibles rivales del Real Madrid en octavos de final", "Real Madrid y Antequera CF esperan el sorteo."),
    html("Antequera CF-Real Madrid en los octavos de final de la Copa del Rey", "Real Madrid podría enfrentarse al Antequera CF tras el sorteo."),
    html("Antequera CF-Real Madrid Castilla en los octavos de final de la Copa del Rey", "Real Madrid y Antequera CF en el sorteo."),
  ]) assert.equal(verifyPairing(bad, source, stage, now), null);
  assert.equal(verifyPairing(valid, source.replace("2026", "2025"), stage, now), null);
  assert.equal(verifyPairing(valid, source.replace("www.realmadrid.com", "www.realmadrid.com.example.com"), stage, now), null);
});

test("scheduled entry point verifies, posts exact matchup once, and confirms readback", async () => {
  const obj = mock();
  assert.deepEqual(await runCopaDraws(config, { fetcher: obj.fetch, now, send: true }), ["r16: posted " + msgId]);
  const sends = obj.calls.filter((c) => c[0].endsWith("/messages") && c[1] === "POST");
  assert.equal(sends.length, 1);
  assert.match(sends[0][2].content, /Antequera CF vs Real Madrid/);
  assert.deepEqual(sends[0][2].allowed_mentions, { parse: [] });
  const retry = mock({ history: [{ id: msgId, author: { id: config.app }, timestamp: now.toISOString(), content: sends[0][2].content }] });
  assert.deepEqual(await runCopaDraws(config, { fetcher: retry.fetch, now, send: true }), ["r16: already posted"]);
  assert.ok(!retry.calls.some(c => c[1] === "POST"));
});

test("quietly waits for verified news and fails closed for unsafe delivery", async () => {
  const unverified = mock({ withSource: false });
  assert.deepEqual(await runCopaDraws(config, { fetcher: unverified.fetch, now, send: true }), ["r16: no verified pairing"]);
  assert.ok(!unverified.calls.some(c => c[0].endsWith("/messages")));
  const wrong = mock({ wrongChannel: true });
  await assert.rejects(runCopaDraws(config, { fetcher: wrong.fetch, now, send: true }), /Wrong Copa draw destination/);
  const failure = mock({ failedPost: true });
  await assert.rejects(runCopaDraws(config, { fetcher: failure.fetch, now, send: true }), /Discord request failed/);
  assert.equal(failure.calls.filter(c => c[0].endsWith("/messages")).length, 1);
  const dry = mock();
  assert.match((await runCopaDraws(config, { fetcher: dry.fetch, now }))[0], /Antequera CF vs Real Madrid/);
  assert.ok(!dry.calls.some(c => c[0].includes("discord.com")));
});

test("a round-of-16-only hosted schedule cannot send in later rounds", async () => {
  const obj = mock();
  assert.deepEqual(await runCopaDraws(config, {
    fetcher: obj.fetch, now: new Date("2027-01-09T12:15:00Z"), send: true, round: "r16",
  }), ["No draw result check due."]);
  assert.deepEqual(obj.calls, []);
});
