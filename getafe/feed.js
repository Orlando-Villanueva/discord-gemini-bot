import { fixture, fold } from "../matchday/fixture.js";
import { kickoff } from "./clock.js";

export const match = fixture({ team: "men-first", home: "Real Madrid", away: "Getafe",
  competition: "liga", round: "league", leg: 0, kickoffUTC: new Date(kickoff).toISOString().replace(".000Z", "Z") });

export function discover(page) {
  if (!Array.isArray(page.data) || page.pagination?.totalCount !== page.data.length) return false;
  const rows = page.data.filter(m => m.id === 1336504794 ||
    [m.homeTeam?.id, m.awayTeam?.id].some(id => [461175, 465430].includes(id)));
  const [m] = rows;
  return rows.length === 1 && m.id === 1336504794 && m.homeTeam?.id === 461175 &&
    m.homeTeam.name === match.home && m.awayTeam?.id === 465430 && m.awayTeam.name === match.away &&
    m.league?.id === 119924 && m.league.name === "La Liga" && m.league.season === 2026 &&
    m.round === "Regular Season - 18" && m.state?.description === "Not started" &&
    m.date === new Date(kickoff).toISOString();
}

export function grid(data) {
  const side = data?.homeTeam;
  if (side?.id !== 461175 || data.awayTeam?.id !== 465430 ||
      [data, side].some(x => x.predicted || x.confirmed === false || x.isPredicted ||
        /predic|expected|probable|unconfirmed/i.test(x.status))) return null;
  const rows = side.initialLineup;
  if (!Array.isArray(rows) || !rows.every(r => Array.isArray(r) && r.length) || rows[0]?.length !== 1 ||
      rows.slice(1).map(r => r.length).join("-") !== side.formation || !Array.isArray(side.substitutes)) return null;
  const xi = rows.flat();
  if (xi.length !== 11 || xi.some(p => !Number.isSafeInteger(p?.id) || p.id <= 0 ||
      !Number.isInteger(p.number) || p.number < 1 || p.number > 99 || typeof p.name !== "string" ||
      !/^[\p{L}][\p{L}\p{M} .’'-]{1,54}$/u.test(p.name) || /unknown|tbd/i.test(p.name) ||
      side.substitutes.some(s => s.id === p.id || s.number === p.number)) ||
      [p => p.id, p => p.number, p => fold(p.name)].some(key => new Set(xi.map(key)).size !== 11)) return null;
  return xi.map(({ id, name, number }) => ({ id, name, number })).sort((a, b) => a.number - b.number);
}

export function feed(key, fetcher) {
  async function read(path) {
    const response = await fetcher("https://soccer.highlightly.net/" + path, {
      headers: { "x-rapidapi-key": key }, redirect: "error", signal: AbortSignal.timeout(4000),
    });
    if (!response.ok) throw Error("Feed unavailable");
    return response.json();
  }
  const current = async () => discover(await read("matches?date=2027-01-03&timezone=Europe%2FMadrid&leagueId=119924"));
  return {
    current,
    lineup: async () => await current() ? grid(await read("lineups/1336504794")) : null,
  };
}
