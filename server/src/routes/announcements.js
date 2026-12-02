// Announcements feed (worker/migrations/0036). Node mirror of worker/src/routes/announcements.ts: everyone reads the newest
// 20 with a cursor and sends one reply (edit it after); staff with `broadcast` post, delete, see replies and set the
// login-page notice. Node has no Durable Object, so the notice is kept in memory and in a settings row.
import { Router } from 'express';
import { z } from 'zod';
import { db, now } from '../db.js';
import { requireAuth, requireStaff, requirePerm, validate, HttpError } from '../middleware.js';
import { can } from '../permissions.js';
import { setSetting, audit, getPublicNotice, setPublicNotice } from '../settings.js';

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

/** Newest live announcement id (0 when none). The unread dot compares it with the viewer's last-seen id. */
export function latestAnnouncementId() {
  try {
    const row = db.prepare('SELECT id FROM announcements WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1').get();
    return row?.id ?? 0;
  } catch {
    return 0; // table not migrated yet
  }
}

const isBroadcaster = (user) => can(user, 'broadcast');

// ---- user routes (/api/announcements) ----
export const announcementsRouter = Router();
announcementsRouter.use(requireAuth);

// GET /api/announcements?before=<id> -> {items, nextCursor, canBroadcast}
announcementsRouter.get('/', (req, res) => {
  const raw = req.query.before;
  const before = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : null;
  const staff = isBroadcaster(req.user);
  const rows = db.prepare(
    `SELECT a.id, a.title, a.body, a.ask_reply, a.reply_prompt, a.created_at, a.author_id,
            u.display_name AS author_name, u.username AS author_username,
            mine.body AS my_reply, mine.created_at AS my_reply_at
            ${staff ? ', (SELECT COUNT(*) FROM announcement_replies x WHERE x.announcement_id = a.id) AS reply_count' : ''}
     FROM announcements a
     LEFT JOIN users u ON u.id = a.author_id
     LEFT JOIN announcement_replies mine ON mine.announcement_id = a.id AND mine.user_id = ?
     WHERE a.deleted_at IS NULL ${before ? 'AND a.id < ?' : ''}
     ORDER BY a.id DESC LIMIT ?`,
  ).all(req.user.id, ...(before ? [before] : []), PAGE + 1);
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
  res.json({ items, nextCursor: hasMore ? items[items.length - 1].id : null, canBroadcast: staff });
});

// POST /api/announcements/:id/reply {body}: one reply per user (409 if there is one; edit with PATCH)
announcementsRouter.post('/:id/reply', validate(replySchema), (req, res) => {
  const id = Number(req.params.id);
  const a = Number.isInteger(id) && id > 0
    ? db.prepare('SELECT ask_reply FROM announcements WHERE id = ? AND deleted_at IS NULL').get(id)
    : undefined;
  if (!a) throw new HttpError(404, 'Announcement not found');
  if (!a.ask_reply) throw new HttpError(400, 'This announcement is not asking for replies');
  const res2 = db.prepare(
    'INSERT INTO announcement_replies (announcement_id, user_id, body, created_at) VALUES (?,?,?,?) ON CONFLICT(announcement_id, user_id) DO NOTHING',
  ).run(id, req.user.id, req.body.body, now());
  if (!res2.changes) throw new HttpError(409, 'You already replied. Edit your reply instead.');
  res.status(201).json({ reply: { body: req.body.body, createdAt: now() } });
});

// PATCH /api/announcements/:id/reply {body}: edit your own reply
announcementsRouter.patch('/:id/reply', validate(replySchema), (req, res) => {
  const id = Number(req.params.id);
  const out = db.prepare(
    `UPDATE announcement_replies SET body = ?
     WHERE announcement_id = ? AND user_id = ?
       AND EXISTS (SELECT 1 FROM announcements a WHERE a.id = announcement_replies.announcement_id AND a.deleted_at IS NULL)`,
  ).run(req.body.body, id, req.user.id);
  if (!out.changes) throw new HttpError(404, 'No reply to edit');
  res.json({ reply: { body: req.body.body } });
});

// ---- staff routes (/api/admin/announcements): broadcast only ----
export const announcementsAdminRouter = Router();
announcementsAdminRouter.use(requireAuth, requireStaff, requirePerm('broadcast'));

const ioOf = (req) => req.app.get('io');

// POST /api/admin/announcements {title, body, askReply, replyPrompt}: posts it, sets the top banner text to the title and
// pushes announcement:new (feed) and announcement (banner) live.
announcementsAdminRouter.post('/', validate(postSchema), (req, res) => {
  const b = req.body;
  const prompt = b.askReply ? (b.replyPrompt || 'Reply to this announcement') : null;
  const createdAt = now();
  const info = db.prepare(
    'INSERT INTO announcements (author_id, title, body, ask_reply, reply_prompt, created_at) VALUES (?,?,?,?,?,?)',
  ).run(req.user.id, b.title, b.body, b.askReply ? 1 : 0, prompt, createdAt);
  const id = Number(info.lastInsertRowid);
  setSetting('announcement', b.title);
  audit(req.user.id, 'announcement.post', 'announcement', id, { title: b.title, askReply: b.askReply });
  const author = { id: req.user.id, name: req.user.display_name, username: req.user.username };
  const io = ioOf(req);
  io?.emit('announcement:new', { id, title: b.title, createdAt, author });
  io?.emit('announcement', { text: b.title });
  res.status(201).json({ announcement: { id, title: b.title, body: b.body, askReply: b.askReply, replyPrompt: prompt, createdAt, author } });
});

// DELETE /api/admin/announcements/:id: soft delete
announcementsAdminRouter.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  const out = db.prepare('UPDATE announcements SET deleted_at = ? WHERE id = ? AND deleted_at IS NULL').run(now(), id);
  if (!out.changes) throw new HttpError(404, 'Announcement not found');
  audit(req.user.id, 'announcement.delete', 'announcement', id, {});
  res.json({ ok: true });
});

// GET /api/admin/announcements/:id/replies: who replied, with names
announcementsAdminRouter.get('/:id/replies', (req, res) => {
  const rows = db.prepare(
    `SELECT r.user_id, r.body, r.created_at, u.username, u.display_name
     FROM announcement_replies r JOIN users u ON u.id = r.user_id
     WHERE r.announcement_id = ? ORDER BY r.created_at LIMIT 200`,
  ).all(Number(req.params.id));
  res.json({
    replies: rows.map((x) => ({ user: { id: x.user_id, name: x.display_name, username: x.username }, body: x.body, createdAt: x.created_at })),
  });
});

// GET /api/admin/announcements/public-notice -> {text, on}
announcementsAdminRouter.get('/public-notice', (_req, res) => res.json(getPublicNotice()));

// PUT /api/admin/announcements/public-notice {text, on}
announcementsAdminRouter.put('/public-notice', validate(noticeSchema), (req, res) => {
  const saved = setPublicNotice(req.body);
  audit(req.user.id, 'public_notice.update', 'settings', null, { on: saved.on, text: saved.text });
  res.json(saved);
});
