// "View as someone" (header x-view-as: <user id>): staff see the pages that person sees. Reading only: a short list of
// GET paths is answered as that person, on a database handle that drops every write (some pages hand out badges or items
// just by being opened). Chats are not here: they open through the logged spectate route. Saved and scheduled messages
// stay private.
import type { Env, UserRow } from './env';
import { first } from './db';
import { HttpError, type Ctx } from './http';
import { basePermissionsFor, getAllSettings, permissionsFor } from './settings';
import { canActOn } from './permissions';
import { spectateBlock } from './spectate';
import { crCol } from './custom-roles';

const PATHS = /^\/api\/(referrals|loot|themes|blocks|folders|announcements|home\/feed|users\/(suggested|search|\d+))\/?$/;

/** Why `actor` may not see everything `target` sees, or null. Starting a view needs only the spectate half (admin-conversations.ts). */
export async function viewAsBlock(env: Env, actor: UserRow, target: UserRow): Promise<string | null> {
  const [perms, base, s] = await Promise.all([permissionsFor(env, actor), basePermissionsFor(env, actor.role), getAllSettings(env)]);
  const blocked = spectateBlock(actor, perms, s);
  if (blocked) return blocked;
  if (actor.role === 'owner' || actor.id === target.id) return null;
  if (!perms.includes('impersonate_users')) return 'Needs the View as an account permission';
  return canActOn(actor, target, 'impersonate_users', base) && canActOn(actor, target, 'spectate_conversations', base) ? null : 'You cannot view as this account';
}

/** The same database, but anything that is not a plain read does nothing and changes nothing. */
export function readOnlyDb(db: D1Database): D1Database {
  const none = { results: [], success: true, meta: { changes: 0, last_row_id: 0, rows_read: 0, rows_written: 0 } };
  const dropped: any = { bind: () => dropped, all: async () => none, run: async () => none, first: async () => null, raw: async () => [] };
  const isRead = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql) && !/\b(INSERT\s+(OR\s+\w+\s+)?INTO|REPLACE\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM)\b/i.test(sql);
  return {
    prepare: (sql: string) => (isRead(sql) ? db.prepare(sql) : dropped),
    batch: async (list: any[]) => {
      const real = list.filter((x) => x !== dropped);
      const got = real.length ? await db.batch(real) : [];
      let i = 0;
      return list.map((x) => (x === dropped ? none : got[i++]));
    },
  } as unknown as D1Database;
}

export async function swapForViewAs(c: Ctx, actor: UserRow, id: number): Promise<void> {
  if (c.req.method !== 'GET') throw new HttpError(403, 'You are only looking. Nothing can be changed while viewing as someone.');
  if (!PATHS.test(c.req.path) || !Number.isSafeInteger(id) || id <= 0) throw new HttpError(403, 'That page is not shown while viewing as someone');
  const target = await first<UserRow>(c.env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id = ?`, id);
  if (!target || target.deleted_at != null) throw new HttpError(404, 'User not found');
  const blocked = await viewAsBlock(c.env, actor, target);
  if (blocked) throw new HttpError(403, blocked);
  c.env = { ...c.env, DB: readOnlyDb(c.env.DB), VIEW_ONLY: true };
  c.set('user', target);
}
