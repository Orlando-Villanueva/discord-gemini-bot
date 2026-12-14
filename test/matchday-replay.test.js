import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { run } from "../matchday/bridge.js";
import { evidence, corroborate, official, independent } from "../matchday/evidence.js";
import { fixture } from "../matchday/fixture.js";

// Kept only the final structured text, action states and exact cited source entries.
const saved = JSON.parse(readFileSync(new URL("./fixtures/matchday-replay.json", import.meta.url)));
const game = fixture({ team: "men-first", home: "Real Madrid", away: "Osasuna", competition: "liga",
  round: "league", leg: 0, kickoffUTC: "2026-12-13T20:00:00Z" });
const report = (raw) => evidence(raw, "ft", independent, game);
const club = evidence(saved.ft_official, "ft", official, game);
const recap = (raw) => corroborate("ft", club, report(raw), game);
function edit(raw, changes) {
  const copy = structuredClone(raw);
  const part = copy.output.at(-1).content[0];
  part.text = JSON.stringify({ ...JSON.parse(part.text), ...changes });
  return copy;
}

test("saved broad result supplies a lead only, unknown organizer cannot admit it", async () => {
  const lead = evidence(saved.discover_independent, "discover", independent);
  assert.equal(lead.kickoffUTC, "2026-12-17T20:00:00Z");
  assert.equal(lead.team, "men-first");
  assert.equal(lead.competition, "copa");
  const steps = [];
  const bodies = [];
  const result = await run("discover", { openai: {} }, async (step) => {
    steps.push(step);
    return true;
  }, async (url, opts) => {
    if (url === "https://cal.fixcals.com/esp-real-madrid.ics") return new Response(null, { status: 503 });
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(opts.body);
    const fields = body.text.format.schema.properties;
    assert.deepEqual(fields.team.enum, ["men-first", ""]);
    assert.deepEqual(fields.competition.enum, ["liga", "ucl", "copa", "super", ""]);
    assert.equal(body.max_tool_calls, 1);
    bodies.push(body);
    return Response.json(bodies.length === 1 ? saved.discover_independent : saved.discover_official);
  }, () => Date.parse("2026-12-14T08:00:00Z"));
  assert.equal(result, "unverified");
  assert.deepEqual(steps, ["first", "second"]);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].tools[0].filters.allowed_domains, ["rfef.es"]);
  assert.doesNotMatch(bodies[1].input, /20:00:00Z|21:00|as\.com/);
});

test("saved final survives divergent names and minute conventions without invented details", () => {
  const text = recap(saved.ft_independent);
  assert.match(text, /Real Madrid 5–0 Osasuna/);
  assert.match(text, /en\.as\.com/);
  assert.match(text, /La Liga · Three points/);
  assert.doesNotMatch(text, /Mbappé|Güler|′/);
  for (const change of [{ homeGoals: 4 }, { status: "unknown" }, { team: "Real Madrid Castilla" },
    { competition: "Copa del Rey" }, { title: "Real Madrid vs Osasuna live" },
    { kickoffUTC: "2026-12-13T21:00:00Z" }]) {
    assert.equal(recap(edit(saved.ft_independent, change)), null);
  }
  assert.match(recap(edit(saved.ft_independent, { goals: club.goals })), /Mbappé 23′/);
  const goals = structuredClone(club.goals);
  goals[0].minute = "22";
  assert.doesNotMatch(recap(edit(saved.ft_independent, { goals })), /Mbappé/);
});

test("only a completed search may supply the citation, never a pending action", () => {
  for (const modify of [
    (r) => { r.output[1].action.sources = r.output[0].action.sources.splice(0); },
    (r) => { r.output[1] = r.output[0]; },
    (r) => { r.output[0].action.sources = []; },
    (r) => { r.output[1].status = "failed"; },
    (r) => { r.output[0].status = "searching"; },
    (r) => { r.max_tool_calls = 2; },
    (r) => { r.status = "incomplete"; },
    (r) => { r.output.push(r.output.at(-1)); },
  ]) {
    const copy = structuredClone(saved.ft_independent);
    modify(copy);
    assert.equal(report(copy), null);
  }
});

test("unknown, imminent or distant leads consume no organizer lookup", async () => {
  for (const now of ["2026-12-17T19:00:00Z", "2026-12-09T08:00:00Z", "2026-12-14T08:00:00Z"]) {
    let calls = 0;
    const result = await run("discover", { openai: {} }, async (step) => {
      assert.equal(step, "first");
      return true;
    }, async (url) => {
      if (url === "https://cal.fixcals.com/esp-real-madrid.ics") return new Response(null, { status: 503 });
      calls++;
      return Response.json(now.startsWith("2026-12-14") ? saved.discover_official : saved.discover_independent);
    }, () => Date.parse(now));
    assert.equal(calls, 1);
    assert.equal(result, "waiting");
  }
});
