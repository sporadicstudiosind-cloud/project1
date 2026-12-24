import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { courtHidden, first } from '../db';
import { HttpError, idParam, requireAuth, requirePerm, requireStaff } from '../http';
import { audit, getAllSettings } from '../settings';
import { deletedContentOf, retentionDaysOf, viewedRecently, VIEW_DELETED_ACTION } from '../deleted-messages';

// ---- deleted retention ---- Port of server/src/routes/deleted-messages.js (same JSON). Mounted by index.ts at
// /api/admin/messages BEFORE the main admin router; DELETE /:id and the rest fall through to routes/admin.ts.
// GET /:id/deleted: view_deleted_messages (the owner always has it). 404 when the message, its conversation or the kept
// copy is gone; 409 when the message is not deleted. Audited as message.view_deleted (one row per admin, message, hour).
// D1: 5 queries (settings cached) and one row written at most.

const r = new Hono<AppEnv>();

r.get('/:id/deleted', requireAuth, requireStaff, requirePerm('view_deleted_messages'), async (c) => {
  const mid = idParam(c, 'id');
  const msg = await first<{ id: number; conversation_id: number; deleted_at: number | null }>(c.env.DB,
    'SELECT id, conversation_id, deleted_at FROM messages WHERE id = ?', mid);
  if (!msg) throw new HttpError(404, 'Message not found');
  const conv = await first<any>(c.env.DB, 'SELECT global_kind FROM conversations WHERE id = ?', msg.conversation_id);
  if (!conv || courtHidden(conv, c.get('user').role)) throw new HttpError(404, 'Conversation not found');
  if (msg.deleted_at == null) throw new HttpError(409, 'This message is not deleted');
  const kept = await deletedContentOf(c.env, mid, retentionDaysOf(await getAllSettings(c.env)));
  if (!kept) throw new HttpError(404, 'The deleted content is no longer kept');
  const user = c.get('user');
  if (!(await viewedRecently(c.env, user.id, mid))) {
    await audit(c.env, user.id, VIEW_DELETED_ACTION, 'message', mid, { conversationId: msg.conversation_id, authorId: kept.author?.id ?? null });
  }
  return c.json(kept);
});

export default r;
