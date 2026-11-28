// ---- algo ---- Port of server/src/routes/suggestions.js: Suggestion box voting and "Top" ranking. Mounted at '/' (full paths)
// before the messages router in index.ts.
//   POST /api/conversations/:id/messages/:messageId/vote {value: 1 | -1 | 0}  toggle 👍/👎 (same value again clears)
//   GET  /api/conversations/:id/top?page=0                                    top-level suggestions by Wilson lower bound
// D1 budget: vote = auth + member/conv (3) + message + current vote + write (+ batch tally) ≈ 7 queries, 1 hub RPC for the
// flood bucket and 1 broadcast; top = auth + member/conv (3) + one aggregate + one page fetch + the bulk serializer (~11)
// ≈ 16 queries, each with <= 4 bound parameters (the page's ids go in as one json_each parameter).
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { all, batch, first, now, stmt } from '../db';
import { assertCanPost, body as readBody, HttpError, idParam, later, online, query, requireAuth, requireMember, type Ctx } from '../http';
import { serializeMessages } from '../serialize';
import { floodGuard, hub } from '../hub';
import { isStaff } from '../permissions';
import { compareByWilson, wilsonLowerBound } from '../algo/wilson';

const r = new Hono<AppEnv>();

export const TOP_PAGE_SIZE = 20;
/** "Top" ranks the most recent suggestions only (bounds rows read and CPU on very large boxes; same on Node). */
export const TOP_SCAN_LIMIT = 2000;

async function boxCtx(c: Ctx) {
  const convId = idParam(c, 'id');
  const { conv } = await requireMember(c, convId);
  if (conv.global_kind !== 'suggestions') throw new HttpError(404, 'Voting is only available in the suggestion box');
  return convId;
}

const voteSchema = z.object({ value: z.union([z.literal(1), z.literal(-1), z.literal(0)]) });

r.post('/api/conversations/:id/messages/:messageId/vote', requireAuth, async (c) => {
  const input = await readBody(c, voteSchema);
  const user = c.get('user');
  assertCanPost(user);
  const convId = await boxCtx(c);
  const mid = idParam(c, 'messageId');
  const db = c.env.DB;
  const row = await first<any>(db, 'SELECT id, user_id, kind, reply_to_id, deleted_at FROM messages WHERE id = ? AND conversation_id = ?', mid, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if ((row.kind ?? 'user') !== 'user' || row.reply_to_id != null) throw new HttpError(400, 'Only suggestions can be voted on');
  if (row.user_id === user.id) throw new HttpError(400, "You can't vote on your own suggestion");
  if (!isStaff(user.role)) await floodGuard(c.env, user.id, 'rx'); // votes share the reaction bucket

  const current = (await first<{ value: number }>(db, 'SELECT value FROM suggestion_votes WHERE message_id = ? AND user_id = ?', mid, user.id))?.value ?? 0;
  const next = input.value === 0 || input.value === current ? 0 : input.value; // the same button again clears the vote
  const write = next === 0
    ? stmt(db, 'DELETE FROM suggestion_votes WHERE message_id = ? AND user_id = ?', mid, user.id)
    : stmt(db, `INSERT INTO suggestion_votes (message_id, user_id, value, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(message_id, user_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`, mid, user.id, next, now());
  // The write and the fresh tally in one batch (one round trip, atomic).
  const res = await batch(db, [
    write,
    stmt(db, 'SELECT COALESCE(SUM(value = 1), 0) AS up, COALESCE(SUM(value = -1), 0) AS down FROM suggestion_votes WHERE message_id = ?', mid),
  ]);
  const t = ((res[1] as any)?.results?.[0] ?? { up: 0, down: 0 }) as { up: number; down: number };
  const up = Number(t.up) || 0;
  const down = Number(t.down) || 0;
  // Lightweight live update: counts only (each client keeps its own `mine`). Every user is in the suggestion box, so a
  // broadcast reaches exactly its members without reading the member list from D1.
  later(c, (async () => { await hub(c.env).broadcast('message:votes', { conversationId: convId, messageId: mid, up, down }); })());
  return c.json({ messageId: mid, votes: { up, down, mine: next } });
});

const topQuery = z.object({ page: z.coerce.number().int().min(0).max(1000).default(0) });

r.get('/api/conversations/:id/top', requireAuth, async (c) => {
  const { page } = query(c, topQuery);
  const convId = await boxCtx(c);
  const user = c.get('user');
  const staff = isStaff(user.role); // sees hidden suggestions, as in the normal list
  // One aggregate: every recent top-level suggestion with its up/down counts (LEFT JOIN keeps unvoted ones at 0).
  const tallies = (await all<{ id: number; up: number; down: number }>(c.env.DB,
    `SELECT m.id AS id, COALESCE(SUM(v.value = 1), 0) AS up, COALESCE(SUM(v.value = -1), 0) AS down
     FROM (SELECT id FROM messages WHERE conversation_id = ? AND kind = 'user' AND reply_to_id IS NULL AND deleted_at IS NULL
             AND (? = 1 OR hidden_at IS NULL OR user_id = ?) ORDER BY id DESC LIMIT ?) m
     LEFT JOIN suggestion_votes v ON v.message_id = m.id GROUP BY m.id`, convId, staff ? 1 : 0, user.id, TOP_SCAN_LIMIT))
    .map((x) => ({ id: x.id, up: Number(x.up) || 0, down: Number(x.down) || 0 }));
  tallies.sort(compareByWilson);
  const slice = tallies.slice(page * TOP_PAGE_SIZE, (page + 1) * TOP_PAGE_SIZE);
  const rows = slice.length
    ? await all<any>(c.env.DB, 'SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))', JSON.stringify(slice.map((s) => s.id)))
    : [];
  const byId = new Map(rows.map((x) => [x.id, x]));
  const ordered = slice.filter((s) => byId.has(s.id));
  const serialized = await serializeMessages(c.env, ordered.map((s) => byId.get(s.id)), user, await online(c));
  const messages = serialized.map((m, i) => ({ ...m, score: wilsonLowerBound(ordered[i].up, ordered[i].down) }));
  return c.json({ messages, page, hasMore: tallies.length > (page + 1) * TOP_PAGE_SIZE });
});

export default r;
