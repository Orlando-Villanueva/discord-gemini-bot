export const madrid = "Real Madrid";
export const minute = 60000;
export const day = 1440 * minute;
export const fold = (value) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
export const competitions = {
  liga: "La Liga", ucl: "Champions League", copa: "Copa del Rey", super: "Supercopa de España",
};
export const stages = {
  liga: ["league"],
  ucl: ["league", "playoff", "R16", "QF", "SF", "final"],
  copa: ["R64", "R32", "R16", "QF", "SF", "final"],
  super: ["SF", "final"],
};
export function legs(f) {
  return (f.competition === "ucl" && !["league", "final"].includes(f.round)) ||
    (f.competition === "copa" && f.round === "SF");
}

export function fixture(value) {
  if (!value || value.team !== "men-first" || !Object.hasOwn(stages, value.competition)) return null;
  const { team, competition, round, leg, home, away, kickoffUTC } = value;
  if (!stages[competition].includes(round) || !(legs(value) ? [1, 2] : [0]).includes(leg)) return null;
  const pair = timedPair(value);
  if (!pair) return null;
  const { opponent, at } = pair;
  const season = new Date(at).getUTCFullYear() - Number(new Date(at).getUTCMonth() < 6);
  const id = [season, competition, round, leg, fold(home), fold(away)].join(":");
  return { id, team, competition, round, leg, home, away, kickoffUTC, at, opponent };
}

export function timedPair({ home, away, kickoffUTC }) {
  if ((home === madrid) === (away === madrid)) return null;
  const opponent = home === madrid ? away : home;
  if (typeof opponent !== "string" || !/^[\p{L}][\p{L}\d '’-]{1,44}$/u.test(opponent) ||
      /realmadrid|castilla|femenin|juvenil|youth|women|academy|under\d|u1[789]|unknown|tbd/.test(fold(opponent))) return null;
  if (typeof kickoffUTC !== "string" || !/^20\d\d-\d\d-\d\dT\d\d:\d\d:00Z$/.test(kickoffUTC)) return null;
  const at = Date.parse(kickoffUTC);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== kickoffUTC.replace("Z", ".000Z")) return null;
  return { opponent, at };
}
