# Al Nassr offline pilot

Run npm test and, with Miniflare 4.20251011.0 installed locally, node scripts/nassr-replay.mjs.
The harness uses a separate SQLite Durable Object and accelerated local alarms with outbound connections disabled.
Never deploy the replay worker or use test fixtures as live input. The separate pilot clock is clock.js.

The shared room is selected via DISCORD_MATCHDAY_CHANNEL_ID and DISCORD_GUILD_ID.
The destination helper requires AL_NASSR_ENABLED=true and a matching real-madrid text channel.
The simulator supplies fake settings, room and clock. No bot tokens or real identifiers are needed.
Each post includes the club name and a white (Madrid) or yellow (Nassr) marker.
The pilot previews at 09:00 Toronto or two hours before kickoff, whichever comes first.
XI and FT inherit Madrid offsets and independent per-fixture caps of 32 and 12 evidence lookups.
A replan keeps spent slots and delivery reservations.

The [AFC match page](https://www.the-afc.com/en/matches/afc-champions-league-elite/20262027/2683601)
identifies the pairing. The [AFC schedule](https://assets.the-afc.com/2026-27_ACL_Elite/Downloads/Match_Schedule/261111-ACL-Elite-LS---Match-Schedule-%28updated%29.pdf)
supplies the league stage, MD3 and 19:00 venue time on December 27, 2026.
[WeBook](https://webook.com/blog/al-nassr-next-match-tickets/) independently lists the date, time, teams and Riyadh venue.
The saved JSON is a manual transcription. Its replay timestamps simulate checks. Only AFC supplies the matchday number.
The accelerated worker uses fictitious XI and scoring examples.

Before production, verify coverage and permissions.
The current rules cover Saudi league play, Saudi Super Cup semifinal/final and AFC Elite league stage.
No qualification or specific Super Cup final pairing is assumed.

## Ronaldo evidence

A fresh pair of reports can identify availability, squad inclusion or absence for the preview.
Older evidence falls back to unconfirmed status. The XI requires both sources to confirm all eleven.
A bench claim needs a confirmed bench on both sides. Absence requires complete squads.
Use a resolved player identity, club and nationality, never a surname alone.
Match goals exclude shootout kicks. Only a matching scoring record yields the count.
The tests use invented events to exercise these conditions. No live Ronaldo claim is made.

## Public-page replay and release limits

Run `node scripts/nassr-check.mjs` offline. The previous live flag is disabled pending permissions. The CLI always uses a fake room, local credentials and captured transport. It advances to
preview time assuming unchanged pages. It never schedules anything or contacts Discord.

- [AFC 2683601](https://www.the-afc.com/en/matches/afc-champions-league-elite/20262027/2683601)
  and [Sports Mole 260489](https://www.sportsmole.co.uk/football/afc-champions-league/al-nassr-vs-al-wasl_game_260489.html)
  supply the upcoming kickoff. The organizer's schedule supplies the round.
- [AFC 2683658](https://www.the-afc.com/en/matches/afc-champions-league-elite/20262027/2683658)
  and [Sports Mole 264147](https://www.sportsmole.co.uk/football/afc-champions-league/al-gharafa-vs-al-nassr_game_264147.html)
  supply the historical final and scoring events. The two pages disagree on the last minute.
  HTML fixtures retain selected JSON and scoreboard fields, with Nuxt references reindexed.
- The [independent XI](https://m.dongqiudi.com/en/lineups/54565733) is a manual historical
  transcription with reviewed player aliases. Only the completed AFC lineup shape is proven.
  Sports Mole provided no XI. No automatic pregame XI or independent Ronaldo identity feed is available.
  The live pair may omit scorer detail when identity or event data differs.

## December 27 release checklist — blocked, no activation

The [AFC terms](https://www.the-afc.com/en/legal/terms__conditions.html) require prior
written consent for reuse. Confirm AFC and Sports Mole rights for automatic reads and
private textual display before setting the approval value. [FotMob](https://www.fotmob.com/matches/al-nassr-fc-vs-al-wasl/9k86u76)
prohibits automation. It is never queried. Neither public page established a confirmed
pregame XI. No provisional lineup or roster counts. The production clock skips XI
entirely until two permitted pregame adapters, confirmation signals, resolved player
identities and independent replay coverage are reviewed in a code change.
The historical and synthetic XI checks do not enable that path.

Run `npm test`, `node scripts/nassr-check.mjs`, `node scripts/nassr-replay.mjs`,
`node scripts/nassr-pilot-smoke.mjs` and `node scripts/matchday-smoke.mjs --preview`.
The pilot smoke uses local workerd with time translated to the fixture, the actual
Node server, saved preview pages, a synthetic 0–0 final, and intercepted network calls.
It checks the disabled state, authentication, duplicate arm and callback, reservations,
stop and expiry. No real account, permissions, source availability or latency is tested.

### Proposed operations for separate approval

1. Review the exact PR head and source permissions. Merge to main only after approval.
   Verify Laravel's automatic deployment, GET /health 200 and POST /internal/al-nassr
   404 while disabled. Leave Madrid's Worker, schedule, secret and channel untouched.
2. After approval run `npx wrangler deploy --config matchday/nassr/wrangler.jsonc`
   and verify the unarmed workers.dev host equals the pinned URL in window.js.
   Use `npx wrangler secret put AL_NASSR_SECRET --config matchday/nassr/wrangler.jsonc`
   with a fresh, dedicated random value of at least 32 bytes via secure stdin.
   Requires Workers Scripts write and a SQLite Durable Object migration on the existing account.
3. On Laravel production env-a36c844f-9ce1-4ec5-adc2-0f4db23f6687 request exact
   approval for get_secret_public_key, create_secret AL_NASSR_SECRET using sealed
   ciphertext of the same value, link only that new secret preserving current links,
   then set_environment_variables method set for AL_NASSR_ENABLED=true and
   AL_NASSR_SOURCE_APPROVAL=afc-sportsmole-2683601. Confirm existing DISCORD_TOKEN,
   DISCORD_CLIENT_ID, DISCORD_GUILD_ID and DISCORD_MATCHDAY_CHANNEL_ID point to Radar
   and the existing real-madrid channel. Requires View Channel, Read Message History
   and Send Messages. Obtain exact approval for redeploying the reviewed SHA.
4. Verify health, then empty POST /internal/al-nassr without auth returns 403 and
   authenticated without a job returns 409. No data or Discord calls occur for these.
   With separate activation approval, make one empty bearer-authenticated POST /arm
   to https://radar-nassr-2683601.orlandovillanueva11.workers.dev before 14:00 UTC.
   POST /status should show the December 27 preview. Never put the secret in arguments.
   Only the clock can issue a slot token. It advances before network I/O and reserves
   each phase before Discord. Loss of acknowledgement can skip a post.
5. This build permits one preview at 14:00 UTC and at most six final attempts from
   17:45 through 18:10 UTC in five-minute steps. Each slot expires after one minute.
   Maximum 14 public page reads and seven Laravel wakes, zero paid model calls.
   Existing compute and Worker quotas still apply. A changed kickoff suppresses output.
   No later fixture is admitted. After 18:11 UTC the alarm cannot be armed again.
6. Stop with authenticated empty POST /stop on the same Worker, then POST /status
   to verify stopped=true and next=null. Stop is terminal. An already reserved send
   may finish. Preserve the object and its reservations. Request approval for
   set_environment_variables method set AL_NASSR_ENABLED=false and redeploy.
   If a code rollback is needed, revert only this PR via the reviewed main workflow.
   Never backfill, delete the object or re-arm a replacement to retry a delivery.
