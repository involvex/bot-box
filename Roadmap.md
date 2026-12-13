# Roadmap

## Now

## Later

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
