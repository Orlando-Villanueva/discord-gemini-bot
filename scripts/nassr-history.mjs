// Reviewed historical aliases for this scorecard only. Never used for upcoming matches.
import { readFileSync } from "node:fs";
import { namespace } from "../matchday/nassr/pilot.js";
export function historicalReport(phase, checked) {
  const r = JSON.parse(readFileSync(new URL("../test/fixtures/gharafa-report.json", import.meta.url)));
  if (r.status !== "Full time" || r.home !== "Al Gharafa" || r.away !== "Al Nassr FC") return null;
  const base = { team: namespace, home: "AL GHARAFA SC", away: "Al Nassr", utc: r.kickoff,
    competition: "AFC Champions League Elite", stage: "league", round: r.round, checked, url: r.url };
  const aliases = new Map(Object.entries({
    "Abdulelah Al-Amri": "Abdulelah Al Amri", "Mohamed Simakan": "M. Simakan",
    "Nawaf Boushal": "Nawaf Bu Washl", "Ayman Yahya": "Aiman Yahya", "Abdullah Alkhaibari": "Abdullah Al Khaibari",
    "Mane": "S. Mané", "Felix": "João Félix", "Ayoub Al-Oui": "Ayoub Al Oui", "Rakan Al-Ghamdi": "Rakan Al Ghamdi",
  }));
  if (phase === "xi") {
    if (!r.confirmed || r.player7 !== "https://m.dongqiudi.com/en/player/50000356" || r.shirts["7"] !== "Ronaldo") return null;
    return { ...base, status: "confirmed_xi", confirmed: true, shirts: Object.keys(r.shirts),
      starters: Object.entries(r.shirts).map(([n, name]) => n === "7" ? "Cristiano Ronaldo" : aliases.get(name) ?? name),
      ronaldo: { display: "Cristiano Ronaldo", fullName: "Cristiano Ronaldo dos Santos Aveiro",
        nationality: "Portugal", club: "Al Nassr", status: "starter" } };
  }
  return { ...base, status: "ft", finalWhistle: true, homeGoals: r.score[0], awayGoals: r.score[1],
    goals: r.events.map(([name, minute, kind]) => ({
      team: name === "Ayoub Al-Oui" ? base.home : base.away, kind, name: aliases.get(name) ?? name, minute,
    })) };
}
