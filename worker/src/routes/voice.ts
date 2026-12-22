import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { first } from '../db';
import { body, HttpError, later, requireAuth, requireMember } from '../http';
import { flagMessage } from '../moderation';

// Report someone from a call. Calls are not recorded, so the report carries who, where and the reporter's own words.
const r = new Hono<AppEnv>();
r.post('/api/calls/report', requireAuth, async (c) => {
  const b = await body(c, z.strictObject({ conversationId: z.number().int().positive(), userId: z.number().int().positive(), reason: z.string().trim().min(1).max(500) }));
  const me = c.get('user').id;
  if (b.userId === me) throw new HttpError(400, 'You cannot report yourself');
  await requireMember(c, b.conversationId);
  if (!(await first(c.env.DB, 'SELECT 1 AS x FROM conversation_members WHERE conversation_id = ? AND user_id = ?', b.conversationId, b.userId))) throw new HttpError(404, 'Member not found');
  const open = await first(c.env.DB, `SELECT 1 AS x FROM moderation_flags WHERE user_id = ? AND reporter_id = ? AND conversation_id = ? AND source = 'report'
    AND message_id IS NULL AND status = 'open' AND created_at > ?`, b.userId, me, b.conversationId, Date.now() - 600_000);
  if (!open) later(c, flagMessage(c.env, { messageId: null, userId: b.userId, conversationId: b.conversationId, body: 'Reported in a voice call (calls are not recorded)', categories: ['reported'], severity: 'medium', reason: b.reason, source: 'report', reporterId: me }));
  return c.json({ ok: true }, 201);
});
export default r;
