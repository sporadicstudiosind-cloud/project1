// ---- algo ---- Suggestion box voting and "Top" ranking. Mirrored in worker/src/routes/suggestions.ts.
// Mounted at /api by app.js (before the messages router), so the paths below are full:
//   POST /api/conversations/:id/messages/:messageId/vote {value: 1 | -1 | 0}  toggle 👍/👎 (same value again clears)
//   GET  /api/conversations/:id/top?page=0                                    top-level suggestions by Wilson lower bound
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { requireAuth, requireMember, validate, HttpError, assertCanPost } from '../middleware.js';
import { serializeMessageRow } from '../serialize.js';
import { emitToConversation } from '../socket.js';
import { isSiteAdmin, isStaff } from '../permissions.js';
import { takeFloodToken } from '../flood.js';
import { compareByWilson, wilsonLowerBound } from '../algo/wilson.js';

const router = Router();

export const TOP_PAGE_SIZE = 20;
/** "Top" ranks the most recent suggestions only (bounds the aggregate on very large boxes; same on the Worker). */
export const TOP_SCAN_LIMIT = 2000;

function parseId(value) {
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id');
  return n;
}
/** Member of the conversation, and it is the Suggestion box (404 otherwise). */
function boxCtx(req) {
  const convId = parseId(req.params.id);
  const { conv } = requireMember(convId, req.user.id);
  if (conv.global_kind !== 'suggestions') throw new HttpError(404, 'Voting is only available in the suggestion box');
  return convId;
}

const tallyOf = db.prepare(`SELECT COALESCE(SUM(value = 1), 0) AS up, COALESCE(SUM(value = -1), 0) AS down
  FROM suggestion_votes WHERE message_id = ?`);
const myVote = db.prepare('SELECT value FROM suggestion_votes WHERE message_id = ? AND user_id = ?');
const upsertVote = db.prepare(`INSERT INTO suggestion_votes (message_id, user_id, value, created_at) VALUES (?, ?, ?, ?)
  ON CONFLICT(message_id, user_id) DO UPDATE SET value = excluded.value, created_at = excluded.created_at`);
const deleteVote = db.prepare('DELETE FROM suggestion_votes WHERE message_id = ? AND user_id = ?');

const voteSchema = z.object({ value: z.union([z.literal(1), z.literal(-1), z.literal(0)]) });

router.post('/conversations/:id/messages/:messageId/vote', requireAuth, validate(voteSchema), (req, res) => {
  assertCanPost(req.user);
  const convId = boxCtx(req);
  const mid = parseId(req.params.messageId);
  const row = db.prepare('SELECT id, user_id, kind, reply_to_id, deleted_at FROM messages WHERE id = ? AND conversation_id = ?').get(mid, convId);
  if (!row) throw new HttpError(404, 'Message not found');
  if (row.deleted_at != null) throw new HttpError(400, 'Message was deleted');
  if ((row.kind ?? 'user') !== 'user' || row.reply_to_id != null) throw new HttpError(400, 'Only suggestions can be voted on');
  const me = req.user.id;
  if (row.user_id === me) throw new HttpError(400, "You can't vote on your own suggestion");
  const limited = isStaff(req.user.role) ? null : takeFloodToken(me, 'rx'); // votes share the reaction bucket
  if (limited) throw new HttpError(429, limited.error, { retryAfter: limited.retryAfter, reason: limited.reason });

  const { value } = req.body;
  const current = myVote.get(mid, me)?.value ?? 0;
  const next = value === 0 || value === current ? 0 : value; // the same button again clears the vote
  if (next === 0) deleteVote.run(mid, me);
  else upsertVote.run(mid, me, next, now());
  const t = tallyOf.get(mid);
  const up = Number(t.up);
  const down = Number(t.down);
  // Lightweight live update: counts only (each client keeps its own `mine`).
  emitToConversation(req.app.get('io'), convId, 'message:votes', { conversationId: convId, messageId: mid, up, down });
  res.json({ messageId: mid, votes: { up, down, mine: next } });
});

const topQuery = z.object({ page: z.coerce.number().int().min(0).max(1000).default(0) });

router.get('/conversations/:id/top', requireAuth, validate(topQuery, 'query'), (req, res) => {
  const convId = boxCtx(req);
  const { page } = req.query;
  const me = req.user.id;
  const admin = isSiteAdmin(req.user); // sees hidden suggestions, as in the normal list
  // One aggregate: every recent top-level suggestion with its up/down counts (LEFT JOIN keeps unvoted ones at 0).
  const tallies = db.prepare(`SELECT m.id AS id, COALESCE(SUM(v.value = 1), 0) AS up, COALESCE(SUM(v.value = -1), 0) AS down
    FROM (SELECT id FROM messages WHERE conversation_id = ? AND kind = 'user' AND reply_to_id IS NULL AND deleted_at IS NULL
            AND (? = 1 OR hidden_at IS NULL OR user_id = ?) ORDER BY id DESC LIMIT ?) m
    LEFT JOIN suggestion_votes v ON v.message_id = m.id GROUP BY m.id`).all(convId, admin ? 1 : 0, me, TOP_SCAN_LIMIT)
    .map((r) => ({ id: r.id, up: Number(r.up), down: Number(r.down) }));
  tallies.sort(compareByWilson);
  const slice = tallies.slice(page * TOP_PAGE_SIZE, (page + 1) * TOP_PAGE_SIZE);
  const rows = slice.length
    ? db.prepare('SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify(slice.map((s) => s.id)))
    : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  const messages = slice.filter((s) => byId.has(s.id)).map((s) => ({
    ...serializeMessageRow(byId.get(s.id), req.user),
    score: wilsonLowerBound(s.up, s.down),
  }));
  res.json({ messages, page, hasMore: tallies.length > (page + 1) * TOP_PAGE_SIZE });
});

export default router;
