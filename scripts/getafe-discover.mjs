// Free fixture query only, using the existing local Keychain item.
import { execFileSync } from "node:child_process";
import { feed, match } from "../getafe/feed.js";
const key = execFileSync("/usr/bin/security", [
  "find-generic-password", "-s", "Radar Highlightly API", "-a", "Orlando", "-w",
], { encoding: "utf8" }).trim();
if (!await feed(key, fetch).current()) throw Error("No unique matching fixture");
console.log("Highlightly 1336504794 · La Liga 119924 · Real Madrid vs Getafe", match.kickoffUTC);
