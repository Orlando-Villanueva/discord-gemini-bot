import { admit } from "./plan.js";
import { competitions, fixture, minute, timedPair } from "./fixture.js";

const toronto = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function local(at) {
  const { year, month, day, hour, minute } = Object.fromEntries(toronto.formatToParts(at).map(p => [p.type, p.value]));
  return { date: year + month + day, hour, minute };
}

export function previewLead(match, observedAt) {
  const competition = Object.keys(competitions).find(k => competitions[k] === match.competition);
  const week = String(match.matchday);
  // League rounds are numeric on the club page. Never derive a knockout leg from a week number.
  const league = competition === "liga" || (competition === "ucl" && /^[1-8]$/.test(week));
  if (league && (!/^[1-9]\d?$/.test(week) || Number(week) > 38)) return null;
  if (!competition || !/^\d{1,16}$/.test(match.id) || !Number.isFinite(match.kickoff?.getTime())) return null;
  return { clubId: String(match.id), observedAt, competition, home: match.home, away: match.away,
    kickoffUTC: match.kickoff.toISOString().replace(".000Z", "Z"), round: league ? "league" : "" };
}

const clubName = (name) => ["Deportivo A Coruña", "Deportivo de A Coruña", "Deportivo de La Coruña", "RC Deportivo"].includes(name)
  ? "Deportivo" : name;

export function matchesLead(lead, f) {
  return f && f.team === "men-first" && lead.competition === f.competition &&
    clubName(lead.home) === clubName(f.home) && clubName(lead.away) === clubName(f.away) &&
    lead.kickoffUTC === f.kickoffUTC && (lead.round ? f.round === lead.round : f.round !== "league");
}

// Called inside the clock transaction. A lost response consumes the day's one verification.
export function reservePreview(s, lead, now) {
  if (!s.enabled) return "disabled";
  if (!lead || !Number.isSafeInteger(lead.observedAt) || lead.observedAt > now + 5000 ||
      now - lead.observedAt > 5 * minute) return "stale";
  const seen = local(lead.observedAt);
  const at = Date.parse(lead.kickoffUTC);
  if (!Number.isFinite(at) || seen.hour !== "09" || Number(seen.minute) >= 5 ||
      seen.date !== local(at).date || at <= now + 85 * minute) return "outside-window";
  if (!/^\d{1,16}$/.test(lead.clubId) || !Object.hasOwn(competitions, lead.competition) ||
      !["league", ""].includes(lead.round) ||
      !timedPair(lead)) return "invalid";
  const active = s.records[s.active];
  if (active && active.f.at + 200 * minute > now && !active.cancelled && !active.sent.ft) {
    if (matchesLead(lead, active.f)) return "already-scheduled";
    if (local(active.f.at).date === seen.date) return "active-conflict";
  }
  if (s.preview?.date === seen.date) return "already-checked";
  s.preview = { date: seen.date, lead, started: now };
  return "verify";
}

export function confirmPreview(s, input, now) {
  const p = s.preview;
  if (!s.enabled || !p || p.done || now < p.started || now - p.started > minute) return "expired";
  p.done = true;
  const f = fixture(input);
  if (!matchesLead(p.lead, f)) return "organizer-conflict";
  const active = s.records[s.active];
  if (active && !active.cancelled && !active.sent.ft && local(active.f.at).date === p.date) return "active-conflict";
  if (Object.values(s.records).some(r => r.f.id === f.id || local(r.f.at).date === p.date)) return "history-conflict";
  return admit(s, f, now) ? "scheduled" : "admission-rejected";
}
