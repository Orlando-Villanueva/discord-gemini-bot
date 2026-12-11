import assert from "node:assert/strict";
import test from "node:test";
import { confirmedFixtures, formatPreview } from "../src/matchday-preview.js";

const fixture = {
  id: "2650919",
  squad: { tag: ["realmadrid-com:sports/futbol/primer-equipo-masculino"] },
  isScheduled: true,
  status: "pre_match",
  dateTime: "2026-12-13T20:00:00.000Z",
  homeTeam: { name: "Real Madrid" },
  awayTeam: { name: "Osasuna" },
  competition: { name: "La Liga" },
  week: "16",
  venue: { name: "Estadio Bernabéu" },
};

function officialPage(items) {
  const data = JSON.stringify({ 42: { b: { data: { matchList: { items } } } } });
  return `<script id="ng-state" type="application/json">${data}</script>`;
}

test("prints one preview per confirmed Toronto match day, ahead of kickoff", () => {
  const page = officialPage([fixture, fixture]);
  const matches = confirmedFixtures(page, new Date("2026-12-13T14:00:00Z"));
  assert.equal(matches.length, 1);
  assert.equal(formatPreview(matches[0]), [
    "⚽ **Matchday | Real Madrid vs Osasuna**",
    "La Liga · Matchday 16 · Estadio Bernabéu",
    "**Kickoff** 3:00 PM ET · <t:1797192000:R>",
  ].join("\n"));
  assert.deepEqual(confirmedFixtures(page, new Date("2026-12-12T14:00:00Z")), []);
  assert.deepEqual(confirmedFixtures(page, new Date("2026-12-13T20:00:00Z")), []);
});

test("uses the Toronto match date and ignores unconfirmed or non-first-team fixtures", () => {
  const page = officialPage([
    { ...fixture, dateTime: "2026-07-02T00:15:00Z" },
    { ...fixture, id: "2650920", dateTime: "2026-07-01T22:00:00Z", isScheduled: false },
    { ...fixture, id: "2650921", dateTime: "2026-07-01T21:00:00Z", squad: { tag: [] } },
    { ...fixture, id: "2650922", dateTime: "2026-07-01T21:30:00Z", status: "postponed" },
  ]);
  const matches = confirmedFixtures(page, new Date("2026-07-01T13:00:00Z"));
  assert.deepEqual(matches.map(({ id }) => id), [fixture.id]);
  assert.match(formatPreview(matches[0]), /8:15 PM ET/);
});

test("checks weekday fixtures on their local match day, regardless of competition", () => {
  for (const [day, name] of [["11", "La Liga"], ["14", "La Liga"], ["16", "Champions League"]]) {
    const page = officialPage([{
      ...fixture,
      dateTime: `2026-12-${day}T20:00:00Z`,
      competition: { name },
    }]);
    const matches = confirmedFixtures(page, new Date(`2026-12-${day}T14:00:00Z`));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].competition, name);
  }
});

test("fails visibly when the upstream fixture feed disappears", () => {
  const now = new Date("2026-12-13T14:00:00Z");
  assert.throws(() => confirmedFixtures("<html></html>", now), /fixture data is missing/);
  assert.throws(() => confirmedFixtures('<script id="ng-state">{}</script>', now), /format has changed/);
  assert.deepEqual(confirmedFixtures(officialPage([]), now), []);
});
