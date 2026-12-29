import { createHash, timingSafeEqual } from "node:crypto";
import { alreadyPosted } from "../src/matchday-lineup.js";
import { search } from "../matchday/evidence.js";
import { fold } from "../matchday/fixture.js";
import { origin, kickoff, live } from "./clock.js";
import { feed, match } from "./feed.js";

const header = "**Highlightly pilot · Real Madrid vs Getafe · Starting XI**";
const hash = text => createHash("sha256").update(text).digest("hex");
const destination = "3345c63a3c440a348be4fc148d7edd9e375d2d419ed1d6db98e87b406efaa937";

async function room(config, channel, fetcher) {
  const api = async (path, body) => {
    const r = await fetcher("https://discord.com/api/v10" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { authorization: "Bot " + config.discordToken, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!r.ok) throw Error("Discord unavailable");
    return r.json();
  };
  const path = "/channels/" + channel;
  const [bot, target] = await Promise.all([api("/users/@me"), api(path)]);
  if (!bot.bot || bot.id !== config.applicationId || target.id !== channel || target.guild_id !== config.guildId ||
      target.type !== 0 || target.name !== "test-chat") throw Error("Wrong destination");
  if (await alreadyPosted(async before => {
    const rows = await api(path + "/messages?limit=100" + (before ? "&before=" + before : ""));
    if (!Array.isArray(rows) || rows.some(m => !m.author?.id || (m.author.id === bot.id && !m.content)))
      throw Error("Incomplete history");
    return rows;
  }, bot.id, header, new Date(kickoff - 3 * 3600000))) return null;
  return async content => {
    const m = await api(path + "/messages", { content, flags: 4, allowed_mentions: { parse: [] },
      nonce: hash("getafe-2027/" + match.id).slice(0, 24), enforce_nonce: true });
    if (m.author?.id !== bot.id || m.channel_id !== channel || !m.id || !Number.isFinite(Date.parse(m.timestamp)))
      throw Error("Missing receipt");
    return { id: m.id, timestamp: m.timestamp };
  };
}

export function getafeHandler(config, { fetcher, now, env = process.env }) {
  const { GETAFE_SECRET: secret, GETAFE_MODE: mode, GETAFE_CHANNEL_ID: channel, HIGHLIGHTLY_API_KEY: key } = env;
  const { lineup: read } = feed(key, fetcher);
  return async (req, res) => {
    const end = status => res.writeHead(status).end();
    if (!["observe", "test-chat"].includes(mode) || !key || !secret || secret.length < 32 ||
        [env.NASSR_TEST_SECRET, env.MATCHDAY_SECRET, env.MOVIE_LEDGER_SECRET, key, config.discordToken,
          config.openai?.apiKey].includes(secret) || req.method !== "POST" || req.headers["transfer-encoding"] ||
        Number(req.headers["content-length"] ?? 0) !== 0 || (mode === "test-chat" &&
          (!config.discordToken || !config.applicationId || hash(config.guildId + "/" + channel) !== destination)))
      return end(404);
    const auth = req.headers.authorization ?? "";
    const expected = Buffer.from("Bearer " + secret);
    if (Buffer.byteLength(auth) !== expected.length || !timingSafeEqual(Buffer.from(auth), expected)) return end(403);
    const token = req.headers["x-job"];
    if (!/^[a-f0-9-]{36}$/.test(token)) return end(409);
    const permit = async action => {
      const r = await fetcher(origin + "/" + action, { method: "POST", redirect: "error",
        headers: { authorization: auth, "x-job": token }, signal: AbortSignal.timeout(3000) });
      return action === "claim" ? r.status === 200 && r.json() : r.status === 204;
    };
    const stats = { mode };
    const finish = status => res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ ...stats, status }));
    try {
      const job = await permit("claim");
      const valid = () => live(job.at, now());
      if (!job || !valid()) return end(409);
      const xi = await read();
      if (!xi || !valid()) return finish("no-current-grid");
      stats.gridAt = now();
      stats.xi = xi;
      if (mode === "observe" || env.GETAFE_SEARCH !== "true" || !config.openai?.apiKey) return finish("observed");
      const duplicate = async () => {
        await permit("duplicate");
        return finish("duplicate");
      };
      if (!await room(config, channel, fetcher)) return await duplicate();
      if (!valid() || !await permit("search") || !valid()) return finish("no-search");
      const report = await search("xi", ["realmadrid.com", "laliga.com"], config.openai.apiKey, async (url, opts) => {
        stats.requestAt = now();
        const r = await fetcher(url, opts);
        if (r.ok) {
          const raw = await r.clone().json();
          stats.response = { id: raw.id, model: raw.model, usage: raw.usage,
            calls: raw.output?.filter(x => x.type === "web_search_call").map(x => x.status) };
        }
        return r;
      }, match, now());
      if (!valid() || !report || report.changed) return finish("no-current-official-xi");
      const url = new URL(report.source);
      const dated = url.hostname.endsWith("realmadrid.com") ?
        /-03-01-2027\/?$/.test(url.pathname) : /2026-2027.*(?:jornada-|matchday-)?18\/?$/.test(url.pathname);
      if (!dated) return finish("undated-source");
      stats.source = report.source;
      stats.official = report.starters;
      stats.agree = report.starters.every(p => xi.some(x => x.number === p.shirt && fold(x.name) === fold(p.name)));
      if (!stats.agree || /[@<>]/.test(report.source)) return finish("disagreement");
      if (JSON.stringify(await read()) !== JSON.stringify(xi) || !valid()) return finish("changed");
      const send = await room(config, channel, fetcher);
      if (!send) return await duplicate();
      const content = [header, "La Liga · Matchday 18 · <t:" + kickoff / 1000 + ":t>",
        xi.map(p => p.name).join(" · "), "[Official XI](" + report.source + ")"].join("\n");
      if (content.length > 1900 || content.includes("@") || !valid() || !await permit("reserve") || !valid())
        return finish("blocked");
      stats.receipt = await send(content);
      return finish("sent");
    } catch { return finish("unavailable"); }
  };
}
