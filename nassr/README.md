# Al Nassr test-channel release

Disabled until approved. This replaces the expired Al Wasl pilot in draft #3.
It has a separate Worker, SQLite Durable Object, shared secret and Laravel Node
callback. No morning reminder, results or late backfill. No registration changes.

## Operating limits

- Discover today in Riyadh on arm and at 03:00, 09:00 and 13:00 UTC. Query both
  Highlightly team sides for senior club 2501873. Require a single scheduled row
  and matching provider competition ID, label, round, season and date. Recognized
  stages are Saudi Pro League, AFC Elite league phase, King's Cup and Saudi Super
  Cup knockouts. The cup mappings need a live rehearsal. Other stages are skipped.
- Check 80, 65, 40, 30, 25, 15, 10 and 5 minutes before kickoff. Recheck the fixture on
  every attempt. The first two valid grids at T−40 or later may each reserve one
  GPT-6 Luna web search, including a first grid at T−30 or T−5. Persist the
  two-search match cap; a grid alone is insufficient.
  Without search approval the clock collects free checks only and cannot send.
  About US$0.03 per match is a planning allowance at observed token use, not a
  dollar cap. No model calls on empty days. Free API quotas are shared with any
  other use of the same key. Normal full match day uses up to 36 Highlightly
  requests plus arm or reschedule checks. No paid Highlightly upgrade required.
- Require explicit current XI confirmation on the club or competition site, or
  two distinct approved publishers. Each must match the fixture, exact kickoff,
  publication window and all eleven provider names or matching surnames with
  shirts. No predictions. Search URLs must appear in completed search evidence.
  A direct `x.com/AlNassrFC_EN/status/<id>` post can qualify as an official
  source only when all eleven players are readable and the post ID timestamp
  falls within the pre-kickoff window. Verify authorship independently using
  X's public oEmbed endpoint queried by ID; both its author and canonical post
  URL must match the reviewed club account and post ID. An unverified handle,
  unavailable embed service, other X account or guessed details cannot qualify.
  The post timestamp is derived from the ID, not the model. No paid X API or
  authentication is required; one bounded GET per eligible social source.
  Different domains do not prove editorial independence. Search extraction can
  be stale or wrong. Arabic-only spellings, abbreviations, missing IDs or times
  can suppress a legitimate post. Test channel only. No direct news-site scraping.
- On confirmation, re-read the fixture and XI. Check the bot, channel name,
  guild and pinned destination digest. Check recent bot history. Consume the
  durable reservation before one Discord POST with mentions muted and a stable
  nonce. An uncertain delivery is never retried. A dry-run confirmation also ends
  that fixture. Stop invalidates outstanding permits except already authorized I/O.
  Keep the namespace and records across deploys and reschedules. The recheck
  compares player identities, shirts and names, not incidental provider metadata.
  Laravel logs `nassr_test` with fixed reason codes, fixture ID, offset and HTTP
  status on the authenticated path; no model output, tokens or raw source data.
  Distinguish no confirmation, untrusted source, player mismatch, and lateness
  rather than treating every HTTP 422 as the same failure.

## Rehearse locally

Run npm ci and npm test. Install Miniflare 4.20251011.0 locally with
`npm install --no-save --package-lock=false miniflare@4.20251011.0`. Run
`node scripts/nassr-smoke.mjs` for dry-run and prediction rejection. Repeat with
`NASSR_SMOKE_OFFSET=30` and `NASSR_SMOKE_OFFSET=5` for late-arriving grids. Set only
DISCORD_GUILD_ID and NASSR_TEST_CHANNEL_ID in the process to the reviewed test
pair for the intercepted starter, non-starter, duplicate and lost-response cases.
All external services are intercepted. This uses local workerd and Radar HTTP.

`node scripts/nassr-discover.mjs 2027-01-01` uses two real free GETs and no
Discord or model calls. It reads HIGHLIGHTLY_API_KEY or macOS Keychain service
`Radar Highlightly API`, account `Orlando`. Never paste keys in logs, flags or git.
Reconfirm fixture 1364257606 (Al Nassr vs Al Hilal, round 17, 16:30 UTC on
January 1) near matchday. This fixture is not hardcoded into the scheduler.

## Release sequence requiring separate approval

1. Review the exact draft head and confirm the intended production environment,
   bot identity, source terms, free quota and test-channel permissions. Verify
   Laravel auto-deployment settings before approving a merge. Deploy Node disabled
   and check GET /health 200 and empty POST /internal/nassr-test 404.
2. With explicit Worker approval, deploy the independent SQLite migration using
   `npx wrangler deploy --config nassr/wrangler.jsonc`. Verify the assigned
   workers.dev origin and Laravel target exactly match clock.js. Stop if either
   differs. Generate a dedicated random 32-byte base64url secret outside git.
   Pipe it securely to `npx wrangler secret put NASSR_TEST_SECRET --config nassr/wrangler.jsonc`.
   Keep the Worker unarmed. Never reuse another scheduler's secret.
3. With explicit Laravel approval, create HIGHLIGHTLY_API_KEY and NASSR_TEST_SECRET
   as separate encrypted secrets. Obtain the environment's supported secret
   public key and key ID, seal both locally using libsodium sealed boxes, and
   submit only ciphertext to the encrypted secret creation endpoint. If unavailable,
   use the owner's authenticated private Laravel Cloud secret UI. Never put plaintext
   in a connector call. Preserve every existing secret link and variable. Link only
   the two additions. Set NASSR_TEST_MODE=dry-run, NASSR_TEST_SEARCH=false and
   NASSR_TEST_CHANNEL_ID to the approved test destination. Redeploy only with
   approval. Check unauthenticated POST returns 403 and no-job authenticated POST
   returns 409. Neither should perform provider, model or Discord requests.
4. Pipe the dedicated secret through secure stdin to
   `node scripts/nassr-control.mjs status`. Expect enabled false. For an approved
   scheduled test set NASSR_TEST_MODE=test-chat and NASSR_TEST_SEARCH=true only
   after separate send and spend approval, set NASSR_TEST_FIXTURE_ID and
   NASSR_TEST_KICKOFF_UTC to the approved fixture ID and exact UTC kickoff;
   test-chat mode rejects other fixtures and suppresses discovery after kickoff.
   Redeploy, then invoke the same control
   command with arm once. Check status for the actual fixture and next alarm.
   Confirm channel View, Read Message History and Send Messages before the window.
   Verify delivery receipt or explicit suppression. Stop after the intended test.
5. For rollback invoke stop and verify enabled false and next null. Set mode off
   and search false and redeploy with approval. Never reset reservations to retry.
   Do not alter the Madrid or movie workers, secrets or channels.
