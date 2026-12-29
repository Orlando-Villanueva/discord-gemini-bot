// For approved operations only. Read the dedicated secret from secure stdin.
import { readFileSync } from "node:fs";
import { origin } from "../getafe/clock.js";
const action = process.argv[2];
if (!["status", "arm", "stop"].includes(action) || process.stdin.isTTY) throw Error("Use secure stdin and status, arm or stop");
const key = readFileSync(0, "utf8").trim();
if (!/^[a-zA-Z0-9_-]{32,128}$/.test(key)) throw Error("Invalid secret");
const response = await fetch(origin + "/" + action, {
  method: "POST", headers: { authorization: "Bearer " + key }, redirect: "error", signal: AbortSignal.timeout(8000),
});
if (!response.ok) throw Error("Clock HTTP " + response.status);
console.log(action === "status" ? JSON.stringify(await response.json()) : response.status);
