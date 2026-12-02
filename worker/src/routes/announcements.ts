// Announcements feed (migration 0036). Everyone reads the newest 20 with a cursor, and can send one reply to an
// announcement that asks for one (edit it afterwards). Staff with `broadcast` post, delete, see replies and set the
// login-page notice (the notice lives in the Durable Object, see hub.ts, so it works while D1 is over quota).
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { all, first, run, now } from '../db';
import { body, idParam, requireAuth, requireStaff, requirePerm, later, HttpError } from '../http';
import { hub, type PublicNotice } from '../hub';
import { audit, invalidateSettings, permissionsFor, setSetting } from '../settings';

const PAGE = 20;
const TITLE_MAX = 120;
const BODY_MAX = 4000;

const postSchema = z.strictObject({
  title: z.string().trim().min(1).max(TITLE_MAX),
  body: z.string().trim().max(BODY_MAX).default(''),
  askReply: z.boolean().default(false),
  replyPrompt: z.string().trim().max(200).optional(),
});
const replySchema = z.strictObject({ body: z.string().trim().min(1).max(1000) });
const noticeSchema = z.strictObject({ text: z.string().trim().max(300), on: z.boolean() });

// ---- latest id (unread dot) ----
// /api/auth/me carries latestAnnouncementId so the client can show the unread dot with no extra request. One indexed
// lookup (the partial index on live rows), cached per isolate for 30 s; posting and deleting here refresh it at once.
const LATEST_TTL_MS = 30_000;
let latestCache: { at: number; id: number } | null = null;
export async function latestAnnouncementId(env: Env): Promise<number> {
  if (latestCache && Date.now() - latestCache.at < LATEST_TTL_MS) return latestCache.id;
  try {
    const row = await first<{ id: number }>(env.DB, 'SELECT id FROM announcements WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1');
    latestCache = { at: Date.now(), id: row?.id ?? 0 };
    return latestCache.id;
  } catch {
    return 0; // table not migrated yet, or D1 unavailable: no dot rather than a failed /me
  }
}
const forgetLatest = () => { latestCache = null; };

/** Staff who may see reply names and counts (the `broadcast` permission). */
async function isBroadcaster(env: Env, user: { id: number; role: string }) {
  return (await permissionsFor(env, user)).includes('broadcast');
}

// ---- user routes (/api/announcements) ----
const r = new Hono<AppEnv>();
r.use('*', requireAuth);

// GET /api/announcements?before=<id> -> {items, nextCursor}. Newest first, 20 per page. Replies are never listed here:
// only the viewer's own reply; staff also get a reply count.
r.get('/', async (c) => {
  const user = c.get('user');
  const raw = c.req.query('before');
  const before = raw && /^\d+$/.test(raw) ? Number(raw) : null;
  const staff = await isBroadcaster(c.env, user);
  const rows = await all<any>(c.env.DB,
    `SELECT a.id, a.title, a.body, a.ask_reply, a.reply_prompt, a.created_at, a.author_id,
            u.display_name AS author_name, u.username AS author_username,
            mine.body AS my_reply, mine.created_at AS my_reply_at
            ${staff ? ', (SELECT COUNT(*) FROM announcement_replies x WHERE x.announcement_id = a.id) AS reply_count' : ''}
     FROM announcements a
     LEFT JOIN users u ON u.id = a.author_id
     LEFT JOIN announcement_replies mine ON mine.announcement_id = a.id AND mine.user_id = ?
     WHERE a.deleted_at IS NULL ${before ? 'AND a.id < ?' : ''}
     ORDER BY a.id DESC LIMIT ?`,
    user.id, ...(before ? [before] : []), PAGE + 1);
  const hasMore = rows.length > PAGE;
  const items = rows.slice(0, PAGE).map((x) => ({
    id: x.id,
    title: x.title,
    body: x.body,
    askReply: !!x.ask_reply,
    replyPrompt: x.reply_prompt ?? null,
    createdAt: x.created_at,
    author: x.author_id != null ? { id: x.author_id, name: x.author_name, username: x.author_username } : null,
    myReply: x.my_reply != null ? { body: x.my_reply, createdAt: x.my_reply_at } : null,
    ...(staff ? { replyCount: x.reply_count ?? 0 } : {}),
  }));
  return c.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null, canBroadcast: staff });
});

// POST /api/announcements/:id/reply {body} -> one reply per user (409 if one exists; edit with PATCH).
r.post('/:id/reply', async (c) => {
  const user = c.get('user');
  const id = idParam(c, 'id');
  const { body: text } = await body(c, replySchema);
  const a = await first<{ ask_reply: number }>(c.env.DB, 'SELECT ask_reply FROM announcements WHERE id = ? AND deleted_at IS NULL', id);
  if (!a) throw new HttpError(404, 'Announcement not found');
  if (!a.ask_reply) throw new HttpError(400, 'This announcement is not asking for replies');
  const res = await run(c.env.DB,
    'INSERT INTO announcement_replies (announcement_id, user_id, body, created_at) VALUES (?,?,?,?) ON CONFLICT(announcement_id, user_id) DO NOTHING',
    id, user.id, text, now());
  if (!res.changes) throw new HttpError(409, 'You already replied. Edit your reply instead.');
  return c.json({ reply: { body: text, createdAt: now() } }, 201);
});

// PATCH /api/announcements/:id/reply {body} -> edit your own reply.
r.patch('/:id/reply', async (c) => {
  const user = c.get('user');
  const id = idParam(c, 'id');
  const { body: text } = await body(c, replySchema);
  const res = await run(c.env.DB,
    `UPDATE announcement_replies SET body = ?
     WHERE announcement_id = ? AND user_id = ?
       AND EXISTS (SELECT 1 FROM announcements a WHERE a.id = announcement_replies.announcement_id AND a.deleted_at IS NULL)`,
    text, id, user.id);
  if (!res.changes) throw new HttpError(404, 'No reply to edit');
  return c.json({ reply: { body: text } });
});

export default r;

// ---- staff routes (/api/admin/announcements): broadcast only ----
export const announcementAdminRoutes = new Hono<AppEnv>();
const a = announcementAdminRoutes;
a.use('*', requireAuth, requireStaff, requirePerm('broadcast'));

// POST /api/admin/announcements {title, body, askReply, replyPrompt} -> posts it, sets the top banner to its title and
// pushes both events live (announcement:new for the feed, announcement for the banner).
a.post('/', async (c) => {
  const env = c.env;
  const user = c.get('user');
  const b = await body(c, postSchema);
  const prompt = b.askReply ? (b.replyPrompt || 'Reply to this announcement') : null;
  const row = await first<{ id: number }>(env.DB,
    'INSERT INTO announcements (author_id, title, body, ask_reply, reply_prompt, created_at) VALUES (?,?,?,?,?,?) RETURNING id',
    user.id, b.title, b.body, b.askReply ? 1 : 0, prompt, now());
  const id = Number(row?.id);
  latestCache = { at: Date.now(), id };
  invalidateSettings();
  await setSetting(env, 'announcement', b.title);
  await audit(env, user.id, 'announcement.post', 'announcement', id, { title: b.title, askReply: b.askReply });
  const item = {
    id, title: b.title, body: b.body, askReply: b.askReply, replyPrompt: prompt, createdAt: Date.now(),
    author: { id: user.id, name: user.display_name, username: user.username },
  };
  later(c, (async () => {
    const h = hub(env);
    await h.broadcast('announcement:new', { id, title: item.title, createdAt: item.createdAt, author: item.author });
    await h.broadcast('announcement', { text: b.title });
  })().catch((err) => console.warn('[announcements] live push failed', (err as Error)?.message)));
  return c.json({ announcement: item }, 201);
});

// DELETE /api/admin/announcements/:id -> soft delete (the row and its replies stay for the audit trail).
a.delete('/:id', async (c) => {
  const id = idParam(c, 'id');
  const res = await run(c.env.DB, 'UPDATE announcements SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL', now(), id);
  if (!res.changes) throw new HttpError(404, 'Announcement not found');
  forgetLatest();
  await audit(c.env, c.get('user').id, 'announcement.delete', 'announcement', id, {});
  return c.json({ ok: true });
});

// GET /api/admin/announcements/:id/replies -> everyone who replied, with names (staff only, the mod/admin view).
a.get('/:id/replies', async (c) => {
  const id = idParam(c, 'id');
  const rows = await all<any>(c.env.DB,
    `SELECT r.user_id, r.body, r.created_at, u.username, u.display_name
     FROM announcement_replies r JOIN users u ON u.id = r.user_id
     WHERE r.announcement_id = ? ORDER BY r.created_at LIMIT 200`, id);
  return c.json({
    replies: rows.map((x) => ({ user: { id: x.user_id, name: x.display_name, username: x.username }, body: x.body, createdAt: x.created_at })),
  });
});

// GET /api/admin/announcements/public-notice -> {text, on} from the hub's storage.
a.get('/public-notice', async (c) => c.json(await hub(c.env).getPublicNotice()));

// PUT /api/admin/announcements/public-notice {text, on} -> the login-page notice (on/off switch + short text).
a.put('/public-notice', async (c) => {
  const b = await body(c, noticeSchema);
  const saved = await hub(c.env).setPublicNotice(b as PublicNotice);
  await audit(c.env, c.get('user').id, 'public_notice.update', 'settings', null, { on: saved.on, text: saved.text });
  return c.json(saved);
});
