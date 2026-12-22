import { db } from './db.js';
import { defaultRolePermissions } from './permissions.js';

// Typed app settings stored in the `settings` table. Env vars provide initial defaults.
export const SETTING_DEFAULTS = {
  moderation_enabled: process.env.MODERATION_ENABLED === 'false' ? false : true,
  openrouter_api_key: process.env.OPENROUTER_API_KEY || '',
  moderation_model: process.env.MODERATION_MODEL || 'google/gemma-4-26b-a4b-it:free', // OpenRouter model
  // Zero-cost providers: OpenRouter free models and/or Google AI Studio (Gemini API free tier). No card needed for either.
  moderation_provider: ['gemini', 'groq', 'cerebras', 'mistral'].includes(process.env.MODERATION_PROVIDER) ? process.env.MODERATION_PROVIDER : 'openrouter', // primary
  moderation_fallback: true,         // try the other provider when the primary is rate-limited/out of quota/down
  gemini_api_key: process.env.GEMINI_API_KEY || '',
  gemini_model: process.env.GEMINI_MODEL || 'gemma-4-26b-a4b-it',
  groq_api_key: process.env.GROQ_API_KEY || '',
  groq_model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
  groq_daily_limit: 900,             // free tier ~1000 req/day on this model; 0 = rely on 429s
  cerebras_api_key: process.env.CEREBRAS_API_KEY || '',
  cerebras_model: process.env.CEREBRAS_MODEL || 'llama3.1-8b',
  cerebras_daily_limit: 0,           // 0 = rely on Cerebras' 429s
  mistral_api_key: process.env.MISTRAL_API_KEY || '',
  mistral_model: process.env.MISTRAL_MODEL || 'mistral-small-latest',
  mistral_daily_limit: 0,            // 0 = rely on Mistral's 429s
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
  registration_open: true,           // legacy switch, kept in sync with registration_mode (open|invite -> true, closed -> false)
  registration_mode: 'open',         // 'open' | 'invite' (needs an invite code) | 'closed'
  blocklist: [],                     // [{id, pattern, isRegex, action:'flag'|'block', severity}] (validated in routes/admin.js)
  maintenance_mode: false,           // non-admin API requests get 503 while on
  maintenance_message: '',           // shown on the maintenance screen (<= 300 chars)
  app_name: 'SillyChat',             // branding (<= 40 chars)
  accent_color: '',                  // '#rrggbb' or '' for the default accent
  welcome_message: '',               // shown to new users (<= 500 chars)
  announcement_starts_at: null,      // ms epoch or null: announcement is only public inside [starts, ends)
  announcement_ends_at: null,        // ms epoch or null
  public_notice: { text: '', on: false }, // ---- announcements ---- login-page notice {text, on} (kept in memory too, see getPublicNotice)
  cf_analytics_token: '',            // Cloudflare analytics token (worker only; unused on Node). Write-only.
  klipy_api_key: '',                 // KLIPY GIF key (write-only; env fallback KLIPY_API_KEY). Never returned.
  gifs_enabled: true,                // effective only when a KLIPY key is set
  // ---- image scan ---- AI check of sent photos (image-scan.js; manage_ai). On Node the classifier is a hook (none by default).
  image_ai_scan: true,               // scan image attachments after sending (never blocks sending)
  image_ai_model: '@cf/google/gemma-4-26b-a4b-it', // vision model id (Workers AI on the worker)
  image_ai_autohide: true,           // hide the message pending review on a confident severe verdict
  image_ai_autohide_confidence: 0.85, // confidence needed to auto-hide (sexual/nudity, gore, self-harm only)
  image_ai_daily_limit: 300,         // scans per UTC day (0 = no cap)
  image_ai_usage: { day: '', count: 0 }, // internal counter (one row, one write per scan)
  // v4: roles and guardrails. role_permissions is owner-only; safety_* keys are owner-only.
  role_permissions: defaultRolePermissions(), // { admin: string[], mod: string[] } grantable keys per role (owner has all)
  safety_require_reason: true,       // ban, suspend and delete need a reason (>= 3 chars)
  safety_destructive_per_hour: 20,   // per staff actor: bans + suspensions + deletions over a rolling hour (0 = unlimited)
  safety_owner_only_delete: true,    // only the owner may delete accounts
  safety_transcript_reason: false,   // private transcripts need ?reason= (recorded in the audit)
  safety_notify_owner: true,         // owner gets staff:action for destructive actions by other staff
  allow_username_change: true,
  edit_history_visibility: 'everyone', // ---- chatfx ---- 'everyone' | 'staff' | 'off' (owner only)
  name_ai_check: true,              // ---- name holds ---- AI also checks account names (when moderation is on; manage_ai)
  deleted_retention_days: 30,       // ---- deleted retention ---- days staff can still view deleted messages (0 = keep nothing; owner only)
  spectating_enabled: true,         // ---- spectate ---- staff with spectate_conversations may watch chats live (owner only; the owner always may)
  severe_filter: true,              // built-in pre-AI slur filter (manage_blocklist)
  chat_send_limit: true, // send speed limit in DMs and groups (off = only scripts are stopped)
  spam_dupe_filter: true,           // ---- algo ---- refuse near-duplicate repeats (SimHash, 2 min window; staff exempt) (manage_blocklist)
  default_theme: 'bubblegum',        // theme for accounts set to Auto
  voice_retention_hours: 0,          // ---- media ---- 0 = keep voice messages forever; else auto-delete after N hours (max 8760)
  themes_unlock_all: false,          // everyone gets every theme without unlocking       // users may change their own username (PATCH /api/users/me)
};

const REGISTRATION_MODES = ['open', 'invite', 'closed'];

function readRaw(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return undefined;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
function writeRaw(key, value) {
  db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, JSON.stringify(value));
}

export function getSetting(key) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (!row) return SETTING_DEFAULTS[key];
  try { return JSON.parse(row.value); } catch { return row.value; }
}

/**
 * Effective registration mode. Installs that predate registration_mode only have the legacy
 * registration_open flag: false means closed, anything else means open.
 */
export function getRegistrationMode() {
  const stored = readRaw('registration_mode');
  if (REGISTRATION_MODES.includes(stored)) return stored;
  return readRaw('registration_open') === false ? 'closed' : 'open';
}

export function setSetting(key, value) {
  if (!(key in SETTING_DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  writeRaw(key, value);
  // Keep the legacy registration_open flag and registration_mode in sync (open|invite <-> true, closed <-> false).
  if (key === 'registration_mode') writeRaw('registration_open', value !== 'closed');
  if (key === 'registration_open') {
    if (value === false) writeRaw('registration_mode', 'closed');
    else if (getRegistrationMode() === 'closed') writeRaw('registration_mode', 'open');
  }
}
export function getAllSettings() {
  const out = {};
  for (const k of Object.keys(SETTING_DEFAULTS)) out[k] = getSetting(k);
  out.registration_mode = getRegistrationMode();
  out.registration_open = out.registration_mode !== 'closed';
  return out;
}
/** Settings safe to send to the admin UI: the API key is masked. */
export function getPublicSettings() {
  const s = getAllSettings();
  const k = s.openrouter_api_key || '';
  const g = s.gemini_api_key || '';
  const hint = (x) => (x ? `${x.slice(0, 6)}…${x.slice(-4)}` : '');
  const extra = {};
  for (const n of ['groq', 'cerebras', 'mistral']) {
    extra[`${n}_api_key`] = undefined;
    extra[`${n}_key_set`] = !!s[`${n}_api_key`];
    extra[`${n}_key_hint`] = hint(s[`${n}_api_key`] || '');
  }
  return {
    ...s, openrouter_api_key: undefined, gemini_api_key: undefined, klipy_api_key: undefined, cf_analytics_token: undefined, ai_usage: undefined,
    image_ai_usage: undefined, // ---- image scan ----
    image_ai_scanned_today: s.image_ai_usage?.day === new Date().toISOString().slice(0, 10) ? Number(s.image_ai_usage.count) || 0 : 0,
    ...extra,
    openrouter_key_set: !!k, openrouter_key_hint: hint(k), gemini_key_set: !!g, gemini_key_hint: hint(g),
    // KLIPY: the hint shows only the last 4 characters (the key may come from the env fallback).
    cf_analytics_key_set: !!s.cf_analytics_token, cf_analytics_key_hint: s.cf_analytics_token ? `…${s.cf_analytics_token.slice(-4)}` : '',
    klipy_key_set: !!(s.klipy_api_key || process.env.KLIPY_API_KEY),
    klipy_key_hint: s.klipy_api_key ? `…${s.klipy_api_key.slice(-4)}` : (process.env.KLIPY_API_KEY ? `…${process.env.KLIPY_API_KEY.slice(-4)}` : ''),
  };
}
/** The announcement text if it is inside its schedule window (null bounds = unbounded), else ''. */
export function activeAnnouncement(t = Date.now()) {
  const text = getSetting('announcement') || '';
  if (!text) return '';
  const starts = getSetting('announcement_starts_at');
  const ends = getSetting('announcement_ends_at');
  if (starts != null && t < starts) return '';
  if (ends != null && t >= ends) return '';
  return text;
}
// ---- announcements ---- The login-page notice. Node has no Durable Object, so it is kept in memory and in a settings row.
let publicNotice = null;
export function getPublicNotice() {
  if (!publicNotice) {
    const v = getSetting('public_notice');
    publicNotice = { text: String(v?.text ?? ''), on: !!v?.on };
  }
  return publicNotice;
}
export function setPublicNotice(v) {
  publicNotice = { text: String(v.text ?? '').slice(0, 300), on: !!v.on };
  setSetting('public_notice', publicNotice);
  return publicNotice;
}

export function audit(adminId, action, targetType = null, targetId = null, details = {}) {
  db.prepare('INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)')
    .run(adminId, action, targetType, targetId, JSON.stringify(details), Date.now());
}
