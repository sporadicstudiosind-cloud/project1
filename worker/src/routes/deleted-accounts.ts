// Recently deleted accounts (/api/admin/x/deleted): list, restore, erase now. Needs delete_users and a higher rank.
import { Hono } from 'hono';
import type { AppEnv, UserRow } from '../env';
import { all, batch, first, now, stmt } from '../db';
import { body, HttpError, idParam, later, requirePerm, type Ctx } from '../http';
import { emitConversationRefresh, wakeAccountPurge } from '../hub';
import { toPublicUser } from '../serialize';
import { getAllSettings } from '../settings';
import { canActOn } from '../permissions';
import { crCol } from '../custom-roles';
import { eraseAccountStatements } from '../account-purge';
import { holdOf, restoreAccountStatements } from '../account-holds';
import { z } from 'zod';

export const deletedAccountRoutes = new Hono<AppEnv>();
const r = deletedAccountRoutes;

async function target(c: Ctx) {
  const id = idParam(c, 'id');
  const [u, hold] = await Promise.all([first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id), holdOf(c.env.DB, id)]);
  if (!u || !hold) throw new HttpError(404, 'That account is not waiting to be erased');
  if (!canActOn(c.get('user'), u, 'delete_users', c.get('basePerms'))) throw new HttpError(403, 'You cannot act on this account');
  return { u, hold };
}
const log = (c: Ctx, action: string, id: number, details: object) => stmt(c.env.DB,
  "INSERT INTO audit_log (admin_id, action, target_type, target_id, details, created_at) VALUES (?, ?, 'user', ?, ?, ?)", c.get('user').id, action, id, JSON.stringify(details), now());

r.get('/', requirePerm('delete_users'), async (c) => {
  const me = c.get('user');
  const rows = await all<any>(c.env.DB, `SELECT u.*, ${crCol('u')}, h.source, h.reason AS hold_reason, h.deleted_at AS hold_at, h.purge_at, b.display_name AS by_name
    FROM account_holds h JOIN users u ON u.id = h.user_id LEFT JOIN users b ON b.id = h.deleted_by ORDER BY h.deleted_at DESC LIMIT 200`);
  const s = await getAllSettings(c.env);
  return c.json({ accounts: rows.map((u) => ({
    user: toPublicUser(u, undefined, { reveal: true }), self: u.source === 'self', by: u.by_name ?? null, reason: u.hold_reason, deletedAt: u.hold_at, purgeAt: u.purge_at,
    banned: u.banned_at != null, canAct: canActOn(me, u, 'delete_users', c.get('basePerms')), canErase: me.role === 'owner' || !s.safety_owner_only_delete,
  })) });
});

r.post('/:id/restore', requirePerm('delete_users'), async (c) => {
  const { u, hold } = await target(c);
  const { statements, chats } = await restoreAccountStatements(c.env, hold);
  await batch(c.env.DB, [...statements, log(c, 'user.restore', u.id, { username: u.username })]);
  later(c, emitConversationRefresh(c.env, chats));
  return c.json({ ok: true });
});

r.post('/:id/erase', requirePerm('delete_users'), async (c) => {
  const { username } = await body(c, z.strictObject({ username: z.string().max(64) }));
  const { u, hold } = await target(c);
  if ((await getAllSettings(c.env)).safety_owner_only_delete && c.get('user').role !== 'owner') throw new HttpError(403, 'Only the owner can delete accounts');
  if (username.trim().replace(/^@/, '').toLowerCase() !== u.username.toLowerCase()) throw new HttpError(400, 'Type their @username to confirm');
  const { statements, survivors } = await eraseAccountStatements(c.env, u.id, { source: hold.source });
  await batch(c.env.DB, [...statements, log(c, 'user.erase', u.id, { username: u.username })]);
  later(c, wakeAccountPurge(c.env));
  if (survivors.length) later(c, emitConversationRefresh(c.env, survivors));
  return c.json({ ok: true });
});
