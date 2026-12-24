import { Router } from 'express';
import { courtHidden, db } from '../db.js';
import { requireAuth, requireStaff, requirePerm, HttpError } from '../middleware.js';
import { audit } from '../settings.js';
import { deletedContentOf, auditViewDeleted } from '../deleted-messages.js';

// ---- deleted retention ---- GET /api/admin/messages/:id/deleted: the kept content of a deleted message for staff with
// view_deleted_messages (the owner always has it). Mounted by app.js at /api/admin/messages BEFORE the main admin
// router; DELETE /:id and the rest fall through to routes/admin.js. Mirrored in worker/src/routes/deleted-messages.ts.
// 404 when the message, its conversation or the kept copy is gone (purged, deleted before retention existed, or
// retention was off). Every view writes a message.view_deleted audit row (at most one per admin and message per hour).

const router = Router();

router.get('/:id/deleted', requireAuth, requireStaff, requirePerm('view_deleted_messages'), (req, res) => {
  const mid = Number(req.params.id);
  if (!Number.isInteger(mid) || mid <= 0) throw new HttpError(400, 'Invalid id');
  const msg = db.prepare('SELECT id, conversation_id, deleted_at FROM messages WHERE id = ?').get(mid);
  if (!msg) throw new HttpError(404, 'Message not found');
  const conv = db.prepare('SELECT global_kind FROM conversations WHERE id = ?').get(msg.conversation_id);
  if (!conv || courtHidden(conv, req.user.role)) throw new HttpError(404, 'Conversation not found');
  if (msg.deleted_at == null) throw new HttpError(409, 'This message is not deleted');
  const kept = deletedContentOf(mid);
  if (!kept) throw new HttpError(404, 'The deleted content is no longer kept');
  auditViewDeleted(req.user.id, mid, { conversationId: msg.conversation_id, authorId: kept.author?.id ?? null }, audit);
  res.json(kept);
});

export default router;
