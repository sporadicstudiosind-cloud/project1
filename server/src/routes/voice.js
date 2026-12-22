import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { flagMessage } from '../moderation.js';
import { HttpError, requireAuth, requireMember, validate } from '../middleware.js';

// Report someone from a call (calls are not recorded). Mirrors worker/src/routes/voice.ts.
const router = Router();
const schema = z.strictObject({ conversationId: z.number().int().positive(), userId: z.number().int().positive(), reason: z.string().trim().min(1).max(500) });
router.post('/api/calls/report', requireAuth, validate(schema), (req, res) => {
  const { conversationId, userId, reason } = req.body;
  const me = req.user.id;
  if (userId === me) throw new HttpError(400, 'You cannot report yourself');
  requireMember(conversationId, me);
  if (!db.prepare('SELECT 1 FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId)) throw new HttpError(404, 'Member not found');
  const open = db.prepare(`SELECT 1 FROM moderation_flags WHERE user_id = ? AND reporter_id = ? AND conversation_id = ? AND source = 'report'
    AND message_id IS NULL AND status = 'open' AND created_at > ?`).get(userId, me, conversationId, Date.now() - 600_000);
  if (!open) flagMessage({ messageId: null, userId, conversationId, body: 'Reported in a voice call (calls are not recorded)', categories: ['reported'], severity: 'medium', reason, source: 'report', reporterId: me });
  res.status(201).json({ ok: true });
});
export default router;
