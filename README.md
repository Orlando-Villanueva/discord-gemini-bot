# Discord AI Bot

A Node.js Discord bot powered by the OpenAI Responses API. It verifies Discord's signed HTTP interactions and acknowledges them before asking GPT-6 Luna for a response. It can run on Laravel Cloud without a persistent Discord Gateway connection.

- `/ask` posts the answer in the channel where you run the command. Anyone who can see it can use **Follow up** to continue from that answer in the same channel. Each follow-up inherits the selected answer’s web search setting, which you can change in the form.
- Follow-ups use temporary memory for the original exchange and up to eight follow-ups per branch, with a 16 KB context limit. A button can expire after 30 minutes or sooner if the process restarts or the in-memory history fills up. Radar suggests starting a new `/ask` when the context expires or the branch reaches its limit.
- **Ask About Message** opens a form. The answer and its message preview are visible only to the person who submitted it.
- Set `DISCORD_GUILD_ID` to allow AI commands across one server, including its threads. Set `DISCORD_CHANNEL_ID` as well to limit both commands to one exact channel. The same restrictions apply to form submissions.
- Web search is opt-in per request. Use `search: true` on `/ask`, or enter `yes` in the message form.
- `/ping` replies privately and can be used to check Discord connectivity.

## Upgrade from the Gemini bot

Keep your existing Discord application ID and bot token. Add `DISCORD_PUBLIC_KEY` and `OPENAI_API_KEY`, and set `DISCORD_GUILD_ID` or `DISCORD_CHANNEL_ID` to control access. The new version reads `OPENAI_*` settings for its model requests. Once your setup works, remove the old `GEMINI_*` entries from this bot's configuration.

The old process received commands over the Discord Gateway. This version receives them at the **Interactions Endpoint URL** in the Discord Developer Portal. Setting that URL changes delivery for the whole Discord application. Record the previous value before a temporary test. Restore it afterward, or clear the field if the app previously used the Gateway, then verify the saved setting. [Discord interaction delivery](https://docs.discord.com/developers/interactions/receiving-and-responding#receiving-an-interaction)

## Local setup

Use Node.js 20 or later. For live testing, create a separate application in the [Discord Developer Portal](https://discord.com/developers/applications) and install it in a dedicated test guild with the `bot` and `applications.commands` scopes.

1. Copy the **Application ID** and **Public Key** from **General Information**, and get the bot token from **Bot**.
2. Give the bot **View Channel**, **Send Messages**, and **Read Message History** in the test channel. Restrict visibility of the designated channel in Discord's permissions.
3. Enable **Message Content Intent** in the test application's **Bot** settings. Discord includes the selected message in the context command. On form submission the bot fetches the message again, so the form works across a restart or on another replica. This REST fetch needs content access and uses the message as it exists at submission time.
4. Create a project key in [OpenAI Platform](https://platform.openai.com/api-keys).

Install dependencies and create the local config if you do not already have one.

```sh
npm ci
cp -n .env.example .env
```

Fill in the ignored `.env` using the test application and guild.

| Variable | Purpose |
| --- | --- |
| `DISCORD_TOKEN` | Bot token for registration and fetching the selected message |
| `DISCORD_CLIENT_ID` | Discord application ID |
| `DISCORD_PUBLIC_KEY` | Discord application's Ed25519 public key |
| `DISCORD_GUILD_ID` | Server ID for command registration and server-wide AI access |
| `DISCORD_CHANNEL_ID` | Optional exact channel ID. Required if no server ID is set. |
| `OPENAI_API_KEY` | OpenAI project API key |
| `PORT` | HTTP listen port, defaults to `3000` |

`OPENAI_MODEL` defaults to `gpt-6-luna`, `OPENAI_MAX_OUTPUT_TOKENS` to `4096`, and `OPENAI_REASONING_EFFORT` to `medium`. Any model override must support the Responses API, the chosen reasoning effort, and web search if enabled on a request. Use `SYSTEM_INSTRUCTION` to configure the bot persona or set `DISCORD_EMOJI_STYLE=off` to disable the optional emoji guidance.

```sh
npm test
npm start
```

`GET /health` confirms that the local process is accepting traffic. `npm test` starts a local HTTP server with generated Discord signing keys and mocked outbound services.

## Live Discord verification

1. For a test on your machine, expose the local server through a temporary HTTPS tunnel. For a hosted test, use the deployment's HTTPS address.
2. Check `GET /health` on that address. An unsigned `POST /interactions` should return HTTP `401`.
3. Set **Interactions Endpoint URL** to `https://<test-host>/interactions`. Discord validates it with a signed PING request. Use a separate test application by default. For an approved test on an existing app, save its endpoint value first and restore it after the test.
4. Set `DISCORD_GUILD_ID` to the test server and run `npm run register`. Run `/ping` and `/ask` with and without search. Check that Discord shows the loading state promptly and that search replies include a clickable source.
5. With Message Content Intent enabled, run **Ask About Message** on a test message. Check that the reply stays private. Verify both AI commands work in a second channel when using server-wide access, and that requests from DMs and other servers are denied.

## Laravel Cloud

Connect the Git repository to a [Node.js environment](https://cloud.laravel.com/docs/deploy-guides/nodejs) and select the branch that contains the HTTP migration. Use `npm ci` as the build command and `node src/index.js` as the start command. The app listens on the Cloud-provided `PORT` and serves `GET /health` for an HTTP health check. Set the environment variables in Cloud and store the Discord token and OpenAI API key as secrets. The bot needs no database.

Use a [current-generation Flex size](https://cloud.laravel.com/docs/compute#scale-to-zero) for hibernation. Laravel Cloud documents wake times below 500 ms for new Flex sizes and typically 5–20 seconds for legacy sizes. Let the test environment go to sleep, then run `/ask` as its first request. A health check wakes the environment too, so run it separately. Verify that Discord receives the acknowledgement within three seconds. Measure the wait for the model reply separately. Keep the app awake if its selected size cannot reliably meet the acknowledgement deadline.

## Real Madrid match-day preview

`npm run matchday` prints a draft from the official men's first-team schedule. Use `npm run matchday -- --at=2026-12-13T09:00:00-05:00` to check a specific match morning without sending anything. The command skips unconfirmed fixtures and fixtures that have already started.

To schedule delivery, set `DISCORD_MATCHDAY_CHANNEL_ID` to a text channel inside `DISCORD_GUILD_ID`. The bot needs permission to view and send messages in that channel. Run `node src/matchday-preview.js --send` on the app instance with the UTC cron expression `0 13,14 * * *`. The script checks Toronto local time so only the invocation at 9:00 a.m. checks for a match, including across daylight saving changes.

### Confirmed starting XI

`npm run lineup` is a no-send check for confirmed matches within the next 90 minutes. `npm run lineup -- --at=2026-12-13T14:00:00-05:00` is a time-specific dry run. The script uses the club's first-team fixture page and Spanish lineup news article. A link must be from the official first-team news path and match the opponent and Spanish fixture date; a list must have exactly 11 distinct names and shirt numbers in Real Madrid's starters section. The club’s sitemap and known article URL patterns are discovery aids, never evidence that a lineup is confirmed.

The post contains names only. Use the current official squad positions from the same first-team page's fixture fetch to sort goalkeeper, defenders, midfielders, then forwards, preserving the announcement order inside each group. Match entries by shirt number and name. If any starter cannot be mapped confidently (for example, an academy call-up), use the club's announcement order. Do not infer match-specific positions, add position labels, or call OpenAI.

`npm run lineup -- --send` uses the same match-day channel as the fixture preview and requires **Read Message History**, **View Channel**, and **Send Messages**. Radar looks for its own earlier post in the fixture window and also uses a fixture-specific Discord nonce for overlapping sends. If history can't be checked it does not post. The kickoff window is enforced immediately before the send. This is a separate job; do not change the morning preview's schedule.

Set the sleep interval longer than the background reply window. The model request times out after 90 seconds, plus Discord message fetch and delivery time. Reply processing runs in the Node process after acknowledgement. A process interruption during that window can require the user to retry the command.

## Privacy and cost

The bot submits the question, and the selected Discord message context when requested, to OpenAI with response storage disabled via `store: false`. Discord attachment URLs are included as text. Requests with search enabled can use OpenAI's hosted web search. Keep credentials and real Discord identifiers out of source control.

## Automatic matchday clock

The [matchday runbook](matchday/README.md) describes the optional Cloudflare alarm, the MATCHDAY_CLOCK and MATCHDAY_SECRET settings, and the approval gates. Keep the existing morning preview schedule. The clock independently discovers men's fixtures through capped OpenAI web searches and never calls the legacy club page readers.

### Copa del Rey pairing news (2026/27)

For the first live round-of-16 rollout, run
`node src/copa-draw.js --send --round-of-16-only` from a separate Laravel Cloud scheduled
command. Do not change the 9 a.m. preview, clock, or interaction service. The
round-of-16 UTC cron is `15,45 12-14 18 12 *`; the command skips slots
outside its Madrid-time season windows before making any outbound calls.
December 18 at 13:00 Madrid is the announced draw time. The later windows are
search windows, not asserted draw dates. Review the windows against federation
announcements if rounds move. Remove the separate command after this season.

Radar uses its existing OpenAI API key for one bounded search per eligible stage
per invocation. Search yields a candidate official club URL; Radar fetches that
specific article and requires a dated Spanish senior-men’s first-team press
headline with the exact pairing and matching editorial copy. The parser skips
unsupported wording, results not indexed yet, previews, old rounds, unresolved
finalists and incomplete evidence. It does not post draw dates. A confirmed
final pairing uses the same result path and is not called a draw.

Radar verifies the configured Discord bot and `#real-madrid` channel, checks
recent results before searching and again before sending, sets a season/round
nonce to cover overlapping calls, suppresses mentions, and reads back the
message. Read-only dry run is `node src/copa-draw.js` during a check window;
it can use OpenAI but never calls Discord. The draw still needs an observed
production scheduled run and first live source. Simulated delivery is covered by
`node --test test/copa-draw.test.js`.

### Al Nassr candidate

[Local replay and limitations](matchday/nassr/README.md) cover the disabled shared-channel pilot.
Leave AL_NASSR_ENABLED off and AL_NASSR_SECRET unset. The production route also requires explicit AL_NASSR_SOURCE_APPROVAL after source permissions are established.
