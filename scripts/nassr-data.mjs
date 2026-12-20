import { readFileSync } from "node:fs";
import { namespace, destination } from "../matchday/nassr/pilot.js";

const data = JSON.parse(readFileSync(new URL("../test/fixtures/nassr-schedule.json", import.meta.url)));
export const config = destination({ AL_NASSR_ENABLED: "true", DISCORD_MATCHDAY_CHANNEL_ID: "2".repeat(18),
  DISCORD_GUILD_ID: "4".repeat(18) });
export const room = { id: config.channel, guild_id: config.guild, type: 0, name: "real-madrid" };
export const player = { fullName: "Cristiano Ronaldo dos Santos Aveiro", nationality: "Portugal",
  club: "Al Nassr", display: "Cristiano Ronaldo" };
export const kickoff = Date.parse(data.officialLocal);
export function samples(status, checked) {
  const { home, away, competition, round, stage } = data;
  const sample = { home, away, competition, round, stage, checked, team: namespace, status };
  const utc = local => new Date(local).toISOString().replace(".000Z", "Z");
  if (status === "scheduled") return [
    { ...sample, url: data.official, utc: utc(data.officialLocal) },
    { ...sample, url: data.independent, utc: utc(data.independentLocal) },
  ];
  const mock = status === "confirmed_xi"
    ? { confirmed: true, ronaldo: { ...player, status: "not-starting" }, starters: [..."ABCDEFGHIJK"].map(letter => "Sample " + letter) }
    : { finalWhistle: true, homeGoals: 1, awayGoals: 1 };
  return ["www.the-afc.com", "www.espn.com"].map(host => structuredClone({
    ...sample, ...mock, utc: utc(data.officialLocal), url: "https://" + host + "/simulated/not-a-real-report",
  }));
}
