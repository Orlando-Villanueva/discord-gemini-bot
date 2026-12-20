import { handoff } from "../matchday/handoff.js";
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { escapeMarkdown, MessageFlags } from "discord.js";
import { requiredEnv } from "./config.js";

const CLUB_FIXTURES = "https://www.realmadrid.com/en-US/football/first-team";
const DISCORD_API = "https://discord.com/api/v10";
const MEN_FIRST_TEAM = "realmadrid-com:sports/futbol/primer-equipo-masculino";
const TORONTO = "America/Toronto";
const localClock = new Intl.DateTimeFormat("en-CA", {
  timeZone: TORONTO, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
const kickoffClock = new Intl.DateTimeFormat("en-US", {
  timeZone: TORONTO, hour: "numeric", minute: "2-digit",
});

function localDateTime(date) {
  const { year, month, day, hour, minute } = Object.fromEntries(
    localClock.formatToParts(date).map(({ type, value }) => [type, value]),
  );
  return { date: `${year}-${month}-${day}`, hour, minute };
}

export function confirmedFixtures(html, now) {
  const state = html.match(/<script\b[^>]*\bid="ng-state"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!state) {
    throw new Error("Real Madrid's fixture data is missing from the official page.");
  }

  const lists = Object.values(JSON.parse(state))
    .map((entry) => entry?.b?.data?.matchList?.items)
    .filter(Array.isArray);
  if (lists.length === 0) {
    throw new Error("Real Madrid's official fixture data format has changed.");
  }

  const today = localDateTime(now).date;
  const matches = new Map();
  for (const fixture of lists.flat()) {
    if (fixture.isScheduled !== true || fixture.status !== "pre_match" ||
        !fixture.squad?.tag?.includes(MEN_FIRST_TEAM)) {
      continue;
    }
    const kickoff = new Date(fixture.dateTime);
    if (!fixture.dateTime?.endsWith("Z") || !Number.isFinite(kickoff.getTime())) {
      throw new Error("A confirmed Real Madrid fixture has an invalid kickoff time.");
    }
    if (kickoff <= now || localDateTime(kickoff).date !== today) {
      continue;
    }
    const home = fixture.homeTeam?.name;
    const away = fixture.awayTeam?.name;
    const competition = fixture.competition?.name;
    if (!/^\d{1,16}$/.test(fixture.id) || !home || !away || !competition) {
      throw new Error("A confirmed Real Madrid fixture is missing match details.");
    }
    const prior = matches.get(fixture.id);
    const ambiguous = !Array.isArray(fixture.squad.tag) || fixture.isAcademy === true ||
      !/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:00(?:\.000)?Z$/.test(fixture.dateTime) ||
      kickoff.toISOString() !== fixture.dateTime.replace(/:00Z$/, ":00.000Z") ||
      prior && (prior.ambiguous || prior.kickoff.getTime() !== kickoff.getTime() ||
        prior.home !== home || prior.away !== away || prior.competition !== competition || prior.matchday !== fixture.week);
    matches.set(fixture.id, {
      ...(ambiguous ? { ambiguous: true } : {}),
      id: fixture.id, kickoff, home, away, competition,
      matchday: fixture.week,
      venue: fixture.venue?.name,
    });
  }
  return [...matches.values()].sort((a, b) => a.kickoff - b.kickoff);
}

export function formatPreview(match) {
  const { home, away, competition, matchday, venue, kickoff } = match;
  const competitionLine = [escapeMarkdown(competition)];
  if (matchday) {
    competitionLine.push(`Matchday ${escapeMarkdown(String(matchday))}`);
  }
  if (venue) {
    competitionLine.push(escapeMarkdown(venue));
  }
  return [
    `⚪ **Matchday | ${escapeMarkdown(home)} vs ${escapeMarkdown(away)}**`,
    competitionLine.join(" · "),
    `**Kickoff** ${kickoffClock.format(kickoff)} ET · <t:${Math.floor(kickoff.getTime() / 1000)}:R>`,
  ].join("\n");
}

async function discordRequest(path, token, body) {
  const response = await fetch(`${DISCORD_API}${path}`, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bot ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    throw new Error(`Discord ${body ? "message creation" : "channel lookup"} failed (${response.status}).`);
  }
  return response.json();
}

async function postPreviews(matches) {
  const channelId = requiredEnv("DISCORD_MATCHDAY_CHANNEL_ID");
  const guildId = requiredEnv("DISCORD_GUILD_ID");
  const token = requiredEnv("DISCORD_TOKEN");
  if (![channelId, guildId].every((id) => /^\d{17,20}$/.test(id))) {
    throw new Error("The match-day channel and server must be valid Discord IDs.");
  }
  const channel = await discordRequest(`/channels/${channelId}`, token);
  if (channel.guild_id !== guildId || channel.type !== 0) {
    throw new Error("The match-day destination is not a text channel in the configured server.");
  }
  for (const match of matches) {
    await discordRequest(`/channels/${channelId}/messages`, token, {
      content: formatPreview(match),
      flags: MessageFlags.SuppressEmbeds,
      allowed_mentions: { parse: [] },
      nonce: `matchday-${match.id}`,
      enforce_nonce: true,
    });
    console.log("Match-day preview posted.");
  }
}

async function main(args) {
  const send = args.length === 1 && args[0] === "--send";
  const previewAt = args.length === 1 && args[0].startsWith("--at=") ? args[0].slice(5) : undefined;
  if (args.length && !send && !previewAt) {
    throw new Error("Usage: npm run matchday -- [--at=ISO_TIMESTAMP | --send]");
  }
  if (previewAt && !/(?:Z|[+-]\d{2}:\d{2})$/.test(previewAt)) {
    throw new Error("The dry-run timestamp must include a timezone offset or Z.");
  }
  const now = previewAt ? new Date(previewAt) : new Date();
  if (!Number.isFinite(now.getTime())) {
    throw new Error("Invalid dry-run timestamp.");
  }
  const local = localDateTime(now);
  if (send && (local.hour !== "09" || Number(local.minute) >= 5)) {
    console.log("Skipped outside the 9:00 a.m. Toronto schedule window.");
    return;
  }

  const response = await fetch(CLUB_FIXTURES, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new Error(`Real Madrid's official fixture page returned ${response.status}.`);
  }
  const matches = confirmedFixtures(await response.text(), now);
  if (!matches.length) {
    console.log(`No confirmed upcoming Real Madrid men's fixture on ${local.date} in Toronto.`);
    return;
  }
  if (send) {
    await postPreviews(matches);
    console.log("Matchday preview handoff", await handoff(matches, now.getTime()));
  } else {
    console.log(matches.map(formatPreview).join("\n\n"));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Match-day preview failed: ${error.message}`);
    process.exitCode = 1;
  });
}
