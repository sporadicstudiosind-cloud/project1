import { db } from './db.js';

// Typed app settings stored in the `settings` table. Env vars provide initial defaults.
export const SETTING_DEFAULTS = {
  moderation_enabled: process.env.MODERATION_ENABLED === 'false' ? false : true,
  openrouter_api_key: process.env.OPENROUTER_API_KEY || '',
  moderation_model: process.env.MODERATION_MODEL || 'google/gemma-4-26b-a4b-it:free', // OpenRouter model
  // Zero-cost providers: OpenRouter free models and/or Google AI Studio (Gemini API free tier). No card needed for either.
  moderation_provider: process.env.MODERATION_PROVIDER === 'gemini' ? 'gemini' : 'openrouter', // primary
  moderation_fallback: true,         // try the other provider when the primary is rate-limited/out of quota/down
  gemini_api_key: process.env.GEMINI_API_KEY || '',
  gemini_model: process.env.GEMINI_MODEL || 'gemma-4-26b-a4b-it',
  openrouter_daily_limit: 50,        // free accounts (no credits ever bought): ~50 req/day. 0 = don't count locally
  gemini_daily_limit: 0,             // 0 = rely on Google's 429s (see your limits in AI Studio)
  openrouter_zero_retention: false,  // ZDR routing; most free endpoints don't offer it, so off by default
  moderation_batch_size: 10,         // messages per AI request (stretches free quotas ~10x)
  moderation_batch_wait_seconds: 5,  // max wait to fill a batch before sending
  ai_usage: {},                      // internal: per-provider daily request counters
  moderation_mode: 'async',          // 'async' = deliver then scan (hide if flagged); 'block' = scan before delivery
  hide_flagged: true,                // hide flagged messages from non-admins
  strike_threshold: 3,               // auto-suspend when strikes reach this (0 = never)
  suspension_hours: 24,              // length of auto-suspension
  ban_threshold: 6,                  // auto-ban when strikes reach this (0 = never)
  announcement: '',                  // banner shown to every user (admin broadcast)
  registration_open: true,
};

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return SETTING_DEFAULTS[key];
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export function setSetting(key, value) {
  if (!(key in SETTING_DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}
export function getAllSettings() {
  const out = {};
  for (const k of Object.keys(SETTING_DEFAULTS)) out[k] = getSetting(k);
  return out;
}
/** Settings safe to send to the admin UI: the API key is masked. */
export function getPublicSettings() {
  const s = getAllSettings();
  const k = s.openrouter_api_key || '';
  const g = s.gemini_api_key || '';
  const hint = (x) => (x ? `${x.slice(0, 6)}…${x.slice(-4)}` : '');
  return {
    ...s, openrouter_api_key: undefined, gemini_api_key: undefined, ai_usage: undefined,
    openrouter_key_set: !!k, openrouter_key_hint: hint(k), gemini_key_set: !!g, gemini_key_hint: hint(g),
  };
}
export function audit(adminId, action, targetType = null, targetId = null, details = {}) {
  db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)')
    .run(adminId, action, targetType, targetId, JSON.stringify(details), Date.now());
}
