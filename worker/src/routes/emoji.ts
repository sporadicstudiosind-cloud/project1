import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { all, first, now, run } from '../db';
import { HttpError, requireAuth, requireStaff, requirePerm } from '../http';
import { audit } from '../settings';
import { putObject, deleteObject } from '../storage';

// ---- emoji ---- Port of server/src/routes/emoji.js. Mounted at the app root (full /api/... paths) before the admin router.
// Images go through the same storage layer as /uploads and are served by serveUpload (sandbox CSP, nosniff).
const r = new Hono<AppEnv>();

export const EMOJI_MAX_BYTES = 256 * 1024;
export const EMOJI_MAX_COUNT = 200;
const SHORTCODE_RE = /^[a-z0-9_]{2,32}$/;
const FILE_RE = /^[a-f0-9]{32}\.(png|gif|webp)$/;

/** Content sniffing (declared type and filename are ignored). Returns the file extension or null. */
export function sniffImage(b: Uint8Array): 'png' | 'gif' | 'webp' | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return 'png';
  if (b.length >= 6 && /^GIF8[79]a$/.test(ascii(0, 6))) return 'gif';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  return null;
}

async function etagOf(text: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(text)));
  return `W/"${[...d.subarray(0, 10)].map((x) => x.toString(16).padStart(2, '0')).join('')}"`;
}

r.get('/api/emoji', requireAuth, async (c) => {
  const rows = await all<{ shortcode: string; url: string }>(c.env.DB, 'SELECT shortcode, url FROM custom_emoji ORDER BY shortcode');
  const payload = JSON.stringify({ emoji: rows.map((e) => ({ shortcode: e.shortcode, url: e.url })) });
  const etag = await etagOf(payload);
  const headers = { ETag: etag, 'Cache-Control': 'private, max-age=0, must-revalidate' };
  if (c.req.header('if-none-match') === etag) return new Response(null, { status: 304, headers });
  return new Response(payload, { status: 200, headers: { ...headers, 'Content-Type': 'application/json; charset=UTF-8' } });
});

r.post('/api/admin/emoji', requireAuth, requireStaff, requirePerm('manage_settings'), async (c) => {
  const env = c.env;
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > EMOJI_MAX_BYTES + 64 * 1024) throw new HttpError(413, 'Emoji image too large (max 256 KB)');
  let file: File | null = null;
  let shortcode = '';
  try {
    const form = await c.req.formData();
    const f = form.get('file');
    if (f && typeof f !== 'string') file = f as File;
    const sc = form.get('shortcode');
    if (typeof sc === 'string') shortcode = sc.trim().toLowerCase();
  } catch {
    file = null;
  }
  if (!file) throw new HttpError(400, 'No file uploaded');
  if (file.size > EMOJI_MAX_BYTES) throw new HttpError(413, 'Emoji image too large (max 256 KB)');
  if (!SHORTCODE_RE.test(shortcode)) throw new HttpError(400, 'shortcode: use 2-32 lowercase letters, digits or underscores');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const ext = sniffImage(bytes);
  if (!ext) throw new HttpError(400, 'Emoji must be a PNG, GIF or WebP image');
  if (await first(env.DB, 'SELECT 1 AS x FROM custom_emoji WHERE shortcode = ?', shortcode)) throw new HttpError(409, 'That shortcode is already taken');
  const count = await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM custom_emoji');
  if ((count?.n ?? 0) >= EMOJI_MAX_COUNT) throw new HttpError(400, `Custom emoji limit reached (${EMOJI_MAX_COUNT})`);

  const hex = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const key = `${hex}.${ext}`;
  const type = ext === 'png' ? 'image/png' : ext === 'gif' ? 'image/gif' : 'image/webp';
  await putObject(env, key, bytes.buffer as ArrayBuffer, type, bytes.byteLength);
  const url = `/uploads/${key}`;
  const user = c.get('user');
  let id = 0;
  try {
    id = (await run(env.DB, 'INSERT INTO custom_emoji (shortcode, url, created_by, created_at) VALUES (?, ?, ?, ?)', shortcode, url, user.id, now())).lastInsertRowid;
  } catch (e) {
    await deleteObject(env, key).catch(() => {});
    if (/UNIQUE/.test((e as Error).message)) throw new HttpError(409, 'That shortcode is already taken');
    throw e;
  }
  await audit(env, user.id, 'emoji.create', 'emoji', id, { shortcode });
  return c.json({ emoji: { shortcode, url } }, 201);
});

r.delete('/api/admin/emoji/:shortcode', requireAuth, requireStaff, requirePerm('manage_settings'), async (c) => {
  const env = c.env;
  const row = await first<any>(env.DB, 'SELECT * FROM custom_emoji WHERE shortcode = ?', c.req.param('shortcode'));
  if (!row) throw new HttpError(404, 'Emoji not found');
  await run(env.DB, 'DELETE FROM custom_emoji WHERE id = ?', row.id);
  const key = String(row.url).split('/').pop() ?? '';
  if (FILE_RE.test(key)) await deleteObject(env, key).catch(() => {});
  await audit(env, c.get('user').id, 'emoji.delete', 'emoji', row.id, { shortcode: row.shortcode });
  return c.body(null, 204);
});

export default r;
