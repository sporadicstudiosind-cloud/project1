# SillyChat v2 — Admin, AI Moderation, Read Receipts (contract addendum to SPEC.md)

All of SPEC.md still applies. New core (orchestrator-owned, don't edit): `db.js` v2 migrations, `settings.js`
(`getSetting`, `setSetting`, `getAllSettings`, `getPublicSettings`, `audit(adminId, action, targetType, targetId, details)`, `SETTING_DEFAULTS`).

## Schema additions (already migrated in db.js)
- `users`: `role` ('user'|'admin'), `banned_at`, `ban_reason`, `suspended_until` (ms epoch; while > now user can't send/edit/react/upload), `strikes` (cached count of non-dismissed flags).
- `messages`: `moderation_status` (null|'pending'|'clean'|'flagged'|'error'|'skipped'), `hidden_at`, `kind` ('user'|'system').
- `conversation_members.last_delivered_message_id`.
- `moderation_flags`, `settings`, `audit_log` tables (see db.js).
- **First account = admin**: in `POST /auth/register`, inside the insert transaction, if `SELECT COUNT(*) FROM users` was 0 → `role='admin'`. db.js also promotes MIN(id) if no admin exists.

## Shapes (additions)
- `Me` adds `role`, `suspendedUntil: number|null`, `strikes`.
- `PublicUser` adds `role` (so UI can show an admin badge).
- `Message` adds `moderation: { status, hidden: boolean } ` and for hidden messages non-admin viewers get `body:''`, `attachment:null`, `moderation.hidden:true` (UI shows "Message hidden by moderation"). Admins see the real body plus `moderation.flagId`.
  System messages: `kind: 'system'`, author may be null.
- `Conversation.members[]` adds `lastDeliveredMessageId`.
- `GET /api/auth/me` and the app bootstrap also return `announcement` (string) at `GET /api/meta` → `{ announcement, registrationOpen, moderationEnabled }` (no auth).

## Account enforcement (worker: auth/middleware changes are done by orchestrator in middleware.js)
- Banned users: login → 403 `{error:'This account has been banned', reason}`; `requireAuth` → 403; sockets disconnected on ban.
- Suspended users: message POST/PATCH, reactions, uploads, conversation create → 403 `{error:'Your account is suspended until <ISO>'}`. Helper `assertCanPost(user)` exported from `middleware.js`.
- `registration_open=false` → register returns 403 (except when no users exist).

## AI moderation — `server/src/moderation.js` (worker M)
Exports:
- `moderateMessage(messageId): Promise<void>` — loads message; if moderation disabled or no API key or empty body → `moderation_status='skipped'`. Otherwise calls OpenRouter and on violation calls `flagMessage(...)`; on success no violation → 'clean'; on API error → 'error' (fail-open: message stays visible; log; never throw to caller).
- `classifyText(text): Promise<{violation:boolean, categories:string[], severity:'none'|'low'|'medium'|'high', reason:string}>`.
- `flagMessage({ messageId, userId, conversationId, body, categories, severity, reason, source:'ai'|'report'|'admin', reporterId?, model? })` — inserts flag (snapshot body), if `hide_flagged` sets `messages.hidden_at`, sets moderation_status='flagged', recomputes strikes, applies thresholds (`suspension_hours` suspension at `strike_threshold`, ban at `ban_threshold`; 0 disables), emits `message:updated` to conv room (serialized for non-admin viewers: hidden) and `moderation:flag` (full flag) to room `admins`, and `account:updated` (Me) to the offender's user room. Low severity flags still count as a strike only if severity !== 'low' — **low = recorded but no strike**.
- `recomputeStrikes(userId)` — strikes = COUNT(flags WHERE user_id=? AND status!='dismissed' AND severity!='low').
- `testConnection(): Promise<{ok, model, error?, latencyMs}>` — classifies "hello" to validate key/model.
- OpenRouter call: `POST ${process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1'}/chat/completions`, headers `Authorization: Bearer <key>`, `Content-Type: application/json`, `HTTP-Referer: process.env.PUBLIC_URL || 'http://localhost'`, `X-Title: SillyChat` and `X-OpenRouter-Title: SillyChat`; body: model from settings, `temperature: 0`, system = policy prompt, user = the message text wrapped in delimiters with an instruction to treat it as data (prompt-injection resistant), `response_format` json_schema `{violation:boolean, categories:string[], severity:enum none|low|medium|high, reason:string}` strict, `provider: { require_parameters: true, zdr: true }`, 10 s timeout via AbortSignal.timeout. Parse `choices[0].message.content` as JSON; tolerate code fences; if the model returns Llama-Guard style `safe`/`unsafe\nS1,S10` text, map that too. Truncate input to 4000 chars.
- Policy categories: harassment, hate, threats_violence, sexual_minors, sexual_explicit, self_harm, spam_scam, doxxing_privacy, illegal_goods. Severity guide in prompt: high = threats, minors, doxxing, self-harm encouragement; medium = harassment/hate/explicit; low = mild profanity/borderline. Normal banter/profanity not aimed at someone = no violation.
- Concurrency: simple in-process queue, max 4 concurrent requests; retries once on 429/5xx with 1 s backoff.
- Modes: `async` (default) — messages route calls `moderateMessage(id)` without awaiting after emitting `message:new`. `block` — route awaits `classifyText` before insert; if violation → message is still stored (for audit) but hidden + flagged, and the sender gets 201 with the hidden message (so they see it was blocked). Edits are re-moderated the same way.

## Reports (worker M, in routes/messages.js extension — orchestrator wires)
- `POST /api/conversations/:id/messages/:messageId/report` {reason ≤500} member only, not own message → creates flag source='report' severity='medium' status='open' (does NOT hide or strike until an admin upholds). 201 `{ok:true}`. Duplicate report by same user → 200.

## Admin API — `server/src/routes/admin.js` (worker A2), mounted at `/api/admin`, `requireAuth` + `requireAdmin`
- `GET /stats` → `{ users, bannedUsers, suspendedUsers, conversations, messages, messagesToday, openFlags, flagsToday, onlineUsers }`.
- `GET /users?q=&filter=all|banned|suspended|flagged|admins&page=` → `{ users: AdminUser[], total }` where AdminUser = Me-like + `bannedAt, banReason, suspendedUntil, strikes, messageCount, lastSeen, createdAt, role`.
- `GET /users/:id` → `{ user: AdminUser, flags: Flag[], conversations: {id,type,name,memberCount}[] }`.
- `PATCH /users/:id` {role?, banned?:boolean, banReason?, suspendedUntil?: number|null, resetStrikes?:boolean, displayName?} → AdminUser. Cannot demote/ban yourself (400). Ban → bump token_version, disconnect sockets (`io.in('user:'+id).disconnectSockets(true)`). Every change → `audit()`.
- `DELETE /users/:id` → 204 (not self). Same cleanup as account deletion.
- `POST /users/:id/reset-password` {newPassword} → 204, bumps token_version.
- `GET /conversations?q=&page=` → all conversations `{id,type,name,memberCount,messageCount,lastMessageAt, members:[{id,username,displayName}]}`.
- `GET /conversations/:id/messages?before=&limit=` → like normal messages endpoint but admin sees everything (including hidden & deleted bodies? deleted stay empty). **Audit `view_conversation` once per admin per conversation per hour.**
- `DELETE /messages/:id` → soft delete + audit + emit `message:updated`.
- `POST /messages/:id/hide` {hidden:boolean} → toggles hidden_at, emit.
- `GET /flags?status=open|upheld|dismissed|all&page=` → `{ flags: Flag[], total }`; Flag = `{id, messageId, conversationId, user: PublicUser, reporter: PublicUser|null, body, categories, severity, reason, source, model, status, reviewedBy, reviewedAt, createdAt, messageHidden}`.
- `POST /flags/:id/review` {action: 'uphold'|'dismiss'} → upheld keeps/forces message hidden; dismiss un-hides the message (if no other upheld/open AI flag) and recomputes strikes; returns Flag; emits updates; audit.
- `GET /settings` → `getPublicSettings()`; `PATCH /settings` {any SETTING_DEFAULTS key; `openrouter_api_key` write-only, '' clears} → public settings; validate types/ranges with zod; audit (never log the key). Announcement change → emit `announcement` {text} to everyone (`io.emit`).
- `POST /settings/test` → `testConnection()` result.
- `GET /audit?page=` → `{ entries: [{id, admin:{id,displayName}, action, targetType, targetId, details, createdAt}], total }`.
- `POST /broadcast` {text ≤500} → shortcut that sets announcement.
- Socket: admins' sockets join room `admins` on connect (socket.js change, orchestrator).

## Read receipts v2 (worker R)
- Delivered: client emits socket `message:delivered` {conversationId, messageId} when it receives `message:new` (any conversation) and after loading conversations (for each lastMessage not mine). Server (socket.js) updates `last_delivered_message_id = MAX(...)` if member, and emits `conversation:delivered` {conversationId, userId, messageId} to the conv room.
- Reading already exists (`POST /conversations/:id/read` → `conversation:read`); last_read also implies delivered (server sets delivered = max(delivered, read)).
- Client: own messages show ticks — ✓ sent, ✓✓ delivered (all other members delivered ≥ id), blue ✓✓ read (all read ≥ id). Groups: hovering ticks / clicking shows "Read by" list with avatars and "Delivered to" list. Keep "Seen by" under the last message as small avatar stack. Respect a new user setting `read_receipts` (Me.readReceipts boolean, PATCH /users/me {readReceipts}) — when off, user's reads are not broadcast and they can't see others' read status (WhatsApp semantics). Column: `users.read_receipts INTEGER DEFAULT 1` (orchestrator adds).

## Client (worker D2 — admin UI; worker R — receipts UI)
- Admin entry: shield button in sidebar head visible only when `me.role==='admin'` → full-screen Admin console (route-less, state-driven) with tabs: Dashboard (stats cards + recent flags), Users (search/filter table → user drawer with ban/suspend/reset strikes/promote/reset password/delete, flags list), Conversations (list → read-only transcript viewer with hide/delete per message), Moderation queue (open flags with message snapshot, categories chips, severity color, Uphold/Dismiss), Settings (moderation toggle, API key field (write-only, shows hint), model input, mode select, thresholds, hide flagged toggle, registration toggle, Test connection button showing result, announcement textarea), Audit log.
- Live: admins listen to `moderation:flag` for a badge count on the shield button.
- Everyone: announcement banner (dismissible per text) from `/api/meta` + `announcement` socket event; "Message hidden by moderation" rendering; suspended banner in composer (disabled with countdown) when `me.suspendedUntil > now`; banned → forced logout with message; Report option in message hover actions (`message-report`, with reason prompt dialog).
- Registration form shows notice: "Messages are scanned by automated AI moderation and may be reviewed by administrators."
- testids: `admin-button`, `admin-tab-<name>`, `admin-user-row`, `admin-ban`, `admin-unban`, `admin-flag-row`, `admin-flag-uphold`, `admin-flag-dismiss`, `admin-settings-save`, `admin-key-input`, `message-report`, `report-reason`, `report-submit`, `moderated-notice`, `announcement-banner`, `suspended-banner`, `receipt-ticks` (with `data-state="sent|delivered|read"`).

## Popular features sprint (from research — see docs/research/features.md)
Schema already migrated: `message_mentions`, `polls`, `poll_options`, `poll_votes`, `blocks`, `conversation_members.pinned/archived`,
`messages.forwarded_from_id/pinned_at/pinned_by`, `users.read_receipts`. Serializer (core) already outputs on Message:
`kind, moderation{status,hidden,flagId?}, mentions:number[], poll:{question,multiple,anonymous,closed,totalVoters,options[{id,text,votes,voterIds,mine}]}|null,
pinned:{at,by}|null, forwarded:boolean`; on Conversation: `pinned, archived, pinnedMessages: Message[] (≤3)`, members[].`lastDeliveredMessageId`, `userRole`.
Me adds `role, suspendedUntil, strikes, readReceipts`. Use `serializeMessageRow(row, viewer)` / `serializeMessage(id, viewer)` where viewer = req.user.
Helpers in middleware.js: `requireAdmin`, `assertCanPost(user)`, `isBlockedBetween(a,b)`.

### Server — `server/src/routes/features.js` (worker F1), mounted by orchestrator at `/api` (router paths below are full)
- Mentions: in messages POST/PATCH (worker M owns messages.js; F1 exports `saveMentions(messageId, conversationId, body)` from `server/src/mentions.js` which parses `@username` tokens (case-insensitive, `[a-zA-Z0-9_]{3,24}`) and `@everyone`/`@all` (groups only) → member ids, writes message_mentions, returns ids; worker M calls it after insert/edit). Emit `mention` {conversationId, messageId, from:{id,displayName}} to each mentioned user's room (not author, not muted? — always emit; client decides).
- Pins: `POST /api/conversations/:id/messages/:messageId/pin` {pinned:boolean} — any member in DMs; in groups owner/admin only; max 3 pinned (pinning a 4th unpins the oldest). Emits `message:updated` + `conversation:updated` (per member).
- Polls: `POST /api/conversations/:id/polls` {question 1-200, options string[2..10] each 1-100, multiple?:bool, anonymous?:bool} → creates a message (body = question, kind 'user') + poll rows, emits `message:new`, returns 201 {message}. `POST /api/polls/:messageId/vote` {optionIds:number[]} (member; replaces my votes; single-choice requires exactly 1; closed → 400) → {message}, emit `message:updated`. `POST /api/polls/:messageId/close` (creator or group owner/admin).
- Forward: `POST /api/messages/:messageId/forward` {conversationIds:number[] 1..10} — must be member of source and every target; copies body + attachment, sets forwarded_from_id, emits message:new per target, returns {messages}. Hidden/deleted messages can't be forwarded.
- Blocks: `GET /api/blocks` → {users: PublicUser[]}; `POST /api/blocks/:userId` → 204; `DELETE /api/blocks/:userId` → 204. Effects (enforced by F1 via exported `isBlockedBetween` checks you add in features.js + tell orchestrator where else): blocked users can't create a DM with the blocker (conversations.js — orchestrator wires), can't send messages in a DM with the blocker (messages.js — worker M calls `isBlockedBetween` for DMs → 403 'You cannot message this user').
- Chat organisation: `PATCH /api/conversations/:id/prefs` {pinned?:bool, archived?:bool} → {conversation}. New message in an archived chat un-archives it for recipients (worker M does it in messages POST).
- Avatar upload: client uploads via existing /api/uploads (image types only, ≤ 2MB client-side) and sets PATCH /users/me {avatarUrl:'/uploads/...'} (already allowed).

### Client (worker F2) — new components preferred; minimal edits in shared files
- Composer: @mention autocomplete popup (members of the conversation, + @everyone in groups) ; voice message recording (MediaRecorder → audio/webm → upload → send as attachment; hold-to-record or click start/stop with timer; cancel); per-conversation drafts persisted in localStorage (`sc_draft_<convId>`), restored on open; "Create poll" button → PollDialog.
- MessageItem: render mentions highlighted (own mention = stronger highlight, message background tint when I'm mentioned); poll card with vote buttons, bars, percentages, "x votes", voter avatars (non-anonymous), close button; audio player for audio/* attachments; "Forwarded" label; pin/unpin + forward actions in hover menu (`message-pin`, `message-forward`); ForwardDialog (pick conversations, `forward-submit`).
- ChatView header: pinned messages bar (cycle through up to 3, click jumps/scrolls to message, `pinned-bar`).
- Sidebar: pinned chats on top (pin icon), archived chats hidden behind an "Archived (n)" row (`archived-toggle`); row context menu/buttons for pin/archive/mute (`conv-menu`, `conv-pin`, `conv-archive`).
- Profile: avatar photo upload + remove in Settings (`avatar-upload`); Avatar component shows image when avatarUrl.
- Block: in DM header menu "Block user"/"Unblock" (`block-user`); Settings → "Blocked users" list with unblock.
- Notifications: mentions notify even when the conversation is muted.
- testids: `mention-suggestion`, `poll-create`, `poll-question`, `poll-option-input`, `poll-add-option`, `poll-submit`, `poll-option` (vote button), `voice-record`, `voice-stop`, `message-pin`, `message-forward`, `forward-target`, `forward-submit`, `pinned-bar`, `archived-toggle`, `conv-menu`, `conv-pin`, `conv-archive`, `block-user`, `avatar-upload`.
