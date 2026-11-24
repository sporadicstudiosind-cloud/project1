# SillyChat: next features (research, 2026-11-24)

Author: feature researcher A4. Scope: features that WhatsApp, Telegram, Discord, Slack, Signal and iMessage users
use and expect in 2025-2026 that SillyChat does not have yet. Only this file was written.

**Evidence labels.** `[fetched]` = page read directly. `[snippet]` = search result text only. `[UNVERIFIED]` = single
source, secondary source, leak, or no source found. `[convention]` = common UX pattern, no source gathered.
Effort: S < 1 day, M = 2-4 days, L > 1 week (team estimates, not measured).
Value: H / M / L for user value.

---

## 1. Current state (checked in code)

**Already built (do not re-propose):** @mentions, pinned messages (max 3), polls, forwarding, block + report,
per-chat drafts (`client/src/drafts.ts`, localStorage), voice messages, pin/archive/mute chats, profile photos,
read receipts with ticks, reactions, edit, delete, reply, message search (FTS5), admin moderation, online/away/DND/invisible status.

**Confirmed missing:**
- Unread "New messages" divider and jump-to-latest button. `ChatView.tsx` has near-bottom detection (line ~101) but no divider or button.
- Live region for incoming messages. `role="status"` exists only on toasts and banners (`ReportMessage.tsx`, `AnnouncementBanner.tsx`, `VoiceRecorder.tsx`). Chat list has no `role="log"`.
- Emoji picker. Reactions are a fixed 6-emoji list (`client/src/components/MessageItem.tsx:15`).
- Per-chat notification levels. Only a boolean `conversation_members.muted` (`ConvMenu.tsx:62`). Mentions already bypass mute.
- Starred/saved messages, chat folders/tabs, quick switcher (Ctrl/Cmd+K), keyboard shortcuts, context menu.
- Custom status text/emoji/expiry. Status is an enum only (`Sidebar.tsx:14`, `SettingsModal.tsx:15`).
- Threads-lite (no reply count, no replies panel). `messages.reply_to_id` exists but no index on it was found in `worker/migrations/0001_init.sql`/`0002_files.sql`.
- Media and files gallery per chat. Attachments render only inline in the message list.
- PWA: no `manifest` and no service worker (`client/public` holds only `favicon.svg` and `icons.svg`).
- Group invite links, DM message requests, slow mode, admin-only posting, DND quiet hours, profile card popover, scheduled messages, GIFs, link previews, AI assist, message edit history.

**Already partly present on the Worker (reuse, do not duplicate):**
- `worker/src/ai-providers.ts` has a Workers AI provider (`env.AI`). `worker/wrangler.jsonc` binds `AI`. Today it serves moderation only.
- `worker/src/hub.ts` (ChatHub Durable Object) owns realtime and presence (`online(c)`).
- `server/src/ai-providers.js` on Node uses OpenRouter or Gemini only (no Workers AI).

**Write amplifier found (fix before adding writes):** `worker/src/hub.ts:123` runs an `UPDATE conversation_members`
for every `message:delivered` ack, and `client/src/receipts.ts:8` emits one ack per received `message:new`.
In a 10-person group, one message can cause up to 9 writes. Batch the acks per conversation (for example, every 3 s,
send only the max id). This is hygiene, not a feature, but sprint 3 should not add writes until it is done.

---

## 2. Free-plan budget (checked)

| Resource (Cloudflare Workers Free) | Limit | Source |
|---|---|---|
| Worker requests | 100,000 / day, resets 00:00 UTC; over the limit returns error 1027 | [snippet] developers.cloudflare.com/workers/platform/limits |
| Worker CPU | 10 ms per invocation (I/O wait does not count) | [snippet] same |
| Subrequests | 50 per invocation | [snippet] same |
| D1 rows read | 5 million / day | [fetched] developers.cloudflare.com/d1/platform/pricing/ |
| D1 rows written | 100,000 / day (INSERT, UPDATE and DELETE each count per row) | [fetched] same |
| D1 storage | 5 GB total | [fetched] same |
| D1 enforcement | **In effect since 1 Sep 2026: queries fail once a daily row limit is exceeded, until 00:00 UTC.** Owners get email alerts | [fetched] developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/ |
| Durable Objects | SQLite-backed only on Free; 5 GB total storage; DO requests count in the same 100k/day pool | [snippet] developers.cloudflare.com/changelog/2025-04-07-durable-objects-free-tier and /durable-objects/platform/limits |
| Workers AI | 10,000 Neurons / day, shared across all models, resets 00:00 UTC; over the limit requests fail | [fetched] developers.cloudflare.com/workers-ai/platform/pricing/ |

**Workers AI costs per model (from the pricing page, [fetched]):**

| Model | Neurons |
|---|---|
| @cf/meta/llama-3.2-1b-instruct | 2,457 per M input tokens; 18,252 per M output |
| @cf/meta/llama-3.1-8b-instruct-fp8 | 13,778 per M input; 26,128 per M output |
| @cf/meta/m2m100-1.2b (translation) | 31,050 per M input and per M output |
| @cf/baai/bge-base-en-v1.5 (embeddings) | 6,058 per M input |
| @cf/meta/llama-guard-3-8b (used for moderation) | 44,003 per M input; 2,730 per M output |

Note: `@cf/facebook/bart-large-cnn` was not on the pricing page, so it is not used in the estimates below.

**Estimated daily capacity from the 10k-Neuron pool (estimates; assumes the token sizes stated):**
- Catch-up summary, llama-3.2-1b (1,500 in + 150 out): about 6.4 Neurons each, so ~1,500 per day.
- Catch-up summary, llama-3.1-8b (same size): about 24.6 Neurons each, so ~400 per day.
- Translation, m2m100 (200 in + 200 out): about 12 Neurons each, so ~800 per day.
- Smart replies, llama-3.2-1b (300 in + 60 out): about 2 Neurons each, so ~5,000 per day.
- Moderation, llama-guard (about 100 tokens per message): about 4.4 Neurons each, so ~2,300 per day.
- **Conclusion:** AI assist features and AI moderation (the Workers AI path) draw on the same pool. If the pool runs out, moderation fails open. Any AI feature needs a per-user daily cap and a reserved share for moderation.

**D1 write estimate:** each message is at least one row written, plus FTS5 and mention rows. The extra FTS5 count is [UNVERIFIED].
With batched delivered-acks, the target is about 2-3 rows per message on average, which allows roughly 30,000 messages per day.
Without batching, a 10-person group can exceed the cap at about 10,000 messages per day.

---

## 3. Ranked list (25 features)

Rank combines user value, expected use across the six apps, and free-plan cost. Effort is shown separately.

| # | Feature | Value | Effort | Free-plan cost risk | Sprint 3? |
|---|---|---|---|---|---|
| 1 | Unread divider, jump-to-latest, tab-title unread count | H | S | None (no writes) | Yes |
| 2 | Accessible chat live region (`role="log"`, polite announcements) | H | S | None | Yes |
| 3 | Emoji picker with search and recents | H | M | None | Yes |
| 4 | Per-chat notification levels (All / Mentions / None) | H | S | 1 write per change | Yes |
| 5 | Starred / saved messages | M-H | S-M | 1 write per star; index-backed reads | Yes |
| 6 | Chat folders as built-in tabs (All / Unread / Groups / DMs) | M-H | S | None | Yes |
| 7 | Quick switcher (Ctrl/Cmd+K) | M | S | Debounced `users/search` reads | Yes |
| 8 | Custom status: text, emoji, expiry | M-H | M | Writes only on change; no extra reads | Yes |
| 9 | Threads-lite: reply count and replies panel | M | M | Index build; reads only | Yes |
| 10 | Media and files tab per chat | M-H | S-M | Index-backed reads; partial index keeps writes low | Yes |
| 11 | Message context menu and keyboard shortcuts help | M | S | None | Yes |
| 12 | PWA shell: manifest, install, app-shell cache (no push yet) | M | S-M | None (static assets) [UNVERIFIED free-plan asset pricing] | Yes |
| 13 | Group invite links (revocable) | M-H | M | 1 write per join | Sprint 4 (first pick) |
| 14 | Message requests for DMs from strangers | M-H | M | Writes on accept or decline only | Sprint 4 (first pick) |
| 15 | Web Push notifications (VAPID from Worker) | H | L | Subscriptions and outbound pushes; fan-out and CPU risk | Sprint 4, after #12 |
| 16 | Scheduled messages | M | M | Scheduler (alarm or cron) plus inserts | Sprint 4 |
| 17 | Slow mode and admin-only posting | M | S-M | +1 read per post, only in those chats | Sprint 4 |
| 18 | Do-not-disturb quiet hours | M | S (client) | None (client); M with push | Sprint 4 |
| 19 | Profile card popover | M | S | None | Sprint 4 |
| 20 | Opt-in AI assist: catch-up summary, smart replies, translate (Workers AI) | M | M | Shares the 10k-Neuron pool with moderation; needs caps | Later, opt-in |
| 21 | GIFs through a proxied GIF API | M | M | Key and attribution rules; hotlinking breaks the /uploads rule | Later |
| 22 | Message edit history | L-M | M | 1 write per edit; storage | Later |
| 23 | Drafts synced across devices | L-M | M | Writes if saved per keystroke; debounce | Later |
| 24 | Link previews (SSRF-safe) | M | L | High SSRF and CPU risk; subrequest budget | Defer |
| 25 | Remind me about a message | L-M | S (after #16) | Shares scheduler cost | Later |

---

## 4. Recommended sprint 3 (top 12)

**Selection:** items 1 to 12. All have no external service, no new paid resource, S-M effort, and cost at most one
write per user action. Together they cover the most-expected missing behaviour: reading state (1, 2, 6, 7), input
and reactions (3, 11), notifications (4), organization (5, 10, 9), identity (8), and mobile install (12).

**Migrations to plan (one batch, coordinated with the orchestrator, because `db.js`, `serialize.js` and `serialize.ts` are core):**
- `conversation_members.notify_level TEXT DEFAULT 'all'` (backfill `muted=1` to `'none'`; keep `muted` for compatibility). Feature 4.
- `users.status_text`, `users.status_emoji`, `users.status_expires_at`. Feature 8. Expiry is checked when serializing, so no job is needed.
- `message_stars(user_id, message_id, created_at, PRIMARY KEY(user_id, message_id))`. Feature 5.
- `CREATE INDEX messages(reply_to_id)`. Feature 9.
- Partial index `messages(conversation_id, attachment_type) WHERE attachment_url IS NOT NULL`. Feature 10.

**Serializer additions (no extra queries):** `Conversation.myLastReadMessageId` (feature 1; the value is already selected in `worker/src/serialize.ts:141`); `Message.replyCount` and `Message.starred` (features 5 and 9; bulk `IN` queries, never per row); `PublicUser.customStatus` (feature 8).

**Prerequisite:** batch `message:delivered` acks (see section 1).

**Not in sprint 3, and why:**
- Web Push (15): large effort and fan-out and CPU risk. Do it after the PWA shell (12).
- AI assist (20): shares the Neuron pool with moderation. Keep it off by default, with caps.
- GIFs (21): Tenor is gone (see 21), and the Giphy production key and attribution rules have to be met first.
- Link previews (24): SSRF and CPU risk. Defer.
- Edit history (22) and drafts sync (23): low expectation for these two.

---

## 5. Feature details

Each entry gives why (evidence), value and effort, backend changes for the Node server (`server/src/...`) and the
Cloudflare Worker (`worker/src/...`), and free-plan cost. Node and Worker must keep the same paths, shapes and events.

### 1. Unread divider, jump-to-latest, tab-title count
- **Why:** [convention] Chat apps show a "new messages" marker at the last-read position and a button to jump back to the latest. SillyChat tracks `last_read_message_id` (SPEC.md) but does not show it.
- **Value / effort:** H / S. Client only, plus one serializer field.
- **Node:** add `myLastReadMessageId` to `serializeConversation` (`server/src/serialize.js`).
- **Worker:** same field in `worker/src/serialize.ts`.
- **Cost:** none. Tab title `(n) SillyChat` is client-side.

### 2. Accessible chat live region
- **Why:** [fetched] W3C ARIA22 (w3.org/WAI/WCAG22/Techniques/aria/ARIA22): `role="status"` is polite and announces added content. WCAG 4.1.3 (Level AA) requires status changes to be announced without moving focus. [fetched] W3C ARIA23 (unpublished editor's draft, `w3c.github.io/wcag/techniques/aria/ARIA23`) uses `role="log"` for chat history. Also [snippet] Freelock 2025 on polite vs assertive.
- **Value / effort:** H / S. Client only: `role="log"` `aria-live="polite"` on the message list; announce only new messages from others in the open conversation; throttle bursts (for example, one summary announcement per 3 seconds). Respect `muted`.
- **Node / Worker:** none.
- **Cost:** none.

### 3. Emoji picker with search and recents
- **Why:** [fetched] Unicode 17.0 released 9 Sep 2025 with 163 new emoji (Emojipedia; Habr counts 164) (`blog.emojipedia.org/whats-new-in-unicode-17-0/`, `blog.unicode.org/2025/09/unicode-170-release-announcement.html`). SillyChat offers 6 reactions. Platform picker rollout dates are [UNVERIFIED].
- **Value / effort:** H / M. Client: bundle an emoji dataset, load it as a lazy chunk, add search, add recents in localStorage (per-viewer convenience only). The reaction schema accepts up to 16 UTF-16 code units (`worker/src/routes/messages.ts:101`, `server/src/routes/messages.js:86`), which covers ZWJ family sequences such as 👨‍👩‍👧‍👦 (11 units).
- **Node / Worker:** none.
- **Cost:** none. Dataset size adds to the bundle; keep it out of the main chunk.

### 4. Per-chat notification levels
- **Why:** [convention] Telegram, WhatsApp, Slack and Discord all offer per-chat All / Mentions / Nothing. SillyChat has `muted` only. Mentions already notify through mute (SPEC-v2 sprint notes). [UNVERIFIED on exact app menus; no source fetched.]
- **Value / effort:** H / S-M.
- **Node:** migration adds `conversation_members.notify_level`; `PATCH /api/conversations/:id/mute` accepts `{level}` as well as `{muted}`, and `muted` stays in sync (`server/src/routes/conversations.js`; migration in `db.js`, core).
- **Worker:** same in `worker/src/routes/conversations.ts`; new migration under `worker/migrations/`.
- **Client:** `client/src/notify.ts` decides per level; mentions always notify except under `none`.
- **Cost:** one write per change.

### 5. Starred / saved messages
- **Why:** [snippet] Slack "Save messages and files for later" with a Later view (slack.com/help/articles/13453851074067). [snippet] Telegram Saved Messages 2.0 with a "Saved" tab in Shared Media (telegram.org/blog/new-saved-messages-and-9-more; date not confirmed).
- **Value / effort:** M-H / S-M.
- **Node:** `message_stars` table; `POST` and `DELETE /api/messages/:id/star`; `GET /api/stars?before=&limit=` (filter deleted and hidden per viewer rules); `Message.starred` via a bulk `IN` query.
- **Worker:** same in `worker/src/routes/features.ts`; bulk query per request.
- **Cost:** one write per star or unstar; reads are index-backed on the primary key.

### 6. Chat folders as built-in tabs
- **Why:** [snippet] Telegram chat folders (product convention; no 2026 change found). SillyChat has pinned, archived and muted chats, but no tabs. Custom folders would need a per-user table (see later items); built-in tabs need no storage.
- **Value / effort:** M-H / S. Client only: All / Unread / Groups / DMs, using `unreadCount` and `type`, which are already served.
- **Node / Worker:** none.
- **Cost:** none. The selected tab can be stored in localStorage (per-viewer convenience).

### 7. Quick switcher (Ctrl/Cmd+K)
- **Why:** [fetched] Discord Support article 115000070311: Ctrl+K (Windows) or ⌘+K (Mac) opens the quick switcher to jump to a channel or DM. Discord's shortcut guide (support.discord.com/hc/de/articles/31232432266647) lists the same key.
- **Value / effort:** M / S. Client: fuzzy match on loaded conversations; new people through the existing `GET /api/users/search`.
- **Node / Worker:** none.
- **Cost:** debounce the search at about 250 ms, so the request budget is not used up by keystrokes.

### 8. Custom status (text, emoji, expiry)
- **Why:** [fetched] Slack custom statuses with preset expiry (slack.com/blog/productivity/set-your-status-in-slack). [snippet] Slack status incident on 21 Apr 2026 concerned timed statuses (slack-status.com/2026-04-21). SillyChat has only the four enum values.
- **Value / effort:** M-H / M.
- **Node:** columns on `users`: `status_text`, `status_emoji`, `status_expires_at`. `PublicUser.customStatus` = `{text, emoji, expiresAt}` or null, with expiry applied at serialize time (no timer). `PATCH /api/users/me` accepts `customStatus`. Broadcast uses the existing `user:updated`.
- **Worker:** same in `worker/src/routes/users.ts` and `worker/src/serialize.ts`. `toPublicUser` already gets the row through `SELECT u.*`, so there is no new query.
- **Cost:** writes only on change; no extra reads. Changes to `toPublicUser` touch every endpoint, so the orchestrator must review them.

### 9. Threads-lite (reply count and replies panel)
- **Why:** SillyChat has single-level replies (`reply_to_id`). Full threads were skipped in earlier research (features.md) because they are heavy. Threads-lite is a count and a panel that lists messages whose `reply_to_id` is the root. [convention]
- **Value / effort:** M / M.
- **Node:** index on `messages(reply_to_id)`; `GET /api/conversations/:id/messages?replyTo=<rootId>` (or `/:messageId/replies`); `Message.replyCount` through a bulk `GROUP BY reply_to_id` over the page's ids.
- **Worker:** same, with the bulk query (keeps within the ~50-query per request budget).
- **Cost:** reads only; the index is built once. The replies panel reads only that thread's rows.

### 10. Media and files tab
- **Why:** [snippet] Telegram "Shared Media" with a Saved tab (telegram.org/blog/new-saved-messages-and-9-more). [convention] WhatsApp and Telegram offer per-chat media, links and documents. SillyChat stores `attachment_url` and `attachment_type` but has no gallery.
- **Value / effort:** M-H / S-M.
- **Node:** `GET /api/conversations/:id/media?kind=image|file|audio&before=&limit=`. Needs the partial index in section 4. Without it, the query scans every message in the chat.
- **Worker:** same in `worker/src/routes/conversations.ts`; index via a new migration.
- **Cost:** reads are page-sized with the index. Writes add only for messages with attachments (partial index).

### 11. Message context menu and keyboard shortcuts help
- **Why:** [fetched] Discord shortcut guide (support.discord.com/hc/de/articles/31232432266647) lists Ctrl+/ for the shortcut menu. SillyChat's actions are hover-only (`MessageItem.tsx` picker state). Desktop and touch users expect right-click and long-press menus.
- **Value / effort:** M / S. Client only: right-click and long-press menu with Copy, Reply (quote), Forward, Pin, Star (after #5), Report; Esc to close; Up arrow to edit the last own message; `?` or Ctrl+/ to show the shortcuts list.
- **Node / Worker:** none.
- **Cost:** none.

### 12. PWA shell (installable, no push yet)
- **Why:** [fetched] WebKit: Web Push for iOS and iPadOS works only for Home Screen web apps, added in iOS 16.4 (webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/). SillyChat has no manifest and no service worker. Installability is the prerequisite for #15.
- **Value / effort:** M / S-M. Add `manifest.webmanifest` and icons to `client/public`; a service worker that caches only the app shell (static files), and never `/api`, `/uploads` or the socket.
- **Node:** nothing new; the server already serves `client/dist`.
- **Worker:** nothing new in the Worker code; `client/dist` is served by Static Assets, and `run_worker_first` already excludes static paths.
- **Cost:** none expected. [UNVERIFIED] whether Static Assets requests count toward the Worker request limit on Free.

### 13. Group invite links (revocable)
- **Why:** [convention] WhatsApp and Telegram group invite links are standard. SillyChat adds members only by user search (`POST /conversations/:id/members`). No source fetched.
- **Value / effort:** M-H / M.
- **Node:** `conversations.invite_token` (unique, nullable). `POST /api/conversations/:id/invite` (owner or admin; creates or rotates the token). `GET /api/invites/:token` returns the group name and member count only. `POST /api/invites/:token/join` reuses the add-member logic and respects blocks and bans.
- **Worker:** same in `worker/src/routes/conversations.ts`.
- **Cost:** one write per join. Rotation revokes old links. Consider a rate limit on join attempts.

### 14. Message requests for DMs from strangers
- **Why:** [fetched] Discord Message Requests (support.discord.com/hc/articles/7924992471191): DMs from people you are not friends with go to a separate folder; the spam tab cannot be disabled. [fetched] Discord UK Online Safety Act page (discord.com/safety/adapting-discord-for-the-uk-online-safety-act): non-friend DMs go to a request inbox there. [snippet] February 2026 coverage of Discord's safety changes (secondary, [UNVERIFIED]).
- **Value / effort:** M-H / M. "Stranger" for SillyChat = no shared conversation before, plus no contact. Define this with the team.
- **Node:** a DM created by a stranger starts as a request; the recipient can read it but cannot reply until accepting (or may get one reply, as a design choice). `POST /api/conversations/:id/accept` and `/decline`. Lists filter by request state.
- **Worker:** same in `worker/src/routes/conversations.ts`; `conversation:new` events unchanged.
- **Cost:** writes only on accept or decline.

### 15. Web Push notifications (VAPID from a Worker)
- **Why:** [fetched] WebKit (above): iOS Web Push needs a Home Screen web app. [snippet] Libraries that run on Workers without Node crypto: `web-push-neo` (github.com/ryoppippi/web-push-neo, aes128gcm, Web Crypto), `@pushforge/builder` (npmjs.com/package/@pushforge/builder; its README says the classic `web-push` package fails on Workers with `crypto.createECDH is not a function`). Current `client/src/notify.ts` works only while the tab is open.
- **Value / effort:** H / L (VAPID keys, subscription table, service worker push handler, iOS install flow, 410/404 cleanup).
- **Node:** `web-push` package; `push_subscriptions` table; send on `message:new` to members with no live socket (`isOnline` in `server/src/socket.js`).
- **Worker:** `web-push-neo` or `@pushforge/builder`; send inside `later(c, ...)`; chunk the fan-out so each invocation stays under 50 subrequests; presence from `online(c)` in `hub.ts`.
- **Cost:** writes on subscribe and on removal of dead endpoints. Each push is an outbound subrequest. [UNVERIFIED] the CPU cost of ECDH and AES-GCM per push against the 10 ms CPU limit; measure with `wrangler tail` before committing.

### 16. Scheduled messages
- **Why:** [UNVERIFIED] WhatsApp scheduled messages in development, from a February 2026 TestFlight leak (techrepublic.com/article/news-whatsapp-scheduled-messages-feature-ios-beta/). [snippet] Telegram scheduled messages with a silent option, May 2026 (telegram.org/blog/new-design-ai-summaries/ko?setln=en, English view). [snippet] iOS 18 Send Later and iOS 26 queued sends (cultofmac.com/how-to/ios-26-messages-features).
- **Value / effort:** M / M.
- **Node:** `scheduled_messages` table; a 30-second `setInterval` in the single server process.
- **Worker:** the scheduler needs a timer. Options: a Durable Object alarm (the free SQLite DO can use alarms; [UNVERIFIED] wake-up cost), or a Cron Trigger ([UNVERIFIED] free-plan eligibility). Prefer one alarm set to the next due time.
- **Cost:** one insert, one delete, and one message insert per scheduled message.

### 17. Slow mode and admin-only posting
- **Why:** [convention] Discord slow mode and "only admins can send" channels are standard; group roles already exist (`owner`, `admin`, `member`).
- **Value / effort:** M / S-M.
- **Node:** `conversations.slow_mode_seconds`, `conversations.announce_only`. On post by a non-admin, check the last message from that user (needs `messages(conversation_id, user_id, id)`).
- **Worker:** same, one query per post, only in chats where slow mode is on.
- **Cost:** +1 read per post, only in those chats; one index write per message.

### 18. Do-not-disturb quiet hours
- **Why:** [convention] SillyChat has a "Do not disturb" status (`Sidebar.tsx:14`) but no schedule. iOS 26 separates unknown senders and spam in Messages ([fetched] macrumors.com/2025/06/09/apple-announces-ios-26-messages-app-features/), which is related.
- **Value / effort:** M / S (client-only, stored in localStorage). M if it must also hold server-side pushes (`users.quiet_start`, `users.quiet_end`).
- **Node / Worker:** none for client-only.
- **Cost:** none for client-only.

### 19. Profile card popover
- **Why:** [convention] Clicking an avatar to see bio, status, "Message", "Block" and mutual groups is standard in Slack, Discord and Telegram. SillyChat has bio and status; `GET /api/users/:id` exists.
- **Value / effort:** M / S. Mutual groups are computed on the client from conversations the viewer is in, so nothing new is exposed.
- **Node / Worker:** none.
- **Cost:** none.

### 20. Opt-in AI assist on Workers AI (catch-up summary, smart replies, translate)
- **Why:** [snippet] WhatsApp Message Summaries launched in the US with Private Processing; other participants are not notified (outlookbusiness.com/deeptech/tech/whatsapps-new-feature-gives-ai-powered-summaries-for-unread-messages). [snippet] Telegram AI summaries (telegram.org/blog/new-design-ai-summaries). Usage is low: a YouGov 2026 figure cited in earlier research (features.md) says 67% of US users had not used built-in AI messaging features in the past month. [UNVERIFIED] (not re-checked).
- **Value / effort:** M (opt-in, low uptake) / M.
- **Node:** existing `server/src/ai-providers.js` (OpenRouter or Gemini). Endpoints: `POST /api/ai/summary {conversationId}`, `POST /api/ai/translate {messageId, to}`, smart replies called from the client.
- **Worker:** `env.AI` with the `workers_ai` provider in `worker/src/ai-providers.ts`. Same endpoints.
- **Cost:** see the Neuron figures in section 2. Set a per-user daily cap, and keep budget back for moderation. Default off. Disclose in settings that messages are processed by the provider.

### 21. GIFs through a proxied GIF API
- **Why:** [fetched/snippet] Google stopped accepting new Tenor API keys on 13 Jan 2026, and decommissioned the Tenor API on 30 Jun 2026 (9to5google.com/2026/06/30/google-tenor-api-gif-updates/; gigazine.net/gsc_news/en/20260701-tenor-api-discontinuation). [fetched] Giphy: keys start as beta keys, limited to 100 calls per hour; production needs an application (developers.giphy.com/docs/api; support.giphy.com/hc/en-us/articles/360035158592). Giphy requires "Powered By GIPHY" attribution (support.giphy.com). Klipy (ad-supported) was mentioned in one report [UNVERIFIED].
- **Value / effort:** M / M.
- **Node / Worker:** `GET /api/gifs/search?q=` proxies Giphy with a server-side key (a new secret). Cache results (Cache API in the Worker, LRU in Node).
- **Constraint:** `attachment.url` must be a `/uploads/...` path (SPEC.md). Hotlinking the Giphy URL breaks that rule. Rehosting into D1 uses the 1.5 MB per-file limit and adds storage writes. Pick one before building.
- **Cost:** one outbound call per search (cached). A production key is needed for real use.

### 22. Message edit history
- **Why:** [snippet] WhatsApp allows edits for 15 minutes and shows an "edited" label, but keeps no revision history (techcrunch.com/2023/05/22/whatsapp-now-lets-you-edit-messages-with-a-15-minute-time-limit; digitaltrends 2023). Low expectation; a differentiator at most.
- **Value / effort:** L-M / M.
- **Node / Worker:** `message_edits(message_id, body, edited_at)` written on each PATCH, capped at about 20 versions per message. Visible to the author and admins only.
- **Cost:** one write per edit; storage grows with long bodies (up to 4,000 characters).

### 23. Drafts synced across devices
- **Why:** Drafts are localStorage only (`client/src/drafts.ts`). Telegram and iOS 26 have drafts in their folder views (see features.md); cross-device sync is less common. [convention]
- **Value / effort:** L-M / M.
- **Node / Worker:** `user_drafts(user_id, conversation_id, body, updated_at)`; `PUT` on blur or debounced every 5 to 10 seconds, never per keystroke.
- **Cost:** a few thousand writes per day at most when debounced; a per-keystroke design would exceed the budget.

### 24. Link previews (SSRF-safe)
- **Why:** [fetched] OWASP SSRF Prevention Cheat Sheet (cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). Secondary sources summarise its guidance: a hostname check alone does not stop DNS rebinding; resolve once, validate every address, and connect to the validated address. [snippet] Cloudflare known issues: `fetch()` takes URLs, not IP literals (developers.cloudflare.com/workers/platform/known-issues/). That makes the validate-then-connect pattern hard on Workers. [UNVERIFIED, forum] localhost and private addresses are blocked from Workers fetch. [snippet] Private targets are reached through VPC Networks, which is a separate product (developers.cloudflare.com/changelog/post/2026-05-21-vpc-networks-cloudflare-wan/).
- **Value / effort:** M / L. **Risk:** H.
- **Node:** a custom DNS lookup pinned per request, with redirect limits and a size cap.
- **Worker:** `fetch` with `redirect: 'manual'`, a domain allow-list, and `HTMLRewriter` to read Open Graph tags within the 10 ms CPU limit.
- **Cost:** subrequests (50 per invocation), D1 writes to cache previews. Recommendation: defer, or use an allow-list only.

### 25. Remind me about a message
- **Why:** [fetched] Slack reminders from the More actions menu on a message (slack.com/help/articles/208423427).
- **Value / effort:** L-M / S after #16 is built (M otherwise).
- **Node / Worker:** a `reminders` table on the same scheduler as #16. When it fires, send a `mention`-style event to the viewer.
- **Cost:** same as #16.

---

## 6. Open questions and UNVERIFIED items

1. Whether Static Assets requests count toward the Free-plan request limit (#12).
2. Whether the FTS5 virtual table adds D1 rows-written per message (section 2). Test with a row count before setting per-message write budgets.
3. Whether Cron Triggers are available on Free, and the wake-up cost of a Durable Object alarm (#16).
4. CPU cost of Web Push encryption on Workers (#15).
5. Exact Telegram, WhatsApp and Slack menu paths for notification levels, folders and quick switcher. Only the Discord and Slack status pages were read directly.
6. WhatsApp scheduled messages and permanent pins: single secondary sources (techrepublic, propakistani). Not used as a basis for ranking.
7. Signal: the "name not verified" notice (digitaltrends) and message requests (trendhunter) are single secondary sources. Signal edit history and usernames were not found.
8. Klipy GIF API terms: single report.
9. The D1 enforcement date (1 Sep 2026) is in effect today. Failure mode: queries error until 00:00 UTC. Recommend a daily rows-written and rows-read check in the admin dashboard before sprint 3 ships.

---

## 7. Sources

- Cloudflare: developers.cloudflare.com/d1/platform/pricing/ (fetched); developers.cloudflare.com/changelog/post/2026-09-01-d1-free-tier-limit-enforcement/ (fetched); developers.cloudflare.com/workers-ai/platform/pricing/ (fetched); developers.cloudflare.com/workers/platform/limits (snippet); developers.cloudflare.com/changelog/2025-04-07-durable-objects-free-tier (snippet); developers.cloudflare.com/durable-objects/platform/limits (snippet); developers.cloudflare.com/workers/platform/known-issues/ (snippet)
- Discord: support.discord.com/hc/en-us/articles/115000070311 (quick switcher, snippet); support.discord.com/hc/de/articles/31232432266647 (shortcuts, snippet); support.discord.com/hc/en-us/articles/7924992471191 (message requests, snippet); discord.com/safety/adapting-discord-for-the-uk-online-safety-act (snippet)
- Slack: slack.com/blog/productivity/set-your-status-in-slack (snippet); slack.com/help/articles/13453851074067 (snippet); slack.com/help/articles/208423427 (snippet); slack-status.com/2026-04-21 (snippet)
- Telegram: telegram.org/blog/new-design-ai-summaries (snippet); telegram.org/blog/new-saved-messages-and-9-more (snippet)
- WhatsApp: techrepublic.com/article/news-whatsapp-scheduled-messages-feature-ios-beta/ [UNVERIFIED]; propakistani.pk/2026/10/31/whatsapp-launches-4-new-features-for-group-chats/ [UNVERIFIED]; outlookbusiness.com/deeptech/tech/whatsapps-new-feature-gives-ai-powered-summaries-for-unread-messages (snippet); techcrunch.com/2023/05/22/whatsapp-now-lets-you-edit-messages-with-a-15-minute-time-limit (snippet)
- Apple: macrumors.com/2025/06/09/apple-announces-ios-26-messages-app-features/ (fetched via search title); cultofmac.com/how-to/ios-26-messages-features (snippet); webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/ (snippet)
- Signal: signal.org/blog/pinned-messages/ (carried from features.md); digitaltrends.com/phones/signal-messenger-wants-to-protect-you-from-phishing-with-these-new-in-app-changes/ [UNVERIFIED]
- Unicode / emoji: blog.emojipedia.org/whats-new-in-unicode-17-0/ (snippet); blog.unicode.org/2025/09/unicode-170-release-announcement.html (snippet)
- GIFs: 9to5google.com/2026/06/30/google-tenor-api-gif-updates/ (snippet); gigazine.net/gsc_news/en/20260701-tenor-api-discontinuation (snippet); developers.giphy.com/docs/api (snippet); support.giphy.com/hc/en-us/articles/360035158592-What-conditions-does-my-app-project-need-to-meet-in-order-to-get-a-production-API-Key- (snippet)
- Web standards: w3.org/WAI/WCAG22/Techniques/aria/ARIA22 (snippet); w3c.github.io/wcag/techniques/aria/ARIA23 (unpublished draft, snippet); freelock.com/advent/2025/6-did-you-get-message-making-status-updates-accessible (snippet); cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html (snippet, page text not read)
- Web Push libraries: github.com/ryoppippi/web-push-neo (snippet); npmjs.com/package/@pushforge/builder (snippet)
- Repo: `worker/src/hub.ts:123`, `worker/src/serialize.ts:141`, `worker/src/routes/messages.ts:101`, `server/src/routes/messages.js:86`, `client/src/components/MessageItem.tsx:15`, `client/src/components/ConvMenu.tsx:62`, `client/src/components/Sidebar.tsx:14`, `client/src/components/SettingsModal.tsx:15`, `client/src/receipts.ts:8`, `client/src/drafts.ts`, `worker/migrations/0001_init.sql:121-127`, `worker/wrangler.jsonc`, `worker/src/ai-providers.ts`, `server/src/ai-providers.js`
