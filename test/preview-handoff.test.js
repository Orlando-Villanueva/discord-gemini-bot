import { minute } from "../matchday/fixture.js";
import test from "node:test";
import assert from "node:assert/strict";
import { confirmedFixtures, formatPreview } from "../src/matchday-preview.js";
import { handoff } from "../matchday/handoff.js";
import { reservePreview, confirmPreview, previewLead } from "../matchday/preview.js";
import { fresh, begin, nextSlot, claim } from "../matchday/plan.js";
import { run } from "../matchday/bridge.js";

const now = Date.parse("2026-12-20T14:00:00Z");
const env = { MATCHDAY_CLOCK: "https://radar-matchday-clock.example.workers.dev",
  MATCHDAY_SECRET: "x".repeat(32), OPENAI_API_KEY: "test" };
// Scheduling fields observed on the club page. Organizer evidence below is simulated.
const row = { id: "2650925", dateTime: "2026-12-20T20:00:00.000Z", isScheduled: true, status: "pre_match",
  squad: { tag: ["realmadrid-com:sports/futbol/primer-equipo-masculino"] },
  homeTeam: { name: "Deportivo" }, awayTeam: { name: "Real Madrid" }, competition: { name: "La Liga" }, week: "17" };
const parse = (...items) => confirmedFixtures('<script id="ng-state">' +
  JSON.stringify({ a: { b: { data: { matchList: { items } } } } }) + "</script>", new Date(now));
const source = "https://www.laliga.com/partido/deportivo-real-madrid-jornada-17";
function report(patch) {
  const m = { source, title: "Partido de Liga", team: "men-first", competition: "liga", round: "league", leg: 0,
    home: "Deportivo A Coruña", away: "Real Madrid", kickoffUTC: "2026-12-20T20:00:00Z",
    listing: "Deportivo A Coruña 21:00 Real Madrid", status: "scheduled", ...patch };
  return Response.json({ status: "completed", output: [
    { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url: source }] } },
    { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify(m) }] },
  ] });
}
function setup(patch = {}) {
  const state = fresh(now - 6 * 3600000 - 2000);
  let searches = 0;
  const fetcher = async (url, opts) => {
    const body = JSON.parse(opts.body);
    if (url === "https://api.openai.com/v1/responses") {
      searches++;
      assert.equal(body.max_tool_calls, 1);
      assert.deepEqual(body.tools[0].filters.allowed_domains, ["laliga.com"]);
      assert.doesNotMatch(body.input, /20:00:00Z|21:00|2650925/);
      return report(patch);
    }
    assert.equal(opts.redirect, "error");
    assert.ok(url.startsWith(env.MATCHDAY_CLOCK + "/preview"));
    return Response.json({ decision: url.endsWith("/preview") ? reservePreview(state, body, now)
      : confirmPreview(state, body, now) });
  };
  return { state, count: () => searches, link: (matches = parse(row)) => handoff(matches, now, env, fetcher) };
}

test("missed discovery, then confirmed preview and concurrent retries yield one XI and FT schedule", async () => {
  const { state, link, count } = setup();
  const early = state.discovery;
  begin(state, early, "early");
  const result = await run("discover", { openai: {} }, async step => claim(state, "early", "discover", step, early),
    async () => new Response(null, { status: 404 }), () => early);
  assert.equal(result, "waiting");
  assert.equal(state.active, null);
  assert.match(formatPreview(parse(row)[0]), /Deportivo vs Real Madrid/);
  assert.deepEqual(await Promise.all([link(), link()]), ["scheduled", "already-checked"]);
  assert.equal(await link(), "already-scheduled");
  assert.equal(count(), 1);
  const restored = structuredClone(state);
  const xi = Date.parse("2026-12-20T18:35:00Z");
  assert.equal(nextSlot(restored, now).at, xi);
  assert.equal(begin(restored, xi, "xi").phase, "xi");
  for (const step of ["first", "second", "send"]) assert.ok(claim(restored, "xi", "xi", step, xi));
  assert.equal(claim(restored, "xi", "xi", "send", xi), false);
  assert.equal(nextSlot(restored, xi).at, Date.parse("2026-12-20T21:45:00Z"));
  assert.deepEqual(restored.records[restored.active].used, { xi: 2, ft: 0 });
});

test("unknown, wrong opponent, wrong time, stale or contradictory preview cannot arm", async () => {
  for (const patch of [{ status: "unknown" }, { home: "Sevilla", listing: "Sevilla 21:00 Real Madrid" },
    { kickoffUTC: "2026-12-20T19:00:00Z", listing: "Deportivo A Coruña 20:00 Real Madrid" }]) {
    const { state, link, count } = setup(patch);
    assert.match(await link(), /^organizer-(conflict|unverified)$/);
    assert.equal(await link(), "already-checked");
    assert.equal(count(), 1);
    assert.equal(state.active, null);
  }
  const { state, link, count } = setup();
  for (const rows of [parse(), parse({ ...row, status: "postponed" }), parse(row, { ...row, week: "18" })])
    assert.equal(await link(rows), "ambiguous-club-fixture");
  assert.equal(count(), 0);
  const lead = previewLead(parse(row)[0], now);
  assert.equal(reservePreview(state, lead, now + 6 * minute), "stale");
  assert.equal(reservePreview(state, { ...lead, kickoffUTC: "2026-12-21T20:00:00Z" }, now), "outside-window");
  assert.equal(state.active, null);
});

test("clock rejects replay, stale confirmation, cancellation history and stopped state", async () => {
  const { state, link } = setup();
  assert.equal(await link(), "scheduled");
  const f = state.records[state.active].f;
  assert.equal(confirmPreview(state, f, now), "expired");
  const lead = previewLead(parse(row)[0], now);
  assert.equal(reservePreview(state, { ...lead, home: "Getafe" }, now), "active-conflict");
  state.active = null;
  state.records[f.id].cancelled = true;
  state.preview = undefined;
  assert.equal(reservePreview(state, lead, now), "verify");
  assert.equal(confirmPreview(state, f, now), "history-conflict");
  assert.equal(state.active, null);
  const other = fresh(now);
  assert.equal(reservePreview(other, lead, now), "verify");
  assert.equal(confirmPreview(other, f, now + minute + 1), "expired");
  other.enabled = false;
  assert.equal(reservePreview(other, lead, now), "disabled");
});
