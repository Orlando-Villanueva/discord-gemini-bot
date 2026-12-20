import assert from "node:assert/strict";
import test from "node:test";
import { createInteractionServer } from "../src/server.js";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { nextSlot, claim, begin, fresh, admit, offsets } from "../matchday/plan.js";
import { run } from "../matchday/bridge.js";
import { evidence as parse, official, independent, corroborate as compareEvidence } from "../matchday/evidence.js";

import { fixture, day, minute } from "../matchday/fixture.js";
const kickoff = Date.parse("2026-12-17T20:00:00Z");
const xi = {
  team: "men-first", competition: "copa", leg: 0, outcome: "unknown",
  home: "Real Ávila", away: "Real Madrid", round: "R32", kickoffUTC: new Date(kickoff).toISOString().replace(".000", ""),
  status: "confirmed_xi", title: "Once inicial del Real Madrid ante Real Ávila",
  source: "https://www.realmadrid.com/es-ES/once-inicial-real-madrid-real-avila-17-12-2026",
  starters: Array.from("ABCDEFGHIJK", (s, i) => ({ name: "Test " + s, shirt: i + 1 })),
  goals: [], homeGoals: -1, awayGoals: -1, homePens: -1, awayPens: -1,
};
const ft = { ...xi, status: "pens", starters: [], homeGoals: 1, awayGoals: 1, homePens: 2, awayPens: 4,
  title: "Real Ávila Real Madrid crónica", source: "https://rfef.es/es/cronica-real-avila-real-madrid",
  goals: [{ team: xi.home, name: "Test A", minute: "50" }, { team: xi.away, name: "Test B", minute: "119" }] };
const other = (m) => ({ ...m, confirmation: "XI titular", source: m.source.replace(/^https:\/\/[^/]+/, "https://as.com") });
const raw = (m, url = m.source) => ({ status: "completed", output: [
  { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url }] } },
  { type: "message", status: "completed", content: [{ type: "output_text", text: JSON.stringify(m) }] },
] });
const f = fixture(xi);
const evidence = (r, phase, domains) => parse(r, phase, domains, f);
const corroborate = (phase, a, b) => compareEvidence(phase, a, b, f);
const start = kickoff - 85 * minute;
function newState() {
  const s = fresh(start - minute);
  s.discovery = kickoff + day;
  assert.ok(admit(s, xi, start - minute));
  return s;
}
test("32 + 12 durable limits, no idle calls, no catch-up", () => {
  const state = newState();
  assert.equal(nextSlot(state, start - minute).at, start);
  assert.equal(nextSlot(state, kickoff).at, kickoff + 105 * minute);
  assert.equal(nextSlot(state, kickoff + 200 * minute).phase, "discover");
  for (const t of [start - minute, kickoff, kickoff + 104 * minute, kickoff + 200 * minute])
    assert.equal(begin(state, t, "test"), null);
  for (const offset of offsets) {
    const time = kickoff + offset * minute;
    const job = begin(state, time, "x");
    if (!job) continue;
    for (const step of ["first", "second"]) {
      assert.ok(claim(state, "x", job.phase, step, time));
      assert.ok(!claim(state, "x", job.phase, step, time));
    }
  }
  assert.deepEqual(state.records[f.id].used, { xi: 32, ft: 12 });
});
test("no source, unsafe URLs, prediction, wrong match, abbreviated list and duplicate rejected", () => {
  const check = (m) => evidence(raw(m), "xi", official);
  assert.equal(evidence(raw(xi, "https://rfef.es/"), "xi", official), null);
  for (const patch of [{ source: xi.source.replace(".com", ".com.evil") }, { title: "Posible once" },
    { title: "Convocatoria" }, { source: xi.source.replace("avila", "osasuna") }, { home: "Osasuna" },
    { starters: xi.starters.slice(1) }, { starters: [...xi.starters.slice(1), xi.starters[2]] }])
    assert.equal(check({ ...xi, ...patch }), null);
  assert.ok(check({ ...xi, kickoffUTC: "2026-12-17T21:00:00Z" }).changed);
  assert.ok(check({ ...xi, status: "changed" }).changed);
  const bad = structuredClone(other(xi));
  bad.starters[3].name = "Mendy";
  assert.equal(corroborate("xi", check(xi), evidence(raw(bad), "xi", independent)), null);
});
test("shootouts, extra time, conflicting goals, no unsupported scorer or live recap", () => {
  const check = (m) => evidence(raw(m), "ft", official);
  for (const patch of [{ status: "live" }, { status: "unknown" }, { homePens: 4 }, { status: "ft" },
    { title: "En directo" }, { homeGoals: 2 }]) assert.equal(check({ ...ft, ...patch }), null);
  const aet = { ...ft, status: "aet", awayGoals: 2, homePens: -1, awayPens: -1 };
  assert.match(corroborate("ft", check(aet), other(aet)), /a.e.t./);
  assert.match(corroborate("ft", check(ft), other(ft)), /119′/);
  assert.doesNotMatch(corroborate("ft", check(ft), { ...other(ft), goals: [] }), /119′/);
  assert.equal(corroborate("ft", check(ft), { ...other(ft), awayPens: 5 }), null);
});
const config = { openai: { apiKey: "mock" }, discordToken: "mock", guildId: "1".repeat(18), channel: "2".repeat(18),
  applicationId: "3".repeat(18), secret: randomBytes(32).toString("hex"), clock: "https://radar-matchday-clock.example.workers.dev" };
test("HTTP bridge to mocked APIs, restart after lost Discord ACK, one post per phase", async (t) => {
  let state = newState();
  let now, input;
  const posts = [];
  let searches = 0;
  const job = "a".repeat(36);
  const fetcher = async (url, opts) => {
    if (url === config.clock + "/claim") return Response.json({ fixture: f }, { status: claim(state, job, opts.headers["X-Phase"], opts.headers["X-Step"], now) ? 200 : 409 });
    if (url === "https://api.openai.com/v1/responses") {
      searches++;
      const b = JSON.parse(opts.body);
      assert.equal(b.max_tool_calls, 1);
      assert.equal(b.model, "gpt-6-luna");
      assert.equal(opts.redirect, "error");
      assert.equal(opts.headers.Authorization, "Bearer mock");
      const primary = b.tools[0].filters.allowed_domains.includes("rfef.es");
      if (primary || input.status !== "confirmed_xi") return Response.json(raw(primary ? input : other(input)));
      assert.ok(b.text.format.schema.required.includes("confirmation"));
      assert.match(b.input, /-1, never infer/);
      return Response.json(raw({ ...other(input), starters: input.starters.map(({ name }) => ({ name, shirt: -1 })) }));
    }
    assert.ok(url.startsWith("https://discord.com/api/v10/"));
    if (url.endsWith("@me")) return Response.json({ id: config.applicationId, bot: true });
    if (url.endsWith(config.channel)) return Response.json({ id: config.channel, type: 0, name: "real-madrid👑", guild_id: config.guildId });
    if (url.includes("limit=")) return Response.json(["🟡 **Al Nassr Starting XI vs Al Wasl**",
      "🟡 **Full Time | Al Nassr 1–1 Al Wasl**"].map(content => ({
      author: { id: config.applicationId }, timestamp: new Date(now).toISOString(), content,
    })));
    posts.push(JSON.parse(opts.body));
    throw Error("Lost ACK");
  };
  process.env.MATCHDAY_CLOCK = config.clock;
  process.env.MATCHDAY_SECRET = config.secret;
  process.env.DISCORD_MATCHDAY_CHANNEL_ID = config.channel;
  const server = createInteractionServer({ ...config, publicKey: "ab".repeat(32) }, { matchdayClock: () => now, fetcher });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  for (const phase of ["xi", "ft"]) {
    now = phase === "xi" ? start : kickoff + 160 * minute;
    input = phase === "xi" ? xi : ft;
    assert.equal(begin(state, now, job).phase, phase);
    const call = (key = config.secret) => fetch("http://127.0.0.1:" + server.address().port + "/internal/matchday", {
      method: "POST", headers: { authorization: "Bearer " + key, "x-job": job, "x-phase": phase },
    });
    assert.equal((await call("wrong")).status, 403);
    await Promise.all([call(), call()]);
    state = structuredClone(state);
    await call();
    assert.ok(state.records[f.id].sent[phase]);
    assert.notEqual(nextSlot(state, now)?.phase, phase);
  }
  assert.equal(searches, 4);
  assert.equal(posts.length, 2);
  for (const p of posts) {
    assert.match(p.content.split("\n")[0], /^⚪ .*Real Madrid/);
    assert.equal(p.flags, 4);
    assert.deepEqual(p.allowed_mentions.parse, []);
    assert.equal(p.enforce_nonce, true);
    assert.equal(p.content.match(/https:/g).length, 2);
  }
});
test("changed kickoff permanently stops the job and missing corroboration cannot publish", async () => {
  for (const changed of [false, true]) {
    const state = newState();
    begin(state, start, "mock");
    const permit = async (step) => claim(state, "mock", "xi", step, start) && { fixture: f };
    const response = await run("xi", config, permit, async (url) => {
      assert.equal(url, "https://api.openai.com/v1/responses");
      if (changed) return Response.json(raw({ ...xi, status: "changed" }));
      return Response.json(raw(state.records[f.id].used.xi === 1 ? xi : { ...other(xi), status: "unknown" }));
    }, () => start);
    assert.equal(response, changed ? "halt" : "unverified");
    assert.equal(state.records[f.id].cancelled, changed);
    assert.equal(state.records[f.id].sent.xi, undefined);
  }
});

// Synthetic Ávila fixture in the format of AS's Osasuna liveblog. Player names
// exercise matching only and are not a prediction for this fixture.
const sample = {
  ...xi,
  starters: ["Courtois", "Valverde", "Rüdiger", "Huijsen", "Carreras", "Bernardo",
    "Camavinga", "Güler", "Bellingham", "Vinicius", "Mbappé"]
    .map((name, i) => ({ name, shirt: [1, 8, 22, 4, 18, 20, 6, 15, 5, 7, 10][i] })),
};
const blog = {
  ...other(sample), title: "Polémica, análisis y reacciones del Real Ávila - Real Madrid",
  source: "https://as.com/futbol/copa_del_rey/real-avila-real-madrid-en-directo-f202612-d/",
  confirmation: "XI titular:", starters: sample.starters.map(({ name }) => ({ name, shirt: -1 })).reverse(),
};
function compare(entry, primary = sample) {
  return corroborate("xi", evidence(raw(primary), "xi", official), evidence(raw(entry), "xi", independent));
}

test("generic matchblog with confirmed XI works without numbers and retains official order", () => {
  const text = compare(blog);
  assert.match(text, /\nCourtois · Valverde · Rüdiger/);
  assert.equal(text.split("\n").length, 2);
  assert.equal(text.match(/https:/g).length, 2);
  assert.ok(text.includes(blog.source) && text.includes(sample.source));
  assert.ok(compare({ ...blog, starters: [{ name: "Mbappe", shirt: 10 }, ...blog.starters.slice(1)] }));
  assert.equal(compare(blog, { ...sample, starters: blog.starters }), null);
});

test("missing or speculative blog label, incorrect name and contradictory numbers fail closed", () => {
  for (const confirmation of [undefined, "", "En directo", "Posible XI titular", "Convocatoria", "XI titular probable", "XI titular de Osasuna"])
    assert.equal(compare({ ...blog, confirmation }), null);
  for (const replacement of [{ name: "Mendy", shirt: -1 }, { name: "Mbappé", shirt: 7 },
    { name: "Mbappé", shirt: 0 }, { name: "Mbappé", shirt: -2 }, { name: "Valverde", shirt: -1 }])
    assert.equal(compare({ ...blog, starters: [replacement, ...blog.starters.slice(1)] }), null);
  assert.equal(compare({ ...blog, starters: blog.starters.slice(1) }), null);
  assert.equal(compare({ ...blog, source: sample.source }), null);
});

test("daily independent discovery accepts matching timed schedule rows without a supplied opponent", async () => {
  const now = kickoff - 5 * 3600000;
  const listing = { ...xi, status: "scheduled", title: "Horarios de Copa", listing: "21:00 Real Ávila CF - Real Madrid CF",
    source: "https://rfef.es/es/noticias/fechas-horarios-y-televisiones-de-los-dieciseisavos-de-copa" };
  const press = { ...listing, title: "Resultados de Copa", listing: "Avila 21:00 Real Madrid",
    source: "https://as.com/resultados/futbol/copa_del_rey/2026_2027/jornada/dieciseisavos_a_1/" };
  for (const invalid of [null, { status: "unknown" }, { kickoffUTC: "2026-12-17T19:00:00Z" },
    { kickoffUTC: "2026-12-17T19:00:00Z", listing: "Real Ávila 20:00 Real Madrid" },
    { source: "https://www.realmadrid.com/football/fixtures/real-avila-real-madrid" },
    { home: "Other" }, { team: "women" }, { listing: "Avila TBD Real Madrid" }]) {
    const state = fresh(now - 2000);
    begin(state, now, "d");
    let calls = 0;
    const permit = async (step, value) => step === "admit" ? admit(state, value, now) : claim(state, "d", "discover", step, now);
    const result = await run("discover", config, permit, async (url, options) => {
      if (url === "https://cal.fixcals.com/esp-real-madrid.ics") return new Response(null, { status: 503 });
      assert.equal(url, "https://api.openai.com/v1/responses");
      const body = JSON.parse(options.body);
      assert.equal(body.max_tool_calls, 1);
      if (calls === 0) {
        assert.doesNotMatch(body.input, /vila|2702180/);
        assert.deepEqual(body.tools[0].filters.allowed_domains, independent);
      } else {
        assert.deepEqual(body.tools[0].filters.allowed_domains, ["rfef.es"]);
        assert.match(body.input, /dieciseisavos Real Ávila Real Madrid/);
        assert.doesNotMatch(body.input, /20:00:00Z|21:00|2702180/);
      }
      return Response.json(raw(calls++ ? { ...listing, ...invalid } : press));
    }, () => now);
    assert.equal(calls, 2);
    assert.equal(result, invalid ? "unverified" : "scheduled");
    assert.equal(nextSlot(state, now).at, invalid ? state.discovery : start);
    assert.equal(begin(state, now + 60000, "replay"), null);
  }
});

test("rescheduling preserves permits, prevents duplicate posts and respects expiry", () => {
  const s = newState();
  assert.ok(admit(s, xi, start - minute));
  begin(s, start, "a");
  for (const step of ["first", "second", "send"]) assert.ok(claim(s, "a", "xi", step, start));
  const later = { ...xi, kickoffUTC: "2026-12-18T19:00:00Z" };
  assert.ok(admit(s, later, start + minute));
  assert.equal(nextSlot(s, start + minute).phase, "ft");
  assert.equal(s.records[f.id].used.xi, 2);
  assert.equal(admit(s, { ...later, home: "Other" }, start + minute), false);
  assert.equal(admit(s, xi, kickoff), false);
  assert.equal(admit(s, { ...later, home: "Real Madrid Castilla" }, start), false);
  assert.equal(admit(s, { ...later, away: "Other" }, start), false);
  assert.equal(admit(s, { ...later, competition: "friendly" }, start), false);
});

test("different competitions roll independently and respect draws and two-leg outcomes", () => {
  const state = fresh(start);
  for (const [i, [competition, round, leg, opponent]] of [
    ["copa","R32",0,"Real Ávila"], ["liga","league",0,"Valencia"], ["ucl","SF",2,"Arsenal"], ["super","final",0,"Barcelona"],
  ].entries()) {
    const date = kickoff + i * 4 * day;
    const m = { ...ft, competition, round, leg, home: opponent, kickoffUTC: new Date(date).toISOString().replace(".000",""),
      source: "https://www.realmadrid.com/news/report-" + opponent.toLowerCase().replace("á","a").replace(" ","-") + "-real-madrid",
      status: "ft", homeGoals: 1, awayGoals: competition === "liga" ? 1 : 2, homePens: -1, awayPens: -1,
      outcome: competition === "super" ? "champions" : competition === "ucl" ? "eliminated" : "unknown", goals: [] };
    const game = fixture(m);
    assert.ok(admit(state, m, date - day));
    state.discovery = date + day;
    assert.equal(nextSlot(state, date - day).at, date - 85 * minute);
    const a = parse(raw(m), "ft", official, game);
    const b = parse(raw(other(m)), "ft", independent, game);
    const text = compareEvidence("ft", a, b, game);
    assert.match(text, [/Copa del Rey/, /One point/, /eliminated/, /trophy/][i]);
    assert.doesNotMatch(compareEvidence("ft", a, { ...b, outcome: "unknown" }, game), /trophy|eliminated/);
    for (const [phase, offset] of [["xi",-85],["ft",105]]) {
      const time = date + offset * minute;
      begin(state, time, phase);
      for (const step of ["first","second","send"]) assert.ok(claim(state, phase, phase, step, time));
      assert.equal(claim(state, phase, phase, "send", time), false);
    }
  }
  assert.equal(Object.keys(state.records).length, 4);
});

test("idle day discovers at most twice, then no match checks until the next UTC day", () => {
  const s = fresh(start);
  const now = start + 2000;
  assert.equal(begin(s, now, "day").phase, "discover");
  for (const step of ["first", "second"]) {
    assert.equal(claim(s, "day", "discover", step, now), true);
    assert.equal(claim(s, "day", "discover", step, now), false);
  }
  const next = nextSlot(s, now);
  assert.equal(next.phase, "discover");
  assert.equal(new Date(next.at).toISOString(), "2026-12-18T08:00:00.000Z");
  for (let t = now; t < next.at; t += minute) assert.equal(begin(s, t, "idle"), null);
  assert.equal(begin(s, next.at, "new").phase, "discover");
  assert.equal(claim(s, "day", "discover", "second", next.at), false);
});

test("a later fixture cannot displace the verified pending match, but can follow it", () => {
  const now = kickoff - 12 * 60 * minute;
  const state = newState();
  const next = { ...xi, competition: "liga", round: "league", home: "Valencia",
    kickoffUTC: "2026-12-19T20:00:00Z" };
  assert.equal(admit(state, next, now), false);
  assert.equal(state.active, f.id);
  state.discovery = kickoff + 200 * minute;
  assert.equal(begin(state, state.discovery, "after-match").phase, "discover");
  assert.equal(state.active, null);
  assert.equal(admit(state, next, kickoff + 200 * minute), true);
});

test("a cancellation survives replay but a new time needs fresh admission", () => {
  const s = newState();
  begin(s, start, "old");
  assert.ok(claim(s, "old", "xi", "first", start));
  assert.ok(claim(s, "old", "xi", "cancel", start));
  assert.equal(nextSlot(s, start).phase, "discover");
  assert.equal(admit(s, xi, start - minute), false);
  const later = { ...xi, kickoffUTC: "2026-12-18T19:00:00Z" };
  assert.ok(admit(s, later, start));
  assert.equal(claim(s, "old", "xi", "second", start), false);
  assert.equal(s.records[f.id].used.xi, 1);
});

const shifted = (minutes) => ({ ...xi, kickoffUTC: new Date(kickoff + minutes * minute).toISOString().replace(".000", "") });
async function moveCheck(state, at, shift, { calendar = shift, organizer = shift, patch = {}, phase = "xi" } = {}) {
  const id = String(at);
  assert.equal(begin(state, at, id).phase, phase);
  const rec = state.records[f.id];
  const permit = async (step, input) => claim(state, id, phase, step, at, input) && { fixture: rec.f };
  let calls = 0;
  const result = await run(phase, config, permit, async (url, options) => {
    if (url === "https://cal.fixcals.com/esp-real-madrid.ics") {
      assert.equal(rec.cancelled, true);
      assert.equal(nextSlot(state, at).phase, "discover");
      return new Response(["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FixCals//esp-real-madrid//ES",
        "BEGIN:VEVENT", "UID:game", "STATUS:CONFIRMED", "SUMMARY:Real Ávila - Real Madrid",
        "DTSTART:" + shifted(calendar).kickoffUTC.replace(/[-:]/g, ""), "DESCRIPTION:Copa del Rey - Dieciseisavos",
        "END:VEVENT", "END:VCALENDAR"].join("\r\n"));
    }
    assert.equal(url, "https://api.openai.com/v1/responses");
    const body = JSON.parse(options.body);
    assert.equal(body.max_tool_calls, 1);
    if (++calls === 1) return Response.json(raw({ ...shifted(shift), title: "New match time", status: "changed", ...patch }));
    assert.equal(calls, 2);
    assert.deepEqual(body.tools[0].filters.allowed_domains, ["rfef.es"]);
    const local = new Date(kickoff + (organizer + 60) * minute).toISOString().slice(11, 16);
    return Response.json(raw({ ...shifted(organizer), source: "https://rfef.es/es/noticias/horarios-de-copa",
      title: "Horarios Copa", status: "scheduled", listing: "Real Ávila " + local + " Real Madrid" }));
  }, () => at);
  return { result, calls };
}

test("earlier and later kickoffs use remaining slots and reject stale jobs after restart", async () => {
  for (const shift of [-42, 20, -82]) {
    const s = newState();
    assert.deepEqual(await moveCheck(s, start, shift), { result: "rescheduled", calls: 2 });
    const restored = structuredClone(s);
    const r = restored.records[f.id];
    assert.equal(r.f.at, kickoff + shift * minute);
    assert.equal(r.used.xi, 2);
    assert.equal(claim(restored, String(start), "xi", "move", start, shifted(shift)), false);
    assert.equal(claim(restored, String(start), "xi", "send", start), false);
    assert.equal(admit(restored, xi, start - minute), false);
    const slot = nextSlot(restored, start);
    assert.equal(slot.phase, shift === -82 ? "ft" : "xi");
    assert.ok(slot.at >= start);
    assert.equal(nextSlot(restored, r.f.at).phase, "ft");
  }
});

test("no replacement on disagreement, cancellation, missing date or expired kickoff", async () => {
  for (const [options, count] of [[{ calendar: 10 }, 1], [{ organizer: 10 }, 2],
    [{ patch: { kickoffUTC: "", title: "Postponed" } }, 1], [{ patch: { title: "Cancelled" } }, 1],
    [{ patch: { kickoffUTC: shifted(-90).kickoffUTC } }, 1]]) {
    const s = newState();
    assert.deepEqual(await moveCheck(s, start, 15, options), { result: "halt", calls: count });
    assert.equal(nextSlot(structuredClone(s), start).phase, "discover");
    assert.equal(claim(s, String(start), "xi", "send", start), false);
  }
});

test("unconfirmed interruption waits for a final, verified future move retains the XI reservation", async () => {
  const s = newState();
  begin(s, start, "first");
  for (const step of ["first", "second", "send"]) assert.ok(claim(s, "first", "xi", step, start));
  const time = kickoff + 105 * minute;
  assert.deepEqual(await moveCheck(s, time, 0, { phase: "ft", patch: { status: "unknown", title: "Temporary delay" } }),
    { result: "waiting", calls: 1 });
  assert.equal(nextSlot(s, time).at, time + 5 * minute);
  assert.equal(s.records[f.id].sent.ft, undefined);
  assert.equal((await moveCheck(s, time + 5 * minute, 150, { phase: "ft" })).result, "rescheduled");
  const restored = structuredClone(s);
  assert.deepEqual(restored.records[f.id].used, { xi: 2, ft: 3 });
  assert.deepEqual(restored.records[f.id].sent, { xi: true });
  assert.equal(nextSlot(restored, time + 6 * minute).at, kickoff + 255 * minute);
});

test("two move checks maximum, no budget reset or oscillation", async () => {
  const s = newState();
  for (const shift of [10, 20, 30]) {
    const result = await moveCheck(s, start + (shift - 10) * minute, shift);
    assert.equal(result.result, shift === 30 ? "halt" : "rescheduled");
  }
  assert.equal(s.records[f.id].used.xi, 5);
  assert.equal(nextSlot(s, start + 20 * minute).phase, "discover");
  const limited = newState();
  limited.records[f.id].used.xi = 30;
  await moveCheck(limited, start, 10);
  assert.equal(limited.records[f.id].used.xi, 32);
  assert.equal(nextSlot(limited, start).phase, "ft");
  const stale = newState();
  await moveCheck(stale, start, 15);
  assert.equal((await moveCheck(stale, start + 15 * minute, 0)).result, "halt");
});

test("late result waits for two reports and an expired replacement permit cannot revive a match", async () => {
  const s = newState();
  const at = kickoff + 150 * minute;
  const final = { ...ft, status: "aet", awayGoals: 2, homePens: -1, awayPens: -1 };
  s.records[f.id].used.ft = 10;
  begin(s, at, "late");
  let searches = 0;
  let deliveries = 0;
  const response = await run("ft", config, async (step) =>
    claim(s, "late", "ft", step, at) && { fixture: f }, async (url, opts) => {
    if (url === "https://api.openai.com/v1/responses") return Response.json(raw(searches++ ? other(final) : final));
    if (opts.method === "POST") {
      assert.equal(searches, 2);
      assert.match(JSON.parse(opts.body).content, /a\.e\.t\./);
      deliveries++;
      return Response.json({});
    }
    if (url.endsWith("@me")) return Response.json({ id: config.applicationId, bot: true });
    if (url.includes("limit=")) return Response.json([{ author: { id: "other" }, timestamp: new Date(at).toISOString() }]);
    return Response.json({ name: "real-madrid", id: config.channel, guild_id: config.guildId, type: 0 });
  }, () => at);
  assert.equal(searches, 2);
  assert.equal(response, "sent");
  assert.equal(deliveries, 1);
  assert.equal(s.records[f.id].used.ft, 12);
  const stopped = newState();
  begin(stopped, start, "expired");
  for (const step of ["first", "cancel", "verify"]) assert.ok(claim(stopped, "expired", "xi", step, start, shifted(10)));
  assert.equal(claim(stopped, "expired", "xi", "move", start + 110000, shifted(10)), false);
  assert.equal(nextSlot(stopped, start).phase, "discover");
});
