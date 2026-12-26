---
name: rune-cli
description: >-
  Run and keep Rune pins healthy with rune dev, rune check, rune doctor, and
  rune.toml. Use when developing a create-rune-app project, bumping the Rune
  revision, debugging hot reload, or explaining why create-rune-app replaced rune new.
---

# Rune CLI

Upstream `rune-cli` owns the dev loop. This scaffolder (`create-rune-app`) replaces `rune new` for desktop + Android workspaces.

## Commands

```sh
rune dev                 # hot patch (dx 0.7.10) or watch-and-restart
rune check               # pins + cargo check
rune check --pins-only   # pin URL/rev/patches only
rune pins sync --rev <sha>  # rewrite pins and write .rune-pin.json
rune doctor              # toolchain / platform prerequisites
```

On Windows, stock `dx` 0.7.10 often falls back to watch-and-restart. Prefer that unless a patched `dx` is available via `RUNE_DX`.

## Pins

`rune`, `rune-kit`, `rune-theme-opencode`, and every `[patch.crates-io]` entry must share one git URL and one `rev`. Cargo treats each pair as a different source.

Without `.rune-pin.json`, `rune check` uses the installed CLI's compile-time patch list. A newer CLI can then demand removal of patches the workspace pin still needs. Write the pin file with `rune pins sync --rev <workspace-sha>`.

When bumping:

1. Run `rune pins sync --rev <new-sha>` (or change every `rev` together and refresh the patch crate list from that revision's root `Cargo.toml`).
2. Run `rune check --pins-only`.

## Config

`rune.toml` `[dev]` sets `patch` globs, `features`, and `bin` (desktop package name). The workspace `Cargo.toml` must keep `[features] hot = ["rune/hot"]` and `[profile.rune-hot]`.
