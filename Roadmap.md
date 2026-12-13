# Roadmap

Scope: keep every item shippable with the current hybrid cut (Cloudflare Worker + self-host runner + Rune client). An item is "realistic" when the code already has the seam for it — an existing table, route, event, preset, or xtask flag — so it needs no new infrastructure. R2 stays parked under Blocked.

## Now

Next cut. Each item is independently shippable and has a concrete done condition.

- [ ] **Persist chat turns + resume** — add migration `0007_chat_turns.sql`, worker read/write of turns by `sessionId`, and have the Rune client replay the last N turns into `messages` instead of sending only the newest prompt. Done when two sends in one session carry the first turn and a client restart restores it.
- [ ] **New chat / session reset** — a _New chat_ action in the toolbar issues a fresh `sessionId` and clears the in-memory stream without deleting stored turns. Done when a new session starts with no history and the old one is still resumable.
- [ ] **Custom provider profiles** — `POST /v1/providers` creates a profile from a preset with secret **name** only (`ProviderProfile` already models it); wire the `custom` chip in the shell to base URL / model / secret name. Done when a custom OpenAI-compatible endpoint carries a full turn end-to-end.
- [ ] **Provider secret + base URL guard** — restrict `resolveSecret` to known provider key names and reject non-HTTPS cloud base URLs except explicit loopback/LAN. Done when a crafted profile cannot read `RUNNER_TOKEN` or POST a worker secret to an arbitrary host.
- [ ] **Per-turn model override** — expose a model field next to the provider chips, send `ChatStreamRequest.model`, and show the resolved model in the stream header. Worker and runner already accept `model`. Done when changing the field changes the provider request body.
- [ ] **Agent CRUD** — `POST /v1/agents`, `PATCH`, `DELETE /v1/agents/:id` plus a small Agent settings pane (label, provider profile, workspace path). Done when the shell can add, rename, and remove an agent without installing a marketplace listing.
- [ ] **Agent messages in the shell** — render `agent_msg` events in the stream and add a Messages drawer with from/to/body that calls the existing `POST /v1/messages`. Done when a message sent in the shell appears on a second client and in `botbox msg`.
- [ ] **Queue visibility** — `GET /v1/queues?status=`, `botbox queue list`, and a Rune drawer that lists pending approvals across the selected team. Done when a pending OpenCode/ACP permission is visible after switching screens.
- [ ] **One-time pairing codes** — `/v1/pair/complete` checks the code exists, is unexpired, and is unused before minting a token; mark it used in D1. Done when replaying the same code returns 400/404 instead of a second token.
- [ ] **Team token hygiene** — require an exact join token for all non-`global` teams, close the active runner socket on rotate, and add `DELETE /v1/teams/:id`. Done when a rotated token cannot rejoin and a deleted team disappears from the pairing UI and Rune strip.
- [ ] **Review-queue auth** — gate marketplace submit/approve/reject with `BOTBOX_OPERATOR_TOKEN` (supplied via `botbox --token` / shell settings). Done when unauthenticated approve returns 401 while install/list stay open.
- [ ] **x86_64 Android release artifact** — add a second android job entry in `.github/workflows/release.yml` for `--abi x86_64`; xtask already accepts both ABIs. Done when a tagged release attaches arm64-v8a and x86_64 APKs.

## Later

Useful, still local-first; land after the Now cut settles.

- [ ] **Binary file pull + save** — extend workspace `file_read` with a `base64` mode and let the Rune Files tab save bytes to the device; keep the current 64 KiB UTF-8 preview as default. Done when a pulled PNG opens on the phone.
- [ ] **File actions** — Delete and New folder in the Files tab, plus `botbox files rm/mkdir`, reusing `assertWorkspaceRelative`. Done when a created folder survives a refresh and a deleted file disappears from `file_list`.
- [ ] **Session list UI** — list persisted sessions per agent (after the Now persistence item), switch/resume, and delete. Done when a workspace restart shows the same session list.
- [ ] **Client WebSocket live updates** — make the Rune shell subscribe to `/v1/sessions/ws` in addition to SSE so queue, file, and agent messages arrive without polling a screen. Done when two clients see the same approval event live.
- [ ] **Attachment upload from phone** — pick an image/small file and push it through the existing chunked `POST /v1/files` path (48 KiB frames, 32 MiB cap). Done when the byte lands in the runner workspace and `file_meta` matches its hash.
- [ ] **Marketplace detail view** — show instructions / package files before install and filter listings by category or slug. Done when a plugin's file list is visible without installing.
- [ ] **Runner diagnostics pane** — surface runner id, last status change, and pending RPC count in the shell via `GET /v1/teams/:id`. Done when a disconnect reason is visible without reading logs.
- [ ] **Smoke: both chat routes** — extend `bun run smoke` with a stub OpenAI-compatible endpoint for the cloud route and a fake local provider for the runner route; assert `delta` → `done`. Done when smoke covers health, runner, workspace, and chat.
- [ ] **Runner container image** — publish a small image for `packages/runner` with `BOTBOX_WORKER_URL`, `BOTBOX_TEAM_ID`, `BOTBOX_RUNNER_TOKEN` documented. Done when `docker run` connects as a team runner.
- [ ] **SSE reconnect with backoff** — recover from a dropped stream with bounded retries and resume from the last received event. Done when killing a cloud stream mid-turn reconnects without duplicating a turn.
- [ ] **Markdown stream rendering** — render headings, code blocks, and links in the Rune stream instead of plain text, keeping tool-call lines distinct. Done when a fenced code sample is readable on desktop and phone.
- [ ] **CLI shell completions** — generate completions for `botbox` commands and `--json`/`--team` flags. Done when completions work for the documented commands.
- [ ] **Docs pass** — translate `Plan.md` to English and add pairing, team, provider, files, and CLI walkthroughs to `README.md`. Done when a fresh clone can reach a live chat from the README alone.

## Announce (free channels only)

Ship note first; drafts live in [SHARE.md](SHARE.md). Pick one free channel per item — no paid ads, boosts, or cold outreach.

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

## Blocked

- [ ] R2 blob store for cloud-only agents (no runner workspace) — parked: needs Cloudflare R2 / deploy path beyond hobby local runner bytes
- [ ] WebRTC multi-runner per team — parked: current SessionHub intentionally allows one active runner (replace-on-connect); concurrency needs a different ownership model

## Done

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
