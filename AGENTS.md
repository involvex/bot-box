# AGENTS.md

## Commands

- `bun install` — JS workspace deps
- `bun run build` — turbo build (hashes `CARGO_TARGET_DIR`)
- `bun run build:force` — turbo build with `--force` (skip cache after moving target dir)
- `bun run check` — turbo `bun check` typecheck across JS packages
- `bun run smoke` — local hybrid smoke (`cf dev` worker + runner + `/v1/health` + connected team + two-client `/v1/sessions/ws` + cloud/runner chat)
- `bun run fmt` / `bun run fmt:check` / `bun run lint` — format via `bunfig.toml` `[fmt]` (`lint` = `fmt --check`; no ESLint yet)
- `rune check --pins-only` — identical Rune URL + rev (uses `.rune-pin.json` when present)
- `rune pins sync --rev <sha>` — rewrite Rune pins/patches and write `.rune-pin.json`
- `rune check --manifest-path crates/desktop/Cargo.toml` — pins + `cargo check` (root `Cargo.toml` is a virtual workspace)
- `rune dev --manifest-path crates/desktop/Cargo.toml` — desktop hot reload / watch-and-restart
- `bun run --filter @botbox/mobile dev` — build APK and print `adb reverse` / install / launch (agents never run `adb`)
- `bun run --filter @botbox/protocol test`
- `bun run --filter @botbox/worker test`
- `bun run --filter @botbox/runner test`
- `bun run --filter @botbox/worker dev` — `cf dev` local (needs Node; `cf` does not run on Bun)
- `bun run --filter @botbox/worker cf-typegen` — generate `.cloudflare/types` from `cloudflare.config.ts`
- `cf d1 migrations apply <database-id> --local --dir migrations` — apply worker D1 SQL from `packages/worker` (omit `--local` for the deployed `bot-box` database)
- `bun run --filter @botbox/runner dev` — self-host daemon
- `bun run --filter @botbox/web dev` — pairing UI
- `bun run --filter @botbox/cli start -- health`
- `bun run --filter @botbox/cli test`
- `cargo test -p app` — headless shell + protocol fixture tests
- `cargo xtask android --abi arm64-v8a` — build APK (no adb; signs with `~/.android/debug.keystore`; `--abi x86_64` also supported)
- `maestro --help` / `maestro test <flow.yaml>` — Maestro E2E (native Windows install in `~/.local/share/maestro`, shim `~/.local/bin/maestro.cmd`)
- `bun run test:e2e` — Maestro smoke flows in `.maestro/` (offline-safe set; artifacts in `target/maestro-output/`; no chat round-trip until the worker is phone-reachable)
- Tag `v*` runs `.github/workflows/release.yml` (desktop binaries + Android arm64-v8a and x86_64 APKs). To rebuild assets for an existing tag after a workflow fix: `gh workflow run Release --ref main -f tag=v0.1.0`

## Layout

- `crates/app` — shared UI (`view.rs` is hot-patchable) + Rust protocol mirror
- `crates/desktop` — thin native binary
- `mobile/android` — AndroidManifest.xml + adaptive icon `res/`
- `packages/protocol` — OpenAI-compatible presets + BotBox events
- `packages/worker` — Cloudflare Worker (`cloudflare.config.ts`, D1, SessionHub DO, SSE)
- `packages/runner` — outbound WS daemon, local gateway, approval queue
- `apps/web` — pairing + health only
- `apps/cli` — `botbox` operator CLI (`--json`, `--team`, `--token`; teams/files/market/queue/chat)
- `apps/desktop` / `apps/mobile` — Bun wrappers for rune / xtask
- `xtask` — cross-platform APK packager
- `.agents/skills` — project agent skills

## Conventions

- Keep `rune`, `rune-kit`, `rune-theme-opencode`, and every `[patch.crates-io]` entry on one URL + rev. Commit `.rune-pin.json` so `rune check` reads that rev's required patches.
- Prefer `rune_theme_opencode::kit` semantic colors (`k.c.*`) over raw hex.
- Pad with `Cx::safe_area()` and `bottom.max(cx.keyboard_inset())`.
- Springs use bounce `0.0`.
- Provider secrets are names only (`OPENAI_API_KEY`, `KILO_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `CUSTOM_API_KEY`); never put values on argv or in git.
- Cloud keys stay on the worker; local keys stay on the runner.
- Custom chip upserts stable `profile_custom` via `POST /v1/providers` (secret name only; base URL + model required).

## Gotchas

- Do not run `bunx create-turbo .` in this repo; Bun workspaces were added by hand beside the Cargo workspace.
- Do not vendor Rune Kotlin sources; xtask loads them from the workspace Rune pin. Keep `KOTLIN_FILES` in `xtask/src/main.rs` in sync with `crates/rune/android/.../dev/rune/*.kt` at the pinned rev.
- Do not run `adb install` / `am start` from agents; print the commands instead.
- Prefer shared `CARGO_TARGET_DIR`; avoid `[build] target-dir` in `.cargo/config.toml`. When another project holds that lock, set `CARGO_TARGET_DIR` to a dedicated path (e.g. `F:\repos\cargo-target`). After moving it, use `bun run build:force` once if turbo still skips.
- Desktop `sccache` “connection closed” / `Failed to read response header` (Windows 10054) is a flaky local wrapper, not app code. Restart with `sccache --stop-server` then `sccache --start-server`, or build once with `$env:RUSTC_WRAPPER=$null` / `set RUSTC_WRAPPER=`. Android R8 “Unexpected error during rewriting of Kotlin metadata” lines from the Rune Kotlin host are warnings; the APK still packages when xtask prints `Built APK`.
- Turbo 2 defaults to strict env: `ANDROID_HOME` / `ANDROID_SDK_ROOT` (and related) must stay in `turbo.json` `globalPassThroughEnv` or `turbo run build` drops them before xtask. `CARGO_TARGET_DIR` is in `globalEnv` so path changes bust the cache.
- `@botbox/desktop#build` and `@botbox/mobile#build` are `cache: false` + `outputs: []` in `turbo.json`: their artifacts land in `CARGO_TARGET_DIR` (release exe / xtask APKs), never `dist/`, so Turbo must not cache them — Cargo/xtask incremental builds are the cache.
- xtask signs APKs with `%USERPROFILE%\.android\debug.keystore` (not under the wiped ABI out dir). First install after older throwaway certs: `adb uninstall dev.botbox.app` then `adb install -r`.
- Android sources live under `mobile/android`, not `apps/mobile`. The APK needs `INTERNET` (and cleartext HTTP) or every worker `TcpStream` fails with `Operation not permitted (os error 1)`.
- `packageManager` is `bun@1.5.0`; `bun-types` tracks the matching canary until a stable 1.5.0 types package ships.
- Worker config is `packages/worker/cloudflare.config.ts`. Run `cf` on Node. Local D1 migrations use `cf d1 migrations apply … --local --dir migrations`; the deployed DB needs the same files applied without `--local`. `cf` still lists `wrangler` as a dependency because `cf deploy` delegates the bundle step to Wrangler.
- Keep `.rune-pin.json` in the repo so `rune check` uses that rev's required patches (this pin lists none). A CLI newer than the workspace pin can otherwise demand a different patch list.
- This Rune rev uses `.padding(n)` / `.grow(1.0)` / `Cx<State>` (not scaffold `.p` / bare `.grow()`).
- File bytes move as `file_chunk` events (48 KiB, max 32 MiB). Worker forwards one `file_put_chunk` WS frame per chunk; D1 `file_meta` stores metadata only; the runner workspace holds the bytes.
- Workspace browser: `GET /v1/workspace/files?agentId=&teamId=&prefix=`, `…/content?name=` (UTF-8 preview default; `encoding=base64` for bytes ≤512 KiB), `POST /v1/workspace/files` (`text` or `dataBase64`, ≤512 KiB), `POST /v1/workspace/mkdir`, and `DELETE /v1/workspace/files?name=` use SessionHub `/runner/rpc` (`file_list` / `file_read` / `file_write` / `file_mkdir` / `file_delete`). Shell Files tab Put / Save / Delete / New folder + `botbox files put --data` / `--sync` / `cat --base64` / `rm` / `mkdir`. Larger uploads stay on chunked `POST /v1/files`. Catalog `GET /v1/files` remains D1 metadata only. Save writes to `BOTBOX_DOWNLOAD_DIR` or `~/BotBox/Downloads` and tries `file://` open.
- `bun run smoke` asserts health, runner connected, workspace put/list/read/mkdir/rm/base64, two `/v1/sessions/ws` clients receiving the same `agent_msg`, cloud SSE `delta`→`done` against a loopback stub, runner WS `delta`→`done` via a fake `BOTBOX_CLI_PROVIDER`, and `GET`/`DELETE /v1/sessions`.
- OpenCode on the runner uses `/api/session` plus `/api/event` in the agent directory. `OPENCODE_SERVER_PASSWORD` stays on the runner (HTTP Basic user `opencode`). Other local gateways stay on chat completions.
- The Rune client posts to `BOTBOX_WORKER_URL` (default `http://127.0.0.1:8787`) `/v1/chat/stream` and applies SSE `data:` events in `poll`. SSE events carry `id:`; a dropped stream retries with bounded backoff and `Last-Event-ID` / `resume: true` so SessionHub replays the in-flight turn. Only loopback and private LAN hosts are allowed. A Model field next to the provider chips sends `ChatStreamRequest.model` (empty falls back to the profile default) and the stream header shows the resolved id.
- The Rune shell also keeps `/v1/sessions/ws?team=` open and applies `queue_status`, `agent_msg`, `file_meta`, `workspace`, and `runner_status` live. Chat `delta`/`done` stay on SSE so a hub broadcast cannot double-append tokens. HTTP queue/message refresh remains the reconnect fallback.
- Chat turns persist in D1 `chat_turns` (not `messages`). Worker appends the latest user on `/v1/chat/stream` and the assistant on `done`, skipping a retry that repeats the last role+content; `GET /v1/sessions/:sessionId/turns` resumes. `GET /v1/sessions?agentId=&teamId=&limit=` lists persisted sessions (preview = first user turn); `DELETE /v1/sessions/:sessionId` removes that session's turns. The shell Sessions drawer lists/opens/deletes for the selected agent; a never-sent New chat stays off the list until its first turn. Agent switch still returns to default `ses_{agentId}`. Toolbar **New chat** mints `ses_{agentId}_{…}`, clears in-memory stream/history only (old session stays resumable in D1).
- Pair tab loads `BOTBOX_PAIRING_URL` (default `http://127.0.0.1:8788`, same loopback/LAN allowlist) — the `apps/web` pairing UI. Windows hosts it via `El::native_view` + wry WebView2; every platform also has **Open in browser** (`Tx::open_url`). macOS/Linux/Android use that path as the primary Pair UX. On a physical Android device, `127.0.0.1` is the phone — `adb reverse tcp:8788 tcp:8788` or a LAN `BOTBOX_PAIRING_URL`.
- Provider drivers: `openai-compatible`, `opencode-workspace`, `cli-process` (`BOTBOX_CLI_PROVIDER`; JSON stdin → text stdout), `acp` (`BOTBOX_ACP_PROVIDER`; stdio ACP JSON-RPC).
- Cloud `resolveSecret` only reads the provider key allowlist (`OPENAI_API_KEY`, `KILO_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`, `CUSTOM_API_KEY`); cloud base URLs must be HTTPS or loopback/LAN HTTP. `RUNNER_TOKEN` is never a provider secret.
- Desktop chrome is `App::titlebar` plus a `.window_drag()` band padded by `Cx::chrome_insets`. This Rune pin exposes `NativeView` / `El::native_view` (Windows Pair tab uses it).
- Marketplace: `GET/POST /v1/marketplace/listings…` — agent templates clone a D1 agent row; plugin listings require `{ agentId }` and forward `plugin_install` so the runner writes `.opencode/plugins/<slug>/`; skill listings require `{ agentId }` and forward `skill_install` so the runner writes `.opencode/skills/<slug>/`. Submissions: `GET /v1/marketplace/submissions` stays open; `POST /v1/marketplace/submissions` plus `…/:id/approve|reject` require `Authorization: Bearer` matching `BOTBOX_OPERATOR_TOKEN` (fail closed if unset). CLI: `botbox --token` or `BOTBOX_OPERATOR_TOKEN`. Shell Market tab has an Operator token field. Approve inserts into `marketplace_listings`. Install/list stay open.
- Team tunnels: `GET/POST /v1/teams`, `GET/DELETE /v1/teams/:id`, `POST …/rotate-token`. Non-`global` teams require a non-empty exact join token. Rotate and delete close the active runner socket (`/runner/disconnect`). `global` cannot be deleted. Runner connects to `/v1/runner/ws?team=<id>` with Bearer join token (`BOTBOX_TEAM_ID` + `BOTBOX_RUNNER_TOKEN`). One active runner per team SessionHub (replace-on-connect). Chat/queue/files/install take optional `teamId` (default `global`). Mint and delete teams in `apps/web`; Rune toolbar selects the team (`Refresh teams` reloads the strip).
- Prompt bar is `rune_kit::TextInput` bound to `State.prompt` (`TextEdit`). Send / Return refuse an empty prompt instead of inventing a canned sentence.
- OpenCode ask mode: permission prompts become pending queue items; Approve/Reject hits `POST /v1/queues/:id/approve|reject`, the runner replies with `once`/`reject`. `GET /v1/queues?status=&teamId=` lists D1 `tasks` (runner `queue_status` events are persisted); `botbox queue list` and the Rune drawer reload pending items on startup, team switch, screen change, and WS reconnect. Live `queue_status` also arrives on `/v1/sessions/ws`.
- Pairing: `POST /v1/pair` mints a short-lived code; `POST /v1/pair/complete` requires the code to exist, be unexpired, and unused, then marks it used. Replay returns 400/404.
- Agent CRUD: `POST/PATCH/DELETE /v1/agents` (label, `providerProfileId`, `workspacePath`); shell Agent tab refreshes from `GET /v1/agents` + `GET /v1/providers`. Remove stays hidden when only one agent remains; delete cleans `agent_plugins` / `agent_skills` / `workspaces` and leaves `chat_turns`.
- Maestro MCP is the bundled `maestro mcp` (global Cursor `~/.cursor/mcp.json` + OpenCode `~/.config/opencode/opencode.json`); the archived PyPI `maestro-mcp` is unused. Agents still never run `adb install` / `am start` — print those commands for the user.
- Pairing UI on `:8788` needs worker CORS (`OPTIONS` 204 + `Access-Control-Allow-Origin` for loopback/LAN). `@botbox/worker` `dev` and `bun run smoke` apply local D1 migrations first. Missing D1 rows fall back to builtin presets; unknown profile ids return `unknown_provider` instead of OpenAI. Kilo chat looks up `KILO_API_KEY`.
- Settings (`GET/PUT /v1/secrets`) reports allowlisted names as set/missing only. Overlay lives in SessionHub storage; local `BOTBOX_ENV=dev` also writes gitignored `packages/worker/.env`. Empty save leaves the current value. Never log or return secret values.

## Current work

- See [Roadmap.md](Roadmap.md). Session list UI + smoke for both chat routes landed. Remaining Later items wait. R2 parked under Blocked.

## Learned preferences

- Dark mode default via `rune_theme_opencode::kit(cx.system_dark())`.
- First cut is hybrid (Worker streaming + Runner) with `apps/web` as pairing only.

## Learned workspace facts

- `create-rune-app` scaffolded desktop+android; current pin is `fe9b5cfd5409…` (NativeView / Windows HWND host; matches the installed `rune` CLI).
- Turborepo Basic example is wrong for this product; use hand-rolled `apps/*` + `packages/*`.
