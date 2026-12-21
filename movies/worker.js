// One shared ledger across scheduled processes, restarts and deployments.
export default {
  async fetch(request, env) {
    if (request.method !== "POST" || !env.MOVIE_LEDGER_SECRET ||
        request.headers.get("Authorization") !== "Bearer " + env.MOVIE_LEDGER_SECRET) {
      return new Response(null, { status: 403 });
    }
    const id = env.DELIVERIES.idFromName("movies");
    return env.DELIVERIES.get(id).fetch(request);
  },
};

export class MovieDeliveries {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    const { action, key, owner, messageId } = await request.json();
    if (!/^(secret-wars|spider-verse)-\d{4}-\d{2}-\d{2}$/.test(key) ||
        !/^[a-f0-9-]{36}$/.test(owner) || !["claim", "sent", "release"].includes(action) ||
        (action === "sent" && !/^\d{17,20}$/.test(messageId))) {
      return new Response(null, { status: 400 });
    }
    const status = await this.storage.transaction(async (tx) => {
      const existing = await tx.get(key);
      if (existing?.messageId) return "sent";
      if (action === "claim") {
        if (existing) return "pending";
        await tx.put(key, { owner });
        return "claimed";
      }
      if (existing?.owner !== owner) return "conflict";
      if (action === "release") {
        await tx.delete(key);
        return "released";
      }
      await tx.put(key, { owner, messageId });
      return "sent";
    });
    return Response.json({ status });
  }
}
