# Share draft

## Audience
People building a self-hosted agent workspace who need to move real files between a phone client and the machine running the agent.

## Announcement
Bot-Box can now transfer file bytes, not just file metadata. A client posts base64 chunks to the worker (48 KiB each, up to 1 MiB). The worker stores the hash and size in D1 and forwards the bytes to the self-host runner, which writes them inside that agent's workspace and refuses paths that escape it. Pulling a file sends the same `file_chunk` events back.

Repo: https://github.com/involvex/bot-box

## Free channels (pick one)
- GitHub README / Discussions / release notes
- Relevant Discord or forum (no spam)
- Personal social post (human posts this)

## Do not
- Paid ads, boosts, or new SaaS accounts
- Cold-message strangers at scale
