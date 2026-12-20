import { createHash, timingSafeEqual } from "node:crypto";
import { alreadyPosted } from "../../src/matchday-lineup.js";
import { reconcile, destination, enabled, namespace, next, tick } from "./pilot.js";
import { afcUrl } from "./afc.js";

import { minute } from "../fixture.js";

// Production uses remote clock permits. Offline simulations supply their own store and transport.
// The trigger provides no content, URLs, channel, time or fixture data.
export async function handleAlarm({ authorization, env, store, transport, now = Date.now, lookup, reserve = async () => true }) {
  const config = destination(env);
  const secret = env.AL_NASSR_SECRET;
  if (!enabled(config) || !secret || secret.length < 32 || secret === env.MATCHDAY_SECRET ||
      !env.DISCORD_TOKEN || !/^\d{17,20}$/.test(env.DISCORD_CLIENT_ID)) return "disabled";
  const provided = Buffer.from(authorization ?? "");
  const expected = Buffer.from("Bearer " + secret);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) return "forbidden";
  const state = await store.read();
  if (state?.records?.[state.active]?.sources?.[0] !== afcUrl("2683601")) return "idle";
  if (state.channel !== config.channel || state.guild !== config.guild) return "wrong-channel";
  const slot = next(state, now());
  if (!slot || slot.at > now() || !state.active.startsWith(namespace + ":")) return "idle";
  const { phase } = slot;
  const f = state.records[state.active].f;
  const request = async (path, body) => {
    const res = await transport("https://discord.com/api/v10" + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(4000),
      headers: { Authorization: "Bot " + env.DISCORD_TOKEN, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    if (!res.ok) throw Error("Discord request failed");
    return res.json();
  };
  const path = "/channels/" + config.channel;
  const room = await request(path);
  if (room.id !== config.channel || room.guild_id !== config.guild || room.type !== 0 ||
      !/^real-madrid(?:👑)?$/u.test(room.name)) return "wrong-channel";
  const bot = await request("/users/@me");
  if (!bot.bot || bot.id !== env.DISCORD_CLIENT_ID) return "wrong-bot";
  const marker = { xi: "Starting XI", ft: "Full Time", preview: "Matchday" }[phase];
  const seen = await alreadyPosted(async before => {
    const page = await request(path + "/messages?limit=100" + (before ? "&before=" + before : ""));
    return page.map(row => {
      if (row.author?.id === bot.id && !row.content) throw Error("Incomplete history");
      const line = row.content?.split("\n")[0] ?? "";
      return { ...row, content: line.startsWith("🟡") && line.includes("Al Nassr") && line.includes(marker) ? marker : "" };
    });
  }, bot.id, marker, new Date(f.at - 12 * 60 * minute));
  if (seen) return "duplicate";
  const same = s => s.channel === config.channel && s.guild === config.guild && s.active === f.id && s.records[s.active]?.f.at === f.at &&
    next(s, now())?.at === slot.at && next(s, now())?.phase === phase;
  const reserved = await store.transaction(s => {
    if (!same(s) || s.lookup === slot.at) return false;
    s.lookup = slot.at;
    return true;
  });
  if (!reserved) return "idle";
  let rows = [];
  try { rows = await lookup("2683601", phase); } catch { rows = []; }
  const message = await store.transaction(s => {
    if (!same(s) || s.lookup !== slot.at) return null;
    if (phase === "preview" && (reconcile(s, rows, now()) !== "accepted" || !same(s))) return null;
    return tick(s, config, room, now(), rows);
  });
  if (!message) return "unverified";
  const { key, ...body } = message;
  if (!await reserve()) return "denied";
  if (now() >= slot.at + (phase === "preview" ? 5 : 1) * minute) return "expired";
  await request(path + "/messages", { ...body, enforce_nonce: true,
    nonce: createHash("sha256").update(key).digest("hex").slice(0, 24) });
  return "sent";
}

// The clock owns the reservation. No network operations run in the transaction.
export function clockStore(storage) {
  return {
    read: () => storage.get(namespace),
    transaction: action => storage.transaction(async tx => {
      const state = await tx.get(namespace);
      if (!state) return false;
      const result = action(state);
      await tx.put(namespace, state);
      return result;
    }),
  };
}

// Offline harness only. Even an authenticated caller cannot supply a payload or select a target.
export async function alarmRequest(request, dependencies) {
  const url = new URL(request.url);
  if (url.pathname !== "/internal/al-nassr" || url.search || request.method !== "POST" || request.body)
    return new Response(null, { status: 404 });
  const result = await handleAlarm({ ...dependencies, authorization: request.headers.get("authorization") });
  return new Response(result, { status: result === "forbidden" ? 403 : result === "disabled" ? 404 : 200 });
}
