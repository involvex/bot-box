# BotBox Maestro flows

End-to-end smoke tests for the BotBox Android shell (`dev.botbox.app`), driven by the
native-Windows Maestro CLI (`maestro mcp` is registered globally for Cursor/OpenCode;
the archived PyPI `maestro-mcp` is not used).

## Flows (all tagged `smoke`, all offline-safe)

| File                   | Covers                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------- |
| `00-launch.yaml`       | App launches to Chat; stream idle text, agent/provider header, runner badge                   |
| `01-navigation.yaml`   | Market → Files → Agent → Pair tabs and back to Chat (headers only, no data asserts)           |
| `02-chat-input.yaml`   | Provider chip switch (`Gemini`), typing into the prompt field, clearing it — never sends      |
| `03-empty-prompt.yaml` | Empty-prompt Send shows the local guard error, no network call                                |
| `04-toolbar.yaml`      | Queue drawer open/close and New chat (both wide and compact labels handled via optional taps) |
| `05-screenshot.yaml`   | `takeScreenshot: botbox-chat` evidence artifact                                               |

Selectors target visible text (with `|` alternation for wide/compact layouts) because
Rune `.key()`s are not Android accessibility IDs. After the first on-device MCP pass
(`list_devices` → `inspect_screen`), switch stable selectors to `id:` if Rune exposes them.

## Run

Build and install first — agents never run `adb install` / `am start`; print these for the user:

```powershell
cargo xtask android --abi arm64-v8a
adb install -r <path printed by xtask as Built APK>
adb shell am start -n dev.botbox.app/dev.rune.RuneActivity
```

Then, in PowerShell:

```powershell
bun run test:e2e
# equivalent manual runs:
maestro test .maestro --include-tags smoke --test-output-dir target/maestro-output
maestro test .maestro/00-launch.yaml
Get-ChildItem .maestro/*.yaml | ForEach-Object { maestro check-syntax $_.FullName }
```

Artifacts (screenshots, logs, `manifest.json`) land in `target/maestro-output/`, which is gitignored.

## Known limits

- A real chat round-trip is **not** covered: the phone cannot reach the worker at
  `http://127.0.0.1:8787` by itself. Use `adb reverse tcp:8787 tcp:8787` (user-run) with the
  local harness up (`bun run smoke` covers worker+runner), or a LAN `BOTBOX_WORKER_URL`.
  The APK also needs the `INTERNET` permission; without it, Refresh fails with
  `Operation not permitted (os error 1)`.
- Market/Files data areas, Pair WebView content, and cloud runs are out of scope for this set.
- `maestro login` is only needed for Maestro Cloud tools; local flows run unauthenticated.

See `AGENTS.md` ("Commands" / "Gotchas") and the global `maestro-e2e` skill for agent rules.
