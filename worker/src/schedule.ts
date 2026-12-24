// ---- schedule ---- Scheduled messages (send later). Port of server/src/schedule.js; identical JSON.
// Delivery runs in the ChatHub alarm and goes through sendMessage() (routes/messages.ts), the normal send pipeline.
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from './env';
import { all, first, now, run } from './db';
import { HttpError, body as readBody, query, requireAuth, requireMember, assertCanPost, later, type Ctx } from './http';
import { screenBlocklist } from './blocklist';
import { sendMessage, assertBodyFits } from './routes/messages';
import { MESSAGE_MAX_LONG, crCol } from './custom-roles';
import { hub } from './hub';

export const SCHEDULE_MIN_MS = 60 * 1000;
export const SCHEDULE_MAX_MS = 30 * 24 * 60 * 60 * 1000;
export const SCHEDULE_MAX_PENDING = 50;
export const SCHEDULE_BATCH = 20;      // hard cap per alarm tick
// Free plan: ~50 D1 queries/subrequests per invocation. A full send costs roughly 22 (checks, insert, mentions, serialize,
// emit, push), so a tick delivers about two messages and re-arms the alarm 1s later for the rest.
const COST_BUDGET = 44;
const COST_PER_MESSAGE = 22;

const r = new Hono<AppEnv>();

const serialize = (x: any) => ({
  id: x.id, conversationId: x.conversation_id, body: x.body, replyToId: x.reply_to_id ?? null,
  sendAt: x.send_at, createdAt: x.created_at,
});
const parseId = (c: Ctx) => {
  const n = Number(c.req.param('id'));
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
};
function assertSendAt(sendAt: number, at = now()) {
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

/** Make sure the hub alarm fires no later than `at` (never later than an alarm already set). Errors are logged only. */
async function arm(c: Ctx, at: number) {
  try { await hub(c.env).scheduleSend(at); } catch (err) { console.warn('[schedule] arm failed', (err as Error)?.message); }
}

r.post('/api/conversations/:id/scheduled', requireAuth, async (c) => {
  const input = await readBody(c, createSchema);
  const user = c.get('user');
  assertCanPost(user);
  const convId = parseId(c);
  await requireMember(c, convId);
  const { body: text, sendAt, replyToId } = input;
  assertBodyFits(user, text);
  assertSendAt(sendAt);
  if (replyToId) {
    const t = await first<{ conversation_id: number }>(c.env.DB, 'SELECT conversation_id FROM messages WHERE id = ?', replyToId);
    if (!t || t.conversation_id !== convId) throw new HttpError(400, 'replyToId: not in this conversation');
  }
  await screenBlocklist(c.env, text);
  const pending = (await first<{ n: number }>(c.env.DB, 'SELECT COUNT(*) AS n FROM scheduled_messages WHERE user_id = ?', user.id))!.n;
  if (pending >= SCHEDULE_MAX_PENDING) throw new HttpError(400, `You can have at most ${SCHEDULE_MAX_PENDING} scheduled messages`);
  const res = await run(c.env.DB, 'INSERT INTO scheduled_messages (conversation_id, user_id, body, reply_to_id, send_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    convId, user.id, text, replyToId ?? null, sendAt, now());
  const row = await first<any>(c.env.DB, 'SELECT * FROM scheduled_messages WHERE id = ?', res.lastInsertRowid);
  later(c, arm(c, sendAt));
  return c.json({ scheduled: serialize(row) }, 201);
});

r.get('/api/scheduled', requireAuth, async (c) => {
  const { conversationId } = query(c, listQuery);
  const me = c.get('user').id;
  const rows = conversationId
    ? await all<any>(c.env.DB, 'SELECT * FROM scheduled_messages WHERE user_id = ? AND conversation_id = ? ORDER BY send_at, id LIMIT 100', me, conversationId)
    : await all<any>(c.env.DB, 'SELECT * FROM scheduled_messages WHERE user_id = ? ORDER BY send_at, id LIMIT 100', me);
  // Self-heal: re-arm the alarm for the earliest pending one (a lost arm would otherwise delay delivery).
  if (rows.length) later(c, arm(c, rows[0].send_at));
  return c.json({ scheduled: rows.map(serialize) });
});

async function ownRow(c: Ctx) {
  const row = await first<any>(c.env.DB, 'SELECT * FROM scheduled_messages WHERE id = ? AND user_id = ?', parseId(c), c.get('user').id);
  if (!row) throw new HttpError(404, 'Scheduled message not found');
  return row;
}
r.patch('/api/scheduled/:id', requireAuth, async (c) => {
  const input = await readBody(c, patchSchema);
  assertCanPost(c.get('user'));
  const row = await ownRow(c);
  if (input.body !== undefined) { assertBodyFits(c.get('user'), input.body); await screenBlocklist(c.env, input.body); }
  if (input.sendAt !== undefined) assertSendAt(input.sendAt);
  const sendAt = input.sendAt ?? row.send_at;
  await run(c.env.DB, 'UPDATE scheduled_messages SET body = ?, send_at = ? WHERE id = ?', input.body ?? row.body, sendAt, row.id);
  later(c, arm(c, sendAt));
  return c.json({ scheduled: serialize(await first<any>(c.env.DB, 'SELECT * FROM scheduled_messages WHERE id = ?', row.id)) });
});
r.delete('/api/scheduled/:id', requireAuth, async (c) => {
  const row = await ownRow(c);
  await run(c.env.DB, 'DELETE FROM scheduled_messages WHERE id = ?', row.id);
  return c.body(null, 204);
});

// ---- delivery (called from ChatHub.alarm) ----

/** Earliest pending send_at, or null. */
export async function nextScheduledAt(env: Env): Promise<number | null> {
  return (await first<{ t: number | null }>(env.DB, 'SELECT MIN(send_at) AS t FROM scheduled_messages'))?.t ?? null;
}

/**
 * Delivers due scheduled messages, as many as the query budget allows (max SCHEDULE_BATCH). Rows are deleted only after
 * the send was attempted; the idempotency key `sched-<id>` makes a retry after a crash return the stored message.
 * Dropped: author removed from the chat, banned, suspended, or the send is rejected (blocklist, DM block, bad reply).
 * Slow mode re-queues the row after the wait; an unexpected error retries in 30s, and drops once an hour overdue.
 * @returns the number of rows handled.
 */
export async function sweepScheduled(env: Env, opts: { waitUntil: (p: Promise<unknown>) => void; online: Set<number>; at?: number }): Promise<number> {
  const at = opts.at ?? now();
  const take = Math.min(SCHEDULE_BATCH, Math.max(1, Math.floor(COST_BUDGET / COST_PER_MESSAGE)));
  const due = await all<any>(env.DB, 'SELECT * FROM scheduled_messages WHERE send_at <= ? ORDER BY send_at, id LIMIT ?', at, take);
  if (!due.length) return 0;
  // Custom roles ride along: the bypass_slow_mode perk applies to scheduled sends too.
  const users = new Map((await all<any>(env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...new Set(due.map((d) => d.user_id))]))).map((u) => [u.id, u]));
  const convs = new Map((await all<any>(env.DB, 'SELECT * FROM conversations WHERE id IN (SELECT value FROM json_each(?))',
    JSON.stringify([...new Set(due.map((d) => d.conversation_id))]))).map((x) => [x.id, x]));
  const members = new Map((await all<any>(env.DB, `SELECT cm.* FROM conversation_members cm
    JOIN json_each(?) j ON cm.conversation_id = json_extract(j.value, '$.c') AND cm.user_id = json_extract(j.value, '$.u')`,
    JSON.stringify(due.map((d) => ({ c: d.conversation_id, u: d.user_id }))))).map((m) => [`${m.conversation_id}:${m.user_id}`, m]));

  const origin = env.PUBLIC_URL || '';
  const done: number[] = [];
  for (const row of due) {
    const user = users.get(row.user_id);
    const conv = convs.get(row.conversation_id);
    const member = members.get(`${row.conversation_id}:${row.user_id}`);
    if (!user || !conv || !member || user.banned_at || user.deleted_at != null || (user.suspended_until && user.suspended_until > at)) { done.push(row.id); continue; }
    // Minimal request context for the shared pipeline (env, current user, presence, after-response work).
    const vars = new Map<string, unknown>([['user', user], ['online', opts.online]]);
    const fake = {
      env, get: (k: string) => vars.get(k), set: (k: string, v: unknown) => { vars.set(k, v); },
      executionCtx: { waitUntil: opts.waitUntil },
    } as unknown as Ctx;
    try {
      await sendMessage(fake, {
        user, convId: row.conversation_id, conv, member, origin,
        input: { body: row.body, replyToId: row.reply_to_id ?? null, attachment: null, clientId: `sched-${row.id}` },
      });
      done.push(row.id);
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) {
        const wait = Number(err.extra?.retryAfter ?? 30);
        await run(env.DB, 'UPDATE scheduled_messages SET send_at = ? WHERE id = ?', at + wait * 1000 + 1000, row.id);
      } else if (err instanceof HttpError || row.send_at < at - 60 * 60 * 1000) {
        console.warn(`[schedule] dropped scheduled message ${row.id}: ${(err as Error).message}`);
        done.push(row.id);
      } else {
        console.warn(`[schedule] retrying scheduled message ${row.id}: ${(err as Error).message}`);
        await run(env.DB, 'UPDATE scheduled_messages SET send_at = ? WHERE id = ?', at + 30_000, row.id);
      }
    }
  }
  if (done.length) await run(env.DB, 'DELETE FROM scheduled_messages WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(done));
  return due.length;
}

export default r;
