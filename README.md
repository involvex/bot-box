# Bot-Box

Provider-neutral cross-platform agent workspace (Rune UI + Cloudflare Worker + optional self-host runner). OpenAI-compatible presets cover OpenAI, Kilo Gateway, Gemini, xAI, and custom base URLs. OpenCode attaches via the runner as a workspace agent (session scoped to the agent directory). Other local base URLs stay OpenAI-compatible chat completions.

See [Plan.md](Plan.md) and [Roadmap.md](Roadmap.md).

## Quick start

```sh
bun install
rune check --pins-only
rune check --manifest-path crates/desktop/Cargo.toml
rune dev --manifest-path crates/desktop/Cargo.toml

# TypeScript packages
bun run --filter @botbox/protocol test
bun run --filter @botbox/worker dev
bun run --filter @botbox/runner dev
bun run --filter @botbox/web dev
bun run --filter @botbox/cli start -- health

# Native tests / Android build (no adb)
cargo test -p app
cargo xtask android --abi arm64-v8a
```

## Layout

| Path                           | Role                                 |
| ------------------------------ | ------------------------------------ |
| `crates/app`                   | Shared Rune UI (`view.rs`)           |
| `crates/desktop`               | Desktop binary                       |
| `mobile/android`               | Manifest + icons                     |
| `packages/protocol`            | Shared events + presets              |
| `packages/worker`              | Cloudflare Worker                    |
| `packages/runner`              | Self-host daemon                     |
| `apps/web`                     | Pairing + health only                |
| `apps/cli`                     | `botbox` CLI                         |
| `apps/desktop` / `apps/mobile` | Bun script wrappers for rune / xtask |
