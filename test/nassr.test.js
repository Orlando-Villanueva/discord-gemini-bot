import test from "node:test";
import assert from "node:assert/strict";
import { fixture, provider } from "../nassr/feed.js";
import { validate, verifySocialAuthor } from "../nassr/evidence.js";
import { PermissionFlagsBits } from "discord.js";
import { canReadEmptyHistory, parseApprovedKickoff, render, sameLineup } from "../nassr/bridge.js";
import { next, advance, NassrClock } from "../nassr/clock.js";

const date = "2027-01-01";
const at = Date.parse(date + "T16:30:00Z");
const now = at - 40 * 60000;
const row = { id: 1364257606, date: new Date(at).toISOString(), round: "Regular Season - 17",
  league: { id: 262041, season: 2026, name: "Pro League" }, state: { description: "Not started" },
  homeTeam: { id: 2501873, name: "Al-Nassr" }, awayTeam: { id: 2495916, name: "Al-Hilal Saudi" } };
const f = fixture(row, date, now);
const xi = [..."ABCDEFGHIJK"].map((letter, i) => ({ id: i + 1, number: i + 1, name: "Test " + letter }));

test("Riyadh home and away discovery verifies ID, season, round, kickoff and competition", async () => {
  assert.equal(f.competition, "Saudi Pro League");
  assert.equal(f.away, "Al Hilal");
  assert.equal(f.at, at);
  const away = { ...row, awayTeam: row.homeTeam, homeTeam: row.awayTeam };
  const feed = provider("fake", async url => Response.json(url.includes("awayTeamId") ?
    { data: [away], pagination: { totalCount: 1 } } : { data: [], pagination: { totalCount: 0 } }));
  assert.equal((await feed.discover(now)).away, "Al Nassr");
  for (const patch of [{ state: { description: "Postponed" } }, { homeTeam: row.awayTeam },
    { round: "Regular Season - 35" }, { league: { ...row.league, id: 1 } }, { date: "2027-01-02T16:30:00Z" },
    { homeTeam: { ...row.homeTeam, name: "Al Nassr Women" } }])
    assert.equal(fixture({ ...row, ...patch }, date, now), null);
  assert.equal(fixture(row, date, at), null);
  assert.equal(fixture({ ...row, round: "League Phase - 3", league: { id: 15251, season: 2026,
    name: "AFC Champions League" } }, date, now).competition, "AFC Champions League Elite");
  assert.equal(fixture({ ...row, round: "Final", league: { id: 703710, season: 2026,
    name: "Super Cup" } }, date, now).stage, "cup");
});

test("only complete provider lineups with separate substitutes and unambiguous identity", async () => {
  const team = { id: 2501873, initialLineup: [xi.slice(0, 1), xi.slice(1, 5), xi.slice(5, 9), xi.slice(9)],
    formation: "4-4-2", substitutes: [] };
  const run = patch => provider("fake", async () => Response.json({ homeTeam: { ...team, ...patch },
    awayTeam: row.awayTeam })).lineup(f);
  assert.deepEqual(await run({}), xi);
  for (const patch of [{ predicted: true }, { id: 1 }, { formation: "4-5-1" }, { substitutes: [xi[0]] },
    { initialLineup: [[{ ...xi[0], name: "Ronaldo" }], ...team.initialLineup.slice(1)] }])
    assert.equal(await run(patch), null);
});

const report = { home: f.home, away: f.away, competition: f.competition, status: "confirmed_xi",
  kickoffUTC: date + "T16:30:00Z", publishedUTC: date + "T15:35:00Z", label: "Our XI",
  starters: xi.map(p => ({ name: p.name, shirt: p.number })), source: "https://www.alnassr.sa/fixture/derby" };
function raw(...reports) {
  return { status: "completed", output: [
    { type: "web_search_call", status: "completed", action: { type: "search",
      sources: reports.map(r => ({ type: "url", url: r.source })) } },
    { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify({ reports }) }] },
  ] };
}
test("fresh club confirmation or two independent publishers must match all eleven", async () => {
  assert.deepEqual(await validate(raw(report), f, xi, now), [report.source]);
  const a = { ...report, label: "Confirmed line-ups", source: "https://goal.com/test/first" };
  const b = { ...a, source: "https://espn.com/test/second" };
  assert.equal(await validate(raw(a), f, xi, now), null);
  assert.equal(await validate(raw(a, a), f, xi, now), null);
  assert.deepEqual(await validate(raw(a, b), f, xi, now), [a.source, b.source]);
  const uncited = raw(report);
  uncited.output[0].action.sources = [];
  assert.equal(await validate(uncited, f, xi, now), null);
  for (const patch of [{ label: "Predicted XI" }, { status: "predicted" }, { home: "Elsewhere" },
    { competition: "Other" }, { source: "https://alnassr.sa.evil.invalid/match/report" },
    { publishedUTC: date + "T11:35:00Z" }, { kickoffUTC: date + "T17:30:00Z" },
    { starters: report.starters.slice(1) }, { starters: Array(11).fill(report.starters[0]) }])
    assert.equal(await validate(raw({ ...report, ...patch }), f, xi, now), null);
  assert.equal(await validate(raw(report), f, xi, at), null);
});

test("direct official club posts require verified source author and snowflake timestamp", async () => {
  const timestamp = Date.parse(date + "T15:15:18Z");
  const postId = ((BigInt(timestamp) - 1288834974657n) << 22n).toString();
  const post = { ...report, source: "https://x.com/AlNassrFC_EN/status/" + postId,
    label: "Our XI against AlHilal ⚔️", publishedUTC: "" };
  const verified = source => verifySocialAuthor(source, async (endpoint, options) => {
    const url = new URL(endpoint);
    assert.equal(url.origin + url.pathname, "https://publish.x.com/oembed");
    assert.equal(url.searchParams.get("url"), "https://x.com/i/status/" + postId);
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "GET");
    assert.equal(options.headers, undefined);
    return Response.json({ type: "rich", author_url: "https://twitter.com/AlNassrFC_EN",
      url: "https://twitter.com/AlNassrFC_EN/status/" + postId });
  });
  assert.deepEqual(await validate(raw(post), f, xi, now, undefined, verified), [post.source]);
  const reasons = [];
  assert.equal(await validate(raw(post), f, xi, now, reason => reasons.push(reason)), null);
  assert.deepEqual(reasons, ["official_social_author_unverified"]);
  for (const response of [
    { type: "rich", author_url: "https://x.com/fan", url: post.source },
    { type: "rich", author_url: "https://x.com/AlNassrFC_EN", url: post.source.replace(postId, "1" + postId) },
    { type: "rich", author_url: "https://x.com.evil.test/AlNassrFC_EN", url: post.source },
    { type: "rich", url: post.source },
  ]) {
    assert.equal(await validate(raw(post), f, xi, now, undefined,
      source => verifySocialAuthor(source, async () => Response.json(response))), null);
  }
  assert.equal(await validate(raw(post), f, xi, now, undefined,
    source => verifySocialAuthor(source, async () => new Response(null, { status: 429 }))), null);
  assert.equal(await validate(raw(post), f, xi, now, undefined,
    source => verifySocialAuthor(source, async () => { throw Error("unavailable"); })), null);
  for (const patch of [
    { source: post.source.replace("AlNassrFC_EN", "AlNassrFC_fan") },
    { source: post.source + "?utm_source=x" },
    { source: post.source.replace("x.com", "x.com.example.com") },
    { label: "Our XI against Al Wasl" },
    { status: "predicted" }, { starters: post.starters.slice(0, 10) },
    { source: "https://x.com/AlNassrFC_EN/status/" + (((BigInt(at) - 1288834974657n) << 22n).toString()) },
  ]) assert.equal(await validate(raw({ ...post, ...patch }), f, xi, now, undefined, verified), null);
  const uncited = raw(post);
  uncited.output[0].action.sources = [];
  assert.equal(await validate(uncited, f, xi, now), null);
});

test("realistic team-specific labels still require independent matching evidence", async () => {
  const a = { ...report, label: "Al Nassr confirmed team vs Al Hilal", source: "https://www.101greatgoals.com/football/example" };
  const b = { ...report, source: "https://espn.com/test/second" };
  assert.equal(await validate(raw(a), f, xi, now), null);
  assert.deepEqual(await validate(raw(a, b), f, xi, now), [a.source, b.source]);
  assert.equal(await validate(raw({ ...a, label: "Al Nassr predicted team vs Al Hilal" }, b), f, xi, now), null);
});

test("confirmation rejection produces specific safe reason codes", async () => {
  const checks = [
    [raw(), "no_confirmed_reports"],
    [raw({ ...report, status: "predicted" }), "not_confirmed"],
    [raw({ ...report, label: "Possible XI" }), "unrecognized_confirmation_label"],
    [raw({ ...report, kickoffUTC: date + "T17:30:00Z" }), "fixture_mismatch"],
    [raw({ ...report, publishedUTC: date + "T11:35:00Z" }), "unverified_publication_time"],
    [raw({ ...report, source: "https://example.com/test/unknown" }), "unapproved_or_duplicate_source"],
    [raw({ ...report, starters: [ ...report.starters.slice(0, 10), { name: "Other Player", shirt: -1 }] }), "player_mismatch"],
    [raw({ ...report, source: "https://espn.com/test/second" }), "insufficient_independent_sources"],
  ];
  for (const [input, expected] of checks) {
    const reasons = [];
    assert.equal(await validate(input, f, xi, now, reason => reasons.push(reason)), null);
    assert.deepEqual(reasons, [expected]);
  }
});

test("lineup recheck disregards incidental metadata but not a changed starter", () => {
  assert.equal(sameLineup(xi, xi.map(p => ({ ...p, position: "new", score: 0 })).reverse()), true);
  assert.equal(sameLineup(xi, [{ ...xi[0], id: 100 }, ...xi.slice(1)]), false);
  assert.equal(sameLineup(xi, [{ ...xi[0], number: 100 }, ...xi.slice(1)]), false);
  assert.equal(sameLineup(xi, [{ ...xi[0], name: "Different Player" }, ...xi.slice(1)]), false);
  assert.equal(sameLineup(null, xi), false);
});

test("approved fixture kickoff requires a real exact UTC timestamp", () => {
  assert.equal(parseApprovedKickoff(date + "T16:30:00Z"), at);
  for (const value of [undefined, "", "2027-01-01T16:30:00", "2027-02-30T16:30:00Z",
    "2027-01-01T24:00:00Z", "2027-01-01T16:30:00-05:00"])
    assert.ok(Number.isNaN(parseApprovedKickoff(value)));
});

test("only starting XI status changes tone", () => {
  const plain = render(f, xi, [report.source]);
  assert.match(plain, /\nRonaldo is not starting\n/);
  assert.doesNotMatch(plain, /injur|bench|not playing/i);
  const starting = [{ id: 140868, name: "Cristiano Ronaldo" }, ...xi.slice(1)];
  assert.match(render(f, starting, [report.source]), /\*\*Cristiano Ronaldo starts\*\*/);
});

test("no late, morning or postmatch delivery and stop after permanent reservation", () => {
  const s = { enabled: true, last: 0, scan: at + 3600000, fixture: f, records: {} };
  assert.equal(next(s, at - 5 * 3600000).offset, 80);
  assert.equal(next(s, now).offset, 40);
  assert.equal(next(s, now + 60000).offset, 30);
  assert.equal(next(s, at).kind, "discover");
  s.records[f.key] = { done: true };
  assert.equal(next(s, now).kind, "discover");
  s.enabled = false;
  assert.equal(next(s, now), null);
});

test("clock survives restart, caps searches and rejects duplicate, stopped and late jobs", async () => {
  const token = "a".repeat(36);
  const state = { enabled: true, last: 0, scan: Date.now() + 86400000, records: { [f.key]: { searches: 0 } } };
  const create = () => new NassrClock({ storage: { transaction: fn => fn({
    get: () => structuredClone(state), put: (_, value) => Object.assign(state, value),
    setAlarm() {}, deleteAlarm() {},
  }) } }, {});
  const call = async p => (await create().fetch(new Request("https://example.com/" + p,
    { method: "POST", headers: { "x-job": token } }))).status;
  const job = { at: Date.now(), token, kind: "xi", fixture: { ...f, at: Date.now() + 3600000 }, offset: 40 };
  state.job = { ...job, offset: 65 };
  assert.equal(await call("claim"), 200);
  assert.equal(await call("search"), 409);
  for (const offset of [30, 5]) {
    state.job = { ...job, offset };
    assert.equal(await call("claim"), 200);
    assert.equal(await call("claim"), 409);
    assert.equal(await call("search"), 204);
    assert.equal(await call("search"), 409);
  }
  assert.equal(await call("reserve"), 204);
  assert.equal(await call("reserve"), 409);
  assert.equal(state.records[f.key].done, true);
  state.records[f.key].done = false;
  state.job = { ...job, claimed: true };
  assert.equal(await call("search"), 409);
  state.job = { ...job, at: Date.now() - 61000 };
  assert.equal(await call("claim"), 409);
  assert.equal(await call("stop"), 204);
  assert.equal(await call("claim"), 409);
});

test("daily discovery cannot replace a live XI job near the scan boundary", () => {
  const s = { enabled: true, scan: now - 30000, fixture: f, records: {}, last: 0 };
  assert.equal(advance(s, now).kind, "xi");
  assert.equal(advance(s, now + 500), null);
  assert.ok(next(s, now).at >= now + 60000);
});


test("empty Discord history requires effective view, history and send permissions", () => {
  const { ViewChannel, ReadMessageHistory, SendMessages, Administrator } = PermissionFlagsBits;
  const required = ViewChannel | ReadMessageHistory | SendMessages;
  const bot = { id: "bot" };
  const member = { user: { id: "bot" }, roles: ["role"] };
  const room = { guild_id: "guild", permission_overwrites: [] };
  const role = (id, permissions) => ({ id, permissions: permissions.toString() });
  const roles = [role("guild", ViewChannel | SendMessages), role("role", ReadMessageHistory)];
  const overwrite = (id, type, allow = 0n, deny = 0n) => ({ id, type, allow: allow.toString(), deny: deny.toString() });
  assert.equal(canReadEmptyHistory(room, bot, member, roles), true);
  assert.equal(canReadEmptyHistory(room, bot, member, roles.slice(0, 1)), false);
  assert.equal(canReadEmptyHistory(room, bot, member, [role("guild", ViewChannel), role("role", SendMessages)]), false);
  assert.equal(canReadEmptyHistory({ ...room, permission_overwrites: [overwrite("guild", 0, 0n, ReadMessageHistory)] }, bot, member, roles), false);
  assert.equal(canReadEmptyHistory({ ...room, permission_overwrites: [
    overwrite("guild", 0, 0n, ReadMessageHistory), overwrite("role", 0, ReadMessageHistory),
  ] }, bot, member, roles), true);
  assert.equal(canReadEmptyHistory({ ...room, permission_overwrites: [
    overwrite("bot", 1, 0n, ReadMessageHistory),
  ] }, bot, member, roles), false);
  assert.equal(canReadEmptyHistory({ ...room, permission_overwrites: [
    overwrite("bot", 1, 0n, required),
  ] }, bot, member, [role("guild", 0n), role("role", Administrator)]), true);
  assert.equal(canReadEmptyHistory({ guild_id: "guild" }, bot, member, roles), false);
  assert.equal(canReadEmptyHistory(room, bot, { ...member, user: { id: "other" } }, roles), false);
  assert.equal(canReadEmptyHistory(room, bot, member, [role("guild", required), { id: "role", permissions: "bad" }]), false);
});
