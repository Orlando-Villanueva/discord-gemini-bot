import worker, { MovieDeliveries } from "../movies/worker.js";
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { movies, milestone, payload, runMovies } from "../src/movies.js";

const [avengers, spider] = movies;
const guild = "11111111111111111";
const channel = "22222222222222222";
const morning = () => new Date("2027-06-17T13:00Z");

for (const [movie, first, count, firstDay] of [
  [avengers, "2027-01-01", 51, 350],
  [spider, "2026-12-25", 39, 175],
]) {
  test(movie.title + " calendar", () => {
    const marks = new Map();
    for (let time = Date.parse("2026-12-23"); time < Date.parse("2028-02-01"); time += 86400000) {
      const date = new Date(time).toISOString().slice(0, 10);
      const label = milestone(movie, date);
      if (label) marks.set(date, label);
    }
    assert.equal(marks.size, count);
    assert.equal([...marks.keys()][0], first);
    assert.equal([...marks.keys()].at(-1), movie.release);
    assert.equal(marks.get(first), firstDay + " days");
    const dateAt = (days) => new Date(Date.parse(movie.release) - days * 86400000).toISOString().slice(0, 10);
    for (let days = firstDay; days >= 100; days -= 25) {
      assert.ok(marks.get(dateAt(days)).split(" / ").includes(days + " days"));
    }
    for (let days = 90; days >= 50; days -= 10) {
      assert.ok(marks.get(dateAt(days)).split(" / ").includes(days + " days"));
    }
    for (const days of [42, 35, 28]) assert.ok(marks.get(dateAt(days)).split(" / ").includes(days / 7 + " weeks"));
    for (let n = 1; n <= movie.months; n++) {
      const mark = new Date(movie.release);
      mark.setUTCMonth(mark.getUTCMonth() - n);
      assert.ok(marks.get(mark.toISOString().slice(0, 10)).split(" / ").includes(n === 1 ? "One month" : n + " months"));
    }
    for (let n = 0; n <= 21; n++) {
      const date = dateAt(n);
      assert.equal(marks.get(date), ({ 21: "Three weeks", 14: "Two weeks", 7: "One week", 1: "Tomorrow", 0: "In theaters today" })[n] ?? n + " days");
    }
    for (const days of [351, 349, 101, 99, 89, 49, 41, 27, 22, -1]) {
      assert.equal(milestone(movie, dateAt(days)), undefined);
    }
  });
}

test("same-date marks combine for one movie; neighboring marks remain separate", () => {
  assert.equal(milestone(avengers, "2027-03-17"), "9 months / 275 days");
  assert.equal(milestone(avengers, "2027-02-17"), "10 months");
  assert.equal(milestone(avengers, "2027-02-20"), "300 days");
  assert.equal(milestone(spider, "2027-01-18"), "5 months");
  assert.equal(milestone(spider, "2027-01-19"), "150 days");
});

test("combined Toronto milestone keeps one movie/date nonce across retries", async (t) => {
  const { request, posts } = setup(t);
  for (const time of ["12:59", "13:00", "13:15"]) {
    await runMovies(["--send"], () => new Date("2027-03-17T" + time + "Z"), request);
    assert.equal(posts.length, time === "12:59" ? 0 : 1);
  }
  assert.match(posts[0].content, /9 months \/ 275 days/);
  assert.equal(posts[0].nonce, "secret-wars-2027-03-17");
  assert.equal(posts[0].embeds[0].image.url, avengers.logo);
});

test("poster choice is scoped to one date and movie, with text fallback", () => {
  const movie = { ...spider, posters: { "2027-06-17": "https://example.org/poster.jpg" } };
  assert.equal(payload(movie, "2027-06-17", "Tomorrow").embeds[0].image.url, movie.posters["2027-06-17"]);
  assert.equal(payload(movie, movie.release, "Today").embeds[0].image.url, spider.logo);
  const text = payload({ ...movie, logo: null }, movie.release, "Today");
  assert.deepEqual(text.embeds, []);
  assert.ok(text.content.includes(spider.title));
});

const app = "33333333333333333";
const ledger = "https://ledger.example.org";
function setup(t) {
  for (const [key, value] of Object.entries({
    DISCORD_TOKEN: "fake", DISCORD_GUILD_ID: guild, DISCORD_MOVIE_CHANNEL_ID: channel,
    DISCORD_CLIENT_ID: app, MOVIE_LEDGER_URL: ledger, MOVIE_LEDGER_SECRET: "test",
    SECRET_WARS_ENABLED: "true", SPIDER_VERSE_ENABLED: "true",
  })) {
    const old = process.env[key];
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
    process.env[key] = value;
  }
  const records = new Map();
  let queue = Promise.resolve();
  const storage = {
    transaction(fn) {
      queue = queue.then(() => fn({
        get: (key) => records.get(key),
        put: (key, value) => records.set(key, value),
        delete: (key) => records.delete(key),
      }));
      return queue;
    },
  };
  const env = {
    MOVIE_LEDGER_SECRET: "test",
    DELIVERIES: { idFromName: (name) => name, get: () => new MovieDeliveries({ storage }) },
  };
  const posts = [];
  const destination = { id: channel, type: 0, guild_id: guild };
  const request = async (url, options) => {
    if (url === ledger) return worker.fetch(new Request(url, options), env);
    assert.equal(options.headers.Authorization, "Bot fake");
    if (url.endsWith("/users/@me")) return Response.json({ id: app, bot: true });
    if (url.endsWith("/channels/" + channel)) return Response.json(destination);
    assert.equal(options.method, "POST");
    assert.ok(url.endsWith("/channels/" + channel + "/messages"));
    posts.push(JSON.parse(options.body));
    return Response.json({ id: "44444444444444444" });
  };
  return { records, posts, destination, request };
}

test("separate sends survive edits, deletion, concurrent runs and later retries", async (t) => {
  const { request, posts, records } = setup(t);
  process.env.SPIDER_VERSE_ENABLED = "false";
  await Promise.all(Array.from({ length: 4 }, () => runMovies(["--send"], morning, request)));
  assert.equal(posts.length, 1);
  assert.ok(posts[0].content.includes(avengers.title));
  assert.equal(records.get(posts[0].nonce).messageId, "44444444444444444");
  posts[0].content = "edited";
  process.env.SPIDER_VERSE_ENABLED = "true";
  await runMovies(["--send"], morning, request);
  assert.equal(posts.length, 2);
  assert.ok(posts[1].content.includes("Tomorrow"));
  assert.notEqual(posts[0].nonce, posts[1].nonce);
  for (const post of posts) {
    assert.ok(post.enforce_nonce && post.nonce.length <= 25);
    assert.deepEqual(post.allowed_mentions, { parse: [] });
  }
  posts.length = 0;
  await runMovies(["--send"], () => new Date("2027-06-17T13:15Z"), request);
  assert.equal(posts.length, 0);
});

test("100 messages, unrelated matching titles and empty channels require no history reads", async (t) => {
  const { request, posts } = setup(t);
  let reads = 0;
  const history = Array(100).fill({ author: { id: app }, timestamp: morning().toISOString(),
    content: "**Avengers: Secret Wars**\nAn unrelated answer" });
  await runMovies(["--send"], morning, (url, options) => {
    if (url.includes("/messages") && options.method === "GET") {
      reads++;
      return Response.json(url.includes("before=") ? [] : history);
    }
    return request(url, options);
  });
  assert.equal(reads, 0);
  assert.equal(posts.length, 2);
});

test("wrong sender, guild, channel or ledger secret fails before reservation", async (t) => {
  const { request, posts, records, destination } = setup(t);
  process.env.DISCORD_CLIENT_ID = guild;
  await assert.rejects(runMovies(["--send"], morning, request), /Unexpected movie sender/);
  process.env.DISCORD_CLIENT_ID = app;
  destination.guild_id = "wrong";
  await assert.rejects(runMovies(["--send"], morning, request), /Unexpected movie channel/);
  destination.guild_id = guild;
  destination.id = app;
  await assert.rejects(runMovies(["--send"], morning, request), /Unexpected movie channel/);
  destination.id = channel;
  process.env.MOVIE_LEDGER_SECRET = "wrong";
  await assert.rejects(runMovies(["--send"], morning, request), /ledger HTTP 403/);
  assert.equal(records.size, 0);
  assert.equal(posts.length, 0);
});

test("late checks prevent sends", async (t) => {
  const { request, posts } = setup(t);
  let calls = 0;
  await runMovies(["--send"], () => calls++ ? new Date("2027-06-17T14:00Z") : morning(), request);
  assert.equal(posts.length, 0);
});

test("ambiguous HTTP errors and lost acknowledgments retain reservations", async (t) => {
  const { request, posts, records } = setup(t);
  await assert.rejects(runMovies(["--send"], morning, async (url, options) => {
    const result = await request(url, options);
    if (url.endsWith("/messages")) {
      if (posts.length === 1) return new Response(null, { status: 503 });
      throw new Error("timeout");
    }
    return result;
  }), /delivery unconfirmed.*Discord HTTP 503.*delivery unconfirmed.*timeout/s);
  const retry = await runMovies(["--send"], morning, request);
  assert.ok(retry.every((line) => line.includes("unconfirmed")));
  assert.equal(records.size, 2);
  assert.equal(posts.length, 2);
});

test("Toronto boundaries, no backfill or simulated sends", async (t) => {
  const { request, posts } = setup(t);
  for (const when of ["2027-01-17T13:59Z", "2027-01-17T15:00Z", "2027-01-20T14:00Z", "2027-12-18T14:00Z"]) {
    await runMovies(["--send"], () => new Date(when), request);
  }
  await assert.rejects(runMovies(["--send", "--at=2027-01-17T14:00Z"], morning, request));
  assert.equal(posts.length, 0);
  await runMovies(["--send"], () => new Date("2027-01-17T14:00Z"), request);
  assert.equal(posts.length, 1);
  assert.match((await runMovies(["--at=2027-06-19T03:59Z"]))[0], /In theaters today/);
  assert.match((await runMovies(["--at=2027-06-19T04:00Z"]))[0], /No movie/);
});

test("real CLI previews both and defaults to disabled at delivery time", () => {
  const preload = `
    const RealDate = Date;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : ["2027-06-17T13:00Z"])); }
    };
    globalThis.fetch = () => { throw Error("Network forbidden"); };
  `;
  for (const args of [[], ["--send"]]) {
    const result = spawnSync(process.execPath, ["--import=data:text/javascript," + encodeURIComponent(preload),
      "src/movies.js", ...args], { encoding: "utf8", env: { DOTENV_CONFIG_PATH: "/dev/null" } });
    assert.equal(result.status, 0, result.stderr);
    if (args.length) assert.match(result.stdout, /No movie posts/);
    else assert.match(result.stdout, /6 months.*Tomorrow/s);
  }
});

test("one failed post does not block the other, and retry sends only the missing movie", async (t) => {
  const { request, posts } = setup(t);
  let failed;
  await assert.rejects(runMovies(["--send"], morning, (url, options) => {
    if (url.endsWith("/messages") && !failed) {
      failed = JSON.parse(options.body);
      return new Response(null, { status: 429 });
    }
    return request(url, options);
  }), /Discord HTTP 429/);
  assert.equal(posts.length, 1);
  assert.ok(posts[0].content.includes(spider.title));
  await runMovies(["--send"], morning, request);
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], failed);
});

test("stale rejection cannot release a newer claim and a confirmed send cannot be released", async (t) => {
  const { request, records } = setup(t);
  const key = "secret-wars-2027-06-17";
  const first = "a".repeat(36);
  const second = "b".repeat(36);
  async function record(action, owner) {
    const res = await request(ledger, {
      method: "POST", headers: { Authorization: "Bearer test" },
      body: JSON.stringify({ action, owner, key, messageId: "44444444444444444" }),
    });
    return (await res.json()).status;
  }
  assert.equal(await record("claim", first), "claimed");
  assert.equal(await record("release", first), "released");
  assert.equal(await record("claim", second), "claimed");
  assert.equal(await record("release", first), "conflict");
  assert.equal(await record("sent", second), "sent");
  assert.equal(await record("release", second), "sent");
  assert.equal(records.get(key).messageId, "44444444444444444");
});

test("ledger failure before claim blocks Discord, lost receipt after send blocks replay", async (t) => {
  const { request, posts } = setup(t);
  process.env.SPIDER_VERSE_ENABLED = "false";
  for (const action of ["claim", "sent"]) {
    await assert.rejects(runMovies(["--send"], morning, (url, options) => {
      if (url === ledger && JSON.parse(options.body).action === action) throw new Error("ledger offline");
      return request(url, options);
    }), /delivery unconfirmed.*ledger offline/);
    assert.equal(posts.length, action === "claim" ? 0 : 1);
  }
  await runMovies(["--send"], morning, request);
  assert.equal(posts.length, 1);
});
