import { readCalendar } from "./calendar.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { alreadyPosted } from "../src/matchday-lineup.js";
import { fixture, day, minute } from "./fixture.js";
import { inWindow } from "./plan.js";
import { search, authority, official, independent, corroborate } from "./evidence.js";

export async function deliver(f, phase, content, config, permit, fetcher = fetch, now = Date.now) {
  const { guildId, channel, discordToken, applicationId } = config;
  if (![channel, guildId, applicationId].every((x) => /^\d{17,20}$/.test(x)) ||
      !discordToken || content.length > 1900 || /[@<>]/.test(content)) throw Error("Unsafe destination or content");
  const request = async (path, body) => {
    const r = await fetcher("https://discord.com/api/v10" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bot " + discordToken, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!r.ok) throw Error("Discord unavailable");
    return r.json();
  };
  const path = "/channels/" + channel;
  const [room, bot] = await Promise.all([request(path), request("/users/@me")]);
  if (!bot.bot || bot.id !== applicationId || room.id !== channel || room.guild_id !== guildId ||
      room.type !== 0 || !/^real-madrid(?:👑)?$/u.test(room.name)) throw Error("Wrong destination");
  const marker = phase === "xi" ? "Starting XI" : "Full Time";
  const seen = await alreadyPosted(async (before) => {
    const rows = await request(path + "/messages?limit=100" + (before ? "&before=" + before : ""));
    return rows.map((row) => {
      if (row.author?.id === bot.id && !row.content) throw Error("Unreadable bot history");
      const header = row.content?.split("\n")[0] ?? "";
      return { ...row, content: header.includes("Real Madrid") && header.includes(marker) &&
        !header.startsWith("🟡") ? marker : "" };
    });
  }, bot.id, marker, new Date(f.at - 3 * 3600000));
  if (seen || !inWindow(phase, now(), f) || !await permit("send") || !inWindow(phase, now(), f)) return "skip";
  // Intent is permanently consumed before this single POST. Never retry uncertain delivery.
  await request(path + "/messages", { content, nonce: createHash("sha256").update(f.id + ":" + phase).digest("hex").slice(0, 24), enforce_nonce: true,
    allowed_mentions: { parse: [] }, flags: 4 });
  return "sent";
}

export async function run(phase, config, permit, fetcher = fetch, now = Date.now) {
  const ticket = await permit("first");
  if (!ticket) return "idle";
  const f = fixture(ticket.fixture);
  const active = () => phase === "discover" || (f && inWindow(phase, now(), f));
  if (!active()) return "idle";
  if (phase === "discover") {
    const candidate = await readCalendar(fetcher, now()).catch(() =>
      search(phase, independent, config.openai.apiKey, fetcher, null, now()));
    if (!candidate || candidate.at <= now() + 85 * minute || candidate.at > now() + 7 * day ||
        !await permit("second")) {
      console.log("Matchday discover", !candidate ? "missing-lead" : "window-or-permit");
      return "waiting";
    }
    const confirmed = await search(phase, [authority[candidate.competition]], config.openai.apiKey, fetcher, candidate, now());
    if (!confirmed || confirmed.id !== candidate.id || confirmed.at !== candidate.at ||
        confirmed.home !== candidate.home || confirmed.away !== candidate.away) {
      console.log("Matchday discover", confirmed ? "organizer-conflict" : "organizer-unverified");
      return "unverified";
    }
    return await permit("admit", confirmed) ? "scheduled" : "rejected";
  }
  const a = await search(phase, official, config.openai.apiKey, fetcher, f, now());
  if (a?.changed) {
    // The stopped state is durable before either external check. No fallback on disagreement.
    if (!await permit("cancel") || !a.replacement || a.replacement.at <= now()) return "halt";
    const lead = await readCalendar(fetcher, now());
    if (!lead || lead.id !== f.id || lead.home !== f.home || lead.away !== f.away ||
        lead.at !== a.replacement.at || !await permit("verify", lead)) return "halt";
    const verified = await search("discover", [authority[f.competition]], config.openai.apiKey, fetcher, lead, now());
    if (!verified || verified.id !== f.id || verified.home !== f.home || verified.away !== f.away ||
        verified.at !== lead.at || !await permit("move", verified)) return "halt";
    return "rescheduled";
  }
  if (!a || !active() || !await permit("second")) return "waiting";
  const b = await search(phase, independent, config.openai.apiKey, fetcher, f, now());
  if (b?.changed) { await permit("cancel"); return "halt"; }
  const content = corroborate(phase, a, b, f);
  return content ? deliver(f, phase, content, config, permit, fetcher, now) : "unverified";
}

export function matchdayHandler(config, { fetcher = fetch, now = Date.now } = {}) {
  return async (req, res) => {
    const finish = (code) => { res.writeHead(code); res.end(); };
    const key = config.secret;
    const origin = config.clock;
    if (req.method !== "POST" || !key || key.length < 32 ||
        !/^https:\/\/radar-matchday-clock\.[a-z0-9-]+\.workers\.dev$/.test(origin)) return finish(404);
    const auth = Buffer.from(req.headers.authorization ?? "");
    const expected = Buffer.from("Bearer " + key);
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return finish(403);
    const job = req.headers["x-job"];
    const phase = req.headers["x-phase"];
    if (!/^[a-f0-9-]{36}$/.test(job) || !["xi", "ft", "discover"].includes(phase)) return finish(409);
    const permit = async (step, value) => {
      const response = await fetcher(origin + (step === "admit" ? "/admit" : "/claim"), {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(4000),
        body: value && JSON.stringify(value),
        headers: { Authorization: "Bearer " + key, "X-Job": job, "X-Phase": phase, "X-Step": step },
      });
      return response.ok ? response.json() : null;
    };
    try {
      console.log("Matchday", phase, await run(phase, config, permit, fetcher, now));
      finish(204);
    } catch {
      console.error("Matchday check failed", phase);
      finish(503);
    }
  };
}
