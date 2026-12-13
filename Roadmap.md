# Roadmap

## Now

## Later

- [ ] ACP or CLI adapter when a provider cannot use OpenAI-compatible chat or the OpenCode session API
- [ ] Embedded browser when this Rune pin grows a webview slot
- [ ] Marketplace / team tunnels (OpenBot-parity extras)
- [ ] Raise the 1 MiB file cap with streamed frames or R2 for cloud-only agents
- [ ] Share file byte transfer: free announcement draft in SHARE.md
- [ ] Reply to OpenCode permission prompts from the queue when approval mode is ask
- [ ] Share OpenCode workspace agent: free announcement draft in SHARE.md
- [ ] Editable prompt field in the Rune shell (Send currently uses the canned sentence when the prompt is empty)
- [ ] Share live chat stream: free announcement draft in SHARE.md
- [ ] Share desktop chrome: free announcement draft in SHARE.md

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
- [x] ACP/CLI adapters: not added; chat completions and the OpenCode session API cover the current presets
- [x] Desktop chrome: the shell draws a draggable caption band and clears Rune's window controls
