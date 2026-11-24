# Admin console audit (A2)

Scope: `client/src/components/admin/*`, `client/src/adminApi.ts`, `client/src/admin.css`, `server/src/routes/admin.js`, `worker/src/routes/admin.ts`, settings and moderation modules on both backends. Spec: `docs/SPEC-v2.md` "Admin API".

Method: built the client, ran the Node server with the fake OpenRouter stand-in, seeded 9 users, 5 conversations (about 110 messages, several AI-flagged, one report, one ban, one suspension), then drove the console with Playwright (Chrome) at 1280px desktop, 390px mobile and dark mode. Every tab, the user drawer and its ban and delete states, the transcript, the moderation filters, Settings (including test connection and key clear), and the audit log were captured. Two behaviours were then re-checked by script (flag jump window, self-suspend API). Screenshots live outside the repo at `/tmp/claude-0/a2/shots/` (file names below). Research was done with web search only (no page fetches); items marked "verify" come from search summaries.

## What already works

- Escape closes the open user drawer and leaves the console open; a second Escape closes the console (checked: screenshot 09).
- No page-level horizontal scroll at 390px (document scrollWidth = clientWidth).
- Dark mode is consistent across dashboard, moderation, drawer and settings (D1 to D4).
- Ban, suspend and delete are disabled for the acting admin in the UI; role changes and self-ban are refused by the API. (Self-suspend is not refused by the API, see B1.)
- Ban disconnects sockets; password reset and ban bump `token_version`.
- Route lists in `server/src/routes/admin.js` and `worker/src/routes/admin.ts` match method for method (logic was spot-checked, not fully diffed).

## Part 1: Top 20 UI/UX issues (ranked)

Severity: H = data loss or a key workflow broken, M = friction or wrong information, L = polish.

### 1. (H) Settings edits are silently thrown away by reloads
- Evidence: `28-settings-after-clear-key-draft-lost.png`. Typed model `unsaved/edited-model:free` and budget `777`; after clicking Clear on the OpenRouter key both reverted to `google/gemma-4-26b-a4b-it:free` and `50`.
- Cause: `client/src/components/admin/SettingsTab.tsx:82-86` re-creates the whole draft whenever `settings.data` changes. `settings.reload()` is called after save (`:135`), clear key (`:151`), broadcast (`:181`) and clear announcement (`:194`).
- Fix: initialise the draft once. Keep the server copy in a separate state. After `clearKey`, `broadcast` and `clearAnnouncement`, update only the server copy from the response (`saveSettings` already returns `AdminSettings`) and never touch `draft`. Drop the `reload()` calls.

### 2. (H) "Open conversation" cannot reach the flagged message
- Evidence: `22-flag-open-conversation-jump.png`. Re-checked by script: the Book club flag "Mild take ... MILDWORD" was not in the transcript after the jump; the transcript held exactly 50 messages.
- Cause: `ModerationTab.tsx:75` passes only `f.conversationId`, dropping `messageId`. `ConversationsTab.tsx:93-110` loads only the newest 50 messages with no anchor.
- Fix: pass `flag.messageId` through `FlagCard` (`ModerationTab.tsx:146`) to `ConversationsTab`. Load a window around that id, scroll it into view and highlight it. Backend: add `around=<messageId>` to `GET /conversations/:id/messages` in `server/src/routes/admin.js:406` and `worker/src/routes/admin.ts:406` (returns the 25 messages either side).

### 3. (H) Transcript opens at the oldest loaded message
- Evidence: `14-transcript-book-club-top.png` (starts at "point 11") vs `15-transcript-book-club-bottom.png`. Scroll state on open: `scrollTop 0`, `scrollHeight 5490`.
- Cause: `ConversationsTab.tsx:183` (`.transcript-list`) has no scroll-to-end after the initial load.
- Fix: after the first load, set `scrollTop = scrollHeight` in a layout effect keyed on `conversationId`. When older messages are prepended (`loadOlder`, `ConversationsTab.tsx:~120-135`), keep the viewport anchored by adding the height delta to `scrollTop`.

### 4. (H) Save settings across tabs with no dirty state and no guard
- Evidence: `23-settings-top.png`. The Save button is always enabled, nothing says whether there are unsaved edits, and switching tabs unmounts the form and discards them.
- Cause: draft is local state (`SettingsTab.tsx:71-80`); `AdminConsole.tsx:99` unmounts the tab; Save is at `SettingsTab.tsx:579-583`.
- Fix: compute `dirty` by comparing the built patch with `toDraft(current)`. Show an "Unsaved changes" chip and disable Save when clean. Keep the tab mounted (`hidden` attribute) or confirm before leaving when dirty.

### 5. (H) The sticky save bar covers the form text
- Evidence: `23-settings-top.png` (bar covers the "Zero data retention" help text), `M7-mobile-settings.png` (bar covers the model help text).
- Cause: `client/src/admin.css:978-984`: `.settings-save-bar` is `position: sticky` with `linear-gradient(transparent, var(--bg) 35%)`, so content shows through the top of the bar.
- Fix: make the bar opaque: `background: var(--surface); border-top: 1px solid var(--border); padding: 12px 16px; margin: 0 -20px -18px;` and place the dirty chip beside Save.

### 6. (H) Mobile tab bar hides four of six sections with no cue
- Evidence: `M1-mobile-dashboard.png` (Moderation cut at the edge, Conversations partly visible), `M7-mobile-settings.png` (Audit cut off).
- Cause: `admin.css:280-287` `.admin-tabs { overflow-x: auto }`. The `role="tablist"` in `AdminConsole.tsx:76-92` has no overflow affordance.
- Fix: below 640px render the six sections as a `<select aria-label="Admin section">` above the content, or add a fade mask on the right and `scrollIntoView({inline:'center'})` on the active tab.

### 7. (H) Phone tables clip columns; the `.hide-sm` rule is never used
- Evidence: `M2-mobile-users.png` (Status cut off; Messages and Created off-screen), `M8-mobile-audit.png` (Target and Details off-screen).
- Cause: `admin.css:1068` defines `.admin-table .hide-sm`, but no `.tsx` file applies `hide-sm`. Headers are at `UsersTab.tsx:71-78` and `AuditTab.tsx:25-29`. `.table-wrap` (`admin.css:363-368`) scrolls, but nothing says so.
- Fix: add `className="hide-sm"` to Role, Messages and Created (Users) and to Target and Details (Audit) for the ≤640px breakpoint, or render each row as a card below 640px. Keep the horizontal scroll and add a "Scroll for more" hint.

### 8. (H) Destructive one-click actions with no confirmation
- Evidence: code only. Uphold hides the message and adds a strike in one click (`ModerationTab.tsx:155`). Make admin and Demote (`UsersTab.tsx:319-323`) and Clear API key (`SettingsTab.tsx:328`, `:407`) have no confirm.
- Fix: two-step inline confirm ("Uphold" then "Confirm: hides message, +1 strike"). Add an optional note on uphold and dismiss, stored in the audit `details`. Clear key and Make admin / Demote get the same two-step pattern.

### 9. (H) Ban form loses the reason when the request fails
- Evidence: `08-drawer-ban-panel.png`. Code: `UsersTab.tsx:210-215` closes the panel and clears `banReason` before `await patch(...)`. A failed ban hides the form and drops the typed reason.
- Fix: `const done = await patch(...)`; only close the panel and clear the reason when it returns true. Make `patch` return a boolean.

### 10. (M) Flag decisions cannot be reversed in the UI
- Evidence: `20-moderation-upheld.png`, `21-moderation-dismissed.png`. Upheld and dismissed cards have no actions.
- Cause: actions are rendered only inside `{open && (...)}` (`ModerationTab.tsx:149-158`).
- Fix: add "Reopen" for non-open flags. Backend: a `reopen` action on `POST /admin/flags/:id/review` in `server/src/routes/admin.js:471` and `worker/src/routes/admin.ts:486`. It must unhide the message when no other blocking flag remains (reuse `unhideIfClear`) and recompute strikes.

### 11. (M) Audit log is unreadable
- Evidence: `30-audit.png`. Targets show `user #8`, `settings #` (trailing hash with no id), details show raw JSON such as `{"until":1795803589160}`, and full details are only in a tooltip.
- Cause: `AuditTab.tsx:42` builds `${targetType} #${targetId}`; `:9` is `JSON.stringify`; `:43-44` uses `title` for the full text.
- Fix: backend returns `targetLabel` (username, conversation name, or "message in <conversation>") in `GET /admin/audit` (`server/src/routes/admin.js:547`, `worker/src/routes/admin.ts:587`). Client formats each action ("Suspended @grace until Nov 27, 6:19 PM"), drops `#` when there is no id, and adds filters for action, admin and date.

### 12. (M) Shield badge and moderation tab badge show the wrong number
- Evidence: `02-dashboard.png` shows Open flags = 6; the moderation tab badge counts flags received since the console was opened (`AdminConsole.tsx:86`, cleared by `markFlagsSeen` at `:39`; logic in `client/src/modstate.ts:9-30`).
- Fix: the tab badge should show the open queue size (refresh from `stats.openFlags` on each `onFlagEvent`). Keep the shield badge as "new since last opened" and label it that way.

### 13. (M) Transcript header loses the conversation when it leaves the search results
- Evidence: `17-conversations-empty-search.png`. With search `zzznone` the list is empty, but the transcript header reads "Conversation #1" and no longer lists members.
- Cause: `ConversationsTab.tsx:34` derives `selected` from the current list page only; the fallback title is at `:164`.
- Fix: store the selected `AdminConversation` in state when it is clicked (or on focus) and use that for the header. Alternatively fetch `GET /admin/conversations/:id`.

### 14. (M) Announcement re-broadcast is silently hidden from people who dismissed it
- Evidence: code. Dismissal is stored as the text itself (`client/src/modstate.ts:76-88`, key `sc_dismissed_announcement`). Re-broadcasting the same text does not reappear for anyone who dismissed it, yet `SettingsTab.tsx:180` reports "Announcement broadcast to everyone".
- Fix: give each broadcast an id (server stores `announcement_id`, incremented per broadcast) and key dismissal on the id. Also change the success text to report how many people are online.

### 15. (M) Broadcast and Clear bypass the Save flow
- Evidence: `29-settings-announcement-typed.png`. Typed text is not persisted until Broadcast; Clear writes immediately (`SettingsTab.tsx:173-198`). The announcement textarea is outside the form draft (`:551-576`).
- Fix: separate "Save text" (into the draft, saved with Save settings) from "Broadcast now" (with a confirm that shows the audience). Show the current live banner text next to the field.

### 16. (M) Transcript times have no date and no day separators
- Evidence: `14-transcript-book-club-top.png` (every row reads "6:20 PM" or "6:19 PM").
- Cause: `ConversationsTab.tsx:198` uses `formatTime(m.createdAt)`.
- Fix: insert a day divider when the date changes and show `fmtDateTime` (with seconds in `title`) per message.

### 17. (M) Mobile conversations: the list stacks above the transcript
- Evidence: `M5-mobile-conversations.png`, `M6-mobile-transcript.png`. Three rows and a pager sit above the transcript.
- Cause: `ConversationsTab.tsx:37` `.admin-split` becomes one column under 900px (`admin.css:1026-1036`), but the list stays first.
- Fix: under 900px show either the list or the transcript, with a "Back to conversations" button that clears `selectedId`.

### 18. (M) Users table: wrong and missing columns
- Evidence: `03-users-all.png`. The Role column reads "User" for eight of nine rows, while last seen, suspended-until and open flag count are missing and no column sorts.
- Cause: `UsersTab.tsx:127-128` prints "User" for non-admins; headers at `:71-78`. The server already returns `lastSeen` (`admin.js:70`).
- Fix: show the role badge only for admins. Add Last seen and Flags columns. Make headers sortable with `aria-sort`. Sorting needs `sort` and `dir` params on `GET /admin/users` in both backends.

### 19. (M) Keyboard and focus handling
- Evidence: code. Tabs are `role="tab"` with no arrow-key handling, no roving tabindex and no `aria-controls` (`AdminConsole.tsx:76-92`). The drawer is `role="dialog" aria-modal` but neither traps focus nor returns it to the row that opened it (`UsersTab.tsx:441-455`). Escape works through a DOM query (`AdminConsole.tsx:44-45`).
- Fix: roving tabindex with Left and Right arrows; `id` on each tab and `aria-controls` on the panel; on open, move focus to the first control and store `document.activeElement`; on close, restore it. Trap Tab inside the drawer.

### 20. (L) The console content is off-centre and leaves dead space
- Evidence: `03-users-all.png` (content ends about 60px before the header's close button). `23-settings-top.png` (settings column 820px, about 440px of empty space on the right).
- Cause: `admin.css:324-329` `.admin-stack { max-width: 1200px }` and `admin.css:899-905` `.admin-settings { max-width: 820px }` have no `margin-inline: auto`.
- Fix: add `margin-inline: auto` to both. At 1100px and wider, lay Settings out as a left section nav with the form on the right.

### Also noted (below the top 20)
- Dashboard stat grid wraps 7 + 2 with orphan cards (`admin.css:606-610`, `DashboardTab.tsx:58-62`). Use a fixed 3 x 3 or 4 x 2 grid.
- Delete-account input uses the username as its placeholder, which reads as pre-filled (`UsersTab.tsx:424`). Use a label such as "Type `bob` to confirm".
- Drawer "Conversations" rows are not clickable and DMs read "Direct message" with no name (`UsersTab.tsx:407-411`). Show the other participant and link to the transcript.
- Drawer flags list is read-only with no link to review or to the message (`UsersTab.tsx:392-400`).
- "Make admin" is offered to banned users (`UsersTab.tsx:323`).
- Message delete uses native `window.confirm` (`ConversationsTab.tsx:151`), unlike the rest of the console.
- Settings model field silently falls back to the default when cleared (`SettingsTab.tsx:109`). "Free accounts: 50" is hard-coded (`SettingsTab.tsx:368`).
- Number and text inputs have a grey fill that looks disabled against white cards (`shots 23, 25`).
- Older-messages button is not scroll-anchored (`ConversationsTab.tsx:187`).

## Backend findings (from code reading; verified where noted)

- B1 (verified): an admin can suspend themselves through the API. `PATCH /api/admin/users/:id` returned 200 for `suspendedUntil` on the admin's own id, then 200 for lifting it. Only role and self-ban are refused (`server/src/routes/admin.js:284-285`, `worker/src/routes/admin.ts:239-240`). The UI disables it, but the API does not. Fix: add `if (self && b.suspendedUntil)` to both, returning 400.
- B2: `GET /admin/stats` loads every user id and filters with `isOnline` (`admin.js:218`). This is O(users) per dashboard load. Count from the socket room registry instead.
- B3: `viewLog` (`admin.js:20`) is an unbounded Map keyed by admin and conversation. Prune entries older than an hour on write.
- B4: `GET /admin/conversations` runs three correlated subqueries per row and a members query per row (`admin.js` conversations route). Use one grouped query.
- B5: audit entries carry ids only (see issue 11).
- B6 (verified): `last_seen` is written only on socket disconnect (`server/src/socket.js:143`, `worker/src/hub.ts:92`). Users active only over REST show "Never" in drawers (`06`, `10`, `11`). Either document it or update it on REST writes.
- B7: announcements have two write paths, `PATCH /settings` (emits only when the text changes, `admin.js:496-515`) and `POST /broadcast` (always emits, `admin.js:534`). Keep one path with an explicit id (issue 14).

## Part 2: Research (what good consoles do)

- Discord AutoMod: keyword and regex rules, preset word lists (including a severe-profanity tier), allow lists, and actions to block, alert or time out. Limits quoted from search summary of the API docs: regex up to 260 characters, 100 keywords per rule (verify). Sources: https://support.discord.com/hc/en-us/articles/10069840290711 and https://docs.discord.com/developers/resources/auto-moderation
- Discord Server Insights: a new-members chart by join source, plus "Visitors" and "Communicators" (benchmarked against 30%). Experimental, for servers over 500 members. Source: https://support.discord.com/hc/en-us/articles/360032807371
- Discourse: a single review queue merges flags and queued posts, ordered by a priority score. Reviewers see each flagger's accuracy (last 100 flags are counted). Admin dashboard reports cover signups, posts and DAU/MAU, and metrics can be exported as CSV. Sources: https://meta.discourse.org/t/discourse-moderation-guide-part-3-managing-content/406266 , https://meta.discourse.org/t/managing-user-reputation-and-flag-priorities/123464 , https://meta.discourse.org/t/admin-dashboard-report-reference-guide/240233 , https://meta.discourse.org/t/admin-metrics-export-as-csv/32758
- Rocket.Chat: Moderation page with "Reported messages" (shows sender's total report count) and "Reported users". Actions: view, dismiss, delete the message, deactivate the user, and reset avatar. Admins and room moderators share these actions (verify). Sources: https://docs.rocket.chat/use-rocket.chat/workspace-administration/moderation , https://developer.rocket.chat/apidocs/moderation-api
- Synapse (Matrix): user admin API for deactivate, password reset with logout of all devices, and joined-room listing (verify room behaviour on deactivate). Registration tokens with a use cap, an expiry, and list, create and delete endpoints. Sources: https://matrix-org.github.io/synapse/latest/admin_api/user_admin_api.html (snippet only), https://matrix-org.github.io/synapse/latest/usage/administration/admin_api/registration_tokens.html
- Slack: one org-wide retention policy that workspace owners cannot override; exports limited by plan; Discovery API for full history (enterprise); Audit Logs API with 150+ event types and a rate limit of 50 requests per minute (from summary). Sources: https://api.slack.com/help/articles/203457187-Customize-data-retention-in-Slack , https://slack.com/help/articles/360002079527-A-guide-to-Slacks-Discovery-APIs
- Telegram: group slow mode with intervals from 10 seconds to 1 hour; admins are exempt; per-user restriction is not part of slow mode. Source: https://techcrunch.com/2019/08/10/telegram-slow-mode-silent-notifications/

Patterns taken forward: a pre-AI keyword filter with an allow list (Discord); a 14-day trend view and a review queue that shows the flagger's track record (Discourse); a reported-message view that shows the sender's report count (Rocket.Chat); registration tokens with limits (Synapse); an audited, org-wide retention setting (Slack); slow mode per group (Telegram).

## Part 3: Feature backlog (priority order)

Size: S under a day, M one to three days, L more than three days. "Backend" lists the changes needed in both backends. Worker migrations go in `worker/migrations/000N_*.sql`; the Node schema is in `server/src/db.js`; settings defaults are in `server/src/settings.js` and `worker/src/settings.ts`; cron work on the Worker needs a `triggers` block in `worker/wrangler.jsonc`.

1. Keyword and regex blocklist, applied before the AI scan (M). Block, hold for review, or hide actions. Backend: new `blocked_terms` table (both schemas); check in message create at `server/src/routes/messages.js:102` and the worker equivalent; CRUD in both admin routes. Regex is risky on the Worker, so start with word-boundary literals and a length cap. UI: new "Blocklist" section under Moderation. Source: Discord AutoMod.
2. Blocklist test tool (S). `POST /admin/blocklist/test {text}` returns matched terms and the action, with no write. Both backends. UI: textarea on the Blocklist section.
3. Activity sparklines for the last 14 days: messages, signups, flags (M). `GET /admin/stats/series?days=14` groups by UTC day. Backend: new route in both files; `strftime('%Y-%m-%d', created_at/1000, 'unixepoch')` works on both SQLite and D1. UI: SVG sparklines on the dashboard. Source: Discord Server Insights, Discourse dashboard reports.
4. Bulk flag review, plus "dismiss all from this user" (S). `POST /admin/flags/bulk {ids, action}` and `POST /admin/users/:id/flags/review-all`, reusing `upholdFlag` and `dismissFlag` inside one transaction. UI: checkboxes and a sticky action bar in the queue. Source: Discourse review queue, Rocket.Chat reported tab.
5. Reopen flags, with reasons (S). Covered by issue 10. Backend: `reopen` action on `POST /admin/flags/:id/review`, both backends.
6. Moderator notes and formal warnings (M). Private notes per user, and warnings that are shown to the user and optionally count as a strike. Backend: `admin_notes` and `user_notices` tables; `POST /admin/users/:id/notes` and `/warnings`; a `notice` socket event to `user:<id>`; `GET /api/me/notices` and dismiss. UI: Notes and Warn sections in the drawer. Source: Rocket.Chat reported-user actions.
7. Appeals for suspended and banned users (M). Banned users cannot log in, so the appeal must work from the login screen with credentials. Backend: `appeals` table linked to a flag or ban; `POST /api/auth/appeal`; admin list and decision endpoints. UI: Appeals tab with the flag context beside each appeal. Both backends.
8. Invite codes and invite-only registration (M). Backend: `invites` table (code, max uses, uses, expiry, creator); registration in `server/src/routes/auth.js:75` and the worker auth route checks the code when `registration_mode = 'invite'`; admin CRUD in both admin routes. UI: "Invites" panel with copy-link, and a mode choice in Settings (Access). Source: Synapse registration tokens.
9. Bulk user actions: ban, suspend, reset strikes (M). `POST /admin/users/bulk {ids[], action}` capped at 100 ids, with one audit row per user. Extract the PATCH logic into a shared function in both files. UI: checkbox column and action bar on Users. Source: Rocket.Chat.
10. Slow mode per conversation (M). Backend: `conversations.slow_mode_seconds` (both schemas); enforce in message create (`server/src/routes/messages.js:102` and the worker equivalent) with 429 and `retryAfter`; owners and admins exempt; accept the field in `PATCH /api/conversations/:id` (`server/src/routes/conversations.js:148`). UI: group settings field and a countdown in the composer. Source: Telegram slow mode.
11. Audit filters and CSV export (S). Filters for action, admin, target and date on `GET /admin/audit`; `GET /admin/audit.csv`. Both backends. UI: filter bar and Download button. Source: Slack Audit Logs API.
12. User and flag CSV export (S). `GET /admin/export/users.csv` and `/flags.csv`, streamed, with password hashes and tokens never included. Both backends. UI: Download buttons. Source: Discourse metrics CSV export.
13. Sign out everywhere, per user (S). `POST /admin/users/:id/sign-out-all`: bump `token_version` and disconnect sockets. The reset-password route already does this (`admin.js:352`). UI: drawer button. Source: Synapse password reset with logout of devices.
14. Maintenance mode (S). Setting `maintenance_mode` and `maintenance_message` in both settings files; middleware returns 503 to non-admin writes (`server/src/middleware.js` and the worker equivalent); a `maintenance` socket event. UI: Settings toggle and a banner.
15. Branding: app name, accent colour, welcome text (S). Settings keys in both settings files, returned by the public meta endpoint; the client sets `document.title` and the accent CSS variable. UI: Branding section in Settings.
16. Scheduled announcements with start and end times (M). `announcements` table with id, start, end and audience; Node: a sweeper like `startSweeper` in `server/src/moderation.js`; Worker: a cron trigger in `wrangler.jsonc`. Dismissal keyed by id (issue 14). UI: list with a schedule form.
17. Lock or archive a conversation (M). `conversations.locked_at`; enforce in message create and edit in both backends; `PATCH /admin/conversations/:id {locked}`. UI: lock button in the transcript header.
18. Admin search across all messages, audited (M). Node: FTS5 virtual table with triggers in `server/src/db.js`. Worker: check FTS5 availability on D1 before choosing it; otherwise use indexed LIKE. `GET /admin/search/messages?q=` writes a `search` audit row. UI: Search tab with conversation links. Source: Slack Discovery API for the idea; add a privacy notice for admins.
19. Storage usage view (S). Node: sum of `UPLOAD_DIR` file sizes plus the SQLite page count. Worker: R2 listing with a cap, and D1 row counts. Show per-conversation top ten by attachment bytes. Both backends. UI: Dashboard panel.
20. Retention policy: auto-delete messages and attachments after N days (L). Setting `retention_days`, optionally per conversation. Node: sweeper as in issue 16; Worker: cron trigger that deletes R2 objects and rows, with `retention.purge` audit rows. Source: Slack org-wide retention policy.

Also considered, not in the 20: moderator role with scoped permissions (L, needs `requireAdmin` replaced by a role check in both middleware files and a role constraint migration); rate-limit settings UI (M); storing signup or message IP addresses (not recommended unless needed for abuse; if added, S for capture and M for retention and access control).

## Notes and limits

- No repository files were changed except this file. The client was built with `npm run build -w client`, which writes `client/dist` (gitignored).
- Test data lives in `/tmp/claude-0/a2/db`. Servers were started for the audit and stopped afterwards.
- Research came from search summaries only. Items marked verify (Discord regex limits, Rocket.Chat moderator actions, Synapse room behaviour on deactivate) should be checked against the live docs before they are relied on.
