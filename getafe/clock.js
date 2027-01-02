export const kickoff = Date.parse("2027-01-03T15:15:00Z");
export const origin = "https://radar-getafe-2027.orlandovillanueva11.workers.dev";
const target = "https://discord-ai-bot-production-8gsboz.laravel.cloud/internal/getafe-2027";
export const slots = [40, 25, 10].map(minutes => kickoff - minutes * 60000);
export const live = (at, now) => slots.includes(at) && now >= at && now < at + 60000;
export const next = (s, now) => s.enabled && !s.done ?
  slots.find(at => at > s.last && now < at + 60000) ?? null : null;

export default {
  fetch(req, env) {
    const encode = s => new TextEncoder().encode(s);
    const auth = encode(req.headers.get("authorization") ?? "");
    const expected = encode("Bearer " + env.GETAFE_SECRET);
    if (!env.GETAFE_SECRET || env.GETAFE_SECRET.length < 32 || req.method !== "POST" ||
        auth.length !== expected.length || !crypto.subtle.timingSafeEqual(auth, expected))
      return new Response(null, { status: 403 });
    return env.GETAFE.getByName("getafe-2027").fetch(req);
  },
};

export class GetafeClock {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  async update(fn) {
    return this.storage.transaction(async tx => {
      const now = Date.now();
      const s = await tx.get("pilot") ?? { last: 0, enabled: false, attempts: [], searches: 0 };
      const result = fn(s, now);
      await tx.put("pilot", s);
      const at = next(s, now);
      if (at) await tx.setAlarm(Math.max(at, now + 500));
      else await tx.deleteAlarm();
      return result;
    });
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    const ok = () => new Response(null, { status: 204 });
    const fail = () => new Response(null, { status: 409 });
    if (path === "/status") {
      const s = await this.storage.get("pilot") ?? { enabled: false };
      const { job, ...publicState } = s;
      return Response.json({ ...publicState, next: next(s, Date.now()) });
    }
    return this.update((s, now) => {
      if (path === "/arm" && !s.done && now < slots[0]) {
        s.enabled = true;
        return ok();
      }
      if (path === "/stop") {
        s.enabled = false;
        delete s.job;
        return ok();
      }
      const j = s.job;
      if (!s.enabled || s.done || !j || !live(s.last, now) || j.token !== req.headers.get("x-job")) return fail();
      if (path === "/claim" && !j.claimed) {
        j.claimed = true;
        return Response.json({ at: s.last });
      }
      if (!j.claimed) return fail();
      if (path === "/search" && !j.search && s.searches < 2) {
        j.search = true;
        s.searches++;
        return ok();
      }
      if (path === "/duplicate" || (path === "/reserve" && j.search)) {
        s.done = path.slice(1);
        s.enabled = false;
        delete s.job;
        return ok();
      }
      return fail();
    });
  }

  async alarm() {
    const job = await this.update((s, now) => {
      const at = next(s, now);
      if (!live(at, now)) return null;
      s.last = at;
      s.attempts.push({ at });
      return s.job = { token: crypto.randomUUID(), at };
    });
    if (!job) return;
    let result;
    try {
      const r = await fetch(target, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(59000),
        headers: { authorization: "Bearer " + this.env.GETAFE_SECRET, "x-job": job.token } });
      result = r.ok ? await r.json() : { status: r.status };
    } catch { result = { status: "unknown" }; }
    await this.update(s => {
      s.attempts.find(a => a.at === job.at).result = result;
      if (s.job?.token === job.token) delete s.job;
      if (s.last === slots.at(-1)) s.enabled = false;
    });
  }
}
