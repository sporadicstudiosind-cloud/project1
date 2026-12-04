import { enforceUpload } from '../sanctions'; // ---- 1.5 ----
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { HttpError, requireAuth, assertCanPost, later, type Ctx } from '../http';
import { getObject, putObject } from '../storage';
import { uploadMaxFor } from '../custom-roles';

// Mounted at /api/uploads (POST /). Port of server/src/routes/uploads.js. Downloads: serveUpload (GET /uploads/:key).
const r = new Hono<AppEnv>();

// Per-user cap: 10MB, or 25MB with the bigger_uploads custom-role perk (custom-roles.ts uploadMaxFor).
const MAX_FORM_OVERHEAD = 64 * 1024; // multipart framing allowance on top of the file itself

// Extensions a browser would render as active content when served from this origin: stored without an extension.
const ACTIVE_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'xht', 'mht', 'mhtml', 'shtml', 'svg', 'svgz', 'xml', 'js', 'mjs', 'php']);
// Extensions served inline; everything else is forced to download.
const INLINE_OK = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'mp4', 'webm', 'mov', 'mp3', 'wav', 'ogg', 'm4a', 'txt', 'pdf']);
const KEY_RE = /^([a-f0-9]{32})(?:\.([a-z0-9]{1,8}))?$/;

/** Same extension rule as the Node server (path.extname, lowercased, [a-z0-9] only, max 8, active types dropped). */
function safeExt(filename: string) {
  const base = filename.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 8) : '';
  return ACTIVE_EXTENSIONS.has(ext) ? '' : ext;
}

r.post('/', requireAuth, async (c) => {
  assertCanPost(c.get('user'));
  await enforceUpload(c.env, c.get('user')); // ---- 1.5 ---- nomedia / readonly limit
  const MAX_BYTES = uploadMaxFor(c.get('user'));
  const tooLarge = `File too large (max ${Math.round(MAX_BYTES / (1024 * 1024))}MB)`;
  const declared = Number(c.req.header('content-length') ?? 0);
  if (declared > MAX_BYTES + MAX_FORM_OVERHEAD) throw new HttpError(413, tooLarge);

  let file: File | null = null;
  try {
    const form = await c.req.formData();
    const f = form.get('file');
    if (f && typeof f !== 'string') file = f as File;
  } catch {
    file = null; // not multipart: same answer as the Node server (multer found no file)
  }
  if (!file) throw new HttpError(400, 'No file uploaded');
  if (file.size > MAX_BYTES) throw new HttpError(413, tooLarge);

  const rand = crypto.getRandomValues(new Uint8Array(16));
  const hex = [...rand].map((b) => b.toString(16).padStart(2, '0')).join('');
  const ext = safeExt(file.name || '');
  const key = hex + (ext ? `.${ext}` : '');
  const type = file.type || 'application/octet-stream';

  await putObject(c.env, key, await file.arrayBuffer(), type, file.size);
  return c.json({ url: `/uploads/${key}`, name: file.name, type }, 201);
});

/** GET /uploads/:key — public, cached at the edge (Cache API) so repeat downloads don't hit storage egress. */
export async function serveUpload(c: Ctx) {
  const key = c.req.param('key') ?? '';
  const m = KEY_RE.exec(key);
  if (!m) throw new HttpError(404, 'Not found');
  const cache = (globalThis as any).caches?.default as Cache | undefined;
  const cacheKey = new Request(new URL(`/uploads/${key}`, c.req.url).toString(), { method: 'GET' });
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  const obj = await getObject(c.env, key);
  if (!obj) throw new HttpError(404, 'Not found');

  const headers = new Headers({
    'Content-Type': obj.contentType,
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Cache-Control': 'public, max-age=604800, immutable',
    'Content-Length': String(obj.size),
  });
  if (!(m[2] && INLINE_OK.has(m[2]))) headers.set('Content-Disposition', 'attachment');
  const res = new Response(obj.body, { status: 200, headers });
  if (cache) later(c, cache.put(cacheKey, res.clone()));
  return res;
}

export default r;
