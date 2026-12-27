export const teamId = 2501873;
const competitions = new Map([
  [262041, ["Pro League", "Saudi Pro League", /^Regular Season - ([1-9]|[12]\d|3[0-4])$/]],
  [15251, ["AFC Champions League", "AFC Champions League Elite", /^League Phase - ([1-8])$/]],
  [429688, ["King's Cup", "King's Cup", /^(Round of 32|Round of 16|Quarter-finals|Semi-finals|Final)$/]],
  [703710, ["Super Cup", "Saudi Super Cup", /^(Semi-finals|Final)$/]],
]);
export const localDate = time => new Date(time + 3 * 3600000).toISOString().slice(0, 10);
const validId = id => Number.isSafeInteger(id) && id > 0;
const name = t => t.id === 2495916 && t.name === "Al-Hilal Saudi" ? "Al Hilal" :
  t.id === 2444856 && t.name === "Al Wasl SC" ? "Al Wasl" : t.name.replace(/^Al-/, "Al ").replace(/ FC$/, "");
export const fold = text => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const safe = n => typeof n === "string" && /^[\p{L}][\p{L}\p{M} .’'-]{1,54}$/u.test(n) &&
  fold(n).length >= 2 && !/unknown|tbd|academy|reserves|women|youth|winner|loser|placeholder/i.test(n);

export function fixture(m, date, now) {
  const meta = competitions.get(m?.league?.id);
  const round = meta?.[2].exec(m.round)?.[1];
  if (!round || m.league.name !== meta[0] || m.state?.description !== "Not started" || !validId(m.id) ||
      !/^20\d\d-\d\d-\d\dT\d\d:\d\d:00(?:\.000)?Z$/.test(m.date)) return null;
  const at = Date.parse(m.date);
  if (!Number.isFinite(at) || localDate(at) !== date || at <= now ||
      ![+date.slice(0, 4), +date.slice(0, 4) - 1].includes(m.league.season)) return null;
  const teams = [m.homeTeam, m.awayTeam];
  if (teams.some(t => !validId(t?.id) || !safe(t.name) || (t.type != null && t.type !== "club") ||
      (t.id === teamId) !== (name(t) === "Al Nassr")) ||
      teams.filter(t => t.id === teamId).length !== 1) return null;
  const [home, away] = teams.map(name);
  // Preserve the budget across kickoff changes and replacement fixture IDs.
  const key = [m.league.id, m.league.season, fold(round), ...teams.map(t => t.id)].join("-");
  return { key, id: m.id, at, home, away, competition: meta[1], round,
    stage: /^\d+$/.test(round) ? "league" : "cup", homeId: teams[0].id, awayId: teams[1].id };
}

export function provider(key, fetcher) {
  async function read(path) {
    const res = await fetcher("https://soccer.highlightly.net/" + path, {
      headers: { "x-rapidapi-key": key }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw Error("Highlightly unavailable");
    return res.json();
  }
  return {
    async discover(now, date = localDate(now)) {
      const pages = await Promise.all(["homeTeamId", "awayTeamId"].map(field =>
        read("matches?" + new URLSearchParams({ date, timezone: "Asia/Riyadh", [field]: teamId }))));
      if (pages.some(p => !Array.isArray(p.data) || p.pagination?.totalCount !== p.data.length)) return null;
      const rows = pages.flatMap(p => p.data);
      return rows.length === 1 ? fixture(rows[0], date, now) : null;
    },
    async lineup(f) {
      const data = await read("lineups/" + f.id);
      if (data.homeTeam?.id !== f.homeId || data.awayTeam?.id !== f.awayId) return null;
      const side = f.homeId === teamId ? data.homeTeam : data.awayTeam;
      const rows = side.initialLineup;
      if (data.predicted || side.predicted || data.confirmed === false || side.confirmed === false ||
          !Array.isArray(rows) || rows[0]?.length !== 1 || !rows.every(Array.isArray) ||
          rows.slice(1).map(r => r.length).join("-") !== side.formation) return null;
      const xi = rows.flat();
      if (xi.length !== 11 || xi.some(p => !safe(p?.name) || !validId(p.number) || p.number > 99 ||
          !validId(p.id) || (p.id === 140868) !== /ronaldo|cristiano|aveiro|cr7/i.test(p.name)) ||
          [p => p.number, p => p.id, p => fold(p.name)].some(fn => new Set(xi.map(fn)).size !== 11) ||
          !Array.isArray(side.substitutes) || side.substitutes.some(s => xi.some(p => p.id === s.id || p.number === s.number)))
        return null;
      return xi;
    },
  };
}
