import { namespace } from "./pilot.js";

const teamId = "57jcqe38hakh2hfit2zsogsb";
const ronaldoId = "h17s3qts1dz1zqjw19jazzkl";
const player = { fullName: "Cristiano Ronaldo dos Santos Aveiro", nationality: "Portugal",
  club: "Al Nassr", display: "Cristiano Ronaldo" };
// Only the two reviewed fixtures. The Nuxt stage ordering is NOT the matchday.
const fixtures = new Map([
  ["2683601", { round: 3, side: "home", rival: "empa4tz5zgtsetckdys3k916m", name: "Al Wasl" }],
  ["2683658", { round: 6, side: "away", rival: "1ermfibluk13kw936bhd4ts55", name: "AL GHARAFA SC" }],
]);
export function afcUrl(id) {
  if (!fixtures.has(id)) throw Error("Unsupported AFC fixture");
  return "https://www.the-afc.com/en/matches/afc-champions-league-elite/20262027/" + id;
}

export async function fetchPage(url, fetcher = fetch) {
  const response = await fetcher(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(12000) });
  if (response.status !== 200 || !response.body || Number(response.headers.get("age")) > 600)
    throw Error("Source unavailable or stale");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2500000) throw Error("Source too large");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
}

// Decode the public match page's indexed Nuxt JSON without executing page scripts.
function matchData(html, id) {
  const block = html.match(/<script\b[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  const table = JSON.parse(block);
  const key = "match-seo-afc-champions-league-elite-20262027-" + id;
  const refs = table.filter(v => Number.isInteger(v?.[key]) && v[key] >= 0);
  if (refs.length !== 1) throw Error("Ambiguous match");
  let budget = 15000;
  function decode(i, depth) {
    if (--budget < 0 || depth > 16 || !Number.isInteger(i) || i >= table.length) throw Error("Invalid match data");
    if (i < 0) return null;
    const v = table[i];
    if (Array.isArray(v)) return v.map(n => decode(n, depth + 1));
    if (!v || typeof v !== "object") return v;
    return Object.fromEntries(Object.entries(v).map(([k, n]) => [k, decode(n, depth + 1)]));
  }
  return decode(refs[0][key], 0);
}

export function afc(html, id, phase, checked) {
  const url = afcUrl(id);
  const spec = fixtures.get(id);
  const m = matchData(html, id);
  const side = m[spec.side + "Team"];
  const other = spec.side === "home" ? m.awayTeam : m.homeTeam;
  if (m.ffeedId !== id || m.season !== 20262027 || m.competition.gender !== "M" || m.competition.isNational !== false ||
      m.originCompetitionId !== "afc-champions-league-elite" || m.stage.id !== "LEAGUE STAGE" ||
      side.id !== teamId || side.name !== "Al Nassr" || side.teamCountryCode !== "KSA" ||
      other.id !== spec.rival || other.name !== spec.name || m.noTime !== false ||
      m.stadium.offset !== "+03:00" || !/^\d\d:\d\d:00$/.test(m.timeVenueUTC) ||
      Number(m.timeVenueUTC.slice(0, 2)) >= 21) return null;
  const base = { url, checked, team: namespace, competition: m.originCompetitionName, stage: "league",
    round: spec.round, utc: m.dateVenue + "T" + m.timeVenueUTC + "Z", home: m.homeTeam.name, away: m.awayTeam.name };
  if (phase === "preview") return m.status === "scheduled" ? { ...base, status: "scheduled" } : null;
  if (phase === "xi") {
    // Only the completed match shape has been observed. Never treat a projected XI as confirmed.
    if (id !== "2683658" || m.status !== "played") return null;
    const starters = side.lineUp.filter(p => p.playerPosition !== "Substitute");
    if (starters.length !== 11 || new Set(starters.map(p => p.playerId)).size !== 11 ||
        starters.some(p => !p.playerId || !/^(Goalkeeper|Defender|(?:Defensive |Attacking )?Midfielder|Forward)$/.test(p.playerPosition))) return null;
    const cr = starters.find(p => p.playerId === ronaldoId && p.playerName === player.display);
    return { ...base, status: "confirmed_xi", confirmed: true, starters: starters.map(p => p.playerName),
      shirts: starters.map(p => p.playerNumber), ronaldo: cr ? { ...player, status: "starter" } : null };
  }
  if (phase !== "ft" || m.status !== "played") return null;
  const { homeGoals, awayGoals, goals } = m.result;
  return { ...base, status: "ft", finalWhistle: true, homeGoals, awayGoals,
    goals: goals.filter(g => ["1", "2"].includes(g.periodId)).map(g => ({
      team: [m.homeTeam, m.awayTeam].find(t => t.id === g.teamId)?.name,
      kind: g.ownGoal ? "own" : "goal", name: g.playerName.replace(/ \(OG\)$/, ""),
      minute: g.timeMinSecAdvanced.replace("'", ""),
      ...(g.playerId === ronaldoId && g.teamId === teamId && !g.ownGoal ? { player } : {}),
    })) };
}
