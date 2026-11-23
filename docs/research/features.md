# Popular chat features (research, 2026-11-23)

Two independent Haiku researchers took different angles: one used product pages, changelogs and tech press; the other used
surveys, beta trackers and trust & safety sources. Neither found per-feature usage numbers for 2025–26 (the newest survey
data is Statista 2018). "Popularity" is therefore inferred from how many major apps shipped a feature and how recently.

## Shipped in this sprint (overlap of both rankings, S–M effort, no external services)
| Feature | Evidence |
|---|---|
| @mentions (+ @everyone) | Universal in Slack/Discord/Teams; WhatsApp @all and Messenger @everyone (TechRepublic, 2026) |
| Pinned messages (max 3) | Signal shipped Jan 2026 with the same 3-pin, admin-controlled design (signal.org/blog/pinned-messages) |
| Polls | Telegram, WhatsApp, iOS 26 Messages |
| Forwarding | Core in every consumer app; Google Chat added it |
| Block users + report | Every platform; Pew (2014) found blocking was the most common response to severe harassment |
| Drafts per chat | iOS 26 Drafts folder (9to5Mac 2025); Teams drafts (Mar 2026) |
| Voice messages | WhatsApp, Messenger, Telegram |
| Pin / archive chats | Signal, WhatsApp, Telegram |
| Profile photos | Baseline everywhere |
| Read receipts v2 (✓ / ✓✓ / blue ✓✓, privacy toggle) | WhatsApp semantics |

## Deliberately skipped (both researchers' counterpoints)
- **Video/voice calls**: needs an SFU (LiveKit/mediasoup) plus TURN servers. Large effort.
- **Threads/forums**: Slack and Discord spent years on this. Replies cover most use.
- **Disappearing messages**: users assume guarantees a web app can't keep (screenshots, caches, backups).
- **Link previews**: server-side fetching of user URLs is an SSRF surface unless hardened.
- **GIF search**: needs Tenor/GIPHY keys and licensing.
- **AI summaries/translation**: YouGov (2026) found 67% of US users hadn't used built-in AI messaging features in the past month. Possible later via the same OpenRouter key, opt-in.

## Backlog candidates
Message requests from strangers (Discord/Meta/Session pattern), passkeys (FIDO: ~5B passkeys, May 2026 ⚠️ survey-stated),
scheduled messages, starred messages, opt-in AI catch-up summaries.
