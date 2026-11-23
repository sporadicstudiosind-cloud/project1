# SillyChat — Architecture & API Contract (source of truth)

Full-stack real-time chat. Monorepo with npm workspaces.

## Stack
- **Server**: Node 22, Express 5, Socket.IO 4, built-in `node:sqlite` (`DatabaseSync`), zod validation,
  JWT in an httpOnly cookie named `sc_token` (also accepted as `Authorization: Bearer <jwt>`),
  passwords hashed with `crypto.scrypt` (see `server/src/security.js`). ESM (`"type":"module"`).
- **Client**: Vite + React 19 + TypeScript, `socket.io-client`. No UI library; plain CSS with CSS variables, light/dark.
- **Prod**: server serves `client/dist` statically and falls back to `index.html` for SPA routes. One process, one port.
- **Tests**: vitest + supertest + socket.io-client (server, `server/test/`), Playwright (e2e, `e2e/`).

## Directory ownership
| Path | Owner |
|---|---|
| `server/src/db.js`, `security.js`, `app.js`, `index.js`, `middleware.js` | orchestrator (core; do not edit — ask) |
| `server/src/routes/auth.js`, `routes/users.js` | worker A |
| `server/src/routes/conversations.js`, `routes/messages.js`, `routes/uploads.js` | worker B |
| `server/src/socket.js` | worker C |
| `client/**` | worker D |
| `server/test/**` | worker E |
| `e2e/**`, `playwright.config.ts` | worker F |
| `Dockerfile`, `fly.toml`, `render.yaml`, `.github/**`, `README.md`, `docs/DEPLOY.md` | worker G |

## Core helpers (already exist — import these)
- `server/src/db.js`: `export const db` (DatabaseSync), `export function tx(fn)` (runs fn in a transaction), `export function now()` (ms epoch int).
- `server/src/security.js`: `hashPassword(pw) -> string`, `verifyPassword(pw, stored) -> boolean`,
  `signToken(userId) -> jwt`, `verifyToken(jwt) -> {sub:number}|null`, `COOKIE_NAME`, `cookieOptions`.
- `server/src/middleware.js`: `requireAuth` (sets `req.user = publicUser row`), `validate(zodSchema, 'body'|'query')`
  (replaces req[part] with parsed value; 400 on failure), `HttpError(status, message)`, `asyncHandler`.
- `server/src/app.js`: `createApp({ io? })` builds the Express app; mounts routers at `/api/auth`, `/api/users`,
  `/api/conversations`, `/api/uploads`. Messages router is mounted at `/api/conversations/:id/messages` (use `Router({mergeParams:true})`).
  `req.app.get('io')` returns the Socket.IO server (may be undefined in tests → guard with `?.`).
- `server/src/socket.js` must `export function attachSocket(io)` and `export function emitToConversation(io, conversationId, event, payload)` and `export function emitToUser(io, userId, event, payload)`.
  Rooms: `user:<id>` and `conv:<id>`.

## Database schema (see db.js)
```
users(id PK, username UNIQUE COLLATE NOCASE, display_name, password_hash, bio DEFAULT '', avatar_color, avatar_url NULL,
      status DEFAULT 'online' -- 'online'|'away'|'dnd'|'invisible', last_seen INT, created_at INT)
conversations(id PK, type 'dm'|'group', name NULL, topic DEFAULT '', created_by FK users, created_at INT, updated_at INT)
conversation_members(conversation_id, user_id, role 'owner'|'admin'|'member', joined_at, last_read_message_id INT DEFAULT 0, muted INT DEFAULT 0, PK(conversation_id,user_id))
messages(id PK, conversation_id, user_id, body TEXT, reply_to_id NULL, attachment_url NULL, attachment_name NULL, attachment_type NULL,
         created_at INT, edited_at NULL, deleted_at NULL)
reactions(message_id, user_id, emoji, created_at, PK(message_id,user_id,emoji))
messages_fts — FTS5 virtual table over messages.body (content='messages', content_rowid='id'), kept in sync by triggers
```

## Shapes (JSON, camelCase)
```ts
PublicUser = { id, username, displayName, bio, avatarColor, avatarUrl: string|null, status, lastSeen, online: boolean }
// `online` = currently has ≥1 connected socket and status !== 'invisible'  (socket.js exports isOnline(userId))
Me = PublicUser & { createdAt }
Conversation = { id, type, name: string|null, topic, createdBy, createdAt, updatedAt,
                 members: (PublicUser & { role })[], lastMessage: Message|null, unreadCount: number, muted: boolean, myRole }
Message = { id, conversationId, userId, author: PublicUser, body, replyTo: {id, body, author:{id,displayName}}|null,
            attachment: {url,name,type}|null, createdAt, editedAt: number|null, deleted: boolean,
            reactions: {emoji, count, userIds:number[]}[] }
// deleted messages: body = '' and attachment = null, deleted = true
Error = { error: string }
```
Serializers live in `server/src/serialize.js` (core): `toPublicUser(row)`, `loadMessages(ids|whereClause)`, `serializeMessage(id)`, `serializeConversation(convId, viewerId)`.

## REST API (all under /api, JSON; auth required unless noted)
### Auth (worker A)
- `POST /auth/register` {username 3-24 `[a-zA-Z0-9_]`, password 8-128, displayName? 1-40} → 201 `{user: Me}` + sets cookie. 409 if taken. (no auth)
- `POST /auth/login` {username, password} → 200 `{user: Me}` + cookie. 401 `{error:'Invalid username or password'}`. (no auth) Rate-limited (express-rate-limit, 20/15min/IP, disabled when NODE_ENV==='test').
- `POST /auth/logout` → 204, clears cookie. (no auth required)
- `GET /auth/me` → `{user: Me}` or 401.
- `POST /auth/change-password` {currentPassword, newPassword} → 204; 401 if current wrong.
- `DELETE /auth/account` {password} → 204; deletes user (cascade), clears cookie.
### Users (worker A)
- `GET /users/search?q=` → `{users: PublicUser[]}` (prefix/contains match on username or display name, excludes self, max 20).
- `GET /users/:id` → `{user: PublicUser}` / 404.
- `PATCH /users/me` {displayName?, bio? ≤280, avatarColor? `#rrggbb`, avatarUrl? string|null, status?} → `{user: Me}`; broadcast `user:updated` PublicUser to everyone sharing a conversation (use emitToUser for each related user id).
### Conversations (worker B)
- `GET /conversations` → `{conversations: Conversation[]}` sorted by updatedAt desc.
- `POST /conversations` {type:'dm', userId} → returns existing DM if one exists (200) else creates (201). `{conversation}`
  {type:'group', name 1-60, memberIds:number[] (≥1), topic?} → 201. Creator is owner. Emit `conversation:new` to each member's user room and make their sockets join `conv:<id>` (use `io.in('user:<id>').socketsJoin('conv:<cid>')`).
- `GET /conversations/:id` → `{conversation}` (403 if not member, 404 if missing).
- `PATCH /conversations/:id` {name?, topic?} group only, owner/admin → `{conversation}`; emit `conversation:updated`.
- `POST /conversations/:id/members` {userIds} group, owner/admin → `{conversation}`; emit `conversation:new` to added, `conversation:updated` to room; insert a system-ish message is NOT required.
- `DELETE /conversations/:id/members/:userId` owner/admin can remove others; anyone can remove self (= leave). If owner leaves, promote oldest member to owner; if no members left delete conversation. Emit `conversation:updated` to room and `conversation:removed` {id} to removed user (and `io.in('user:<id>').socketsLeave('conv:<cid>')`).
- `POST /conversations/:id/read` {messageId} → 204; sets last_read_message_id = max(existing, messageId); emit `conversation:read` {conversationId, userId, messageId} to room.
- `PATCH /conversations/:id/mute` {muted:boolean} → 204.
### Messages (worker B) — base `/api/conversations/:id/messages`
- `GET ?before=<msgId>&limit=<1-100, default 50>` → `{messages: Message[] (ascending by id), hasMore}`.
- `POST` {body 0-4000, replyToId?, attachment?{url,name,type}} (body or attachment required, body trimmed; attachment.url must be a `/uploads/<32 hex>[.ext]` path returned by POST /uploads) → 201 `{message}`; updates conversation.updated_at, sets sender's last_read; emit `message:new` Message to `conv:<id>`.
- `PATCH /:messageId` {body} author only, not deleted → `{message}`; emit `message:updated`.
- `DELETE /:messageId` author (or group owner/admin) → 204; soft delete; emit `message:updated`.
- `POST /:messageId/reactions` {emoji ≤16 chars} toggles → `{message}`; emit `message:updated`.
- Search: `GET /api/conversations/search/messages?q=` (define this route BEFORE `/:id`) → `{results: Message[]}` across the user's conversations via FTS5, max 50, newest first.
### Uploads (worker B)
- `POST /uploads` multipart field `file`, max 10MB, any type → 201 `{url:'/uploads/<random>.<ext>', name, type}`. Files stored in `UPLOAD_DIR` (env, default `server/data/uploads`); served statically at `/uploads` by app.js.

## Socket.IO (worker C)
- Auth: handshake reads cookie `sc_token` (parse `socket.handshake.headers.cookie`) or `socket.handshake.auth.token`. Reject with `Error('unauthorized')`.
- On connect: join `user:<id>` and `conv:<id>` for all memberships; track connection count per user; if first connection broadcast `presence` {userId, online:true, status} to related users. On last disconnect update users.last_seen and broadcast `presence` {userId, online:false, lastSeen}.
- Client→server: `typing` {conversationId, isTyping} → relay `typing` {conversationId, userId, displayName, isTyping} to room except sender (only if member).
- Server→client events: `message:new`, `message:updated`, `conversation:new`, `conversation:updated`, `conversation:removed`, `conversation:read`, `typing`, `presence`, `user:updated`.
- `export function isOnline(userId): boolean`.

## Client features (worker D)
Login/Register pages, persistent session via cookie (`GET /api/auth/me` on load), conversation sidebar with search, unread badges,
last message preview, online dots; new DM (user search) and new group dialog; chat view with infinite scroll up, grouped messages,
reply, edit, delete, emoji reactions, attachments (image preview inline), typing indicator, read receipts ("Seen by"), date dividers,
markdown-lite (bold, italic, `code`, links auto-linked; escape HTML — never use dangerouslySetInnerHTML with raw input);
group settings (rename, topic, add/remove members, leave); profile/settings modal (display name, bio, avatar color, status,
change password, delete account, theme toggle); global message search; desktop notifications for non-muted conversations when tab hidden;
responsive mobile layout (sidebar collapses). Dev: Vite proxy `/api`, `/uploads`, `/socket.io` (ws:true) → http://localhost:3001.
Every interactive element needed by e2e has a `data-testid` (see e2e list below).

### Required data-testids
`auth-username`, `auth-password`, `auth-displayname`, `auth-submit`, `auth-toggle` (switch login/register), `auth-error`,
`new-dm-button`, `new-group-button`, `user-search-input`, `user-search-result` (each result), `group-name-input`, `group-create-submit`,
`conversation-item` (each sidebar row, with `data-conversation-id`), `unread-badge`, `message-input`, `message-send`,
`message-item` (each, with `data-message-id`), `message-body`, `message-edit` , `message-delete`, `message-react`, `message-reply`,
`edit-input` (Enter saves), `reaction-chip`, `typing-indicator`, `settings-button`, `settings-displayname`, `settings-save`,
`reaction-option`, `me-card`, `logout-button`, `search-button`, `search-input`, `search-result`, `chat-header`, `presence-dot`.

## Env
`PORT` (3001), `JWT_SECRET` (required in production; dev fallback), `DB_PATH` (default `server/data/sillychat.db`; `:memory:` in tests),
`UPLOAD_DIR`, `NODE_ENV`, `CLIENT_ORIGIN` (CORS for dev, default http://localhost:5173).
