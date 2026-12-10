# Discord AI Bot migration

The approved local implementation replaces Gemini with direct OpenAI Responses API requests and replaces the Discord Gateway with Discord-signed HTTP. GPT-6 Luna is the default for both AI commands. Laravel Cloud and Discord endpoint changes require separate authorization.

| Area | Decision and evidence |
| --- | --- |
| Model and workloads | Both commands use `gpt-6-luna`. After API credits became available, live requests through the bot's Responses client completed with and without web search. The search response invoked the tool and included a source link. |
| Discord transport | The HTTP server verifies Ed25519 signatures, responds to PING, opens the message modal, and acknowledges requests before calling OpenAI. Signed local tests cover both commands, channel rejection, and acknowledgements. |
| Stream, WebSocket, and response phases | A buffered, single-turn response preserves the existing Discord reply format. Discord receives its immediate acknowledgement separately. |
| Storage, privacy, and residency | The confirmed project uses Global residency. The app sends `store: false` and keeps no OpenAI conversation history. Organization-level Zero Data Retention is unverified. |
| Processing tier and request controls | Uses standard processing, a 4,096-token default output budget, and configurable reasoning effort, defaulting to medium. Incomplete responses receive a clear notice. Existing prose, subject headings, and reply visibility carry forward. |
| Caching | The workload uses short instructions and mostly independent prompts. The integration leaves provider caching defaults in place and does not persist response IDs for cache comparison. |
| State, reasoning, and compaction | Each request includes the system instruction and all relevant user context. The integration has no use for reasoning summaries, encrypted reasoning replay, or conversation compaction. |
| Structured outputs | Discord renders free-form answers with a subject marker and fallback heading. A structured schema would change the response contract without a distinct caller need. |
| Tools | Hosted web search is the only configured tool and is included only when requested. The app renders clickable citations and has no client-side tool calls, tool search, or programmatic tool orchestration. |
| Retained providers and files | The task explicitly requests direct OpenAI integration, so the provider switch removes the Gemini dependency. Existing repository instructions carry forward. |
| Cloud verification | Local checks cover the Node endpoint and mocked Discord delivery. Live Discord verification with a separate test app and current-generation Flex cold-start acknowledgements remain outstanding. |
