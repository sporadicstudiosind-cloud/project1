import { Router } from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, now } from '../db.js';
import { requireAuth, requireStaff, requirePerm, HttpError } from '../middleware.js';
import { audit } from '../settings.js';

// ---- emoji ---- Custom server emoji. GET /api/emoji (any signed-in user), POST + DELETE /api/admin/emoji (manage_settings).
// Images live in the same upload directory as /uploads and are served by the same sandboxed static handler.
const here = path.dirname(fileURLToPath(import.meta.url));
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(here, '..', '..', 'data', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const EMOJI_MAX_BYTES = 256 * 1024;
export const EMOJI_MAX_COUNT = 200;
const SHORTCODE_RE = /^[a-z0-9_]{2,32}$/;

/** Content sniffing: the declared type and filename are ignored. Returns the file extension or null. */
export function sniffImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 6 && /^GIF8[79]a$/.test(buf.subarray(0, 6).toString('latin1'))) return 'gif';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: EMOJI_MAX_BYTES, files: 1 } }).single('file');
const router = Router();

router.get('/api/emoji', requireAuth, (_req, res) => {
  const emoji = db.prepare('SELECT shortcode, url FROM custom_emoji ORDER BY shortcode').all()
    .map((e) => ({ shortcode: e.shortcode, url: e.url }));
  // Cacheable but always revalidated (express adds the ETag), so a new upload shows up on the next fetch.
  res.set('Cache-Control', 'private, max-age=0, must-revalidate');
  res.json({ emoji });
});

router.post('/api/admin/emoji', requireAuth, requireStaff, requirePerm('manage_settings'), (req, res, next) => {
  upload(req, res, (err) => {
    if (err) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new HttpError(413, 'Emoji image too large (max 256 KB)'));
      if (err.name === 'MulterError') return next(new HttpError(400, err.message));
      return next(err);
    }
    try {
      if (!req.file) throw new HttpError(400, 'No file uploaded');
      const shortcode = String(req.body?.shortcode ?? '').trim().toLowerCase();
      if (!SHORTCODE_RE.test(shortcode)) throw new HttpError(400, 'shortcode: use 2-32 lowercase letters, digits or underscores');
      const ext = sniffImage(req.file.buffer);
      if (!ext) throw new HttpError(400, 'Emoji must be a PNG, GIF or WebP image');
      if (db.prepare('SELECT 1 FROM custom_emoji WHERE shortcode = ?').get(shortcode)) throw new HttpError(409, 'That shortcode is already taken');
      if (db.prepare('SELECT COUNT(*) AS n FROM custom_emoji').get().n >= EMOJI_MAX_COUNT) {
        throw new HttpError(400, `Custom emoji limit reached (${EMOJI_MAX_COUNT})`);
      }
      const name = `${crypto.randomBytes(16).toString('hex')}.${ext}`;
      fs.writeFileSync(path.join(UPLOAD_DIR, name), req.file.buffer);
      const url = `/uploads/${name}`;
      let id;
      try {
        id = Number(db.prepare('INSERT INTO custom_emoji (shortcode, url, created_by, created_at) VALUES (?, ?, ?, ?)')
          .run(shortcode, url, req.user.id, now()).lastInsertRowid);
      } catch (e) {
        fs.rmSync(path.join(UPLOAD_DIR, name), { force: true });
        if (/UNIQUE/.test(e.message)) throw new HttpError(409, 'That shortcode is already taken');
        throw e;
      }
      audit(req.user.id, 'emoji.create', 'emoji', id, { shortcode });
      res.status(201).json({ emoji: { shortcode, url } });
    } catch (e) { next(e); }
  });
});

router.delete('/api/admin/emoji/:shortcode', requireAuth, requireStaff, requirePerm('manage_settings'), (req, res) => {
  const row = db.prepare('SELECT * FROM custom_emoji WHERE shortcode = ?').get(req.params.shortcode);
  if (!row) throw new HttpError(404, 'Emoji not found');
  db.prepare('DELETE FROM custom_emoji WHERE id = ?').run(row.id);
  const file = path.basename(row.url);
  if (/^[a-f0-9]{32}\.(png|gif|webp)$/.test(file)) fs.rmSync(path.join(UPLOAD_DIR, file), { force: true });
  audit(req.user.id, 'emoji.delete', 'emoji', row.id, { shortcode: row.shortcode });
  res.status(204).end();
});

export default router;
