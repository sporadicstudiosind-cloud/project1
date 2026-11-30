import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db } from './db.js';
import { getSetting } from './settings.js';
import { extractJson } from './ai-providers.js';
import { flagMessage } from './moderation.js';

// ---- image scan ---- Port of worker/src/image-scan.ts for the Node test backend. The Node server has no vision AI, so the
// classifier is a pluggable hook that does nothing by default: setImageScanner(fn) installs one (tests inject a fake).
// The flow after the classifier (parse, decide, daily counter, flag, auto-hide, staff notification) is the worker's.
// Only the verdict (category, confidence, model) is stored on the flag: the image bytes are never logged or stored.

export const IMAGE_CATEGORIES = ['sexual_nudity', 'graphic_violence', 'self_harm', 'hate_symbols', 'harassment_text'];
export const SEVERE_IMAGE_CATEGORIES = new Set(['sexual_nudity', 'graphic_violence', 'self_harm']);
export const IMAGE_MAX_BYTES = 4 * 1024 * 1024;
export const IMAGE_FLAG_MIN_CONFIDENCE = 0.5;
const MEDIUM_MIN_CONFIDENCE = 0.7;
const LABELS = {
  sexual_nudity: 'sexual content / nudity',
  graphic_violence: 'graphic violence / gore',
  self_harm: 'self-harm',
  hate_symbols: 'hate symbols',
  harassment_text: 'harassing text in image',
};
const SCANNABLE_TYPE = /^image\/(jpeg|jpg|png|webp|gif)$/i;
const UPLOAD_URL = /^\/uploads\/([a-f0-9]{32}(?:\.[a-z0-9]{1,8})?)$/;

const here = path.dirname(fileURLToPath(import.meta.url));
// Same resolution as app.js / routes/uploads.js.
const uploadDir = () => process.env.UPLOAD_DIR || path.join(here, '..', 'data', 'uploads');

/**
 * The classifier hook: async ({ bytes: Buffer, mime, model, messageId }) => raw model reply (string or object).
 * null (the default) means image scanning does nothing on this server.
 */
let scanner = null;
export function setImageScanner(fn) { scanner = typeof fn === 'function' ? fn : null; }

/** The storage key of an uploaded image attachment worth scanning, or null (GIF picker links, SVG, non-images). */
export function scannableKey(att) {
  if (!att?.url || !att.type) return null;
  const m = UPLOAD_URL.exec(att.url);
  if (!m) return null;
  if (!SCANNABLE_TYPE.test(String(att.type).trim())) return null;
  if (/\.svgz?$/i.test(m[1])) return null;
  return m[1];
}

/** Strict parse of the model reply; null (= do nothing) unless it has a known category and a confidence in [0, 1]. */
export function parseImageVerdict(raw) {
  const obj = raw && typeof raw === 'object' ? raw : extractJson(raw);
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const cat = String(obj.category ?? '').trim().toLowerCase();
  if (cat !== 'none' && !IMAGE_CATEGORIES.includes(cat)) return null;
  let conf = obj.confidence;
  if (typeof conf === 'string' && conf.trim() !== '') conf = Number(conf);
  if (typeof conf !== 'number' || !Number.isFinite(conf) || conf < 0) return null;
  if (conf > 1) { if (conf <= 100) conf /= 100; else return null; }
  return { category: cat, confidence: Math.round(conf * 1000) / 1000 };
}

/** What to do with a verdict under the current settings (same rule as the worker). */
export function decideImageAction(v, s) {
  if (v.category === 'none' || v.confidence < IMAGE_FLAG_MIN_CONFIDENCE) return { flag: false };
  const threshold = Math.min(1, Math.max(IMAGE_FLAG_MIN_CONFIDENCE, Number(s.image_ai_autohide_confidence) || 0.85));
  const severeAndSure = SEVERE_IMAGE_CATEGORIES.has(v.category) && v.confidence >= threshold;
  const severity = severeAndSure ? 'high' : v.confidence >= MEDIUM_MIN_CONFIDENCE ? 'medium' : 'low';
  return {
    flag: true,
    severity,
    hide: severeAndSure && s.image_ai_autohide !== false,
    reason: `Image scan: ${LABELS[v.category]} (confidence ${v.confidence.toFixed(2)})`,
  };
}

const utcDay = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);

/** Reserves one scan for today in the `image_ai_usage` settings row (one atomic statement). False when the limit is used up. */
export function reserveImageScan(limit) {
  const day = utcDay();
  const row = db.prepare(`INSERT INTO settings(key, value) VALUES ('image_ai_usage', json_object('day', ?1, 'count', 1))
    ON CONFLICT(key) DO UPDATE SET value = CASE WHEN json_extract(settings.value, '$.day') = ?1
        THEN json_set(settings.value, '$.count', COALESCE(json_extract(settings.value, '$.count'), 0) + 1)
        ELSE json_object('day', ?1, 'count', 1) END
      WHERE ?2 <= 0 OR json_extract(settings.value, '$.day') IS NOT ?1 OR COALESCE(json_extract(settings.value, '$.count'), 0) < ?2
    RETURNING value`).get(day, limit);
  return !!row;
}

/** Images scanned today (UTC), for the admin counter. */
export function imagesScannedToday(usage = getSetting('image_ai_usage')) {
  return usage && usage.day === utcDay() ? Number(usage.count) || 0 : 0;
}

export const imageScanEnabled = () => !!scanner && getSetting('moderation_enabled') !== false && getSetting('image_ai_scan') !== false;

/**
 * Scans a sent message's image attachment; flags / auto-hides on an unsafe verdict. Never throws (fail-open).
 * Returns what happened (for tests and logs).
 */
export async function scanMessageImage({ messageId, userId, conversationId, body = '', attachment }) {
  try {
    const key = scannableKey(attachment);
    if (!key) return 'skipped:not-image';
    if (!imageScanEnabled()) return 'skipped:disabled';
    const mime = String(attachment.type).split(';')[0].trim().toLowerCase();
    let bytes;
    try {
      const file = path.join(uploadDir(), key);
      const st = await fs.stat(file);
      if (st.size > IMAGE_MAX_BYTES || st.size === 0) return 'skipped:type-or-size';
      bytes = await fs.readFile(file);
    } catch {
      return 'skipped:missing';
    }
    if (!reserveImageScan(Number(getSetting('image_ai_daily_limit')) || 0)) return 'skipped:daily-limit';

    const model = String(getSetting('image_ai_model') || '@cf/google/gemma-4-26b-a4b-it');
    let raw;
    try {
      raw = await scanner({ bytes, mime: mime === 'image/jpg' ? 'image/jpeg' : mime, model, messageId });
    } catch (err) {
      console.warn(`[image-scan] message ${messageId}: classifier failed: ${String(err?.message ?? 'unknown error').slice(0, 200)}`);
      return 'error:model';
    }
    const verdict = parseImageVerdict(raw);
    if (!verdict) return 'error:parse';
    const action = decideImageAction(verdict, {
      image_ai_autohide: getSetting('image_ai_autohide'),
      image_ai_autohide_confidence: getSetting('image_ai_autohide_confidence'),
    });
    if (!action.flag) return 'clean';

    const cur = db.prepare('SELECT deleted_at, attachment_url FROM messages WHERE id = ?').get(messageId);
    if (!cur || cur.deleted_at != null || cur.attachment_url !== attachment.url) return 'skipped:gone';

    flagMessage({
      messageId, userId, conversationId, body,
      categories: [verdict.category], severity: action.severity, reason: action.reason,
      source: 'ai', model: `image:workers_ai:${model}`, hide: action.hide,
    });
    return action.hide ? 'flagged:hidden' : 'flagged';
  } catch (err) {
    console.warn(`[image-scan] message ${messageId}: ${String(err?.message ?? 'unknown error').slice(0, 200)}`);
    return 'error';
  }
}

// Tests await in-flight scans instead of sleeping.
const inflight = new Set();
/** Fire-and-forget entry used by the send route: never blocks sending. */
export function queueImageScan(input) {
  if (!scannableKey(input.attachment)) return;
  const p = scanMessageImage(input).finally(() => inflight.delete(p));
  inflight.add(p);
}
export async function settleImageScans() { while (inflight.size) await Promise.all([...inflight]); }
