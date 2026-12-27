import "dotenv/config";
import { pathToFileURL } from "node:url";
import { escapeMarkdown, MessageFlags } from "discord.js";
import { requiredEnv } from "./config.js";
import { confirmedFixtures } from "./matchday-preview.js";

const club = "https://www.realmadrid.com";
const fixturesUrl = club + "/en-US/football/first-team";
const articlesPath = "/es-ES/noticias/futbol/primer-equipo/actualidad/";
const latestNews = club + "/sitemap-latest-news-es-ES.xml";
const discord = "https://discord.com/api/v10";
const preMatchWindow = 90 * 60_000;
const rosterSize = 11;
const madridDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Madrid", day: "2-digit", month: "2-digit", year: "numeric",
});

function slug(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function opponent(match) {
  if (slug(match.home) === "real-madrid") return match.away;
  if (slug(match.away) === "real-madrid") return match.home;
  throw new Error("The fixture does not include Real Madrid.");
}

function opponentSlug(match) {
  return slug(opponent(match)).replace(/^(?:ca|rc|rcd|fc|cf|cd)-/, "").replace(/-(?:fc|cf|cd)$/, "");
}

function hasSlug(text, value) {
  return Boolean(value) && ("-" + slug(text) + "-").includes("-" + value + "-");
}

function articleDate(match) {
  return madridDate.format(match.kickoff).replaceAll("/", "-");
}

function validArticleUrl(value, match) {
  try {
    const url = new URL(value, club);
    if (url.origin !== club || url.search || url.hash) return false;
    if (!url.pathname.startsWith(articlesPath + "once-inicial-del-real-madrid-")) return false;
    const tail = url.pathname.slice(articlesPath.length);
    return /^[a-z\d-]+$/.test(tail) && tail.endsWith("-" + articleDate(match)) &&
      hasSlug(tail, opponentSlug(match));
  } catch {
    return false;
  }
}

export function articleCandidates(xml, match) {
  const discovered = Array.from(xml.matchAll(/<(?:news:)?loc>\s*([^<]+?)\s*<\/(?:news:)?loc>/g), ([, url]) => url)
    .filter((url) => validArticleUrl(url, match)).map((url) => new URL(url, club).href);
  const guessedRoutes = [];
  const opponentLabel = opponentSlug(match);
  if (!opponentLabel) return discovered;
  // The club has used all three phrasings. These are URLs to check, never lineup predictions.
  for (const phrase of ["contra-", "ante-", "frente-a-"]) {
    for (const article of ["", "el-", "la-"]) {
      guessedRoutes.push(club + articlesPath + "once-inicial-del-real-madrid-" +
        phrase + article + opponentLabel + "-" + articleDate(match));
    }
  }
  return [...new Set([...discovered, ...guessedRoutes])];
}

export function parseOfficialXi(html, url, match, now) {
  if (!validArticleUrl(url, match)) return null;
  for (const [, raw] of html.matchAll(/<script\b[^>]*\btype=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let article;
    try {
      article = JSON.parse(raw);
    } catch {
      continue;
    }
    if (article["@type"] !== "NewsArticle" || article.publisher?.name !== "Real Madrid" ||
        article.mainEntityOfPage?.["@id"] !== url || article.inLanguage !== "es") continue;
    if (typeof article.headline !== "string" || typeof article.articleBody !== "string" ||
        !/\bonces? inicial(?:es)?\b/i.test(article.headline) ||
        !hasSlug(article.headline, opponentSlug(match))) continue;
    const published = new Date(article.datePublished);
    if (!Number.isFinite(published.getTime()) || published > now || published >= match.kickoff ||
        match.kickoff - published > 36 * 60 * 60_000) continue;
    const block = article.articleBody?.match(/(?:^|\n)\s*Once inicial del Real Madrid\s*:\s*\n([\s\S]*?)(?=\n\s*(?:Suplentes|Once inicial)\b|$)/i)?.[1];
    if (!block) continue;
    const rows = block.trim().split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (rows.length !== rosterSize) continue;
    const players = rows.map((line) => {
      const parts = line.match(/^([1-9]\d?)\.\s+([\p{L}\p{M}][\p{L}\p{M}.'’·\-\s]{0,59})$/u);
      if (!parts) return null;
      let name = parts[2].trim().replace(/\s+/g, " ");
      if (!/(?:\bJr|\bSr|\s\p{L})\.$/iu.test(name)) name = name.replace(/\.$/, "");
      return { number: Number(parts[1]), name };
    });
    if (players.every(Boolean) && new Set(players.map((p) => p.number)).size === rosterSize &&
        new Set(players.map((p) => slug(p.name))).size === rosterSize) return players;
  }
  return null;
}

const rosterOrder = new Map([["Goalkeeper", 0], ["Defender", 1], ["Midfielder", 2], ["Forward", 3]]);

function nameWords(name) {
  const aliases = { vini: "vinicius", jr: "junior", sr: "senior" };
  return slug(name).split("-").filter((word) => word.length > 1).map((word) => aliases[word] ?? word);
}

export function orderByClubPosition(fixturesHtml, players) {
  const raw = fixturesHtml.match(/<script\b[^>]*\bid="ng-state"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!raw) return players;
  const squads = Object.values(JSON.parse(raw)).flatMap((entry) => {
    const items = entry?.b?.data?.seasonList?.items;
    return Array.isArray(items) ? items.map((item) => item?.squad?.players).filter(Array.isArray) : [];
  });
  // Do not pick between multiple squads or reuse a position if its player's name does not match.
  if (squads.length !== 1) return players;
  const ordered = players.map((player) => {
    const words = new Set(nameWords(player.name));
    const matches = squads[0].filter((row) => {
      if (Number(row.number) !== player.number) return false;
      const nickname = nameWords(row.nickname ?? "");
      const rosterName = new Set([...nickname, ...nameWords(row.slug ?? "")]);
      return words.size > 0 && nickname.length > 0 &&
        (nickname.every((word) => words.has(word)) || [...words].every((word) => rosterName.has(word)));
    });
    if (matches.length !== 1 || !rosterOrder.has(matches[0].position)) return null;
    return { player, group: rosterOrder.get(matches[0].position) };
  });
  // Academy call-ups and changes to the squad data don't prevent a confirmed XI from posting.
  if (!ordered.every(Boolean)) return players;
  return ordered.sort((a, b) => a.group - b.group).map(({ player }) => player);
}

export function matchHeader(match) {
  return "⚽ **Real Madrid Starting XI vs " + escapeMarkdown(opponent(match)) + "**";
}

export function formatLineup(match, players) {
  return matchHeader(match) + "\n\n" + players.map((p) => escapeMarkdown(p.name)).join(" · ");
}

export function isLineupWindow(match, now) {
  return match.kickoff > now && match.kickoff - now <= preMatchWindow;
}

export function parseLineupArgs(args) {
  const usage = "Usage: npm run lineup -- [--at=ISO_TIMESTAMP | --send [--fixture=ID --date=YYYY-MM-DD]]";
  const send = args.includes("--send");
  const at = args.find((arg) => arg.startsWith("--at="))?.slice(5);
  const fixture = args.find((arg) => arg.startsWith("--fixture="))?.slice(10);
  const date = args.find((arg) => arg.startsWith("--date="))?.slice(7);
  if (send && args.length === 1) return { send };
  if (send && args.length === 3 && /^\d{1,16}$/.test(fixture ?? "") && /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") &&
      Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date + "T")) {
    return { send, fixture, date };
  }
  if (!args.length || (!send && args.length === 1 && at && /(?:Z|[+-]\d{2}:\d{2})$/.test(at))) {
    return { send, at };
  }
  throw new Error(usage);
}

export function matchesMadridDate(day, now) {
  return articleDate({ kickoff: now }).split("-").reverse().join("-") === day;
}

async function read(url) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(7_500) });
  if (response.status === 404) return "";
  if (!response.ok) throw new Error(new URL(url).hostname + " returned HTTP " + response.status + ".");
  return response.text();
}

async function findOfficialXi(match, now) {
  const sitemap = await read(latestNews).catch(() => "");
  const urls = articleCandidates(sitemap, match);
  let inspected = 0;
  for (let i = 0; i < urls.length; i += 3) {
    const settled = await Promise.allSettled(urls.slice(i, i + 3).map(async (url) =>
      parseOfficialXi(await read(url), url, match, now)));
    for (const result of settled) {
      if (result.status !== "fulfilled") continue;
      inspected += 1;
      if (result.value) return result.value;
    }
  }
  if (!inspected) throw new Error("The official lineup pages could not be checked.");
  return null;
}

export async function alreadyPosted(fetchPage, authorId, header, cutoff, { verifyEmpty } = {}) {
  let before;
  for (let i = 0; i < 5; i++) {
    const page = await fetchPage(before);
    if (!Array.isArray(page) || (i === 0 && !page.length && !(verifyEmpty && await verifyEmpty()))) {
      throw new Error("Discord history is empty or unavailable; cannot rule out a duplicate.");
    }
    for (const message of page) {
      const time = new Date(message.timestamp);
      if (!Number.isFinite(time.getTime())) throw new Error("Discord returned an invalid message timestamp.");
      if (time >= cutoff && message.author?.id === authorId && message.content?.split("\n")[0] === header) return true;
    }
    if (page.length < 100 || new Date(page.at(-1).timestamp) < cutoff) return false;
    before = page.at(-1).id;
    if (!/^\d{17,20}$/.test(before)) throw new Error("Discord history pagination was incomplete.");
  }
  throw new Error("Couldn't verify the complete match window in Discord history; skipping to avoid a duplicate.");
}

async function post(match, players) {
  const channelId = requiredEnv("DISCORD_MATCHDAY_CHANNEL_ID");
  const guildId = requiredEnv("DISCORD_GUILD_ID");
  const token = requiredEnv("DISCORD_TOKEN");
  if (![channelId, guildId].every((id) => /^\d{17,20}$/.test(id))) throw new Error("Invalid Discord destination.");
  const request = async (path, body) => {
    const res = await fetch(discord + path, {
      method: body ? "POST" : "GET",
      headers: { Authorization: "Bot " + token, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error("Discord request failed with HTTP " + res.status + ".");
    return res.json();
  };
  const path = "/channels/" + channelId;
  const [channel, bot] = await Promise.all([request(path), request("/users/@me")]);
  if (channel.guild_id !== guildId || channel.type !== 0 || !bot.bot) throw new Error("Unexpected Discord destination or sender.");
  const cutoff = new Date(match.kickoff.getTime() - 3 * 60 * 60_000);
  const seen = await alreadyPosted((before) => request(path + "/messages?limit=100" +
    (before ? "&before=" + before : "")), bot.id, matchHeader(match), cutoff);
  if (seen || !isLineupWindow(match, new Date())) {
    console.log(seen ? "This fixture's lineup was already posted." : "The pre-kickoff window ended; no post.");
    return;
  }
  const message = await request(path + "/messages", {
    content: formatLineup(match, players),
    flags: MessageFlags.SuppressEmbeds,
    allowed_mentions: { parse: [] },
    nonce: "lineup-" + match.id,
    enforce_nonce: true,
  });
  console.log("Starting XI posted to #" + channel.name + " (message " + message.id + ").");
}

async function main(args) {
  const { send, at, fixture, date } = parseLineupArgs(args);
  const now = at ? new Date(at) : new Date();
  if (!Number.isFinite(now.getTime())) throw new Error("Invalid dry-run timestamp.");
  if (date && !matchesMadridDate(date, now)) {
    console.log("Outside the specified fixture date; no lineup post.");
    return;
  }
  const fixturesHtml = await read(fixturesUrl);
  const matches = confirmedFixtures(fixturesHtml, now)
    .filter((match) => (!fixture || match.id === fixture) && isLineupWindow(match, now));
  if (!matches.length) console.log("No confirmed match in the next 90 minutes; no lineup post.");
  for (const match of matches) {
    const players = await findOfficialXi(match, now);
    if (!players) {
      console.log("No confirmed XI published yet for " + opponent(match) + "; no lineup post.");
      continue;
    }
    const ordered = orderByClubPosition(fixturesHtml, players);
    if (send) await post(match, ordered);
    else console.log(formatLineup(match, ordered));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error("Match-day lineup failed: " + error.message);
    process.exitCode = 1;
  });
}
