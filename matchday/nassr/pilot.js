import { availability, statusLine, spotlight } from "./ronaldo.js";
import { minute, day, fold } from "../fixture.js";
import { offsets, caps, inWindow } from "../plan.js";

export const namespace = "al-nassr-ksa-men";
const club = "Al Nassr";
const tournaments = new Map([
  ["AFC Champions League Elite", { host: "the-afc.com", stages: ["league"] }],
  ["Saudi Super Cup", { host: "saff.com.sa", stages: ["SF", "final"] }],
  ["Saudi Pro League", { host: "spl.com.sa", stages: ["league"] }],
]);
const clock = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
  hourCycle: "h23", hour: "2-digit", minute: "2-digit",
});
const nameOK = name => typeof name === "string" && /^[\p{L}][\p{L} .’'-]{1,45}$/u.test(name) &&
  fold(name).length > 1 && !/unknown|tbd|women|youth|academy|reserves|winner|loser|placeholder/i.test(name);

function previewTime(at) {
  // Toronto is UTC-4 or UTC-5 on these dates. Resolve 09:00 on the actual match day.
  const parts = time => Object.fromEntries(clock.formatToParts(time).map(p => [p.type, p.value]));
  const { year, month, day } = parts(at);
  const morning = [13, 14].map(hour => Date.UTC(+year, +month - 1, +day, hour)).find(t => parts(t).hour === "09");
  return Math.min(morning, at - 120 * minute);
}

function parse(row, now, primary) {
  const competition = tournaments.get(row?.competition);
  if (!competition?.stages.includes(row.stage) || row.team !== namespace ||
      !Number.isSafeInteger(row.checked) || row.checked > now || now - row.checked > 10 * minute ||
      !/^20\d\d-\d\d-\d\dT\d\d:\d\d:00Z$/.test(row.utc)) return null;
  const at = Date.parse(row.utc);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== row.utc.replace("Z", ".000Z")) return null;
  const { home, away, stage, round } = row;
  if ((home === club) === (away === club) || ![home, away].every(nameOK) ||
      /alnass?r|realmadrid/.test(fold(home === club ? away : home))) return null;
  if (stage === "league" ? !Number.isInteger(round) || round < 1 ||
      round > (row.competition === "Saudi Pro League" ? 34 : 8) : round !== null) return null;
  if (typeof row.url !== "string" || !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9%_.~/-]{8,350}$/.test(row.url)) return null;
  if (!URL.canParse(row.url)) return null;
  const host = new URL(row.url).hostname.replace(/^www\./, "");
  if (primary ? host !== competition.host && !(competition.host === "the-afc.com" && host === "assets.the-afc.com" && row.status === "scheduled") :
    !(row.status === "scheduled" ? ["webook.com","espn.com","sofascore.com","sportsmole.co.uk"] : ["espn.com","arriyadiyah.com","goal.com","sportsmole.co.uk","m.dongqiudi.com"]).includes(host)) return null;
  const date = new Date(at + 180 * minute);
  const season = date.getUTCFullYear() - Number(date.getUTCMonth() < 6);
  const id = [namespace, season, fold(row.competition), stage, round, fold(home), fold(away)].join(":");
  return { id, at, home, away, competition: row.competition, stage, round };
}

export function agree(rows, now) {
  if (rows?.length !== 2) return null;
  const a = parse(rows[0], now, true);
  const b = parse(rows[1], now, false);
  return a && b && JSON.stringify(a) === JSON.stringify(b) && rows[0].status === rows[1].status ? a : null;
}

export function destination(env) {
  return { enabled: env.AL_NASSR_ENABLED === "true", channel: env.DISCORD_MATCHDAY_CHANNEL_ID,
    guild: env.DISCORD_GUILD_ID };
}

export function enabled(config) {
  return config?.enabled === true && /^\d{17,20}$/.test(config.guild) &&
    /^\d{17,20}$/.test(config.channel);
}

export function reconcile(state, rows, now) {
  const old = state.records[state.active];
  const signal = parse(rows?.[0], now, true);
  if (old && signal?.id === old.f.id && (signal.at !== old.f.at ||
      ["cancelled", "postponed", "abandoned"].includes(rows[0].status))) {
    old.stopped = true;
    if (!old.retired.includes(old.f.at)) old.retired.push(old.f.at);
  }
  const f = agree(rows, now);
  if (!f || rows[0].status !== "scheduled" || f.at <= now || f.at > now + 7 * day) return "unverified";
  if (old && !old.stopped && old.f.id !== f.id && old.f.at + 200 * minute > now) return "occupied";
  const r = state.records[f.id] ?? { sent: {}, used: { xi: 0, ft: 0 }, retired: [] };
  if (r.sent.ft || r.retired.includes(f.at) || Object.values(state.records).some(other =>
    other.f.id !== f.id && Math.abs(other.f.at - f.at) < 12 * 60 * minute)) return "conflict";
  if (r.f?.at !== f.at) r.last = -Infinity;
  Object.assign(r, { f, availability: availability(rows), checked: now, stopped: false, sources: rows.map(row => row.url) });
  state.records[f.id] = r;
  state.active = f.id;
  return "accepted";
}

export function next(state, now) {
  const r = state.records[state.active];
  if (!r || r.stopped) return null;
  const preview = previewTime(r.f.at);
  if (!r.sent.preview && now < preview + 5 * minute) return { phase: "preview", at: preview };
  for (const offset of offsets) {
    const phase = offset < 0 ? "xi" : "ft";
    const at = r.f.at + offset * minute;
    if (!r.sent[phase] && r.used[phase] + 2 <= caps[phase] && offset > r.last && at + minute > now)
      return { phase, at, offset };
  }
  return null;
}

export function verifiedText(f, phase, rows, now) {
  const match = agree(rows, now);
  if (!match || match.id !== f.id || match.at !== f.at) return null;
  const [a, b] = rows;
  if (phase === "xi") {
    if (a.status !== "confirmed_xi" || !rows.every(row => row.confirmed === true &&
      Array.isArray(row.starters) && row.starters.length === 11 && row.starters.every(nameOK) &&
      new Set(row.starters.map(fold)).size === 11)) return null;
    if (a.starters.map(fold).sort().join("|") !== b.starters.map(fold).sort().join("|")) return null;
    if (a.shirts || b.shirts) {
      if (!rows.every(row => Array.isArray(row.shirts) && row.shirts.length === 11 && new Set(row.shirts).size === 11 &&
          row.shirts.every(n => /^[1-9]\d?$/.test(n)))) return null;
      if (a.starters.some((name, i) => b.starters[b.shirts.indexOf(a.shirts[i])] !== name)) return null;
    }
    const status = statusLine(rows);
    if (!status) return null;
    return "🟡 **Al Nassr Starting XI vs " + (f.home === club ? f.away : f.home) + "**\n" + status + "\n" + a.starters.join(" · ");
  }
  if (!["ft","aet","pens"].includes(a.status) || !rows.every(row => row.finalWhistle === true) ||
      (f.stage === "league" && a.status !== "ft")) return null;
  const score = key => Number.isInteger(a[key]) && a[key] >= 0 && a[key] <= 30 && a[key] === b[key];
  if (!score("homeGoals") || !score("awayGoals")) return null;
  const pens = a.status === "pens";
  if (pens ? a.homeGoals !== a.awayGoals || !score("homePens") || !score("awayPens") || a.homePens === a.awayPens :
    rows.some(row => row.homePens != null || row.awayPens != null) || (f.stage !== "league" && a.homeGoals === a.awayGoals)) return null;
  const suffix = pens ? " (" + a.homePens + "–" + a.awayPens + " on penalties)" : a.status === "aet" ? " (a.e.t.)" : "";
  const delta = (f.home === club ? 1 : -1) * (pens ? a.homePens - a.awayPens : a.homeGoals - a.awayGoals);
  const impact = f.stage === "league" ? delta > 0 ? "Three points" : delta === 0 ? "One point" : "No points"
    : delta < 0 ? "Eliminated" : f.stage === "final" ? "Champions" : "Through to the final";
  const details = [];
  const regulation = row => Array.isArray(row.goals) ? row.goals.filter(g => g?.kind !== "shootout") : [];
  const other = regulation(b);
  const goals = regulation(a).map((g, i) => g?.minute === other[i]?.minute ? g : { ...g, minute: null });
  if (goals.length === a.homeGoals + a.awayGoals &&
      JSON.stringify(goals) === JSON.stringify(other.map((g, i) => goals[i]?.minute === null ? { ...g, minute: null } : g)) &&
      goals.every(g => ["goal", "own"].includes(g?.kind) && [f.home, f.away].includes(g?.team) && nameOK(g.name) &&
        (g.minute == null || (typeof g.minute === "string" && /^[1-9]\d{0,2}(?:\+[1-9]\d?)?$/.test(g.minute) && parseInt(g.minute, 10) <= (a.status === "ft" ? 90 : 120)))) &&
      goals.filter(g => g.team === f.home).length === a.homeGoals &&
      new Set(goals.map(g => [g.team, g.name, g.minute].join(":"))).size === goals.length) {
    const special = spotlight(goals);
    if (special) details.push(special);
    for (const team of [f.home, f.away]) {
      const scorers = goals.filter(g => g.team === team).map(g => g.name + (g.minute ? " " + g.minute + "′" : "") + (g.kind === "own" ? " (OG)" : ""));
      if (scorers.length) details.push("**" + team + "** · " + scorers.join(" · "));
    }
  }
  return "🟡 **Full Time | " + f.home + " " + a.homeGoals + "–" + a.awayGoals + " " + f.away + "**" +
    suffix + "\n" + [...details, f.competition].join("\n") + " · " + impact;
}

// The clock owner persists this transition before simulated delivery.
export function tick(state, config, room, now, rows = []) {
  if (!enabled(config) || room?.id !== config.channel || room.guild_id !== config.guild ||
      room.type !== 0 || !/^real-madrid(?:👑)?$/u.test(room.name)) return null;
  const slot = next(state, now);
  if (!slot || slot.at > now) return null;
  const { phase, offset } = slot;
  const r = state.records[state.active];
  const f = r.f;
  let content, urls;
  if (phase === "preview") {
    content = "🟡 **Matchday | " + f.home + " vs " + f.away + "**\n" + f.competition +
      (f.round ? " · Matchday " + f.round : "") + "\n**Kickoff** <t:" + f.at / 1000 + ":t> · <t:" + f.at / 1000 + ":R>";
    content += "\n" + (now - r.checked <= 10 * minute ? r.availability : "Cristiano Ronaldo · Status not confirmed");
    urls = r.sources;
  } else {
    if (!inWindow(phase, now, f)) return null;
    r.last = offset;
    r.used[phase] += 2;
    const signal = parse(rows[0], now, true);
    if (signal?.id === f.id && (signal.at !== f.at || ["cancelled","postponed","abandoned"].includes(rows[0].status))) {
      reconcile(state, rows, now);
      return null;
    }
    content = verifiedText(f, phase, rows, now);
    if (!content) return null;
    urls = rows.map(row => row.url);
  }
  content += "\n[Official](" + urls[0] + ") · [Report](" + urls[1] + ")";
  if (content.length > 1900) return null;
  r.sent[phase] = true;
  return { content,
    flags: 4, allowed_mentions: { parse: [] }, key: f.id + ":" + phase };
}
