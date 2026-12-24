import { randomUUID } from "node:crypto";
import "dotenv/config";
import { pathToFileURL } from "node:url";
import { requiredEnv } from "./config.js";

export const movies = [
  {
    id: "secret-wars",
    flag: "SECRET_WARS_ENABLED",
    title: "Avengers: Secret Wars",
    release: "2027-12-17",
    months: 11,
    logo: "https://cdn.marvel.com/content/1x/avengerssecretwars_lob_crd_01.jpg",
    posters: {},
  },
  {
    id: "spider-verse",
    flag: "SPIDER_VERSE_ENABLED",
    title: "Spider-Man: Beyond the Spider-Verse",
    release: "2027-06-18",
    months: 5,
    logo: "https://www.sonypicturesanimation.com/sites/default/files/styles/max_2600_x_2600/public/2026-02/SBTSV%20Hero%20Banner_updated.jpg?itok=1Segg3gt",
    posters: {},
  },
];

const toronto = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", hourCycle: "h23",
});
const longDate = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" });
const dayMs = 86_400_000;

function localTime(now) {
  const { year, month, day, hour } = Object.fromEntries(
    toronto.formatToParts(now).map(({ type, value }) => [type, value]),
  );
  return { date: [year, month, day].join("-"), hour };
}

export function milestone(movie, date) {
  // UTC is only a coordinate system for date arithmetic after Toronto conversion.
  const today = Date.parse(date);
  const release = Date.parse(movie.release);
  const days = (release - today) / dayMs;
  if (days < 0) return;
  if (days <= 21) {
    const labels = { 0: "In theaters today", 1: "Tomorrow", 7: "One week", 14: "Two weeks", 21: "Three weeks" };
    return labels[days] ?? days + " days";
  }

  const labels = [];
  for (let n = 1; n <= movie.months; n++) {
    const mark = new Date(release);
    mark.setUTCMonth(mark.getUTCMonth() - n);
    if (today === mark.getTime()) labels.push(n === 1 ? "One month" : n + " months");
  }
  if ((days >= 100 && days <= 350 && days % 25 === 0)
    || (days >= 50 && days <= 90 && days % 10 === 0)) labels.push(days + " days");
  if ([42, 35, 28].includes(days)) labels.push(days / 7 + " weeks");
  return labels.length ? labels.join(" / ") : undefined;
}

export function payload(movie, date, label) {
  const url = movie.posters[date] || movie.logo;
  return {
    content: "**" + movie.title + "**\n" + label + " · " + longDate.format(Date.parse(movie.release)),
    embeds: url ? [{ image: { url } }] : [],
    allowed_mentions: { parse: [] },
    nonce: movie.id + "-" + date,
    enforce_nonce: true,
  };
}

async function deliver(body, date, now, request) {
  const channel = requiredEnv("DISCORD_MOVIE_CHANNEL_ID");
  const guild = requiredEnv("DISCORD_GUILD_ID");
  const app = requiredEnv("DISCORD_CLIENT_ID");
  const token = requiredEnv("DISCORD_TOKEN");
  const ledger = requiredEnv("MOVIE_LEDGER_URL");
  const secret = requiredEnv("MOVIE_LEDGER_SECRET");
  if (![channel, guild, app].every((id) => /^\d{17,20}$/.test(id))) throw new Error("Invalid movie destination.");
  if (!/^https:\/\/[a-z0-9.-]+\/?$/i.test(ledger)) throw new Error("Invalid movie ledger origin.");

  const owner = randomUUID();
  async function record(action, messageId) {
    const response = await request(ledger, {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + secret, "Content-Type": "application/json" },
      body: JSON.stringify({ action, key: body.nonce, owner, messageId }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error("Movie ledger HTTP " + response.status);
    return (await response.json()).status;
  }

  let released = false;
  async function discord(path, message) {
    const response = await request("https://discord.com/api/v10" + path, {
      method: message ? "POST" : "GET",
      redirect: "error",
      headers: { Authorization: "Bot " + token, "Content-Type": "application/json" },
      body: message && JSON.stringify(message),
      signal: AbortSignal.timeout(10_000),
    });
    // Only retry an explicit rejection. Timeouts and 5xx may follow a successful send.
    if (message && [400, 401, 403, 404, 429].includes(response.status)) {
      released = await record("release") === "released";
    }
    if (!response.ok) throw new Error("Discord HTTP " + response.status);
    return response.json();
  }

  const path = "/channels/" + channel;
  const bot = await discord("/users/@me");
  if (!bot.bot || bot.id !== app) throw new Error("Unexpected movie sender.");
  const destination = await discord(path);
  if (destination.id !== channel || destination.guild_id !== guild || destination.type !== 0) {
    throw new Error("Unexpected movie channel.");
  }

  try {
    const claim = await record("claim");
    if (claim === "sent") return "Already posted";
    if (claim === "pending") return "Reserved — delivery unconfirmed";
    if (claim !== "claimed") throw new Error("Cannot reserve movie delivery.");
    const current = localTime(now());
    if (current.date !== date || current.hour !== "09") {
      if (await record("release") !== "released") throw new Error("Window closed with reservation pending.");
      return "Window closed";
    }
    const message = await discord(path + "/messages", body);
    if (!/^\d{17,20}$/.test(message.id) || await record("sent", message.id) !== "sent") {
      throw new Error("Missing movie receipt.");
    }
    return "Posted";
  } catch (error) {
    if (released) throw error;
    throw new Error("Movie delivery unconfirmed — " + error.message, { cause: error });
  }
}

export async function runMovies(args, now = () => new Date(), request = fetch) {
  const send = args.length === 1 && args[0] === "--send";
  const at = args[0]?.match(/^--at=(\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d))$/);
  if (args.length > 1 || (args.length && !send && !at)) {
    throw new Error("Use --send alone or preview with --at=2027-01-17T09:00:00-05:00");
  }
  const { date, hour } = localTime(at ? new Date(at[1]) : now());
  if (send && hour !== "09") return ["Outside Toronto delivery hour."];
  const results = [];
  const failures = [];
  for (const movie of movies) {
    if (send && process.env[movie.flag] !== "true") continue;
    const label = milestone(movie, date);
    if (!label) continue;
    const body = payload(movie, date, label);
    if (!send) {
      results.push("[Preview " + date + "]\n" + body.content + "\n" + (body.embeds[0]?.image.url ?? "Text only"));
      continue;
    }
    try {
      results.push(movie.title + " — " + await deliver(body, date, now, request));
    } catch (error) {
      failures.push(movie.title + " — " + error.message);
    }
  }
  if (failures.length) throw new Error([...results, ...failures].join("\n"));
  return results.length ? results : ["No movie posts due on " + date + "."];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runMovies(process.argv.slice(2)).then((lines) => console.log(lines.join("\n\n"))).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
