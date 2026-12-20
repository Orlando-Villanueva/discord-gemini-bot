import { afc, afcUrl, fetchPage } from "./afc.js";
import { fold } from "../fixture.js";
import { namespace } from "./pilot.js";

const catalog = new Map([
  ["2683601", ["al-nassr-vs-al-wasl_game_260489", "Al-Nassr", "Al-Wasl", 3]],
  ["2683658", ["al-gharafa-vs-al-nassr_game_264147", "Al Gharafa", "Al-Nassr", 6]],
]);
function reportUrl(id) {
  return "https://www.sportsmole.co.uk/football/afc-champions-league/" + catalog.get(id)[0] + ".html";
}
export function sportsMole(html, id, phase, checked) {
  const url = reportUrl(id);
  const [, home, away, round] = catalog.get(id);
  const entries = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .filter(m => m[1].includes("SportsEvent")).map(m => JSON.parse(m[1]))
    .filter(e => e["@type"] === "SportsEvent" && e.url === url);
  if (entries.length !== 1) return null;
  const e = entries[0];
  if (e.sport !== "Football" || e.homeTeam.name !== home || e.awayTeam.name !== away ||
      !/^20\d\d-\d\d-\d\dT\d\d:\d\d:00\+00:00$/.test(e.startDate)) return null;
  const base = { team: namespace, url, checked, competition: "AFC Champions League Elite", stage: "league", round,
    home: home === "Al Gharafa" ? "AL GHARAFA SC" : "Al Nassr", away: away.replace("-", " "),
    utc: e.startDate.replace("+00:00", "Z") };
  // Historical SportsEvent JSON still says EventScheduled. Require the match scoreboard itself for FT.
  const containers = html.split('<div class="eventContainer">').slice(1);
  if (!containers.length) return null;
  const main = containers[0].slice(0, 15000);
  const titles = [...main.matchAll(/<div class="team-title">\s*<a [^>]+>\s*([^<]+)<\/a>/g)];
  if (titles[0]?.[1].trim() !== home || titles[1]?.[1].trim() !== away) return null;
  const boards = [...main.matchAll(/<div class="info" data-live="score-\d+">[\s\S]{1,300}?<div class="result">\s*(?:<div class="value">(\d+)<\/div>\s*<div class="value">(\d+)<\/div>\s*)?<\/div>[\s\S]{0,400}?<span class="result-state small"\s*>([^<]+)<\/span>/g)];
  const kickoff = new Date(e.startDate);
  const date = kickoff.toLocaleDateString("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });
  const time = kickoff.toLocaleTimeString("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" })
    .toLowerCase().replace(":", ".").replace(/\s/g, "");
  const matching = boards.filter(m => m[0].includes('<div class="date">' + date + " " + time + "</div>"));
  if (matching.length !== 1) return null;
  const [, h, a, status] = matching[0];
  if (phase === "preview" && !h && status.trim() === "Al-Awwal Park" && e.eventStatus === "https://schema.org/EventScheduled")
    return { ...base, status: "scheduled" };
  if (phase !== "ft" || !h || status.trim() !== "FT") return null;
  return { ...base, status: "ft", finalWhistle: true, homeGoals: Number(h), awayGoals: Number(a),
    goals: incidents(main, base) };
}

function incidents(main, base) {
  const events = [];
  for (const [side, team] of [["left", base.home], ["right", base.away]]) {
    const list = main.split('shortIncidents__' + side + '">')[1]?.split("</ul>")[0];
    if (!list) return [];
    for (const [, item] of list.matchAll(/<li>([\s\S]*?)<\/li>/g)) {
      if (!item.includes('alt="goal"')) continue;
      const text = item.replace(/<img [^>]*>/g, "").trim();
      const match = text.match(/^([\p{L} .’-]+?)\s+(\d+)'(?:\+(\d+)')?\s*(\(OG\))?$/u);
      if (!match) return [];
      const [, name, minute, extra, own] = match;
      events.push({ team, kind: own ? "own" : "goal", name, minute: minute + (extra ? "+" + extra : "") });
    }
  }
  return events.sort((a, b) => parseInt(a.minute, 10) - parseInt(b.minute, 10));
}

export async function readPair(id, phase, fetcher = fetch, now = Date.now) {
  const checked = now();
  const pages = await Promise.all([afcUrl(id), reportUrl(id)].map(url => fetchPage(url, fetcher)));
  const first = afc(pages[0], id, phase, checked);
  const second = sportsMole(pages[1], id, phase, checked);
  // Normalize punctuation only. Never infer a player from a surname or shirt.
  for (const goal of second?.goals ?? []) {
    const candidates = first?.goals?.filter(g => g.team === goal.team && fold(g.name) === fold(goal.name));
    if (candidates?.length === 1) goal.name = candidates[0].name;
  }
  return [first, second];
}
