import { day, fixture, legs, madrid, stages } from "./fixture.js";

const url = "https://cal.fixcals.com/esp-real-madrid.ics";
const limit = 512 * 1024;
const competitions = new Map([
  ["LaLiga", "liga"], ["UEFA Champions League", "ucl"],
  ["Copa del Rey", "copa"], ["Supercopa de España", "super"],
]);
const rounds = new Map([
  ["Treintaidosavos", "R64"], ["Dieciseisavos", "R32"], ["Octavos", "R16"],
  ["Cuartos", "QF"], ["Semifinales", "SF"], ["Final", "final"],
]);

function candidate(event) {
  if (event.STATUS !== "CONFIRMED" || !event.UID || event.invalid ||
      !/^20\d{6}T\d{4}00Z$/.test(event.DTSTART) || event.DESCRIPTION?.includes("(*)")) return null;
  const teams = event.SUMMARY?.split(" - ");
  if (teams?.length !== 2 || !teams.includes(madrid) ||
      teams.some((name) => name !== name.trim() || /[()*]|\b(?:B|C|II|TBC|TBA|U\d+|reserves|femenino|filial)\b/iu.test(name))) return null;
  const heading = event.DESCRIPTION?.split(/\\[nN]/, 1)[0];
  const [label, stage, side, ...extra] = heading?.split(" - ") ?? [];
  const competition = competitions.get(label);
  if (!competition || !stage || extra.length) return null;
  const matchday = /^Jornada ([1-9]\d?)$/.exec(stage);
  let round = rounds.get(stage);
  if (matchday && Number(matchday[1]) <= ({ liga: 38, ucl: 8 })[competition]) round = "league";
  if (competition === "ucl" && stage === "Dieciseisavos") round = "playoff";
  if (!stages[competition].includes(round)) return null;
  // Never infer a leg from home advantage or the order of entries.
  const leg = side === "Ida" ? 1 : side === "Vuelta" ? 2 : 0;
  if ((side !== undefined && !leg) || legs({ competition, round }) !== Boolean(leg)) return null;
  const kickoffUTC = event.DTSTART.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z");
  return fixture({ team: "men-first", competition, round, leg, home: teams[0], away: teams[1], kickoffUTC });
}

// Only the publisher's flat UTC event subset. Never dereference embedded fields.
function calendarLead(text, now) {
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)/.test(text)) return null;
  const lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
  if (lines.shift() !== "BEGIN:VCALENDAR" || lines.pop() !== "END:VCALENDAR") return null;
  const events = new Map();
  let event;
  let version = false;
  let product = false;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT" && !event) {
      event = Object.create(null);
    } else if (line === "END:VEVENT" && event) {
      if (!event.UID || event.UID.length > 255) return null;
      const prior = events.get(event.UID);
      if (prior && JSON.stringify(prior) !== JSON.stringify(event)) return null;
      events.set(event.UID, event);
      event = undefined;
    } else {
      const colon = line.indexOf(":");
      if (colon < 1) return null;
      const key = line.slice(0, colon).split(";")[0].toUpperCase();
      if (key === "BEGIN" || key === "END") return null;
      if (!event) {
        if (key === "METHOD" && line !== "METHOD:PUBLISH") return null;
        if (key === "VERSION") {
          if (version || line !== "VERSION:2.0") return null;
          version = true;
        }
        if (key === "PRODID") {
          if (product || line !== "PRODID:-//FixCals//esp-real-madrid//ES") return null;
          product = true;
        }
      } else if (["UID", "STATUS", "DTSTART", "SUMMARY", "DESCRIPTION"].includes(key)) {
        if (key in event || line.slice(0, colon) !== key) event.invalid = true;
        event[key] = line.slice(colon + 1);
      } else if (["RRULE", "RDATE", "EXDATE", "RECURRENCE-ID"].includes(key)) event.invalid = true;
    }
  }
  if (event || !version || !product) return null;
  const matches = new Map();
  for (const row of events.values()) {
    const f = candidate(row);
    if (!f || f.at <= now || f.at > now + 7 * day) continue;
    if (matches.has(f.id) && matches.get(f.id).at !== f.at) return null;
    matches.set(f.id, f);
  }
  const [first, next] = [...matches.values()].sort((a, b) => a.at - b.at);
  if (!first || (next && next.at - first.at < 12 * 3600000)) return null;
  return first;
}

export async function readCalendar(fetcher, now) {
  const response = await fetcher(url, {
    redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(8000),
    headers: { Accept: "text/calendar" },
  });
  // Only temporary upstream outages may use the existing two-search fallback.
  if (response.status !== 200 || Number(response.headers.get("content-length")) > limit ||
      Number(response.headers.get("age")) > 86400) {
    await response.body?.cancel();
    if ([502, 503, 504].includes(response.status)) throw Error("Calendar unavailable");
    return null;
  }
  if (!response.body) return null;
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) return null;
    chunks.push(chunk);
  }
  // Unfold octets before decoding, including folds within a multi-byte character.
  const unfolded = Buffer.concat(chunks).toString("latin1").replace(/\r?\n[ \t]/g, "");
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(unfolded, "latin1"));
  } catch {
    return null;
  }
  return calendarLead(text, now);
}
