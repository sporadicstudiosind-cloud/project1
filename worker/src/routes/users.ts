import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { first, all, stmt } from '../db';
import { toPublicUser, toMe } from '../serialize';
import { emitToUsers } from '../hub';
import { requireAuth, query, body, online, later, HttpError, type Ctx } from '../http';

const r = new Hono<AppEnv>();
r.use('*', requireAuth);

const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

const searchQuery = z.object({
  q: z.string().trim().max(64).default(''),
});

const patchMeSchema = z.object({
  displayName: z.string().trim().min(1).max(40).optional(),
  bio: z.string().max(280).optional(),
  avatarColor: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb color').optional(),
  avatarUrl: z.string().max(2048)
    .regex(/^(https?:\/\/|\/(?![\/\\]))/, 'must be an http(s) or root-relative URL')
    .nullable()
    .optional(),
  status: z.enum(['online', 'away', 'dnd', 'invisible']).optional(),
  readReceipts: z.boolean().optional(),
});

const PATCH_COLUMNS = {
  displayName: 'display_name',
  bio: 'bio',
  avatarColor: 'avatar_color',
  avatarUrl: 'avatar_url',
  status: 'status',
  readReceipts: 'read_receipts',
} as const;

// GET /api/users/search?q=  (declared before /:id so "search" is not treated as an id)
r.get('/search', async (c: Ctx) => {
  const { q } = query(c, searchQuery);
  if (!q) return c.json({ users: [] });
  const me = c.get('user');
  const esc = escapeLike(q);
  const contains = `%${esc}%`;
  const prefix = `${esc}%`;
  const rows = await all<UserRow>(c.env.DB, `
    SELECT * FROM users
    WHERE id != ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY
      CASE WHEN username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
      username COLLATE NOCASE
    LIMIT 20`, me.id, contains, contains, prefix, prefix);
  const on = await online(c);
  return c.json({ users: rows.map((u) => toPublicUser(u, on)) });
});

// GET /api/users/:id
r.get('/:id', async (c) => {
  const raw = c.req.param('id');
  const id = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const row = Number.isSafeInteger(id)
    ? await first<UserRow>(c.env.DB, 'SELECT * FROM users WHERE id = ?', id)
    : null;
  if (!row) throw new HttpError(404, 'User not found');
  return c.json({ user: toPublicUser(row, await online(c)) });
});

// PATCH /api/users/me
r.patch('/me', async (c) => {
  const input = await body(c, patchMeSchema);
  const me = c.get('user');
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [key, col] of Object.entries(PATCH_COLUMNS) as [keyof typeof PATCH_COLUMNS, string][]) {
    const v = input[key];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(v);
    }
  }
  let row: UserRow = me;
  if (sets.length) {
    const updated = await stmt(c.env.DB, `UPDATE users SET ${sets.join(', ')} WHERE id = ? RETURNING *`, ...vals, me.id)
      .first<UserRow>();
    if (updated) row = updated;
  }
  const on = await online(c);
  const payload = toPublicUser(row, on);

  // Everyone who shares at least one conversation with the caller, plus the caller.
  later(c, (async () => {
    const shared = await all<{ id: number }>(c.env.DB, `
      SELECT DISTINCT b.user_id AS id
      FROM conversation_members a
      JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id = ?`, me.id);
    const recipients = [...new Set([me.id, ...shared.map((s) => s.id)])];
    await emitToUsers(c.env, recipients, 'user:updated', payload);
  })());

  return c.json({ user: toMe(row, on) });
});

export default r;
