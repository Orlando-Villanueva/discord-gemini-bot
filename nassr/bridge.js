import { createHash, timingSafeEqual } from "node:crypto";
import { PermissionFlagsBits } from "discord.js";
import { alreadyPosted } from "../src/matchday-lineup.js";
import { provider, fold } from "./feed.js";
import { confirm } from "./evidence.js";
import { origin, searchOffsets } from "./clock.js";

const hash = value => createHash("sha256").update(value).digest("hex");
// Digest of the reviewed guild/channel pair. No raw server IDs in git.
const destination = "3345c63a3c440a348be4fc148d7edd9e375d2d419ed1d6db98e87b406efaa937";
const header = f => "🟡 **" + f.home + " vs " + f.away + " | Al Nassr Starting XI**";

// Ignore provider-only metadata and ordering changes, but never changes to the XI.
export function sameLineup(a, b) {
  const identities = rows => rows.map(p => [p.id, p.number, fold(p.name)]).sort((x, y) => x[0] - y[0]);
  return Array.isArray(a) && Array.isArray(b) && JSON.stringify(identities(a)) === JSON.stringify(identities(b));
}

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

// Discord may return an empty history for a bot without Read Message History.
// Only treat an empty first page as readable after checking effective permissions.
export function canReadEmptyHistory(room, bot, member, roles) {
  const bits = value => {
    if (typeof value !== "string" || !/^\d+$/.test(value)) throw Error("Invalid permission data");
    return BigInt(value);
  };
  if (!Array.isArray(roles) || !Array.isArray(member?.roles) || member.user?.id !== bot.id ||
      !Array.isArray(room.permission_overwrites)) return false;
  const roleIds = new Set([room.guild_id, ...member.roles]);
  const relevant = roles.filter(role => roleIds.has(role.id));
  if (new Set(relevant.map(role => role.id)).size !== roleIds.size) return false;
  try {
    let permissions = relevant.reduce((all, role) => all | bits(role.permissions), 0n);
    if (permissions & PermissionFlagsBits.Administrator) return true;
    const apply = ({ allow, deny }) => { permissions = (permissions & ~bits(deny)) | bits(allow); };
    const everyone = room.permission_overwrites.find(w => w.type === 0 && w.id === room.guild_id);
    if (everyone) apply(everyone);
    let allow = 0n, deny = 0n;
    for (const w of room.permission_overwrites) {
      if (w.type === 0 && w.id !== room.guild_id && roleIds.has(w.id)) {
        allow |= bits(w.allow);
        deny |= bits(w.deny);
      }
    }
    permissions = (permissions & ~deny) | allow;
    const individual = room.permission_overwrites.find(w => w.type === 1 && w.id === bot.id);
    if (individual) apply(individual);
    const required = PermissionFlagsBits.ViewChannel | PermissionFlagsBits.ReadMessageHistory | PermissionFlagsBits.SendMessages;
    return (permissions & required) === required;
  } catch { return false; }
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
    if (!Array.isArray(rows) || rows.some(r => r.author?.id === bot.id && !r.content)) throw Error("Incomplete history");
    return rows;
  }, bot.id, header(f), new Date(f.at - 12 * 3600000), {
    verifyEmpty: async () => {
      const [member, roles] = await Promise.all([
        request("/guilds/" + config.guildId + "/members/" + bot.id),
        request("/guilds/" + config.guildId + "/roles"),
      ]);
      return canReadEmptyHistory(room, bot, member, roles);
    },
  });
  if (seen) return null;
  return async content => {
    const message = await request(path + "/messages", {
      content, flags: 4, allowed_mentions: { parse: [] },
      nonce: hash("nassr-test/" + f.key).slice(0, 24), enforce_nonce: true,
    });
    if (message.channel_id !== channel || message.author?.id !== bot.id) throw Error("Missing receipt");
  };
}

export function parseApprovedKickoff(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value.replace(/Z$/, ".000Z") ? parsed : NaN;
}

export function nassrHandler(config, { fetcher, now, env = process.env }) {
  const secret = env.NASSR_TEST_SECRET;
  const channel = env.NASSR_TEST_CHANNEL_ID;
  const mode = env.NASSR_TEST_MODE;
  const allowedId = env.NASSR_TEST_FIXTURE_ID;
  const allowedKickoff = parseApprovedKickoff(env.NASSR_TEST_KICKOFF_UTC);
  const inScope = f => mode !== "test-chat" || (f && String(f.id) === allowedId && f.at === allowedKickoff);
  const feed = provider(env.HIGHLIGHTLY_API_KEY, fetcher);
  return async (req, res) => {
    const end = status => res.writeHead(status).end();
    let job;
    let stage = "claim";
    // Fixed reason codes only. Never log raw source data, headers, tokens or exceptions.
    const log = (reason, status) => console.info(JSON.stringify({ event: "nassr_test", reason, status,
      fixtureId: job?.fixture?.id, offset: job?.offset }));
    const finish = (status, reason) => { log(reason, status); return end(status); };
    if (!["dry-run", "test-chat"].includes(mode) || !secret || secret.length < 32 ||
        [env.MATCHDAY_SECRET, env.MOVIE_LEDGER_SECRET, config.discordToken, config.openai?.apiKey,
          env.HIGHLIGHTLY_API_KEY].includes(secret) || !env.HIGHLIGHTLY_API_KEY ||
        req.method !== "POST" || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0 ||
        (mode === "test-chat" && (hash(config.guildId + "/" + channel) !== destination ||
          !config.discordToken || !config.applicationId || !/^\d+$/.test(allowedId ?? "") ||
          !Number.isFinite(allowedKickoff)))) return end(404);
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
      job = await permit("claim");
      if (!job || now() < job.at || now() >= job.at + 60000) return finish(409, "job_unavailable_or_expired");
      if (job.kind === "discover") {
        stage = "discover";
        const match = mode === "test-chat" && now() >= allowedKickoff ? null : await feed.discover(now());
        const accepted = await permit("plan", inScope(match) ? match : null);
        return finish(accepted ? 204 : 409, accepted ? (inScope(match) && match ? "fixture_planned" : "no_scoped_fixture") : "plan_rejected");
      }
      const f = job.fixture;
      const live = () => now() >= job.at && now() < Math.min(f.at, job.at + 60000);
      if (job.kind !== "xi" || !f || !inScope(f) || job.at !== f.at - job.offset * 60000 || !live()) return finish(409, "invalid_or_expired_xi_job");
      const same = async () => JSON.stringify(await feed.discover(now())) === JSON.stringify(f);
      stage = "fixture_before_search";
      if (!await same()) {
        await permit("changed");
        return finish(422, "fixture_changed_before_search");
      }
      stage = "provider_lineup";
      const xi = await feed.lineup(f);
      if (!xi || !live()) return finish(422, xi ? "lineup_window_expired" : "provider_lineup_invalid");
      // The provider grid alone cannot prove confirmation. Keep non-search slots free.
      if (!searchOffsets.includes(job.offset) || env.NASSR_TEST_SEARCH !== "true" || !config.openai?.apiKey) return finish(204, "search_not_eligible");
      stage = "discord_before_search";
      if (mode === "test-chat" && !(await roomCheck(config, channel, f, fetcher))) {
        await permit("duplicate");
        return finish(204, "duplicate_before_search");
      }
      stage = "search_permit";
      if (!live() || !await permit("search")) return finish(409, "search_permit_unavailable");
      stage = "confirmation";
      let rejection = "confirmation_unavailable";
      const sources = await confirm(f, xi, config.openai.apiKey, fetcher, now, reason => { rejection = reason; });
      if (!sources || !live()) return finish(422, sources ? "confirmation_window_expired" : rejection);
      stage = "fixture_after_search";
      if (!await same()) {
        await permit("changed");
        return finish(422, "fixture_changed_after_search");
      }
      stage = "lineup_after_search";
      if (!sameLineup(await feed.lineup(f), xi)) return finish(422, "lineup_changed_after_search");
      const content = render(f, xi, sources);
      if (content.length > 1900 || content.includes("@") || !live()) return finish(422, "content_invalid_or_late");
      stage = "discord_after_search";
      const send = mode === "test-chat" ? await roomCheck(config, channel, f, fetcher) : null;
      if (mode === "test-chat" && !send) {
        await permit("duplicate");
        return finish(204, "duplicate_after_search");
      }
      stage = "reservation";
      if (!live() || !await permit("reserve") || !live()) return finish(409, "reservation_unavailable");
      stage = "delivery";
      if (send) await send(content);
      return finish(204, send ? "sent" : "dry_run_confirmed");
    } catch { return finish(503, stage + "_error"); }
  };
}
