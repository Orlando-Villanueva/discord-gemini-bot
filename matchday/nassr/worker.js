// Local workerd harness only. No public routes, credentials or network transport.
import { DurableObject } from "cloudflare:workers";
import { namespace, enabled, reconcile, next, tick } from "./pilot.js";

export default {
  fetch(request, env) {
    if (env.MODE !== "offline-replay" || request.method !== "POST") return new Response(null, { status: 404 });
    return env.NASSR_CLOCK.getByName(namespace).fetch(request);
  },
};

export class NassrClock extends DurableObject {
  async fetch(request) {
    const { config, room, now, rows, action, samples } = await request.json();
    if (!enabled(config) || !Number.isSafeInteger(now)) return new Response(null, { status: 403 });
    return this.ctx.storage.transaction(async tx => {
      const state = await tx.get(namespace) ?? { records: {} };
      if (state.channel && (state.channel !== config.channel || state.guild !== config.guild))
        return new Response(null, { status: 409 });
      if (action === "inspect") return Response.json(state.deliveries ?? []);
      if (state.now > now) return new Response(null, { status: 409 });
      Object.assign(state, { now, channel: config.channel, guild: config.guild });
      const decision = action === "discover" ? reconcile(state, rows, now) : null;
      const message = action === "tick" ? tick(state, config, room, now, rows) : null;
      const alarm = next(state, now);
      if (decision === "accepted" && samples && !state.playback && alarm) {
        state.playback = { samples, config, room };
        await tx.setAlarm(Date.now() + 100);
      }
      await tx.put(namespace, state);
      return Response.json({ decision, alarm, message });
    });
  }

  async alarm() {
    if (this.env.MODE !== "offline-replay") return;
    await this.ctx.storage.transaction(async tx => {
      const state = await tx.get(namespace);
      if (!state?.playback) return;
      const { config, room, samples } = state.playback;
      const slot = next(state, state.now);
      if (!slot) return;
      state.now = slot.at;
      const message = tick(state, config, room, slot.at, samples[slot.phase]);
      if (message) (state.deliveries ??= []).push({ phase: slot.phase, at: slot.at, message });
      const following = next(state, state.now);
      if (following && following.at > slot.at) await tx.setAlarm(Date.now() + 100);
      await tx.put(namespace, state);
    });
  }
}
