import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requireAuth, validate, HttpError } from '../middleware.js';
import { toPublicUser, toMe } from '../serialize.js';
import { emitToUser } from '../socket.js';

const router = Router();
router.use(requireAuth);

const escapeLike = (s) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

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
};

// GET /api/users/search?q=  (registered before /:id so "search" is not treated as an id)
router.get('/search', validate(searchQuery, 'query'), (req, res) => {
  const q = req.query.q;
  if (!q) return res.json({ users: [] });
  const esc = escapeLike(q);
  const contains = `%${esc}%`;
  const prefix = `${esc}%`;
  const rows = db.prepare(`
    SELECT * FROM users
    WHERE id != ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY
      CASE WHEN username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
      username COLLATE NOCASE
    LIMIT 20`).all(req.user.id, contains, contains, prefix, prefix);
  res.json({ users: rows.map((r) => toPublicUser(r)) });
});

// GET /api/users/:id
router.get('/:id', (req, res) => {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  const row = Number.isSafeInteger(id) ? db.prepare('SELECT * FROM users WHERE id = ?').get(id) : undefined;
  if (!row) throw new HttpError(404, 'User not found');
  res.json({ user: toPublicUser(row) });
});

// PATCH /api/users/me
router.patch('/me', validate(patchMeSchema), (req, res) => {
  const sets = [];
  const vals = [];
  for (const [key, col] of Object.entries(PATCH_COLUMNS)) {
    if (req.body[key] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(typeof req.body[key] === 'boolean' ? (req.body[key] ? 1 : 0) : req.body[key]);
    }
  }
  if (sets.length) {
    db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, req.user.id);
  }
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);

  const io = req.app.get('io');
  if (io) {
    const payload = toPublicUser(row);
    // Everyone who shares at least one conversation with the caller (includes the caller).
    const recipients = db.prepare(`
      SELECT DISTINCT b.user_id AS id
      FROM conversation_members a
      JOIN conversation_members b ON b.conversation_id = a.conversation_id
      WHERE a.user_id = ?`).all(req.user.id);
    for (const { id } of recipients) emitToUser(io, id, 'user:updated', payload);
  }

  res.json({ user: toMe(row) });
});

export default router;
