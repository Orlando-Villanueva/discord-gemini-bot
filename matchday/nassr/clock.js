import { DurableObject } from "cloudflare:workers";
import { pending } from "./window.js";

const target = "https://discord-ai-bot-production-8gsboz.laravel.cloud/internal/al-nassr";
export default {
  fetch(req, env) {
    const key = env.AL_NASSR_SECRET;
    const encode = value => new TextEncoder().encode(value);
    const auth = encode(req.headers.get("authorization") ?? "");
    const expected = encode("Bearer " + key);
    if (req.method !== "POST" || req.headers.has("transfer-encoding") || Number(req.headers.get("content-length")) !== 0 || !key || key.length < 32 ||
        auth.length !== expected.length || !crypto.subtle.timingSafeEqual(auth, expected))
      return new Response(null, { status: 403 });
    return env.NASSR_CLOCK.getByName("al-nassr-2683601").fetch(req);
  },
};

async function save(tx, s, now) {
  const slot = pending(s, now);
  await tx.put("pilot", s);
  if (slot) await tx.setAlarm(Math.max(now + 100, slot.at));
  else await tx.deleteAlarm();
}

export class PilotClock extends DurableObject {
  async fetch(req) {
    return this.ctx.storage.transaction(async tx => {
      const now = Date.now();
      const path = new URL(req.url).pathname;
      const s = await tx.get("pilot") ?? { enabled: false, last: 0, sent: {} };
      if (path === "/status") return Response.json({ next: pending(s, now), sent: s.sent, stopped: !!s.stopped });
      if (path === "/stop") {
        s.enabled = false;
        s.stopped = true;
        delete s.job;
      } else if (path === "/arm") {
        if (s.stopped || !pending({ ...s, enabled: true }, now)) return new Response(null, { status: 409 });
        s.enabled = true;
      } else {
        const job = s.job;
        if (!s.enabled || !job || String(job.at) !== req.headers.get("x-slot") || job.token !== req.headers.get("x-job") || now >= job.at + 60000 ||
            s.sent[job.phase]) return new Response(null, { status: 409 });
        if (path === "/claim" && !job.claimed) job.claimed = true;
        else if (path === "/reserve" && job.claimed) s.sent[job.phase] = true;
        else return new Response(null, { status: 409 });
      }
      await save(tx, s, now);
      return new Response(null, { status: 204 });
    });
  }

  async alarm() {
    const job = await this.ctx.storage.transaction(async tx => {
      const s = await tx.get("pilot");
      if (!s?.enabled) return;
      const now = Date.now();
      const slot = pending(s, now);
      if (slot && slot.at <= now) {
        s.last = slot.at;
        s.job = { ...slot, token: crypto.randomUUID() };
      }
      // Advance before I/O. A lost ACK may skip a post, never repeat an attempt.
      await save(tx, s, now);
      return slot && slot.at <= now ? s.job : null;
    });
    if (!job) return;
    try {
      const response = await fetch(target, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(45000),
        headers: { authorization: "Bearer " + this.env.AL_NASSR_SECRET, "x-job": job.token, "x-slot": String(job.at) } });
      console.log("Al Nassr", job.phase, response.status);
    } catch { console.warn("Al Nassr bridge unavailable"); }
  }
}
