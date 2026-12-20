import assert from "node:assert/strict";
import test from "node:test";
import { config, room, kickoff, samples, player } from "../scripts/nassr-data.mjs";
import { next, reconcile, tick } from "../matchday/nassr/pilot.js";
import { admit, fresh, nextSlot } from "../matchday/plan.js";
import { minute, day } from "../matchday/fixture.js";

const now = kickoff - 6 * 60 * minute;
const xi = kickoff - 85 * minute;
const ft = kickoff + 105 * minute;
const lead = () => samples("scheduled", now);
function schedule() {
  const s = { records: {} };
  assert.equal(reconcile(s, lead(), now), "accepted");
  return s;
}
function move(rows, at) {
  return rows.map(r => ({ ...r, utc: new Date(at).toISOString().replace(".000Z", "Z") }));
}

test("overlapping Madrid and Nassr clocks have independent slots and reservations", () => {
  const madrid = fresh(now);
  madrid.discovery = now + day;
  assert.ok(admit(madrid, { team: "men-first", competition: "liga", round: "league", leg: 0,
    home: "Real Madrid", away: "Example", kickoffUTC: lead()[0].utc }, now));
  const before = structuredClone(madrid);
  const s = schedule();
  assert.equal(nextSlot(madrid, now).at, xi);
  assert.equal(next(s, now).at, kickoff - 120 * minute);
  assert.ok(tick(s, config, room, kickoff - 120 * minute));
  assert.equal(next(s, now).at, xi);
  assert.deepEqual(madrid, before);
  const early = { records: {} };
  reconcile(early, move(lead(), kickoff - 180 * minute), now);
  assert.equal(next(early, now).at, kickoff - 300 * minute);
});

test("missing, wrong-team, unconfirmed, stale and conflicting leads fail closed", () => {
  for (const patch of [{ team: "men-first" }, { home: "Al Nassr Women" }, { home: "Real Madrid" },
    { utc: "2026-12-27T15:30:00Z" }, { utc: "2026-12-27T16:00:00" }, { checked: now - 11 * minute },
    { status: "tentative" }, { url: lead()[0].url }, { round: 4 }]) {
    const rows = lead();
    Object.assign(rows[1], patch);
    const s = { records: {} };
    assert.equal(reconcile(s, rows, now), "unverified");
    assert.equal(next(s, now), null);
  }
  assert.equal(reconcile({ records: {} }, lead().slice(0, 1), now), "unverified");
});

test("disabled and cross-channel configurations and mismatched rooms never deliver", () => {
  const s = schedule();
  const at = next(s, now).at;
  for (const patch of [{ enabled: false }, { channel: undefined }, { channel: "3".repeat(18) }])
    assert.equal(tick(s, { ...config, ...patch }, room, at), null);
  for (const patch of [{ id: "3".repeat(18) }, { name: "al-nassr" }, { guild_id: "wrong" }, { type: 1 }])
    assert.equal(tick(s, config, { ...room, ...patch }, at), null);
  assert.deepEqual(s.records[s.active].sent, {});
});

test("verified move preserves sent preview, spent slots, and rejects old times", () => {
  const s = schedule();
  const at = next(s, now).at;
  tick(s, config, room, at);
  const shifted = move(samples("scheduled", xi), kickoff + 20 * minute);
  tick(s, config, room, xi, shifted);
  const restored = structuredClone(s);
  assert.equal(next(restored, xi).at, xi + 20 * minute);
  assert.equal(restored.records[s.active].used.xi, 2);
  assert.equal(restored.records[s.active].sent.preview, true);
  const cancel = samples("cancelled", xi);
  cancel[0].utc = shifted[0].utc;
  reconcile(restored, cancel.slice(0, 1), xi);
  assert.equal(next(restored, xi), null);
  assert.equal(reconcile(restored, samples("scheduled", xi), xi), "conflict");
});

test("unverified XI, disputed final, and expired budget suppress posts", () => {
  const s = schedule();
  const rows = samples("confirmed_xi", xi);
  rows[1].starters[0] = "Wrong Name";
  assert.equal(tick(s, config, room, xi, rows), null);
  s.records[s.active].used.xi = 32;
  assert.equal(next(s, xi).at, ft);
  const finals = samples("ft", ft);
  finals[1].awayGoals = 3;
  assert.equal(tick(s, config, room, ft, finals), null);
  assert.equal(tick(s, config, room, ft + 5 * minute, []), null);
  const valid = samples("ft", ft + 10 * minute);
  for (const row of valid) row.goals = [{ kind: "goal", team: row.home, name: "Test One", minute: "21" },
    { kind: "goal", team: row.away, name: "Test Two", minute: "45+2" }];
  assert.match(tick(s, config, room, ft + 10 * minute, valid).content, /Test Two 45\+2′/);
  assert.equal(next(s, ft + 15 * minute), null);
});

test("an unconfirmed finalist cannot advance and penalties need matching totals", () => {
  const rows = lead().map((r, i) => ({ ...r, stage: "final", round: null, competition: "Saudi Super Cup",
    url: i ? r.url : "https://www.saff.com.sa/Championships/live-372" }));
  const state = { records: {} };
  assert.equal(reconcile(state, rows.map(r => ({ ...r, away: "Winner" })), now), "unverified");
  // Synthetic pairing for exercising knockout rules only.
  assert.equal(reconcile(state, rows.map(r => ({ ...r, away: "Sample FC" })), now), "accepted");
  const final = samples("pens", ft).map((r, i) => ({ ...r, away: "Sample FC", stage: "final", round: null,
    competition: "Saudi Super Cup", homePens: 4, awayPens: 3,
    url: i ? r.url : "https://www.saff.com.sa/simulated/final" }));
  assert.equal(tick(state, config, room, ft, [final[0], { ...final[1], homePens: 5 }]), null);
  assert.match(tick(state, config, room, ft + 5 * minute, final).content, /Champions/);
});

test("preview availability requires fresh agreement and never predicts a start", () => {
  const at = kickoff - 120 * minute;
  for (const [status, expected] of [["available", "Confirmed available"], ["squad", "In the squad"],
    ["out", "Ruled out"], ["unknown", "Status not confirmed"]]) {
    const state = { records: {} };
    const rows = samples("scheduled", at).map(r => ({ ...r, ronaldo: { ...player, status } }));
    reconcile(state, rows, at);
    const post = tick(state, config, room, at);
    assert.ok(post.content.includes(expected));
    assert.doesNotMatch(post.content, /Ronaldo starts/);
  }
  assert.match(tick(schedule(), config, room, at).content, /Status not confirmed/);
});

test("XI distinguishes starter, confirmed bench, complete squad and unknown bench with all eleven names", () => {
  for (const [status, expected] of [["starter", "Ronaldo starts"], ["bench", "Ronaldo on the bench"],
    ["absent", "Ronaldo not in the squad"], ["unknown", "Ronaldo not in the starting XI"]]) {
    const rows = samples("confirmed_xi", xi);
    for (const row of rows) {
      row.ronaldo.status = status;
      if (status === "starter") row.starters[0] = player.display;
      if (status === "bench" || status === "absent") {
        row.benchConfirmed = true;
        row.bench = [status === "bench" ? player.display : "Sample Sub"];
        row.completeSquad = status === "absent";
      }
    }
    const text = tick(schedule(), config, room, xi, rows).content;
    assert.equal(text.split("\n")[1], "**" + expected + "**");
    assert.equal(text.split("\n")[2].split(" · ").length, 11);
    if (status === "absent" || status === "bench") {
      rows[1].benchConfirmed = false;
      assert.match(tick(schedule(), config, room, xi, rows).content, /not in the starting XI/);
    }
  }
});

test("verified goal count ignores shootouts and namesakes and retains both teams' scorers", () => {
  const rows = samples("ft", ft);
  for (const r of rows) {
    r.homeGoals = 3;
    r.goals = [
      { team: r.home, name: "Cristiano Ronaldo", player, kind: "goal", minute: "13" },
      { team: r.home, name: "Cristiano Ronaldo", player, kind: "goal", minute: "52" },
      { team: r.home, name: "Other Scorer", kind: "goal", minute: "75" },
      { team: r.away, name: "Ronaldo", player: { ...player, club: r.away }, kind: "goal", minute: "88" },
      { team: r.home, name: "Cristiano Ronaldo", player, kind: "shootout" },
    ];
  }
  rows[1].goals[2].minute = "76";
  const text = tick(schedule(), config, room, ft, rows).content;
  assert.match(text, /^🟡 .*Al Nassr 3–1 Al Wasl.*\n\*\*Cristiano Ronaldo · 2 goals\*\*/);
  assert.match(text, /Other Scorer/);
  assert.doesNotMatch(text, /75′|76′/);
  assert.match(text, /Al Wasl\*\* · Ronaldo 88′/);
  assert.match(text, /Three points/);
  for (const r of rows) for (const goal of r.goals) goal.player = { ...player, fullName: "Another Ronaldo" };
  assert.doesNotMatch(tick(schedule(), config, room, ft, rows).content, /Cristiano Ronaldo ·/);
});

test("mismatched complete benches cannot establish absence", () => {
  const rows = samples("confirmed_xi", xi).map((r, i) => ({
    ...r, bench: [i ? "Sample First" : "Sample Second"], benchConfirmed: true, completeSquad: true,
    ronaldo: { ...player, status: "absent" },
  }));
  assert.match(tick(schedule(), config, room, xi, rows).content, /not in the starting XI/);
});
