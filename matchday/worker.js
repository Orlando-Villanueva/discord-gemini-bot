import { reservePreview, confirmPreview } from "./preview.js";
import { DurableObject } from "cloudflare:workers";
import { admit, begin, claim, fresh, nextSlot } from "./plan.js";

const target = "https://discord-ai-bot-production-8gsboz.laravel.cloud/internal/matchday";
export default {
  async fetch(req, env) {
    const expected = new TextEncoder().encode("Bearer " + env.MATCHDAY_SECRET);
    const auth = new TextEncoder().encode(req.headers.get("authorization") ?? "");
    if (req.method !== "POST" || !env.MATCHDAY_SECRET || env.MATCHDAY_SECRET.length < 32 ||
        auth.length !== expected.length || !crypto.subtle.timingSafeEqual(expected, auth)) return new Response(null, { status: 403 });
    return env.CLOCK.getByName("madrid-men").fetch(req);
  },
};

async function save(tx, state, now) {
  const next = nextSlot(state, now);
  await tx.put("state", state);
  if (next) await tx.setAlarm(Math.max(now + 1000, next.at));
  else await tx.deleteAlarm();
}

export class MatchdayClock extends DurableObject {
  async fetch(req) {
    const path = new URL(req.url).pathname;
    const id = req.headers.get("x-job");
    const phase = req.headers.get("x-phase");
    const step = req.headers.get("x-step");
    const input = ["/preview", "/preview-confirm", "/admit"].includes(path) || (path === "/claim" && ["verify", "move"].includes(step))
      ? await req.json() : null;
    return this.ctx.storage.transaction(async (tx) => {
      const now = Date.now();
      let s = await tx.get("state");
      const deny = () => new Response(null, { status: 409 });
      if (path === "/arm" && !s) {
        s = fresh(now);
        await save(tx, s, now);
      } else if (!s) return deny();
      else if (path === "/preview" || path === "/preview-confirm") {
        const decision = path === "/preview" ? reservePreview(s, input, now) : confirmPreview(s, input, now);
        if (decision === "scheduled") await save(tx, s, now);
        else await tx.put("state", s);
        return Response.json({ decision });
      } else if (path === "/stop") {
        s.enabled = false;
        s.job = null;
        await save(tx, s, now);
      } else if (path === "/claim") {
        if (!claim(s, id, phase, step, now, input)) return deny();
        await save(tx, s, now);
        return Response.json({ fixture: s.records[s.job.key]?.f ?? null });
      } else if (path === "/admit") {
        if (!s.enabled || s.job?.id !== id || s.job.phase !== "discover" || s.job.step !== "admit" ||
            now >= s.job.started + 110000 || !admit(s, input, now)) return deny();
        s.job.step = "spent";
        await save(tx, s, now);
      } else if (!["/status", "/arm"].includes(path)) return deny();
      return Response.json({ enabled: s.enabled, alarm: await tx.getAlarm(), active: s.records[s.active] ?? null });
    });
  }

  async alarm() {
    const job = await this.ctx.storage.transaction(async (tx) => {
      const s = await tx.get("state");
      if (!s?.enabled) return;
      const now = Date.now();
      const job = begin(s, now, crypto.randomUUID());
      await save(tx, s, now);
      return job;
    });
    if (!job) return;
    const response = await fetch(target, {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(100000),
      headers: { Authorization: "Bearer " + this.env.MATCHDAY_SECRET, "X-Job": job.id, "X-Phase": job.phase },
    });
    console.log("Matchday", job.phase, response.status);
  }
}
