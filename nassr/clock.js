const minute = 60000;
const day = 1440 * minute;
// Highlightly starts at T−40 and refreshes about every 15 minutes.
export const searchOffsets = [40, 30, 25, 15, 10, 5];
export const offsets = [80, 65, ...searchOffsets];
export const origin = "https://radar-nassr-test.orlandovillanueva11.workers.dev";
const target = "https://discord-ai-bot-production-8gsboz.laravel.cloud/internal/nassr-test";

export function next(s, now) {
  if (!s.enabled) return null;
  const scan = { at: s.scan, kind: "discover" };
  const f = s.fixture;
  if (!f || s.records[f.key]?.done) return scan;
  for (const offset of offsets) {
    const at = f.at - offset * minute;
    if (at <= s.last || now >= at + minute) continue;
    return at <= scan.at + 2 * minute ? { at, kind: "xi", offset, fixture: f } : scan;
  }
  return scan;
}

export function advance(s, now) {
  const slot = next(s, now);
  if (!slot || slot.at > now) return null;
  if (slot.kind === "discover") {
    // Three daily rechecks plus the initial arm. Never replay missed scans.
    s.scan = [3, 9, 13, 27].map(h => Math.floor(now / day) * day + h * 3600000).find(at => at > now);
    slot.at = now;
    for (const [key, r] of Object.entries(s.records)) if (r.at < now - 400 * day) delete s.records[key];
  } else {
    // Leave the job valid for the entire minute even when a scan was also due.
    s.scan = Math.max(s.scan, slot.at + 2 * minute);
    s.last = slot.at;
  }
  s.job = { ...slot, token: crypto.randomUUID() };
  return s.job;
}

export default {
  fetch(req, env) {
    const key = env.NASSR_TEST_SECRET;
    const encode = s => new TextEncoder().encode(s);
    const auth = encode(req.headers.get("authorization") ?? "");
    const expected = encode("Bearer " + key);
    if (!key || key.length < 32 || req.method !== "POST" || auth.length !== expected.length ||
        !crypto.subtle.timingSafeEqual(auth, expected)) return new Response(null, { status: 403 });
    return env.NASSR_TEST.getByName("nassr-test").fetch(req);
  },
};

export class NassrClock {
  constructor(ctx, env) {
    this.storage = ctx.storage;
    this.env = env;
  }

  async update(fn) {
    return this.storage.transaction(async tx => {
      const now = Date.now();
      const s = await tx.get("clock") ?? { enabled: false, records: {}, last: 0 };
      const result = fn(s, now);
      await tx.put("clock", s);
      const slot = next(s, now);
      if (slot) await tx.setAlarm(Math.max(slot.at, now + 500));
      else await tx.deleteAlarm();
      return result;
    });
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    const fail = () => new Response(null, { status: 409 });
    const ok = () => new Response(null, { status: 204 });
    const plan = path === "/plan" ? await req.json() : null;
    return this.update((s, now) => {
      if (path === "/status") return Response.json({ enabled: s.enabled, next: next(s, now),
        fixture: s.fixture, record: s.records[s.fixture?.key] });
      if (path === "/arm") {
        if (!s.enabled) Object.assign(s, { enabled: true, scan: now, fixture: null });
        return ok();
      }
      if (path === "/stop") {
        s.enabled = false;
        delete s.job;
        return ok();
      }
      const j = s.job;
      if (!s.enabled || !j || j.token !== req.headers.get("x-job") || now >= j.at + minute) return fail();
      if (path === "/claim" && !j.claimed) {
        j.claimed = true;
        return Response.json({ kind: j.kind, at: j.at, offset: j.offset, fixture: j.fixture });
      }
      if (!j.claimed) return fail();
      if (j.kind === "discover" && path === "/plan") {
        if (plan && (!/^[0-9]+-\d{4}-[a-z0-9]+-\d+-\d+$/.test(plan.key) ||
            !Number.isSafeInteger(plan.at) || plan.at <= now || plan.at > now + day)) return fail();
        s.fixture = plan;
        if (plan) {
          const r = s.records[plan.key] ??= { searches: 0 };
          r.at = plan.at;
        }
        delete s.job;
        return ok();
      }
      if (j.kind !== "xi" || now >= j.fixture.at) return fail();
      const record = s.records[j.fixture.key];
      if (record.done) return fail();
      if (path === "/search" && searchOffsets.includes(j.offset) && !j.searched && record.searches < 2) {
        j.searched = true;
        record.searches++;
        return ok();
      }
      if (path === "/reserve" && j.searched) {
        record.done = true;
        delete s.job;
        return ok();
      }
      if (path === "/duplicate") {
        record.done = true;
        delete s.job;
        return ok();
      }
      if (path === "/changed") {
        s.fixture = null;
        s.scan = now + minute;
        delete s.job;
        return ok();
      }
      return fail();
    });
  }

  async alarm() {
    const job = await this.update(advance);
    if (!job) return;
    try {
      const res = await fetch(target, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(55000),
        headers: { authorization: "Bearer " + this.env.NASSR_TEST_SECRET, "x-job": job.token } });
      console.log("Nassr test", job.kind, res.status);
    } catch { console.warn("Nassr test callback unavailable"); }
  }
}
