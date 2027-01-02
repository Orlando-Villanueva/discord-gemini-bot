import { fold } from "../matchday/fixture.js";
import { kickoff } from "./clock.js";

function samePlayers(a, b) {
  const key = names => {
    if (!Array.isArray(names) || names.length !== 11) return null;
    const values = names.map(fold);
    return values.every(Boolean) && new Set(values).size === 11 ? values.sort().join("/") : null;
  };
  return key(a) && key(b) ? key(a) === key(b) : null;
}

// Only compare independently observed timestamps, delivery receipts and attributed billing.
export function compare({ attempts = [] }, observations = {}) {
  const results = attempts.map(a => a.result ?? {});
  const first = results.find(r => r.gridAt);
  const sent = results.find(r => r.receipt);
  const time = value => value == null ? null : new Date(value).toISOString();
  const official = observations.official;
  const prod = observations.production;
  const pilot = observations.pilot;
  const completed = results.flatMap(r => r.response?.calls ?? []).filter(c => c === "completed").length;
  const uncertain = attempts.some(a => !a.result || a.result.status === "unknown" || typeof a.result.status === "number" ||
    (a.result.requestAt && !Array.isArray(a.result.response?.calls)));
  const names = r => r?.xi?.map(p => p.name);
  return {
    kickoff: time(kickoff),
    officialPublished: official?.source ? time(official.published) : null,
    officialSource: official?.source ?? null,
    firstObservedGrid: time(first?.gridAt),
    firstGridMatchesOfficial: samePlayers(names(first), official?.names),
    productionPosted: time(prod?.posted),
    productionMatchesOfficial: samePlayers(prod?.names, official?.names),
    pilotPosted: time(sent?.receipt.timestamp ?? pilot?.posted),
    pilotMatchesOfficial: samePlayers(names(sent) ?? pilot?.names, official?.names),
    pilotMatchesProduction: samePlayers(names(sent) ?? pilot?.names, prod?.names),
    pilotCompletedSearchesObserved: completed, pilotUsageIncomplete: uncertain,
    pilotSearchCalls: pilot?.searchCalls ?? (uncertain ? null : completed),
    pilotBilledUSD: pilot?.billedUSD ?? (!uncertain && !results.some(r => r.requestAt) ? 0 : null),
    productionSearchCalls: prod?.searchCalls ?? null, productionBilledUSD: prod?.billedUSD ?? null,
    usage: results.flatMap(r => r.response ? [r.response] : []),
  };
}
