# Bot-Box

**Kurzfassung:** Provider-neutrale Cross-Platform-Alternative zu OpenBot und Grok Bot auf **Rune UI** (Desktop + Android), mit **Bun/TypeScript** für Cloudflare Worker (SSE/WebSocket, D1, Durable Objects) und optionalem **Self-Host-Runner**. Ein OpenAI-kompatibler Treiber bedient OpenAI, Kilo Gateway, Gemini, xAI und freie Base-URLs. OpenCode hängt als lokales Gateway oder Workspace-Agent am Runner. Grok/xAI ist nur ein Preset.

---

## Architektur

```text
Rune Client (crates/app)
  ↔ POST /v1/chat/stream (SSE)
Cloudflare Worker (packages/worker)
  ├── D1 (agents, providers, workspaces, tasks, messages, file meta, pairing, teams, marketplace listings/submissions + agent_plugins/skills)
  ├── SessionHub DO (per-team hub: live stream, client subscribers, one runner socket)
  ├── cloud route → OpenAI-compatible API (OpenAI / Kilo / Gemini / xAI / custom)
  └── runner route → outbound WS → Self-Host Runner
        └── OpenCode workspace agent, or a local OpenAI-compatible base URL
```

| Schicht        | Stack                                           | Aufgabe                                                         |
| -------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| Native UI      | Rust, `rune`, `rune-kit`, `rune_theme_opencode` | Agents, Provider-Wahl, Stream, Queue, Marketplace, Runner-Badge |
| Build & Dev    | `rune-cli`, `cargo xtask android`, Bun + Turbo  | Hot-patch Views, Pin-Checks, APKs, JS-Pakete                    |
| Edge Backend   | Bun, Cloudflare Workers, D1, Durable Objects    | Streaming, Sync, Auth/Pairing, cloud Provider-Proxy             |
| Self-Host Node | Bun Daemon                                      | Lokale Execution, OpenCode/Gateway, Workspace, Approval-Queue   |

### Routing pro Agent

- `cloud` — Worker ruft die konfigurierte Base-URL mit serverseitigem Secret.
- `runner` — Worker schickt denselben normalisierten Request an den verbundenen Runner. Lokale Keys bleiben am Runner.

### Provider-Modell

Ein Treiber `openai-compatible` (Chat Completions + SSE). Presets unterscheiden sich nur durch `baseUrl`, Modell-ID und Secret-Namen:

| Preset       | Base URL (Referenz)                                                         | Secret-Name      |
| ------------ | --------------------------------------------------------------------------- | ---------------- |
| OpenAI       | `https://api.openai.com/v1`                                                 | `OPENAI_API_KEY` |
| Kilo Gateway | `https://ai-gateway.kilo.ai/api/v1`                                         | `KILO_API_KEY`   |
| Gemini       | Google OpenAI-compatible endpoint (bei Implementierung gegen aktuelle Doku) | `GEMINI_API_KEY` |
| xAI          | `https://api.x.ai/v1`                                                       | `XAI_API_KEY`    |
| Custom       | freie Base-URL                                                              | konfigurierbar   |

OpenCode am Runner ist ein Workspace-Agent (`/api/session` im Agent-Verzeichnis, Events über `/api/event`). Andere lokale Gateways bleiben OpenAI-kompatible Chat Completions. `allow` beantwortet OpenCode-Permissions mit `once`; `ask` stellt sie in die Queue, und Approve/Reject am Shell (über Worker → Runner) antwortet mit `once` bzw. `reject`.

Neben Chat Completions und der OpenCode-Session-API gibt es `cli-process` (Runner spawnt `BOTBOX_CLI_PROVIDER`) und `acp` (Runner spawnt `BOTBOX_ACP_PROVIDER` als stdio Agent Client Protocol).

---

## Repo-Layout

```text
Cargo.toml  rune.toml  package.json  turbo.json
apps/desktop/     # Scripts → rune (cwd = Repo-Root)
apps/mobile/      # Scripts → cargo xtask android
apps/web/         # Pairing + Health only
apps/cli/         # operator CLI: teams, files, market, queue, chat (--json/--team)
packages/protocol/
packages/worker/
packages/runner/
packages/typescript-config/
crates/app/       # cdylib + rlib, view.rs, android_main
crates/desktop/   # thin rune::run
mobile/android/   # Manifest + icons (Rune path, not under apps/mobile)
xtask/
```

**Turborepo:** Nicht `bunx create-turbo . -m bun` in dieses Repo. Rune zuerst (`create-rune-app --force --no-git`), dann Bun-Workspaces und `turbo.json` von Hand. Bun sieht `crates/` nicht.

---

## Rune-UI-Regeln

- Views in `crates/app/src/view.rs`: `col` / `row` / `el` / `text`, `rune_kit::root`
- Desktop `App::titlebar` (28px). The caption band is `.window_drag()` and pads `Cx::chrome_insets` so the title stays clear of traffic lights and caption buttons. Pair tab embeds `apps/web` on Windows via `El::native_view` + wry (`BOTBOX_PAIRING_URL`, default `http://127.0.0.1:8788`); all platforms expose **Open in browser** (`Tx::open_url`) for the same URL (primary path on non-Windows).
- `rune_theme_opencode::kit(cx.system_dark())`, nur `k.c.*`
- Springs: Bounce `0.0`
- `Cx::safe_area()` und `bottom.max(cx.keyboard_inset())`
- Pins: eine Git-URL + eine `rev` für `rune`, `rune-kit`, `rune-theme-opencode`, `[patch.crates-io]` → `rune check --pins-only`
- Android: `Theme.DeviceDefault.NoActionBar`, `adjustNothing`, `dev.rune.RuneActivity` (`singleTask`), `dev.rune.lib_name`, `RuneClipboardProvider`
- Nie `adb install` / `am start` aus Agenten ausführen

---

## Protokoll (packages/protocol)

Normalisierte Events (JSON Schema + TypeScript + Rust-Fixtures):

`delta`, `tool_call`, `done`, `error`, `queue_status`, `agent_msg`, `file_meta`, `file_chunk`, `workspace`, `runner_status`

File bytes move as `file_chunk` (base64, 48 KiB, max 32 MiB). The worker streams one `file_put_chunk` WS frame per chunk (no multi-chunk mega JSON). D1 keeps `file_meta` only. The runner workspace is the byte store.

---

## Verifikation (nach jedem Schritt)

```sh
rune check --pins-only
rune check
rune dev
bun run --filter @botbox/worker dev
bun test
cargo test -p app
cargo xtask android --abi arm64-v8a   # nur bauen; Install-Zeile ausgeben
```

Siehe [Roadmap.md](Roadmap.md) für die Phasenreihenfolge.
