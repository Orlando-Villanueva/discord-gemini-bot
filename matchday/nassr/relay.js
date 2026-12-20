import { timingSafeEqual } from "node:crypto";
import { agree, destination, enabled } from "./pilot.js";
import { handleAlarm } from "./delivery.js";
import { readPair } from "./sources.js";
import { clock, kickoff, slots, xiReady } from "./window.js";

export function pilotHandler(env, transport, now) {
  return async (req, res) => {
    const end = status => res.writeHead(status).end();
    const config = destination(env);
    const key = env.AL_NASSR_SECRET;
    if (req.method !== "POST" || req.headers["transfer-encoding"] || Number(req.headers["content-length"] ?? 0) !== 0 ||
        !enabled(config) || !key || key.length < 32 || key === env.MATCHDAY_SECRET ||
        env.AL_NASSR_SOURCE_APPROVAL !== "afc-sportsmole-2683601" || !env.DISCORD_TOKEN ||
        !/^\d{17,20}$/.test(env.DISCORD_CLIENT_ID)) return end(404);
    const authorization = req.headers.authorization ?? "";
    const expected = Buffer.from("Bearer " + key);
    if (Buffer.byteLength(authorization) !== expected.length ||
        !timingSafeEqual(Buffer.from(authorization), expected)) return end(403);
    const token = req.headers["x-job"];
    const slot = slots.find(s => String(s.at) === req.headers["x-slot"]);
    if (!slot || (slot.phase === "xi" && !xiReady) || !/^[0-9a-f-]{36}$/.test(token) ||
        now() < slot.at || now() >= slot.at + 60000) return end(409);
    const permit = async action => {
      if (now() >= slot.at + 60000) return false;
      const response = await transport(clock + "/" + action, { method: "POST", redirect: "error",
        headers: { authorization, "x-job": token, "x-slot": String(slot.at) }, signal: AbortSignal.timeout(4000) });
      return response.status === 204 && now() < slot.at + 60000;
    };
    try {
      if (!await permit("claim")) return end(409);
      const rows = await readPair("2683601", slot.phase, transport, now);
      const f = agree(rows, now());
      if (!f || f.at !== kickoff || f.home !== "Al Nassr" || f.away !== "Al Wasl" ||
          f.competition !== "AFC Champions League Elite" || f.stage !== "league" || f.round !== 3 ||
          now() >= slot.at + 60000) return end(422);
      // Only this validated snapshot is local. The clock owns both durable permits.
      const record = { f, sources: rows.map(r => r.url), used: { xi: 0, ft: 0 }, sent: {}, last: -Infinity, retired: [] };
      const state = { ...config, active: f.id, records: { [f.id]: record } };
      const store = { read: () => state, transaction: action => action(state) };
      const result = await handleAlarm({ authorization, env, transport, store, now, lookup: () => rows,
        reserve: () => permit("reserve") });
      console.log("Al Nassr", slot.phase, result);
      return end(result === "sent" || result === "duplicate" ? 204 : 422);
    } catch { return end(503); }
  };
}
