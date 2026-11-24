# Cloudflare Worker port — contract for workers (read fully)

Goal: the Worker in `worker/` exposes the SAME REST API, JSON shapes and realtime events as the Node server in
`server/` (see docs/SPEC.md + docs/SPEC-v2.md), so the existing React client and e2e tests work against it.
Port each Node route file faithfully: same paths, status codes, error strings, validation rules, side effects.

## Core (orchestrator-owned — import, don't edit; ask in your report if you need a change)
- `env.ts`: `Env`, `UserRow`, `AppEnv` (Hono generics: `new Hono<AppEnv>()`).
- `db.ts`: `first(db, sql, ...p)`, `all(...)`, `run(...) → {changes, lastInsertRowid}`, `stmt(...)` + `batch(db, [stmt,...])` (atomic; D1 has NO interactive transactions — replace `tx(() => ...)` with a batch, or with ordered statements + idempotent guards), `inList(n)`, `now()`.
- `security.ts`: async `hashPassword`, `verifyPassword`, `signToken(env, userId, tokenVersion)`, `verifyToken`, `cookieOptions(env)`, `COOKIE_NAME`.
- `http.ts`: `HttpError(status, message, extra?)` (thrown → `{error, ...extra}`), `requireAuth`, `requireAdmin` (Hono middleware; user at `c.get('user')`), `body(c, zodSchema)`, `query(c, schema)`, `idParam(c, 'id')`, `requireMember(c, convId) → {conv, member}`, `assertCanPost(user)`, `isBlockedBetween(c, a, b)`, `online(c) → Set<number>` (presence snapshot), `later(c, promise)` (= ctx.waitUntil, for work after the response).
- `serialize.ts`: `toPublicUser(row, online)`, `toMe(row, online)`, `serializeMessages(env, rows, viewer, online)` (BULK), `serializeMessageRow`, `serializeMessage(env, id, viewer, online)`, `serializeConversations(env, ids, viewerId, online)` (BULK), `serializeConversation`, `perMemberConversations(env, convId, memberIds, online) → {userId: payload}`.
- `hub.ts`: realtime via ChatHub DO. `emitToUsers(env, ids, event, data, perUser?)`, `emitToUser`, `emitToConversation(env, convId, event, data)`, `emitToAdmins`, `conversationMemberIds(env, convId)`, `disconnectUser(env, id)`, `hub(env).broadcast(event, data)`. There are NO rooms to join/leave: membership is read from D1 at emit time, so Socket.IO `socketsJoin/socketsLeave` calls simply disappear.
  Per-viewer conversation events: `const ids = await conversationMemberIds(...); await emitToUsers(env, ids, 'conversation:updated', null, await perMemberConversations(env, convId, ids, await online(c)))`.
- `settings.ts`: async `getSetting(env, key)`, `getAllSettings`, `setSetting`, `getPublicSettings`, `audit(env, adminId, action, type, id, details)`.
- `index.ts` mounts: `routes/auth.ts`→/api/auth, `users.ts`→/api/users, `messages.ts`→/api/conversations/:id/messages, `conversations.ts`→/api/conversations, `uploads.ts`→/api/uploads (+ named export `serveUpload` handler for GET /uploads/:key), `admin.ts`→/api/admin, `features.ts`→/ (full paths). Each file: `const r = new Hono<AppEnv>(); ... export default r;`.

## Hard limits on Cloudflare's FREE plan — design for them
- ~50 D1 queries per request: never query inside a loop over rows; use the bulk serializers and `IN` lists.
- 10 ms CPU per request (I/O waits don't count): no heavy sync loops; password hashing is the only expensive bit.
- 100k D1 rows written/day: avoid gratuitous writes.
- Async work after responding (moderation, fan-out): `later(c, promise)`.
- Moderation: call `queueModeration(env, messageId)` (from `moderation.ts`, worker W5) after inserting/editing a message; in block mode call `classifyNow(env, text)` → verdict or null (fail-open). Until W5 lands, import from './moderation' anyway — W5 provides those exact exports.
- Mentions: `saveMentions(env, messageId, convId, body) → number[]` and `emitMentions(env, messageId, convId, author, ids)` from `mentions.ts` (worker W3).

## Verify
`cd worker && npx tsc --noEmit` must show no errors in YOUR files (others may be mid-work). Local run:
`npx wrangler d1 migrations apply sillychat --local && npx wrangler dev --var DEV_INSECURE_COOKIES:1 --port 8787` then curl.
