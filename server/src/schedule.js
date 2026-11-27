// ---- schedule ---- Scheduled messages (send later). Mirrored by worker/src/schedule.ts.
// Delivery goes through sendMessage() (routes/messages.js): the same pipeline as a normal send, so blocklist,
// moderation, mentions, read state, realtime emit and push all apply.
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from './db.js';
import { requireAuth, requireMember, validate, HttpError, assertCanPost } from './middleware.js';
import { screenForBlocklist } from './blocklist.js';
import { sendMessage, assertBodyFits } from './routes/messages.js';
import { MESSAGE_MAX_LONG } from './custom-roles.js';

export const SCHEDULE_MIN_MS = 60 * 1000;
export const SCHEDULE_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const SCHEDULE_MAX_PENDING = 50;
export const SCHEDULE_BATCH = 20;

db.exec(`
CREATE TABLE IF NOT EXISTS scheduled_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  reply_to_id INTEGER,
  send_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_scheduled_due ON scheduled_messages(send_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_user ON scheduled_messages(user_id, send_at);
`);

const serialize = (r) => ({
  id: r.id, conversationId: r.conversation_id, body: r.body, replyToId: r.reply_to_id ?? null,
  sendAt: r.send_at, createdAt: r.created_at,
});
const parseId = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
};
function assertSendAt(sendAt, at = now()) {
  if (sendAt < at + SCHEDULE_MIN_MS) throw new HttpError(400, 'sendAt: must be at least 1 minute in the future');
  if (sendAt > at + SCHEDULE_MAX_MS) throw new HttpError(400, 'sendAt: must be within 30 days');
}
const bodySchema = z.string().trim().min(1).max(MESSAGE_MAX_LONG); // per-user cap checked in the handlers
const createSchema = z.object({
  body: bodySchema,
  sendAt: z.number().int(),
  replyToId: z.coerce.number().int().positive().nullable().optional(),
});
const patchSchema = z.object({ body: bodySchema.optional(), sendAt: z.number().int().optional() });
const listQuery = z.object({ conversationId: z.coerce.number().int().positive().optional() });

const router = Router();

router.post('/api/conversations/:id/scheduled', requireAuth, validate(createSchema), (req, res) => {
  assertCanPost(req.user);
  const convId = parseId(req.params.id);
  requireMember(convId, req.user.id);
  const { body, sendAt, replyToId } = req.body;
  assertBodyFits(req.user, body);
  assertSendAt(sendAt);
  if (replyToId) {
    const t = db.prepare('SELECT conversation_id FROM messages WHERE id = ?').get(replyToId);
    if (!t || t.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
  }
  screenForBlocklist(body);
  const pending = db.prepare('SELECT COUNT(*) AS n FROM scheduled_messages WHERE user_id = ?').get(req.user.id).n;
  if (pending >= SCHEDULE_MAX_PENDING) throw new HttpError(400, `You can have at most ${SCHEDULE_MAX_PENDING} scheduled messages`);
  const info = db.prepare('INSERT INTO scheduled_messages (conversation_id, user_id, body, reply_to_id, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(convId, req.user.id, body, replyToId ?? null, sendAt, now());
  const row = db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(Number(info.lastInsertRowid));
  res.status(201).json({ scheduled: serialize(row) });
});

router.get('/api/scheduled', requireAuth, validate(listQuery, 'query'), (req, res) => {
  const { conversationId } = req.query;
  const rows = conversationId
    ? db.prepare('SELECT * FROM scheduled_messages WHERE user_id = ? AND conversation_id = ? ORDER BY send_at, id LIMIT 100').all(req.user.id, conversationId)
    : db.prepare('SELECT * FROM scheduled_messages WHERE user_id = ? ORDER BY send_at, id LIMIT 100').all(req.user.id);
  res.json({ scheduled: rows.map(serialize) });
});

function ownRow(req) {
  const row = db.prepare('SELECT * FROM scheduled_messages WHERE id = ? AND user_id = ?').get(parseId(req.params.id), req.user.id);
  if (!row) throw new HttpError(404, 'Scheduled message not found');
  return row;
}
router.patch('/api/scheduled/:id', requireAuth, validate(patchSchema), (req, res) => {
  assertCanPost(req.user);
  const row = ownRow(req);
  const { body, sendAt } = req.body;
  if (body !== undefined) { assertBodyFits(req.user, body); screenForBlocklist(body); }
  if (sendAt !== undefined) assertSendAt(sendAt);
  db.prepare('UPDATE scheduled_messages SET body = ?, send_at = ? WHERE id = ?').run(body ?? row.body, sendAt ?? row.send_at, row.id);
  res.json({ scheduled: serialize(db.prepare('SELECT * FROM scheduled_messages WHERE id = ?').get(row.id)) });
});
router.delete('/api/scheduled/:id', requireAuth, (req, res) => {
  const row = ownRow(req);
  db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(row.id);
  res.status(204).end();
});

// ---- delivery ----
let sweeping = false;
/**
 * Delivers up to SCHEDULE_BATCH due scheduled messages. A row is claimed (deleted) before sending, so two sweeps never
 * double-send. Dropped silently: author removed from the chat, banned, suspended, or the send is rejected (blocklist, block,
 * bad reply target). Slow mode (429) re-queues the row for after the wait. Returns the number delivered.
 */
export async function sweepScheduled(io, { at = now(), origin = process.env.PUBLIC_URL || '' } = {}) {
  if (sweeping) return 0;
  sweeping = true;
  let delivered = 0;
  try {
    const due = db.prepare('SELECT * FROM scheduled_messages WHERE send_at <= ? ORDER BY send_at, id LIMIT ?').all(at, SCHEDULE_BATCH);
    for (const row of due) {
      if (db.prepare('DELETE FROM scheduled_messages WHERE id = ?').run(row.id).changes === 0) continue;
      try {
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
        if (!user || user.banned_at || (user.suspended_until && user.suspended_until > at)) continue;
        const conv = db.prepare('SELECT * FROM conversations WHERE id = ?').get(row.conversation_id);
        const member = conv && db.prepare('SELECT * FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(row.conversation_id, row.user_id);
        if (!member) continue;
        const input = { body: row.body, replyToId: row.reply_to_id ?? null, attachment: null, clientId: `sched-${row.id}` };
        const out = await sendMessage({ io, user, convId: row.conversation_id, conv, member, input, origin });
        if (out.status === 429) {
          db.prepare('INSERT INTO scheduled_messages (id, conversation_id, user_id, body, reply_to_id, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
            .run(row.id, row.conversation_id, row.user_id, row.body, row.reply_to_id, at + (out.json.retryAfter ?? 30) * 1000 + 1000, row.created_at);
        } else delivered++;
      } catch (err) {
        console.warn(`[schedule] dropped scheduled message ${row.id}: ${err?.message}`);
      }
    }
  } finally { sweeping = false; }
  return delivered;
}
export function startScheduleSweeper(io, intervalMs = 15000) {
  const t = setInterval(() => { sweepScheduled(io).catch((e) => console.warn('[schedule] sweep failed', e?.message)); }, intervalMs);
  t.unref?.();
  return t;
}

export default router;
