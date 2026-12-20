import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { readPair } from "../matchday/nassr/sources.js";
import { next, reconcile, verifiedText } from "../matchday/nassr/pilot.js";
import { alarmRequest } from "../matchday/nassr/delivery.js";
import { historicalReport } from "./nassr-history.mjs";

export function saved(url) {
  const file = url.endsWith("2683601") ? "afc-2683601" : url.endsWith("2683658") ? "afc-2683658" :
    url.endsWith("_260489.html") ? "sportsmole-smf" : url.endsWith("_264147.html") ? "sportsmole-sm" : null;
  if (!file) throw Error("Unknown source");
  return new Response(readFileSync(new URL("../test/fixtures/" + file + ".html", import.meta.url)));
}

export function simulation(state, now, lookup) {
  const posts = [];
  const env = { AL_NASSR_ENABLED: "true", AL_NASSR_SECRET: "mock".repeat(10), DISCORD_TOKEN: "mock",
    DISCORD_MATCHDAY_CHANNEL_ID: "2".repeat(18), DISCORD_GUILD_ID: "3".repeat(18), DISCORD_CLIENT_ID: "4".repeat(18) };
  state.channel ??= env.DISCORD_MATCHDAY_CHANNEL_ID;
  state.guild ??= env.DISCORD_GUILD_ID;
  const room = { name: "real-madrid", id: env.DISCORD_MATCHDAY_CHANNEL_ID, guild_id: env.DISCORD_GUILD_ID, type: 0 };
  const transport = async (url, opts) => {
    const path = "https://discord.com/api/v10/channels/" + room.id;
    if (url === path) return Response.json(room);
    if (url === "https://discord.com/api/v10/users/@me") return Response.json({ bot: true, id: env.DISCORD_CLIENT_ID });
    if (url === path + "/messages?limit=100") return Response.json([{ timestamp: new Date(now()).toISOString() }]);
    if (url !== path + "/messages" || opts.method !== "POST") throw Error("Unexpected request");
    posts.push(JSON.parse(opts.body));
    return Response.json({});
  };
  const store = { read: () => structuredClone(state), transaction: fn => fn(state) };
  return { authorization: "Bearer " + env.AL_NASSR_SECRET, env, store, transport, now, lookup, posts, room };
}

async function main() {
  if (process.argv.includes("--live")) throw Error("Public-page automation disabled pending source permissions");
  const cache = new Map();
  const pages = async (url, options) => {
    if (!cache.has(url)) cache.set(url, saved(url));
    return cache.get(url).clone();
  };
  const checked = Date.parse("2026-12-24T16:00Z");
  const pair = (id, phase) => readPair(id, phase, pages, () => checked);
  const rows = await pair("2683601", "preview");
  const state = { records: {} };
  console.log("Schedule", reconcile(state, rows, checked), rows.map(r => r?.utc));
  const slot = next(state, checked);
  if (slot?.phase === "preview") {
    // Advance the simulation only. Reuse the same pages as if unchanged at preview time.
    const mock = simulation(state, () => slot.at, (id, phase) => readPair(id, phase, pages, () => slot.at));
    const request = new Request("http://localhost/internal/al-nassr", {
      method: "POST", headers: { authorization: mock.authorization },
    });
    const response = await alarmRequest(request, mock);
    console.log("Simulated preview", await response.text(), mock.posts[0]?.content);
  }
  for (const phase of ["xi", "ft"]) {
    const evidence = await pair("2683658", phase);
    const a = evidence[0];
    if (!a) throw Error("Missing historical AFC evidence");
    const f = { id: [a.team, 2026, "afcchampionsleagueelite", "league", 6, "algharafasc", "alnassr"].join(":"), at: Date.parse(a.utc),
      home: a.home, away: a.away, competition: a.competition, stage: a.stage, round: a.round };
    const text = verifiedText(f, phase, evidence, checked);
    console.log("Automatic pair", phase, text ?? "blocked");
    if (phase === "ft" && !text) throw Error("No corroborated final");
    console.log("With manually saved scorecard", verifiedText(f, phase, [a, historicalReport(phase, checked)], checked));
  }
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await main();
