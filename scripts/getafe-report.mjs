import { readFileSync } from "node:fs";
import { compare } from "../getafe/report.js";

const state = JSON.parse(readFileSync(0, "utf8"));
const observations = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : {};
console.log(JSON.stringify(compare(state, observations), null, 2));
