---
name: rune-android
description: >-
  Build and package Rune Android apps with cdylib, rune::android_main!, the
  RuneActivity manifest, and cargo xtask android. Use when editing Android
  entry points, AndroidManifest.xml, or APK packaging in a create-rune-app project.
---

# Rune Android

## Rust

- `crates/app` is `cdylib` + `rlib`.
- Export `rune::android_main!(start)` behind `cfg(target_os = "android")`.
- Pad with `Cx::safe_area()` and `Cx::keyboard_inset()`.

## Manifest

`mobile/android/AndroidManifest.xml` must keep:

- `android.permission.INTERNET` (plus `ACCESS_NETWORK_STATE`) so the shell can open worker sockets; without `INTERNET`, Android returns `Operation not permitted (os error 1)`
- `android:usesCleartextTraffic="true"` while the worker URL stays `http://` loopback/LAN
- `Theme.DeviceDefault.NoActionBar`
- `android:windowSoftInputMode="adjustNothing"`
- `android:icon` / `android:roundIcon` pointing at `@mipmap/ic_launcher` (+ round)
- `dev.rune.RuneActivity` (prefer `launchMode="singleTask"` for deep links)
- `meta-data android:name="dev.rune.lib_name"` matching the underscored crate name
- `RuneClipboardProvider` authority `<package>.rune.clipboard`

Adaptive icons live under `mobile/android/res/` (`values/`, `drawable/`, `mipmap-anydpi-v26/`).

## Package

```sh
cargo xtask android --abi arm64-v8a
# or --abi x86_64
```

Prefer a shared `CARGO_TARGET_DIR` env var for the `.so`, APK out dir, and Kotlin host cache. Do not set `[build] target-dir` in `.cargo/config.toml`.

On Windows, `where kotlinc` may return an extensionless Unix script (CreateProcess error 193). The xtask prefers sibling `.bat`/`.cmd` and spawns them with `cmd /D /C`. The same applies to `d8`, `apksigner`, `zip`, and `jar`.

Resources: `aapt2 compile --dir mobile/android/res -o <out>/compiled-res`, then `aapt2 link` with each `*.flat` as a positional arg (do **not** pass `-S` to `link` for compiled resources).

The xtask loads the Kotlin host (`dev.rune.*`) from the same Rune pin as workspace `Cargo.toml`:

- `rune = { git = "...", rev = "..." }` — fetch that GitHub URL + rev (`raw.githubusercontent.com`); non-GitHub git pins are rejected
- `rune = { path = ".../crates/rune" }` — compile from `{path}/android/src/main/java/dev/rune/`

Do not vendor `.kt` files into the app.

Prints `adb install` / `am start` lines. Do **not** run adb install or launch — the developer runs those on their device.
