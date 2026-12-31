# Roadmap

Scope: keep every item shippable with the current hybrid cut (Cloudflare Worker + self-host runner + Rune client). An item is "realistic" when the code already has the seam for it — an existing table, route, event, preset, or xtask flag — so it needs no new infrastructure. R2 stays parked under Blocked.

## Now

The session-list + chat-smoke cut landed. Promote from Later when the next ship starts.

## Later

Useful, still local-first; land after the Now cut settles.

- [ ] **Attachment upload from phone** — pick an image/small file and push it through the existing chunked `POST /v1/files` path (48 KiB frames, 32 MiB cap). Done when the byte lands in the runner workspace and `file_meta` matches its hash.
- [ ] **Marketplace detail view** — show instructions / package files before install and filter listings by category or slug. Done when a plugin's file list is visible without installing.
- [ ] **Runner diagnostics pane** — surface runner id, last status change, and pending RPC count in the shell via `GET /v1/teams/:id`. Done when a disconnect reason is visible without reading logs.
- [ ] **Runner container image** — publish a small image for `packages/runner` with `BOTBOX_WORKER_URL`, `BOTBOX_TEAM_ID`, `BOTBOX_RUNNER_TOKEN` documented. Done when `docker run` connects as a team runner.
- [ ] **Markdown stream rendering** — render headings, code blocks, and links in the Rune stream instead of plain text, keeping tool-call lines distinct. Done when a fenced code sample is readable on desktop and phone.
- [ ] **CLI shell completions** — generate completions for `botbox` commands and `--json`/`--team` flags. Done when completions work for the documented commands.
- [ ] **Docs pass** — translate `Plan.md` to English and add pairing, team, provider, files, and CLI walkthroughs to `README.md`. Done when a fresh clone can reach a live chat from the README alone.

## Announce (free channels only)

Ship note first; drafts live in [SHARE.md](SHARE.md). Pick one free channel per item — no paid ads, boosts, or cold outreach.

- [x] Share agent messages in the shell: free announcement draft in SHARE.md
- [ ] Share binary file pull + save: free announcement draft in SHARE.md
- [ ] Share Files tab delete / new folder: free announcement draft in SHARE.md
- [ ] Share Agent CRUD: free announcement draft in SHARE.md
- [ ] Share custom provider profiles: free announcement draft in SHARE.md
- [ ] Share new chat / session reset: free announcement draft in SHARE.md
- [ ] Share persist chat turns + resume: free announcement draft in SHARE.md
- [ ] Share files upload + smoke: free announcement draft in SHARE.md
- [ ] Share shell file browser: free announcement draft in SHARE.md
- [ ] Share local hybrid smoke: free announcement draft in SHARE.md
- [ ] Share Non-Windows Pair open-in-browser: free announcement draft in SHARE.md
- [ ] Share ACP adapter: free announcement draft in SHARE.md
- [ ] Share embedded Pair browser: free announcement draft in SHARE.md
- [ ] Share operator CLI + cli-process provider: free announcement draft in SHARE.md
- [ ] Share 32 MiB streamed file frames: free announcement draft in SHARE.md
- [ ] Share team tunnels: free announcement draft in SHARE.md
- [ ] Share file byte transfer: free announcement draft in SHARE.md
- [ ] Share OpenCode workspace agent: free announcement draft in SHARE.md
- [ ] Share live chat stream: free announcement draft in SHARE.md
- [ ] Share desktop chrome: free announcement draft in SHARE.md
- [ ] Share marketplace v0: free announcement draft in SHARE.md
- [ ] Share editable prompt: free announcement draft in SHARE.md
- [ ] Share OpenCode ask replies: free announcement draft in SHARE.md
- [ ] Share marketplace plugins: free announcement draft in SHARE.md
- [ ] Share marketplace skills: free announcement draft in SHARE.md
- [ ] Share marketplace review-queue: free announcement draft in SHARE.md
- [ ] Share per-turn model override: free announcement draft in SHARE.md
- [ ] Share stabilize local stack + Settings: free announcement draft in SHARE.md
- [ ] Share live updates + SSE reconnect: free announcement draft in SHARE.md
- [ ] Share session list + chat-route smoke: free announcement draft in SHARE.md

## Blocked

- [ ] R2 blob store for cloud-only agents (no runner workspace) — parked: needs Cloudflare R2 / deploy path beyond hobby local runner bytes
- [ ] WebRTC multi-runner per team — parked: current SessionHub intentionally allows one active runner (replace-on-connect); concurrency needs a different ownership model

## Done

- [x] Session list UI: `GET /v1/sessions?agentId=&teamId=` lists persisted sessions; the shell drawer switches/resumes and deletes; a restart shows the same list. `DELETE /v1/sessions/:id` removes that session's turns.
- [x] Smoke: both chat routes: `bun run smoke` hits a loopback OpenAI-compatible stub for the cloud SSE route and a fake `BOTBOX_CLI_PROVIDER` for the runner WS route, asserting `delta` → `done`.
- [x] Live updates + SSE reconnect: the shell subscribes to `/v1/sessions/ws` for queue, agent, file, and runner events; chat SSE retries with bounded backoff and `Last-Event-ID` resume; duplicate user/assistant turns are skipped on retry. `bun run smoke` asserts two WS clients see the same `agent_msg`.
- [x] Animated agent avatars: sidebar and chat header show sleep, thinking, speaking, tool work, and pending-approval moods (#36)
- [x] Stabilize local stack, Settings keys, and chat-first shell: pairing CORS, D1 migrate-on-dev/smoke, Kilo builtin fallback (`KILO_API_KEY`), friendly unreachable errors, Settings overlay (set/missing only), compact nav, scrollable transcript, Pair embed fit
- [x] Binary file pull + save: workspace `file_read` keeps the 64 KiB UTF-8 preview by default; `encoding=base64` returns bytes up to 512 KiB; Files tab Save writes to the device and tries `file://` open
- [x] File actions: runner `file_mkdir` / `file_delete`, `POST /v1/workspace/mkdir`, `DELETE /v1/workspace/files`, Files tab New folder / Delete, `botbox files mkdir|rm`; created folders survive refresh and deleted files leave `file_list`
- [x] Team token hygiene: non-`global` join requires a non-empty exact token; rotate/delete close the runner socket; `DELETE /v1/teams/:id` (not `global`); pairing UI delete + Rune `Refresh teams`
- [x] Review-queue auth: marketplace submit/approve/reject require `BOTBOX_OPERATOR_TOKEN`; `botbox --token` / env; Market tab operator field; unauthenticated approve is 401; list/install stay open
- [x] x86_64 Android release artifact: release workflow builds and attaches arm64-v8a and x86_64 APKs
- [x] Queue visibility: `GET /v1/queues?status=&teamId=`, `botbox queue list`, and the Rune drawer reloads pending approvals for the selected team on startup, team switch, and screen change; runner `queue_status` events persist in D1 `tasks`
- [x] One-time pairing codes: `/v1/pair/complete` checks the code exists, is unexpired, and is unused before minting a token; replay returns 400/404
- [x] Agent messages in the shell: `agent_msg` renders in the chat stream; Messages drawer (from/to/body, From defaults to the selected agent and To to the other) sends via `POST /v1/messages` and lists via new `GET /v1/messages?agentId=&teamId=&limit=` over the existing D1 `messages` table; second-client delivery now uses the live `/v1/sessions/ws` subscription; `botbox msg` interops unchanged
- [x] Agent CRUD: `POST/PATCH/DELETE /v1/agents` on the existing `agents` table; Agent settings pane (label, provider profile from `GET /v1/providers`, workspace path) with Add / Save / Remove; strip refreshes from `GET /v1/agents`; Remove stays hidden when only one agent remains
- [x] Per-turn model override: Model field next to provider chips sends `ChatStreamRequest.model`; stream header shows the resolved id; worker/runner already forwarded it
- [x] Provider secret + base URL guard: cloud `resolveSecret` allowlist (`OPENAI_API_KEY`, `KILO_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `CUSTOM_API_KEY`); HTTPS or loopback/LAN HTTP base URLs; crafted `RUNNER_TOKEN` / cleartext public hosts fail closed
- [x] Custom provider profiles: `POST /v1/providers` upserts `profile_custom` (secret name only); shell Custom chip sets base URL / model / secret name and runs a cloud OpenAI-compatible turn
- [x] New chat / session reset: toolbar New chat mints `ses_{agentId}_{…}`, clears in-memory stream/history; prior session turns stay in D1
- [x] Persist chat turns + resume: D1 `chat_turns`, `GET /v1/sessions/:id/turns`, worker append on stream, Rune replay last N + resume
- [x] Skeleton: `create-rune-app` in-place + Bun workspaces + `turbo.json` + pin check
- [x] Protocol: OpenAI-compatible presets, event schema, fixtures, Rust mirror test
- [x] Hybrid path: Worker (D1, SessionHub, SSE, cloud route) + Runner (outbound WS, local base URL, approval queue)
- [x] Rune shell: provider picker, stream, queue drawer, runner badge + `cargo test -p app`
- [x] Edges: `apps/web` pairing/health, `apps/cli`, Android manifest check, `cargo xtask android --abi arm64-v8a` (build only)
- [x] Pin `packageManager` to Bun 1.5.0 (+ matching `bun-types` canary)
- [x] File byte transfer (not only metadata)
- [x] OpenCode as full workspace agent (beyond local OpenAI gateway)
- [x] Wire Rune client to live `/v1/chat/stream` (SSE)
- [x] OpenAI-compatible + OpenCode workspace drivers cover cloud/local chat presets
- [x] Desktop chrome: the shell draws a draggable caption band and clears Rune's window controls
- [x] Marketplace v0: D1 listings + list/get/install APIs; Rune Market tab installs agent templates
- [x] Editable prompt field in the Rune shell (Send uses typed text; empty prompt does not invent a message)
- [x] Reply to OpenCode permission prompts from the queue when approval mode is ask
- [x] Marketplace plugins: install writes OpenCode plugin files under `.opencode/plugins/<slug>/` on the selected agent runner workspace
- [x] Marketplace skills: install writes OpenCode skill packs under `.opencode/skills/<slug>/` on the selected agent runner workspace
- [x] Marketplace review-queue submissions: Market tab submit (agents/plugins/skills) + pending Approve/Reject that promotes into listings
- [x] Team tunnels: per-team SessionHub + join tokens (one runner per team); web mint + Rune team strip (no WebRTC)
- [x] Raise file cap to 32 MiB with streamed `file_put_chunk` frames (runner still holds bytes; no R2 yet)
- [x] Operator `botbox` CLI: `--json` / `--team` for health, teams, files, market, queue, chat, msg
- [x] CLI process provider adapter: `cli-local` preset + runner `BOTBOX_CLI_PROVIDER` (ACP still Later)
- [x] Embedded Pair browser: Windows `NativeView` + wry loads `apps/web` (`BOTBOX_PAIRING_URL`); other platforms show fallback
- [x] ACP adapter: `acp-local` preset + runner `BOTBOX_ACP_PROVIDER` (stdio JSON-RPC); stable Android debug keystore + `bun run build:force`
- [x] Non-Windows Pair tab: Open in browser (`Tx::open_url`) + Android loopback hint
- [x] Local hybrid smoke script (worker + runner + health)
- [x] Shell file browser (list/pull runner workspace files; no R2)
- [x] Files upload + smoke coverage (workspace put + hybrid smoke list/read)
