import assert from "node:assert/strict";
import test from "node:test";
import {
  alreadyPosted, articleCandidates, formatLineup, isLineupWindow,
  matchHeader, matchesMadridDate, orderByClubPosition, parseLineupArgs, parseOfficialXi,
} from "../src/matchday-lineup.js";

const kickoff = new Date("2026-12-09T20:00:00Z");
const now = new Date("2026-12-09T19:00:00Z");
const match = { id: "2685475", home: "Arsenal", away: "Real Madrid", kickoff };
const url = "https://www.realmadrid.com/es-ES/noticias/futbol/primer-equipo/actualidad/once-inicial-del-real-madrid-contra-el-arsenal-09-12-2026";
const names = [
  [1, "Courtois", "Goalkeeper"], [8, "Valverde", "Midfielder"],
  [16, "Konaté", "Defender"], [4, "Huijsen", "Defender"],
  [17, "Cucurella", "Defender"], [14, "Tchouameni", "Midfielder"],
  [6, "Camavinga", "Midfielder"], [15, "Arda Güler", "Midfielder"],
  [25, "Yan Diomande", "Forward"], [10, "Mbappé", "Forward"],
  [5, "Bellingham", "Midfielder"],
];
const starters = names.map(([number, name]) => ({ number, name }));

function article(rows = starters, overrides = {}) {
  const body = ["Once inicial del Real Madrid:", ...rows.map((p) => p.number + ". " + p.name),
    "", "Suplentes:", "13. Lunin", "", "Once inicial del Arsenal:", "1. Raya"].join("\n");
  const data = {
    "@type": "NewsArticle", publisher: { name: "Real Madrid" }, mainEntityOfPage: { "@id": url },
    inLanguage: "es", headline: "Onces iniciales del Real Madrid y del Arsenal",
    datePublished: "2026-12-09T18:41:00Z", articleBody: body, ...overrides,
  };
  return '<script type="application/ld+json">' + JSON.stringify(data) + "</script>";
}

function squadPage(rows) {
  const data = {
    1: { b: { data: { seasonList: { items: [{ squad: { players: rows } }] } } } },
  };
  return '<script id="ng-state">' + JSON.stringify(data) + "</script>";
}

test("chooses official match-date articles and rejects stale, academy and external links", () => {
  const wrongDate = url.replace("09-12", "08-12");
  const wrongTeam = url.replace("arsenal", "chelsea");
  const academy = url.replace("primer-equipo", "cantera-masculina");
  const external = url.replace("realmadrid.com", "example.test");
  const xml = [wrongDate, wrongTeam, academy, external, url].map((s) => "<loc>" + s + "</loc>").join("\n");
  const result = articleCandidates(xml, match);
  assert.equal(result[0], url);
  for (const bad of [wrongDate, wrongTeam, academy, external]) assert.ok(!result.includes(bad));
});

test("reads only eleven distinct confirmed starters, never substitutes or the opponent", () => {
  assert.deepEqual(parseOfficialXi(article(), url, match, now), starters);
  assert.equal(parseOfficialXi(article(starters.slice(0, 10)), url, match, now), null);
  assert.equal(parseOfficialXi(article([...starters.slice(0, 10), starters[0]]), url, match, now), null);
  assert.equal(parseOfficialXi(article(starters, { headline: "Posible alineación del Real Madrid contra el Arsenal" }), url, match, now), null);
  assert.equal(parseOfficialXi(article(starters, { datePublished: "2026-12-09T19:30:00Z" }), url, match, now), null);
  assert.equal(parseOfficialXi(article(starters, { mainEntityOfPage: { "@id": "https://www.realmadrid.com/es-ES/noticias" } }), url, match, now), null);
});

test("sorts by the club's static positions without displaying labels or a formation", () => {
  const roster = names.map(([number, nickname, position]) => ({
    number: String(number), nickname: number === 25 ? "Diomande" : nickname, position,
  }));
  const ordered = orderByClubPosition(squadPage(roster), starters);
  assert.deepEqual(ordered.map((p) => p.number), [1, 16, 4, 17, 8, 14, 6, 15, 5, 25, 10]);
  assert.equal(formatLineup(match, ordered),
    "⚽ **Real Madrid Starting XI vs Arsenal**\n\nCourtois · Konaté · Huijsen · Cucurella · Valverde · " +
    "Tchouameni · Camavinga · Arda Güler · Bellingham · Yan Diomande · Mbappé");
  const differentPlayer = roster.map((p) => p.number === "25" ? { ...p, nickname: "Someone else" } : p);
  assert.equal(orderByClubPosition(squadPage(differentPlayer), starters), starters);
  assert.equal(orderByClubPosition(squadPage(roster.slice(0, 10)), starters), starters);
});

test("uses the fixture kickoff for a bounded window", () => {
  assert.equal(isLineupWindow(match, new Date("2026-12-09T18:29:59Z")), false);
  assert.equal(isLineupWindow(match, new Date("2026-12-09T18:30:00Z")), true);
  assert.equal(isLineupWindow(match, new Date("2026-12-09T19:59:59Z")), true);
  assert.equal(isLineupWindow(match, kickoff), false);
});

test("a date-scoped pilot accepts only a valid fixture and calendar date and can't replay next year", () => {
  assert.deepEqual(parseLineupArgs(["--send", "--fixture=2650919", "--date=2026-12-13"]),
    { send: true, fixture: "2650919", date: "2026-12-13" });
  assert.throws(() => parseLineupArgs(["--send", "--fixture=2650919"]), /Usage/);
  assert.throws(() => parseLineupArgs(["--send", "--fixture=2650919", "--date=2026-02-30"]), /Usage/);
  assert.throws(() => parseLineupArgs(["--send", "--at=2026-12-13T14:00:00Z"]), /Usage/);
  assert.equal(matchesMadridDate("2026-12-13", new Date("2026-12-12T23:00:00Z")), true);
  assert.equal(matchesMadridDate("2026-12-13", new Date("2027-12-13T19:00:00Z")), false);
});

test("uses earlier Radar posts to avoid duplicates, not other senders or old matches", async () => {
  const header = matchHeader(match);
  const cutoff = new Date("2026-12-09T17:00:00Z");
  const message = { timestamp: "2026-12-09T19:00:00Z", author: { id: "radar" }, content: header + "\n\nNames" };
  assert.equal(await alreadyPosted(async () => [message], "radar", header, cutoff), true);
  assert.equal(await alreadyPosted(async () => [{ ...message, author: { id: "other" } }], "radar", header, cutoff), false);
  assert.equal(await alreadyPosted(async () => [{ ...message, timestamp: "2026-12-08T19:00:00Z" }], "radar", header, cutoff), false);
  await assert.rejects(alreadyPosted(async () => [], "radar", header, cutoff), /cannot rule out a duplicate/);
  await assert.rejects(alreadyPosted(async () => [], "radar", header, cutoff, { verifyEmpty: async () => false }),
    /cannot rule out a duplicate/);
  assert.equal(await alreadyPosted(async () => [], "radar", header, cutoff, { verifyEmpty: async () => true }), false);
  await assert.rejects(alreadyPosted(async () => null, "radar", header, cutoff, { verifyEmpty: async () => true }),
    /cannot rule out a duplicate/);
});
