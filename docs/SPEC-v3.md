# SillyChat v3 — comprehensive chat + admin, better UI (build contract)

Inputs: docs/audit/chat-ux.md (A1), docs/audit/admin.md (A2), docs/audit/design-system.md (A3), docs/audit/features-next.md (A4).
SPEC.md and SPEC-v2.md still apply. Every agent: read this whole file, then the audit sections for your area.

## Ground rules for 18 parallel agents
1. **Own your files.** Each workstream lists the files it OWNS. Only the owner rewrites/restructures them.
2. **Shared files** (`client/src/types.ts`, `api.ts`, `store.ts`, `realtime.ts`, `actions.ts`): additive, targeted Edit-tool
   edits only, each in a block marked `// ---- v3:<WORKSTREAM> ----`. Re-read the file immediately before every edit;
   if an Edit fails because the file changed, re-read and retry. Never reformat or rewrite these files.
3. **New UI goes in new files** under `client/src/components/<area>/` or `client/src/ui/`. Import the UI kit (below) —
   never `window.confirm/alert/prompt`.
4. **Both backends.** Any API change is implemented in BOTH `server/` (Node, tests in server/test) and `worker/`
   (Cloudflare). Backend agents own those halves; the API below is the contract — client agents code against it now.
5. **Don't break existing behavior or testids** (e2e/*.spec.ts must keep passing). Keep all existing `data-testid`s.
6. **CSS:** use design tokens (`var(--...)`) from `client/src/index.css`; no new hard-coded colors. Put your CSS in your
   own new file (e.g. `components/chat/scroll.css`) imported by your component.
7. **Free plan budgets (Cloudflare):** ~50 D1 queries per request (use bulk queries / `json_each`), 100k D1 rows
   written/day, 10 ms CPU. Don't add per-event writes without batching.
8. Verify before reporting: `cd client && npx tsc -b && npx vite build`; backend agents also `cd server && npx vitest run`
   and `cd worker && npx tsc --noEmit`. Errors in files you don't own → wait a minute, retry, then report.

## UI kit contract (workstream UIKIT builds it; everyone uses it)
`client/src/ui/index.ts` exports:
- `toast.success(msg, opts?)`, `toast.error(msg)`, `toast.info(msg)`, `toast.action(msg, {label, onClick})` (undo-style) — `<ToastHost/>` mounted in App.
- `confirmDialog({title, body?, confirmLabel?, danger?}) => Promise<boolean>`; `promptDialog({title, label, initial?, multiline?, placeholder?, confirmLabel?}) => Promise<string|null>` — `<DialogHost/>` mounted in App.
- `<Menu items={[{label, icon?, onSelect, danger?, disabled?, shortcut?, separator?}]} anchor={el|{x,y}} onClose/>` — keyboard navigable (arrows/Enter/Esc), closes on outside click; `useContextMenu()` helper; on touch, renders as a bottom sheet.
- `<Tooltip label>{child}</Tooltip>`, `<Skeleton w h radius/>`, `<Kbd>`, `<EmptyState icon title body action/>`, `<Spinner/>`.
- `useFocusTrap(ref, active)` — UIKIT also fixes `components/Modal.tsx` (focus trap + restore focus, Esc, aria-modal).

## API additions (contract for BOTH backends)
Message shape gains: `starred: boolean` (viewer-specific), `replyCount: number`, `clientId: string|null` (echoed for the sender's optimistic reconciliation).
PublicUser gains: `customStatus: {text: string, emoji: string, expiresAt: number|null} | null` (expired → null).
Conversation gains: `notify: 'all'|'mentions'|'none'` (`muted` stays = notify==='none'), `slowModeSeconds: number`.

Chat endpoints:
- `GET /api/conversations/:id/messages?around=<msgId>&limit=` → `{messages, hasMore, hasNewer}` (centered on msgId); also `?after=<msgId>` → newer page `{messages, hasNewer}`. Existing `before` unchanged (+ `hasNewer:false`).
- `POST /api/conversations/:id/messages` accepts optional `clientId` (≤64 chars). Same (user, clientId) within 10 min → 200 with the existing message (idempotent retry).
- Slow mode: if conversation.slow_mode_seconds > 0 and sender (not group owner/admin, not site admin) posted in the window → 429 `{error:'Slow mode is on: wait Ns', retryAfter:N}`.
- Blocklist (admin-managed): on POST/PATCH message, `action:'block'` match → 400 `{error:'Your message contains a blocked word or phrase'}`; `action:'flag'` match → stored, then `flagMessage(source 'admin', model 'blocklist', reason 'Blocklist: <pattern>')` (no AI call needed).
- `GET /api/conversations/:id/messages/:mid/replies` → `{messages}` (messages whose reply_to_id = mid, ascending, max 200).
- `GET /api/conversations/:id/media?kind=images|files|links&before=<msgId>&limit=` → `{items:[{messageId, attachment|null, url?:string, createdAt, author:PublicUser}], hasMore}` (links = http(s) URLs extracted from bodies).
- `POST /api/messages/:id/star {starred:boolean}` → 204 (member of the message's conversation). `GET /api/stars?before=` → `{messages, hasMore}` (newest first).
- `PATCH /api/conversations/:id/prefs` also accepts `notify`. `PATCH /api/conversations/:id` also accepts `slowModeSeconds` (0–3600; group owner/admin or site admin).
- `PATCH /api/users/me` accepts `customStatus: {text≤80, emoji≤16, expiresAt|null} | null`.
- `GET /api/users/:id` returns `{user: PublicUser & {bio, createdAt}, mutualConversations: [{id, type, name}]}`.
- Realtime: `delivered` writes are BATCHED in the worker hub (flush ≤ every 3 s per conversation; events still emitted immediately).

Admin endpoints (all `/api/admin`, admin only):
- Fix: cannot suspend/ban/demote/delete yourself → 400 (both backends).
- `GET /stats/activity?days=14` → `{days:[{date:'YYYY-MM-DD', messages, signups, flags, activeUsers}]}` (UTC days).
- `GET /moderation/stats?days=30` → `{byCategory:{[cat]:n}, bySource:{ai,report,admin}, bySeverity:{low,medium,high}, upheld, dismissed, open, dismissRate}`.
- `POST /flags/bulk-review {ids:number[] ≤100, action:'uphold'|'dismiss'}` → `{flags}`; `POST /flags/:id/review` also accepts `action:'reopen'`.
- Blocklist: setting `blocklist: [{id, pattern, isRegex, action:'flag'|'block', severity:'low'|'medium'|'high'}]` (≤200 entries, regex validated & length-limited ≤200, case-insensitive, word-boundary for plain words) via `PATCH /settings {blocklist}`; `POST /blocklist/test {text}` → `{matches:[{id, pattern, action}]}`.
- User notes & warnings: table `user_notes(id, user_id, admin_id, kind 'note'|'warning', body ≤2000, created_at)`; `GET /users/:id/notes`, `POST /users/:id/notes {body, kind}` (kind 'warning' also emits socket `account:warning {body, at}` to that user), `DELETE /notes/:noteId`. `GET /users/:id` detail also returns `notes`.
- Sessions: `POST /users/:id/logout-all` → bump token_version + disconnect sockets.
- Bulk users: `POST /users/bulk {ids ≤100, action:'ban'|'unban'|'suspend'|'unsuspend'|'logout', reason?, hours?}` → `{users}` (never self).
- Invites: setting `registration_mode: 'open'|'invite'|'closed'` (keeps `registration_open` in sync: open↔true). Table `invites(code TEXT PK, created_by, note, max_uses, uses, expires_at, created_at)`; `GET /invites`, `POST /invites {maxUses?, expiresInHours?, note?}` → `{invite}` (code = 10 url-safe chars), `DELETE /invites/:code`. `POST /api/auth/register` accepts `inviteCode` (required when mode 'invite', except first user); increments uses; 403 'Invalid or expired invite code'.
- Maintenance: settings `maintenance_mode` bool, `maintenance_message` ≤300. When on, non-admin authenticated API requests → 503 `{error: message, maintenance:true}` (auth/login/me/meta still work so the client can show the screen).
- Branding: settings `app_name` (≤40, default 'SillyChat'), `accent_color` (#rrggbb, default ''), `welcome_message` (≤500). `/api/meta` returns `appName, accentColor, welcomeMessage, maintenance:{on, message}, registrationMode`.
- Audit: `GET /audit?action=&adminId=&from=&to=&page=&format=csv`; entries include `admin: {id, displayName}` and `target: {type, id, label}` (resolved names). `GET /users?format=csv` → CSV download.
- Announcement scheduling: settings `announcement_starts_at`, `announcement_ends_at` (ms|null); `/api/meta` only returns the announcement inside the window.

Migrations: Node — add to `server/src/db.js` via the existing `addCol`/CREATE IF NOT EXISTS pattern. Worker — `worker/migrations/0003_v3.sql`.
New columns: `messages.client_id TEXT` (+ index (user_id, client_id)), `conversation_members.notify TEXT NOT NULL DEFAULT 'all'`,
`conversations.slow_mode_seconds INTEGER NOT NULL DEFAULT 0`, `users.status_text TEXT`, `users.status_emoji TEXT`,
`users.status_expires_at INTEGER`; tables `stars(user_id, message_id, created_at, PK(user_id,message_id))`, `user_notes`, `invites`.

## Workstreams & ownership
| # | Workstream | Owns (exclusive) |
|---|---|---|
| 1 | DS — design tokens & base styles | `client/src/index.css`, `client/src/App.css` (global/base sections), `client/src/receipts.css` |
| 2 | UIKIT | `client/src/ui/**`, `components/Modal.tsx`, `components/Icon.tsx` (add icons) |
| 3 | MSG — message rendering | `components/MessageItem.tsx`, `MessageExtras.tsx`, `markdown.tsx`, `PollCard.tsx`, `AudioPlayer.tsx`, new `components/chat/Lightbox.tsx`, `components/chat/MessageMenu.tsx` |
| 4 | SCROLL — chat view & navigation | `components/ChatView.tsx`, `PinnedBar.tsx`, `SearchModal.tsx`, new `components/chat/JumpToLatest.tsx`, `UnreadDivider.tsx`, `ConnectionBanner.tsx` |
| 5 | PANELS — right side panel | new `components/panel/**` (Members, Media & files, Starred, Thread view, Profile card/popover), `components/ChatMenu.tsx`, `GroupSettings.tsx` |
| 6 | COMPOSER | `components/Composer.tsx`, `MentionPopup.tsx`, `VoiceRecorder.tsx`, `PollDialog.tsx`, `drafts.ts`, new `components/chat/EmojiPicker.tsx` (also used by MSG for reactions: export `<EmojiPicker onPick/>`), optimistic send in `actions.ts` sendMessage (block-marked) |
| 7 | SIDEBAR | `components/Sidebar.tsx`, `ConvMenu.tsx`, `conv.ts`, `NewDmDialog.tsx`, `NewGroupDialog.tsx`, `UserResults.tsx`, `Avatar.tsx` |
| 8 | SHELL — app shell & shortcuts | `App.tsx`, `main.tsx`, new `components/shell/**` (QuickSwitcher Ctrl/Cmd+K, ShortcutsHelp '?', MaintenanceScreen, WelcomePanel), `AuthPage.tsx` (invite code field, branding), `theme.ts`, `index.html` |
| 9 | PROFILE — settings modal | `components/SettingsModal.tsx` (redesign as tabbed: Profile, Account, Privacy, Notifications, Appearance), `AvatarUploader.tsx`, `BlockedUsers.tsx`, `ReadReceiptsSetting.tsx`, new `components/settings/**` |
| 10 | NOTIF — notifications | `notify.ts`, new `client/src/notifications/**` (sound, DND schedule, per-chat level logic, tab-title unread count + favicon badge) |
| 11 | PWA | `client/public/**` (manifest, icons, `sw.js` offline shell), `vite.config.ts`, registration helper `client/src/pwa.ts` |
| 12 | BE-NODE-CHAT | `server/src/routes/{messages,conversations,users,features}.js`, `serialize.js`, `db.js` (v3 block), `mentions.js`, new `server/src/blocklist.js` (shared matcher), server/test/v3-chat.test.js |
| 13 | BE-WORKER-CHAT | `worker/src/routes/{messages,conversations,users,features}.ts`, `serialize.ts`, `hub.ts` (delivered batching), `mentions.ts`, new `worker/src/blocklist.ts`, `worker/migrations/0003_v3.sql` |
| 14 | ADMIN-UX1 | `components/admin/AdminConsole.tsx`, `SettingsTab.tsx`, `shared.tsx`, `client/src/admin.css` |
| 15 | ADMIN-UX2 | `components/admin/UsersTab.tsx`, `ModerationTab.tsx`, `ConversationsTab.tsx`, `AuditTab.tsx` |
| 16 | ADMIN-FEAT — new admin features UI | `components/admin/DashboardTab.tsx`, new `components/admin/{Blocklist,Invites,Branding,Insights}*.tsx` (+ register tabs via a small Edit in AdminConsole marked `v3:ADMIN-FEAT`), `client/src/adminApi.ts` |
| 17 | BE-NODE-ADMIN | `server/src/routes/admin.js`, `routes/auth.js` (invites, maintenance), `settings.js`, `moderation.js` (blocklist hook export), `app.js` (maintenance middleware, meta), server/test/v3-admin.test.js |
| 18 | BE-WORKER-ADMIN | `worker/src/routes/admin.ts`, `routes/auth.ts`, `settings.ts`, `moderation.ts`, `index.ts` (maintenance middleware, meta) |

The blocklist matcher (`blocklist.js` / `blocklist.ts`, owned by 12/13) exports `matchBlocklist(text, entries) → [{id, pattern, action, severity}]`; admin backends (17/18) import it for `/blocklist/test`.
