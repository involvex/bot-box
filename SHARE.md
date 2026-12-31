# Share draft

## Session list + chat-route smoke

### Audience

Someone who already saved chats in Bot-Box and wants to reopen an older session after a restart, plus anyone running `bun run smoke` who needs proof that cloud SSE and runner chat both finish a turn.

### Announcement

The Rune shell now has a **Sessions** drawer. It lists persisted chats for the selected agent from `GET /v1/sessions`, reopens one with the same resume path as startup, and deletes a session with `DELETE /v1/sessions/:id`. A new chat still stays off the list until the first turn is saved. `bun run smoke` also runs both chat routes: a loopback stub for cloud SSE `delta` → `done`, and a fake CLI provider so the runner streams the same events back over `/v1/sessions/ws`.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Live updates + SSE reconnect

### Audience

Someone running two Bot-Box shells (desktop + phone, or two desktops) who currently has to change screens before a pending approval or agent message shows up, or who loses a cloud chat turn when the stream drops.

### Announcement

The Rune shell now keeps a `/v1/sessions/ws` subscription for the selected team, so queue approvals, agent messages, file metadata, and runner status arrive live. Chat tokens still stream over SSE. If that stream drops mid-turn, the client retries with backoff and `Last-Event-ID`; the worker replays SessionHub events and skips a duplicate user or assistant turn. `bun run smoke` opens two WebSocket clients and checks they both see the same `agent_msg`.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Stabilize local stack + Settings

### Audience

Someone running Bot-Box locally (worker + pairing UI + Rune shell) who hit CORS, empty D1, Kilo looking for `OPENAI_API_KEY`, or opaque connection errors.

### Announcement

Bot-Box local pairing from `:8788` now talks to the worker with CORS, and `bun run --filter @botbox/worker dev` migrates local D1 first. Kilo chat looks up `KILO_API_KEY`. The Settings pane saves allowlisted provider keys on the worker and only shows set/missing — never the value. The shell is chat-first: compact nav, a scrollable transcript, and a status line for worker/runner/key state.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Binary file pull + save

### Audience

Operators browsing a runner workspace from the Bot-Box shell who need a PNG or other binary file on the phone or desktop, not only a UTF-8 preview.

### Announcement

The Files tab can now Save a workspace file. Pull still shows a UTF-8 preview up to 64 KiB. Save asks the worker for `GET /v1/workspace/files/content?encoding=base64` (up to 512 KiB), writes the bytes under `BOTBOX_DOWNLOAD_DIR` or `~/BotBox/Downloads`, and tries to open the saved `file://` URL. `botbox files cat --base64` returns the same payload. Larger files still use chunked `POST /v1/files/pull`.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Files tab delete / new folder

### Audience

Someone managing a runner workspace from the Bot-Box shell or `botbox` CLI who needs to create a folder or remove a file without dropping to the runner machine.

### Announcement

The Files tab now has New folder and Delete. The worker forwards `file_mkdir` and `file_delete` over the existing SessionHub RPC, with paths checked by `assertWorkspaceRelative`. A created folder stays after Refresh. A deleted file disappears from `file_list`. Empty folders can be removed; a non-empty folder is refused. The same operations are `botbox files mkdir` and `botbox files rm`.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Agent messages in the shell

### Audience

Operators handing work between agents (for example Primary → Research) without leaving the Bot-Box shell or dropping to a terminal.

### Announcement

Bot-Box now has a Messages drawer in the shell. Pick From/To agents (From defaults to the selected agent, To to the other one) and a body, and Send posts to `POST /v1/messages`; the worker persists it in D1, broadcasts an `agent_msg` event, and a second client picks it up from the new `GET /v1/messages` list. Messages also render inline in the chat stream, and `botbox msg --from --to --body` talks to the same endpoint.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Per-turn model override

### Audience

Operators who switch models on a provider without editing the saved profile.

### Announcement

Bot-Box now has a Model field next to the provider chips. Leave it blank to use the profile default, or type an id for this turn. Send posts `ChatStreamRequest.model` to `/v1/chat/stream`, the worker (or runner) puts that id on the provider request, and the stream header shows what was resolved.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Custom provider profiles

### Audience

Operators who want Bot-Box to talk to any OpenAI-compatible endpoint (local gateway, proxy, or third-party host) without forking the preset list.

### Announcement

Bot-Box now has a Custom provider chip. You set a base URL, model id, and the **name** of a worker secret (never the key itself). The shell upserts `profile_custom` via `POST /v1/providers`, then streams a normal cloud chat turn against that endpoint. Presets for OpenAI, Kilo, Gemini, xAI, OpenCode, and ACP stay as they were.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Audience

People building a self-hosted agent workspace who need to move real files between a phone client and the machine running the agent.

## Announcement

Bot-Box can now transfer file bytes, not just file metadata. A client posts base64 chunks to the worker (48 KiB each, up to 32 MiB). The worker hashes the upload, stores size/hash in D1, and streams each chunk to the runner as its own `file_put_chunk` WebSocket frame so no multi-chunk mega JSON hits the wire. The runner writes bytes inside that agent's workspace and refuses paths that escape it. Pulling a file sends the same `file_chunk` events back.

Repo: https://github.com/involvex/bot-box

## Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

## Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## OpenCode workspace agent

### Audience

People who already run OpenCode on a machine and want a phone or desktop client to talk to that workspace.

### Announcement

The Bot-Box runner can drive OpenCode as a workspace agent, not only as an OpenAI-compatible chat URL. It opens a session in the agent directory, sends the latest user message, and maps text, tool calls, and permission prompts back onto the Bot-Box event stream. With approval mode `allow`, permission prompts are accepted once. With `ask`, they land in the queue until you Approve or Reject. The OpenCode password stays on the runner.

Repo: https://github.com/involvex/bot-box

## OpenCode ask replies

### Audience

Someone running Bot-Box against OpenCode with `BOTBOX_APPROVAL=ask` who needs to allow or deny tool permissions from the shell.

### Announcement

When OpenCode asks for a permission and the runner is in ask mode, Bot-Box parks the prompt in the task queue instead of auto-allowing it. Approve or Reject in the shell posts through the worker to the runner, which replies to OpenCode with `once` or `reject` so the turn can continue.

Repo: https://github.com/involvex/bot-box

## Live chat stream

### Audience

Someone running the Bot-Box worker on their own machine who wants the desktop or Android shell to show the real stream.

### Announcement

Send in the Bot-Box shell now posts to the worker's `/v1/chat/stream` endpoint and appends SSE deltas, tool calls, and errors as they arrive. The client only talks to loopback or a private LAN address (`BOTBOX_WORKER_URL`, default `http://127.0.0.1:8787`). Start the worker, run the desktop app, and press Send.

Repo: https://github.com/involvex/bot-box

## Desktop chrome

### Audience

Someone running the Bot-Box desktop app who wants the window to move like a normal desktop window.

### Announcement

The desktop shell now draws its own caption band. Drag that band to move the window. The title stays clear of the macOS traffic lights and the Windows caption buttons. Android still uses the in-app toolbar title.

Repo: https://github.com/involvex/bot-box

## Embedded Pair browser

### Audience

Someone running Bot-Box on Windows who wants pairing and team-token minting without leaving the desktop shell.

### Announcement

Bot-Box on Windows embeds the local `apps/web` pairing UI with WebView2 (Rune `NativeView` + wry). Every platform also has **Open in browser**, which hands `BOTBOX_PAIRING_URL` (default `http://127.0.0.1:8788`, loopback/LAN only) to the system browser — that is the primary Pair path on macOS, Linux, and Android. Chat still uses `BOTBOX_WORKER_URL`. On a physical Android device, reverse the port (`adb reverse tcp:8788 tcp:8788`) or point `BOTBOX_PAIRING_URL` at your LAN host. Needs `bun run --filter @botbox/web dev` (and a worker) for a live page.

Repo: https://github.com/involvex/bot-box

### Free channels (pick one)

- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

### Do not

- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale

## Marketplace v0

### Audience

Someone who wants shared agent templates without copying conversations, keys, or workspace files.

### Announcement

Bot-Box now has a small Marketplace. The worker stores agent templates in D1 and exposes list, get, and install routes. Install clones a local agent row (instructions + default provider profile) under a new id. The desktop and Android shell have a Market tab that refreshes listings and installs over the same loopback or private LAN worker URL. Plugins, skills, review submissions, and team tunnels are not in this cut.

Repo: https://github.com/involvex/bot-box

## Marketplace plugins

### Audience

Someone running Bot-Box with a self-host runner who wants OpenCode plugins from the Market tab.

### Announcement

Marketplace plugins are live. Pick an agent, open Market, and Install on a plugin listing. The worker forwards a `plugin_install` to the runner, which writes the pack under `.opencode/plugins/<slug>/` in that agent’s workspace so OpenCode can load it on the next session. Agent templates still clone as before. Skills and a review queue are still Later.

Repo: https://github.com/involvex/bot-box

## Marketplace skills

### Audience

Someone running Bot-Box with a self-host runner who wants OpenCode skills from the Market tab.

### Announcement

Marketplace skills are live. Pick an agent, open Market, and Install on a skill listing. The worker forwards a `skill_install` to the runner, which writes the pack under `.opencode/skills/<slug>/` (with `SKILL.md`) in that agent’s workspace so OpenCode can discover it. Plugins still land under `.opencode/plugins/`. A review queue for community submissions is still Later.

Repo: https://github.com/involvex/bot-box

## Marketplace review-queue

### Audience

Someone running Bot-Box locally who wants to propose marketplace agents, plugins, or skills and approve them before they become installable listings.

### Announcement

Marketplace submissions are live. Open Market, fill in title/summary/body, pick Agent / Plugin / Skill, and Submit. Pending items show in the review queue; Approve promotes them into listings (Reject drops them). No extra auth beyond the usual loopback/LAN worker URL.

Repo: https://github.com/involvex/bot-box

## Team tunnels

### Audience

Someone running Bot-Box with more than one self-host runner who wants isolated team hubs without WebRTC.

### Announcement

Team tunnels are live. Create a team on the pairing page to mint a join token, point the runner at `BOTBOX_TEAM_ID` + `BOTBOX_RUNNER_TOKEN`, and pick that team in the Rune toolbar. Each team gets its own SessionHub with one active runner (replace-on-connect). Chat, queue, files, and marketplace installs follow the selected team. No WebRTC in this cut.

Repo: https://github.com/involvex/bot-box

## 32 MiB streamed file frames

### Audience

People who hit the old 1 MiB Bot-Box file limit when moving workspace files through the worker.

### Announcement

File uploads now go up to 32 MiB. Chunks stay 48 KiB so each WebSocket frame stays under 1 MiB, and the worker forwards one `file_put_chunk` at a time instead of packing the whole file into one JSON body. Bytes still live on the runner workspace; R2 for cloud-only agents is a later cut.

Repo: https://github.com/involvex/bot-box

## Operator CLI + cli-process provider

### Audience

Operators who prefer a terminal over the Rune shell, and anyone whose local agent only speaks a CLI.

### Announcement

`botbox` is a full operator CLI now: `--json` and `--team` work across health, teams, files, marketplace, queue, chat, and agent messages. For providers that are just a local executable, the new `cli-local` preset routes through the runner’s `cli-process` driver — set `BOTBOX_CLI_PROVIDER` to the binary, feed it JSON on stdin, and Bot-Box streams the stdout text back.

Repo: https://github.com/involvex/bot-box

## ACP adapter

### Audience

Operators whose local coding agent speaks the Agent Client Protocol (stdio JSON-RPC) instead of OpenAI chat, OpenCode’s session API, or a one-shot CLI.

### Announcement

Bot-Box can drive an ACP agent on the runner. Pick the ACP provider in the shell, set `BOTBOX_ACP_PROVIDER` to the agent executable, and the runner speaks initialize / session/new / session/prompt over NDJSON. Text chunks and tool calls stream back as Bot-Box events; permission prompts land in the same Approve/Reject queue as OpenCode ask mode.

Repo: https://github.com/involvex/bot-box

## Editable prompt

### Audience

Anyone typing prompts in the Bot-Box desktop or Android shell.

### Announcement

The prompt bar is a real text field now. Type your message, then press Send or Return. An empty field no longer invents a canned “summarize the workspace” sentence — it asks you to type first.

Repo: https://github.com/involvex/bot-box

## Local hybrid smoke

### Audience

Someone who just cloned Bot-Box and wants a one-command proof that the worker and runner talk to each other before opening the shell.

### Announcement

`bun run smoke` boots a local `cf dev` worker and a runner, checks `/v1/health`, waits until the default team reports `runnerStatus: connected`, puts a small text file through workspace RPC, lists and reads it back, then tears everything down. Default port is `18787` so it does not collide with a worker already on `8787`.

Repo: https://github.com/involvex/bot-box

## Shell file browser

### Audience

Someone running a local Bot-Box runner who wants to browse agent workspace files from the desktop or Android shell without R2.

### Announcement

The shell has a Files tab. It lists the selected agent’s runner workspace (flat folders via `prefix`), lets you open directories, and Pull loads a UTF-8 preview (up to 64 KiB) over the worker’s workspace RPC. Same APIs power `botbox files list --agent …` and `botbox files cat`. Bytes still live only on the runner.

Repo: https://github.com/involvex/bot-box

## Files upload + smoke

### Audience

Someone who needs to drop a small text file into a runner workspace from the shell or CLI and prove the hybrid path round-trips.

### Announcement

The Files tab can Put a UTF-8 text file into the current folder (sync `POST /v1/workspace/files`, ≤512 KiB). The same RPC powers `botbox files put --agent … --name … --data …` (and `--sync` / `--file`). Larger transfers still use chunked `POST /v1/files`. `bun run smoke` now covers put → list → read after the runner connects.

Repo: https://github.com/involvex/bot-box

## Persist chat turns + resume

### Audience

People running the hybrid Bot-Box shell who want multi-turn chat to survive a restart without pasting context again.

### Announcement

Chat turns now persist in D1 (`chat_turns`) keyed by `sessionId`. The worker appends the user message on `POST /v1/chat/stream` and the assistant text on `done` (cloud SSE or runner hub). `GET /v1/sessions/:sessionId/turns` returns the last N turns. The Rune shell replays that history into `messages` on the next send and reloads it on startup / agent switch so a restart restores the conversation.

Repo: https://github.com/involvex/bot-box

## New chat / session reset

### Audience

Someone using the Bot-Box shell who wants a blank conversation without wiping earlier turns from D1.

### Announcement

The toolbar now has **New chat**. It mints a fresh `sessionId` (`ses_{agentId}_{timestamp}_{seq}`), clears the in-memory stream and history, and leaves prior turns stored under the old session. Switching agents still resumes that agent's default `ses_{agentId}` session. A session list UI is still Later.

Repo: https://github.com/involvex/bot-box
