# Al Nassr offline pilot

Run npm test and, with Miniflare 4.20251011.0 installed locally, node scripts/nassr-replay.mjs.
The harness uses a separate SQLite Durable Object and accelerated local alarms with outbound connections disabled.
There is no live deployment configuration. Never deploy the replay worker or use test fixtures as live input.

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

Before production, verify coverage and permissions, and replace the simulator with a production clock.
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

Run `node scripts/nassr-check.mjs` offline. Add `--live` for one read of each of the four public pages
below. The CLI always uses a fake room, local credentials and captured transport. It advances to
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

The unmounted POST handler accepts only a bearer and an empty body. It needs a separate
AL_NASSR_SECRET, explicit enablement, pinned guild/channel, atomic clock storage and an injected
transport. A failed acknowledgement consumes the reservation to avoid a second post.
The simulator is not a production bridge. Before activation, review source reuse permissions,
verify both pregame sources and delivery timing, and obtain approval for the isolated clock,
its secret, authenticated relay, real transport and the exact production configuration.
Do not run periodic XI reads until both parsers have verified pregame evidence.
