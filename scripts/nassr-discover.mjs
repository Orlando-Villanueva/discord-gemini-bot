// Free fixture lookup only. Never loads Discord or OpenAI configuration.
import { execFileSync } from "node:child_process";
import { provider } from "../nassr/feed.js";
const date = process.argv[2];
if (date && !/^20\d\d-\d\d-\d\d$/.test(date)) throw Error("Use YYYY-MM-DD");
const key = process.env.HIGHLIGHTLY_API_KEY || execFileSync("/usr/bin/security", [
  "find-generic-password", "-s", "Radar Highlightly API", "-a", "Orlando", "-w",
], { encoding: "utf8" }).trim();
const f = await provider(key, fetch).discover(Date.now(), date);
console.log(f ? { ...f, kickoffUTC: new Date(f.at).toISOString() } : "No unique supported upcoming fixture");
