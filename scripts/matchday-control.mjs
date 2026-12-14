// Keep secrets out of shell arguments. Read an owner-only JSON file from stdin.
import { readFileSync } from "node:fs";
const [action, origin] = process.argv.slice(2);
if (!["status", "arm", "stop"].includes(action) ||
    !/^https:\/\/radar-matchday-clock\.[a-z0-9-]+\.workers\.dev$/.test(origin)) throw Error("Invalid action or origin");
const { MATCHDAY_SECRET } = JSON.parse(readFileSync(0, "utf8"));
if (!MATCHDAY_SECRET || MATCHDAY_SECRET.length < 32) throw Error("Missing matchday secret");
const res = await fetch(origin + "/" + action, { method: "POST", redirect: "error",
  signal: AbortSignal.timeout(10000), headers: { Authorization: "Bearer " + MATCHDAY_SECRET } });
if (!res.ok) throw Error("Clock HTTP " + res.status);
const { enabled, alarm, active } = await res.json();
console.log({ enabled, alarm: alarm && new Date(alarm).toISOString(), active });
