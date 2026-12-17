import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { readCalendar } from "../matchday/calendar.js";
import { run } from "../matchday/bridge.js";
import { fresh, begin, claim, admit, nextSlot } from "../matchday/plan.js";

const now = Date.parse("2026-12-14T08:00:00Z");
const organizer = JSON.parse(readFileSync(new URL("./fixtures/organizer.json", import.meta.url)));
const url = "https://cal.fixcals.com/esp-real-madrid.ics";
// The saved event's scheduling fields only. Discard the provider's HTML and links.
const row = [
  "BEGIN:VEVENT", "UID:f1654376t541d20261217@google.com", "DTSTAMP:20261206T044443Z",
  "DTSTART:20261217T200000Z", "DTEND:20261217T220000Z", "SUMMARY:Real Ávila - Real Madrid",
  "DESCRIPTION:Copa del Rey - Dieciseisavos\\n\\nENTRADAS: https://invalid.example/",
  "SEQUENCE:0", "STATUS:CONFIRMED", "LAST-MODIFIED:20261206T044443Z", "END:VEVENT",
].join("\r\n");
const wrap = (...rows) => ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FixCals//esp-real-madrid//ES",
  ...rows, "END:VCALENDAR", ""].join("\r\n");
const parse = (body, headers) => readCalendar(async () => new Response(body, { headers }), now);

async function discover(body, result = organizer, at = now, state = fresh(at - 2000)) {
  const id = String(at);
  assert.equal(begin(state, at, id).phase, "discover");
  let searches = 0;
  const status = await run("discover", { openai: {} }, async (step, value) =>
    step === "admit" ? admit(state, value, at) : claim(state, id, "discover", step, at),
  async (target, opts) => {
    if (target === url) {
      assert.equal(opts.redirect, "error");
      assert.equal(opts.credentials, "omit");
      assert.deepEqual(opts.headers, { Accept: "text/calendar" });
      assert.ok(opts.signal instanceof AbortSignal);
      return new Response(body);
    }
    searches++;
    assert.equal(target, "https://api.openai.com/v1/responses");
    const request = JSON.parse(opts.body);
    assert.equal(request.max_tool_calls, 1);
    assert.deepEqual(request.tools[0].filters.allowed_domains, ["rfef.es"]);
    assert.match(request.input, /Real Ávila Real Madrid/);
    assert.doesNotMatch(request.input.slice(("As of " + new Date(at).toISOString()).length), /20:00:00Z|21:00|invalid\.example|2026-12-17/);
    return Response.json(result);
  }, () => at);
  return { status, searches, slot: nextSlot(state, at) };
}

test("saved calendar and exact RFEF evidence admit once, independently timed", async () => {
  const state = fresh(now - 2000);
  for (let day = 0; day <= 3; day++) {
    const result = await discover(wrap(row, row), organizer, now + day * 86400000, state);
    assert.equal(result.searches, 1);
    assert.equal(result.status, "scheduled");
    assert.equal(Object.keys(state.records).length, 1);
    assert.equal(result.slot.phase, day < 3 ? "discover" : "xi");
    if (day === 3) assert.equal(result.slot.at, Date.parse("2026-12-17T18:35:00Z"));
  }
});

test("an inconclusive morning refresh preserves the verified fixture and both posting windows", async () => {
  const state = fresh(now - 2000);
  assert.equal((await discover(wrap(row), organizer, now, state)).status, "scheduled");
  const id = state.active;
  const unknown = structuredClone(organizer);
  unknown.output[1].content[0].text = '{"status":"unknown"}';
  const morning = now + 3 * 86400000;
  const refresh = await discover(wrap(row), unknown, morning, state);
  assert.equal(refresh.searches, 1);
  assert.equal(refresh.status, "unverified");
  const restored = structuredClone(state);
  assert.equal(restored.active, id);
  const start = Date.parse("2026-12-17T18:35:00Z");
  assert.deepEqual(refresh.slot, { phase: "xi", at: start, offset: -85 });
  assert.equal(begin(restored, start, "lineup").key, id);
  assert.equal(nextSlot(restored, Date.parse("2026-12-17T20:00:00Z")).at,
    Date.parse("2026-12-17T21:45:00Z"));
});

test("moved kickoff, unknown organizer or absent citation never schedule", async () => {
  const unknown = structuredClone(organizer);
  unknown.output[1].content[0].text = '{"status":"unknown"}';
  const uncited = structuredClone(organizer);
  uncited.output[0].action.sources = [];
  for (const result of [await discover(wrap(row.replace("T200000", "T190000"))),
    await discover(wrap(row), unknown), await discover(wrap(row), uncited)]) {
    assert.equal(result.searches, 1);
    assert.equal(result.slot.phase, "discover");
    assert.equal(result.status, "unverified");
  }
});

test("ambiguous and ineligible rows cannot trigger searches", async () => {
  for (const [from, to] of [["CONFIRMED", "CANCELLED"], ["CONFIRMED", "TENTATIVE"],
    ["CONFIRMED", "CONFIRMED\r\nSTATUS:CANCELLED"], ["Madrid", "Madrid (*)"],
    ["Real Madrid", "Real Madrid Castilla"], ["Real Madrid", "Atlético Madrid"],
    ["Real Ávila", "Madrid B"], ["Real Ávila", "TBD"], ["Real Madrid", "Real Madrid Femenino"],
    ["DTSTART:20261217T200000Z", "DTSTART;VALUE=DATE:20261217"], ["20261217T", "20261213T"],
    ["20261217T", "20261235T"], ["20261217T", "20261225T"], ["Dieciseisavos", "Semifinales"],
    ["Copa del Rey", "Friendly"], ["SEQUENCE:0", "RRULE:FREQ=DAILY"]]) {
    const result = await discover(wrap(row.replace(from, to)));
    assert.equal(result.searches, 0, to);
    assert.equal(result.slot.phase, "discover");
  }
  assert.equal(await parse(wrap(row, row.replace("CONFIRMED", "CANCELLED"))), null);
  assert.equal(await parse(wrap(row, row.replace("UID:", "UID:new").replace("T200000", "T190000"))), null);
  assert.equal(await parse(wrap(row).replace("END:VCALENDAR", "")), null);
  assert.equal(await parse(wrap(row), { age: "86401" }), null);
  assert.equal(await parse(wrap(row), { "content-length": "524289" }), null);
  assert.equal(await parse(wrap(row.replace("ENTRADAS", "X".repeat(524289)))), null);
});

test("UTF-8 folds, dates, nearest match and unambiguous competition stages", async () => {
  const bytes = Buffer.from(wrap(row.replace("Dieciseisavos", "Dieci\r\n\tseisavos")));
  const i = bytes.indexOf("Á") + 1;
  assert.equal((await parse(Buffer.concat([bytes.subarray(0, i), Buffer.from("\r\n "), bytes.subarray(i)]))).home, "Real Ávila");
  assert.equal(await parse(Buffer.concat([bytes.subarray(0, i), bytes.subarray(i + 1)])), null);
  const later = row.replace("UID:", "UID:two").replace("20261217T", "20261220T").replace("Real Ávila", "Getafe");
  assert.equal((await parse(wrap(later, row))).home, "Real Ávila");
  for (const [heading, competition, round, leg] of [
    ["LaLiga - Jornada 17", "liga", "league", 0], ["UEFA Champions League - Jornada 7", "ucl", "league", 0],
    ["UEFA Champions League - Octavos - Ida", "ucl", "R16", 1],
    ["Copa del Rey - Semifinales - Vuelta", "copa", "SF", 2],
    ["Supercopa de España - Semifinales", "super", "SF", 0],
  ]) {
    const f = await parse(wrap(row.replace("Copa del Rey - Dieciseisavos", heading)));
    assert.deepEqual([f.competition, f.round, f.leg], [competition, round, leg]);
  }
});
