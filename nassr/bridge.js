import { createHash, timingSafeEqual } from "node:crypto";
import { alreadyPosted } from "../src/matchday-lineup.js";
import { provider } from "./feed.js";
import { confirm } from "./evidence.js";
import { origin } from "./clock.js";

const hash = value => createHash("sha256").update(value).digest("hex");
// Digest of the reviewed guild/channel pair. No raw server IDs in git.
const destination = "3345c63a3c440a348be4fc148d7edd9e375d2d419ed1d6db98e87b406efaa937";
const header = f => "🟡 **" + f.home + " vs " + f.away + " | Al Nassr Starting XI**";

export function render(f, xi, sources) {
  const at = f.at / 1000;
  const round = f.stage === "league" ? "Matchday " + f.round : f.round;
  return [header(f), f.competition + " · " + round,
    "**Kickoff** <t:" + at + ":t> · <t:" + at + ":R>",
    xi.some(p => p.id === 140868) ? "**Cristiano Ronaldo starts**" : "Ronaldo is not starting",
    xi.map(p => p.name).join(" · "),
    sources.map(url => "[" + new URL(url).hostname.replace(/^www\./, "") + "](" + url + ")").join(" · "),
  ].join("\n");
}

async function roomCheck(config, channel, f, fetcher) {
  const path = "/channels/" + channel;
  const request = async (route, body) => {
    const r = await fetcher("https://discord.com/api/v10" + route, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bot " + config.discordToken, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!r.ok) throw Error("Discord unavailable");
    return r.json();
  };
  const [room, bot] = await Promise.all([request(path), request("/users/@me")]);
  if (!bot.bot || bot.id !== config.applicationId || room.id !== channel || room.guild_id !== config.guildId ||
      room.type !== 0 || room.name !== "test-chat") throw Error("Wrong destination");
  const seen = await alreadyPosted(async before => {
    const rows = await request(path + "/messages?limit=100" + (before ? "&before=" + before : ""));
    if (rows.some(r => r.author?.id === bot.id && !r.content)) throw Error("Incomplete history");
    return rows;
  }, bot.id, header(f), new Date(f.at - 12 * 3600000));
  if (seen) return null;
  return async content => {
    const message = await request(path + "/messages", {
      content, flags: 4, allowed_mentions: { parse: [] },
      nonce: hash("nassr-test/" + f.key).slice(0, 24), enforce_nonce: true,
    });
    if (message.channel_id !== channel || message.author?.id !== bot.id) throw Error("Missing receipt");
  };
}

export function nassrHandler(config, { fetcher, now, env = process.env }) {
  const secret = env.NASSR_TEST_SECRET;
  const channel = env.NASSR_TEST_CHANNEL_ID;
  const mode = env.NASSR_TEST_MODE;
  const feed = provider(env.HIGHLIGHTLY_API_KEY, fetcher);
  return async (req, res) => {
    const end = status => res.writeHead(status).end();
    if (!["dry-run", "test-chat"].includes(mode) || !secret || secret.length < 32 ||
        [env.MATCHDAY_SECRET, env.MOVIE_LEDGER_SECRET, config.discordToken, config.openai?.apiKey,
          env.HIGHLIGHTLY_API_KEY].includes(secret) || !env.HIGHLIGHTLY_API_KEY ||
        req.method !== "POST" || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0 ||
        (mode === "test-chat" && (hash(config.guildId + "/" + channel) !== destination ||
          !config.discordToken || !config.applicationId))) return end(404);
    const authorization = req.headers.authorization ?? "";
    const expected = Buffer.from("Bearer " + secret);
    if (Buffer.byteLength(authorization) !== expected.length || !timingSafeEqual(Buffer.from(authorization), expected))
      return end(403);
    const token = req.headers["x-job"];
    if (!/^[a-f0-9-]{36}$/.test(token)) return end(409);
    const permit = async (action, plan) => {
      const r = await fetcher(origin + "/" + action, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
        headers: { authorization, "x-job": token, "Content-Type": "application/json" },
        body: JSON.stringify(plan),
      });
      if (action === "claim") return r.status === 200 ? r.json() : null;
      return r.status === 204;
    };
    try {
      const job = await permit("claim");
      if (!job || now() < job.at || now() >= job.at + 60000) return end(409);
      if (job.kind === "discover") {
        const match = await feed.discover(now());
        return end(await permit("plan", match) ? 204 : 409);
      }
      const f = job.fixture;
      const live = () => now() >= job.at && now() < Math.min(f.at, job.at + 60000);
      if (job.kind !== "xi" || !f || job.at !== f.at - job.offset * 60000 || !live()) return end(409);
      const same = async () => JSON.stringify(await feed.discover(now())) === JSON.stringify(f);
      if (!await same()) {
        await permit("changed");
        return end(422);
      }
      const xi = await feed.lineup(f);
      if (!xi || !live()) return end(422);
      // The provider grid alone cannot prove confirmation. Keep non-search slots free.
      if (![45, 15].includes(job.offset) || env.NASSR_TEST_SEARCH !== "true" || !config.openai?.apiKey) return end(204);
      const send = mode === "test-chat" ? await roomCheck(config, channel, f, fetcher) : null;
      if (mode === "test-chat" && !send) {
        await permit("duplicate");
        return end(204);
      }
      if (!live() || !await permit("search")) return end(409);
      const sources = await confirm(f, xi, config.openai.apiKey, fetcher, now);
      if (!sources || !live() || !await same() || JSON.stringify(await feed.lineup(f)) !== JSON.stringify(xi)) return end(422);
      const content = render(f, xi, sources);
      if (content.length > 1900 || content.includes("@") || !live()) return end(422);
      if (!await permit("reserve") || !live()) return end(409);
      if (send) await send(content);
      console.log("Nassr test", f.id, send ? "sent" : "dry-run confirmed");
      return end(204);
    } catch { return end(503); }
  };
}
