import { getafeHandler } from "../getafe/bridge.js";
import { nassrHandler } from "../nassr/bridge.js";
import { matchdayHandler } from "../matchday/bridge.js";
import { createPublicKey, verify } from "node:crypto";
import { createServer } from "node:http";
import { completeInteraction, routeInteraction } from "./discord.js";
import { createFollowUpHistory } from "./follow-up.js";
import { createMessageSnapshots } from "./message-snapshots.js";

const MAX_BODY_SIZE = 1024 * 1024;
const SIGNATURE_LIFETIME_SECONDS = 5 * 60;
const ED25519_PUBLIC_KEY_PREFIX = "302a300506032b6570032100";

function respond(res, status, body, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let size = 0;
  const chunks = [];

  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY_SIZE) {
      return null;
    }
    chunks.push(chunk);
  }

  return Buffer.concat(chunks, size);
}

export function createInteractionServer(config, { fetcher = fetch, matchdayClock = Date.now, nassrEnv, getafeEnv } = {}) {
  const publicKey = createPublicKey({
    key: Buffer.from(`${ED25519_PUBLIC_KEY_PREFIX}${config.publicKey}`, "hex"),
    format: "der",
    type: "spki",
  });
  const matchday = matchdayHandler({ ...config, secret: process.env.MATCHDAY_SECRET,
    clock: process.env.MATCHDAY_CLOCK, channel: process.env.DISCORD_MATCHDAY_CHANNEL_ID },
  { fetcher, now: matchdayClock });
  const getafe = getafeHandler(config, { fetcher, now: matchdayClock, env: getafeEnv });
  const nassr = nassrHandler(config, { fetcher, now: matchdayClock, env: nassrEnv });
  const recentJobs = new Map();
  const history = createFollowUpHistory();
  const snapshots = createMessageSnapshots();

  async function handleRequest(req, res) {
    const path = req.url?.split("?", 1)[0];
    if (req.url === "/internal/getafe-2027") return getafe(req, res);
    if (req.url === "/internal/nassr-test") return nassr(req, res);
    if (req.url === "/internal/matchday") return matchday(req, res);
    if (req.method === "GET" && path === "/health") {
      return respond(res, 200, { status: "ok" });
    }
    if (req.method !== "POST" || path !== "/interactions") {
      return respond(res, 404, { error: "Not found." });
    }

    const signature = req.headers["x-signature-ed25519"];
    const timestamp = req.headers["x-signature-timestamp"];
    const now = Math.floor(Date.now() / 1000);
    if (typeof signature !== "string" || !/^[\da-f]{128}$/i.test(signature) ||
        typeof timestamp !== "string" || !/^\d{1,12}$/.test(timestamp) ||
        Math.abs(now - Number(timestamp)) > SIGNATURE_LIFETIME_SECONDS) {
      return respond(res, 401, { error: "Invalid signature." });
    }

    const rawBody = await readBody(req);
    if (!rawBody) {
      return respond(res, 413, { error: "Request too large." }, { connection: "close" });
    }
    const signedData = Buffer.concat([Buffer.from(timestamp), rawBody]);
    if (!verify(null, signedData, publicKey, Buffer.from(signature, "hex"))) {
      return respond(res, 401, { error: "Invalid signature." });
    }

    let interaction;
    try {
      interaction = JSON.parse(rawBody.toString("utf8"));
    } catch {
      return respond(res, 400, { error: "Invalid JSON." });
    }
    if (!interaction || interaction.application_id !== config.applicationId || !Number.isInteger(interaction.type)) {
      return respond(res, 400, { error: "Invalid interaction." });
    }

    const { response, job } = routeInteraction(config, interaction, history, snapshots);
    if (job && (!/^\d{17,20}$/.test(interaction.id) || !interaction.token)) {
      return respond(res, 400, { error: "Invalid interaction." });
    }

    if (job && !recentJobs.has(interaction.id)) {
      recentJobs.set(interaction.id, setTimeout(() => {
        recentJobs.delete(interaction.id);
      }, SIGNATURE_LIFETIME_SECONDS * 2 * 1000).unref());
      res.once("close", () => {
        if (!res.writableFinished) {
          clearTimeout(recentJobs.get(interaction.id));
          recentJobs.delete(interaction.id);
        }
      });
      res.once("finish", () => {
        completeInteraction(config, interaction, job, fetcher, history).catch((error) => {
          console.error("Could not deliver interaction reply:", error.message);
        });
      });
    }

    return respond(res, 200, response);
  }

  return createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      console.error("Could not handle interaction:", error.message);
      if (!res.headersSent && !res.destroyed) {
        respond(res, 500, { error: "Could not handle interaction." });
      }
    });
  });
}
