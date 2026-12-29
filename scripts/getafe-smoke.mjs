// Local workerd only. Intercept the production callback before it leaves Miniflare.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Miniflare } from "miniflare";
import { origin, slots } from "../getafe/clock.js";

const path = "getafe/clock.js";
const source = readFileSync(path, "utf8").replace("const now = Date.now();",
  "const now = Date.now() - " + Date.now() + " + " + (slots[0] - 2000) + ";")
  .replace("Math.max(at, now + 500)", "Date.now() + Math.max(100, at - now)");
const secret = "mock-secret-only".repeat(3);
const call = (action, token = "") => mf.dispatchFetch(origin + "/" + action, { method: "POST",
  headers: { authorization: "Bearer " + secret, "x-job": token } });
const mf = new Miniflare({
  modules: [{ type: "ESModule", path: "getafe/worker.js" }, { type: "ESModule", path, contents: source }], compatibilityDate: "2025-10-01",
  bindings: { GETAFE_SECRET: secret }, durableObjects: { GETAFE: { className: "GetafeClock", useSQLite: true } },
  outboundService: async req => {
    const token = req.headers.get("x-job");
    assert.ok(req.url.endsWith("/internal/getafe-2027"));
    assert.equal((await (await call("claim", token)).json()).at, slots[0]);
    assert.equal((await call("claim", token)).status, 409);
    assert.equal((await call("search", token)).status, 204);
    assert.equal((await call("reserve", token)).status, 204);
    assert.equal((await call("reserve", token)).status, 409);
    return Response.json({ status: "intercepted" });
  },
});
try {
  assert.equal((await call("arm")).status, 204);
  let state;
  for (let i = 0; i < 60; i++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    state = await (await call("status")).json();
    if (state.attempts[0]?.result) break;
  }
  assert.equal(state.attempts[0].result.status, "intercepted");
  assert.equal(state.searches, 1);
  assert.equal(state.next, null);
  assert.equal((await call("arm")).status, 409);
  assert.equal((await call("stop")).status, 204);
  console.log("PASS local SQLite alarm, single claim, replay denial, permanent reservation, stop");
} finally { await mf.dispose(); }
