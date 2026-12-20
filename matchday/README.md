# Automatic matchday clock

This candidate builds from 18d9e31 and adapts the two-source checks and one-shot permits from 3ac9eb5. Do not apply both patches. The existing preview, Discord interaction URL and slash commands stay in place. No new Laravel scheduled command.

## Preview recovery

After the existing 09:00 America/Toronto preview succeeds, the Node command offers the authenticated clock a structured club fixture. No second club request or Discord text parsing is involved. A fresh, unambiguous same-day lead outside the final 85 minutes may reserve one organizer lookup per Toronto day. The clock skips already scheduled games. The organizer must independently supply the matching ordered teams, competition and UTC kickoff, plus a valid stage and leg. Conflicts and uncertain evidence leave the schedule unchanged. Existing XI and FT evidence checks still apply.

Deploy the Worker before the Node change. No new secrets or schedules are needed. The recovery limit is one additional hosted search plus model tokens per eligible match day. A timeout consumes the reservation. Check the “Matchday preview handoff” decision in application logs. The independent lookup can still miss a listing. Run node scripts/matchday-smoke.mjs --preview to simulate a discovery miss and recovery locally.

## Operation

A single SQLite Durable Object schedules its first discovery two seconds after arming, then at 08:00 UTC on subsequent UTC days. The next alarm is written before network I/O. A daily refresh inside an active match window does not interrupt that match. There is no continuous worker or idle HTTP heartbeat. No discovery replay on an ambiguous timeout. A failed daily refresh can miss a new game, but it does not drop an already verified pending fixture. Lineup and full-time posts still require their own fresh corroboration.

One daily read of the [FixCals subscription](https://cal.fixcals.com/esp-real-madrid.ics) supplies a private lead within seven days. Only confirmed, unambiguous UTC events are eligible. No links from the feed are opened or published. The 512 KiB, eight-second limit bounds retrieval. Network failures and temporary gateway outages allow the prior media lookup instead. Invalid or empty calendars return no candidate. Ambiguous two-leg ties can be missed if the provider omits Ida or Vuelta. A focused search targets the organizer (La Liga, UEFA or RFEF) with the pairing, round and month, withholding the proposed kickoff. An unknown or conflicting organizer response leaves the candidate unconfirmed. Only the nearest matching fixture is scheduled. The lead and organizer must agree on normalized teams in home/away order, competition, round, leg and exact UTC kickoff. Each cited URL must occur in the completed search's sources. A single trailing unfinished action without sources in a capped, completed response contributes no evidence. A fixture row must contain both teams and the correct Madrid local time, including daylight saving. The source listing itself is model-extracted. Search metadata does not attest every field, guarantee prompt indexing, or grant republication rights. Use only brief original text with inline citations. No direct club scraping by this clock.

Only La Liga, Champions League, Copa del Rey and Supercopa de España are eligible. No late admission inside 85 minutes to kickoff. Refresh replaces the pending match only on corroboration; a later fixture cannot displace an earlier unfinished match. No fallback opponent or kickoff. A detected change during match checks durably stops the old alarms before any new lookup. If the official result supplies a future replacement within 24 hours, the calendar must match it and the competition organizer must independently confirm the exact same fixture and UTC time. At most two such verification searches per fixture come from the existing phase budgets. Missing dates, cancellations, disagreement, stale times or failed checks leave the old schedule stopped. Daily discovery can still confirm a different kickoff. The prior time cannot be reused. Verified moves keep spend, post reservations and nonce identity and use only remaining slots, even inside 85 minutes. Temporary in-play interruptions await confirmed full time within the existing bounded window. A late postponement or cancellation can still be missed if it is not discoverable. Close scheduling conflicts are rejected. A canonical season, competition, round, leg and ordered team pair identify a fixture independently of kickoff. Inconsistent team spellings can cause skips. One pending match suits a single first team. The retained 400-day history bounds storage.

XI checks start 85, 80 and 75 minutes before kickoff, then every two minutes through T−33 and every five from T−30 through T−5. Final checks are at +105, 110, 115, 120, 125, 130, 140, 150, 160, 175 and 195 minutes. No send at or after kickoff for XI or after +200 for FT. Slots delayed by a minute expire. Each attempt needs two remaining permits but only spends one if the first lookup fails. One tool call per response, 2,100 output tokens maximum. Calendar discovery normally uses zero or one search and the outage fallback uses at most two. Search fee ceilings at USD 0.01 per action are USD 0.02 per UTC date, USD 0.32 per XI and USD 0.12 per FT, plus token charges. No OpenAI or Discord credentials in Cloudflare.

Eleven names and official shirt numbers are mandatory. An independent report can omit shirt numbers but must supply a confirmation label. Mismatched numbers or names fail. Final phase, score and shootout totals must agree. Scorers and post-match table data require agreement. Divergent player aliases or minute conventions omit the scoring list while preserving a verified final score. No qualification inference from a single leg. No AI-generated text is executed. Only the configured Real Madrid text channel in the configured guild can receive a post. Verify that the channel is private before release. Discord history, nonce and permanent pre-send reservation protect against retries. A lost acknowledgement can mean a missing post. The sent field means permission spent, not proof of delivery. Do not recreate the namespace to retry.

## Local validation

Use npm ci and npm test. In a disposable checkout with miniflare@4.20251011.0 available, run node scripts/matchday-smoke.mjs and repeat with --move for a 15-minute delay. This runs an accelerated alarm in workerd with a localhost Node server, simulated calendar, web search and Discord, and a persisted restart. Wrangler bundle check uses npx wrangler@4.173.1 deploy --dry-run --config matchday/wrangler.jsonc. No production bridge calls for testing.

## Proposed release only, pending specific approvals

1. Verify main and production are still on the reviewed base, control of the intended Workers Free account, workers.dev access, and no other publisher. Leave the old one-match Worker unarmed. Never arm it as a backup. Verify that the production bot, channel, guild, View Channel, Read Message History and Send Messages permissions are correct.
2. After authorization deploy radar-matchday-clock with its own SQLite binding and migration, no cron. It remains idle until explicitly armed. Use a dedicated random bridge secret through an approved secure path, never the OpenAI key. FILE below is an owner-only JSON file outside Git with one MATCHDAY_SECRET field. CLOCK is the exact HTTPS origin reported by the deployment. Keep secrets out of tool prompts. A connector deployment must preserve the module bundle, SQLite migration, secret binding and workers.dev route.

```sh
npx --yes wrangler@4.173.1 deploy --config matchday/wrangler.jsonc --secrets-file "$FILE"
```

3. Before releasing Node obtain approval for these exact Laravel Cloud MCP operations. Both retired pilots are date-specific. Keep preview schcmd-a36fe19a-38fd-4eff-9360-2cec11b598da unchanged. Bracketed references are runtime outputs, never literal values. Use PHP sodium_crypto_box_seal locally with the base64-decoded get_secret_public_key result and send only base64 ciphertext to create_secret. Check for existing keys first. link_secrets preserves other linked secrets.

```text
delete_scheduled_command(organization_id="org-9ef192a8-9e96-4c9e-ae05-a5b5bb118762", scheduled_command_id="schcmd-a3741f77-e232-4cc5-b486-c0c39999d7f3")
delete_scheduled_command(organization_id="org-9ef192a8-9e96-4c9e-ae05-a5b5bb118762", scheduled_command_id="schcmd-a36ff5aa-e12e-4700-85e8-55aa987839e4")
set_environment_variables(organization_id="org-9ef192a8-9e96-4c9e-ae05-a5b5bb118762", environment_id="env-a36c844f-9ce1-4ec5-adc2-0f4db23f6687", method="set", variables=[{key:"MATCHDAY_CLOCK",value:"<CLOCK>"}])
create_secret(organization_id="org-9ef192a8-9e96-4c9e-ae05-a5b5bb118762", key="MATCHDAY_SECRET", key_pair_id="<key-id>", value="<sealed-base64>")
link_secrets(organization_id="org-9ef192a8-9e96-4c9e-ae05-a5b5bb118762", environment_id="env-a36c844f-9ce1-4ec5-adc2-0f4db23f6687", secret_ids=["<new-secret-id>"])
```

4. After separate release approval apply the patch on clean main, rerun checks, commit and push once. Verify push-to-deploy succeeded for the exact hash, schedules, health, and missing-auth rejection before arming.

```sh
git apply --check "$PATCH"
git apply "$PATCH"
npm ci
npm test
git add .env.example README.md src/server.js matchday scripts/matchday-control.mjs scripts/matchday-smoke.mjs test/matchday.test.js
git commit -m "Discover and schedule verified Real Madrid matchdays" -m "- Require two sources for fixtures and posts." -m "- Reserve search and delivery permits across restarts." -m "Co-authored-by: Codex <codex@openai.com>"
git push origin HEAD:main
```

5. Arming begins billable discovery and permits future real posts. Repeated arm calls return existing state. Check the admitted fixture and alarm after discovery. If absent, inspect logs. Do not seed by hand.

```sh
node scripts/matchday-control.mjs arm "$CLOCK" < "$FILE"
node scripts/matchday-control.mjs status "$CLOCK" < "$FILE"
```

Emergency stop is terminal for this namespace. Verify enabled false and alarm null. Already authorized sends may finish. Keep the record intact, no replay or restoring pilot schedules. Revert only the release commit after approval if needed. Disable the Node route by removing MATCHDAY_CLOCK and redeploying if the clock is unreachable. Any further Laravel changes require exact approval.

```sh
node scripts/matchday-control.mjs stop "$CLOCK" < "$FILE"
node scripts/matchday-control.mjs status "$CLOCK" < "$FILE"
```
