import type { Env } from './env';
import { first, all, run } from './db';
import {
  DEFAULT_ROLE_PERMISSIONS, basePermissions, effectivePermissions, normalizeRolePermissions, type RolePermissions,
} from './permissions';
import { loadCustomRoles } from './custom-roles';

// Same keys and defaults as server/src/settings.js, plus `workers_ai_*` for Cloudflare's built-in AI.
export type RegistrationMode = 'open' | 'invite' | 'closed';
export type BlocklistEntry = {
  id: string | number; pattern: string; isRegex: boolean; action: 'flag' | 'block'; severity: 'low' | 'medium' | 'high';
};

export const MAINTENANCE_DEFAULT_MESSAGE = 'SillyChat is undergoing maintenance. Please try again soon.';

export const SETTING_DEFAULTS = {
  moderation_enabled: true,
  openrouter_api_key: '',
  moderation_model: 'google/gemma-4-26b-a4b-it:free',
  moderation_provider: 'workers_ai' as 'workers_ai' | 'openrouter' | 'gemini' | 'groq' | 'cerebras' | 'mistral' | 'github' | 'custom', // primary
  moderation_fallback: true,
  workers_ai_model: '@cf/google/gemma-4-26b-a4b-it',
  workers_ai_daily_limit: 0,          // 0 = rely on Cloudflare's free daily neuron allocation errors
  gemini_api_key: '',
  gemini_model: 'gemma-4-26b-a4b-it',
  groq_api_key: '',
  groq_model: 'llama-3.3-70b-versatile',
  groq_daily_limit: 900,              // free tier ~1000 req/day on this model; 0 = rely on 429s
  cerebras_api_key: '',
  cerebras_model: 'llama3.1-8b',
  cerebras_daily_limit: 0,            // 0 = rely on Cerebras' 429s
  mistral_api_key: '',
  mistral_model: 'mistral-small-latest',
  mistral_daily_limit: 0,             // 0 = rely on Mistral's 429s
  github_api_key: '',                 // GitHub personal access token (models:read)
  github_model: 'openai/gpt-4.1-mini',
  github_daily_limit: 0,
  custom_api_key: '',
  custom_base_url: '',                // any OpenAI-compatible https base URL (e.g. .../v1)
  custom_model: '',
  custom_daily_limit: 0,
  openrouter_daily_limit: 50,
  gemini_daily_limit: 0,
  openrouter_zero_retention: false,
  moderation_batch_size: 10,
  moderation_batch_wait_seconds: 5,
  moderation_mode: 'async' as 'async' | 'block',
  owner_override: true,               // owner skips length caps + word filters (slow mode/flood already exempt)
  chats_frozen: false,                // kill switch: only staff can send messages
  dms_locked: false,                  // kill switch: non-staff can't start or send DMs
  hide_flagged: true,
  strike_threshold: 3,
  suspension_hours: 24,
  ban_threshold: 6,
  announcement: '',
  announcement_starts_at: null as number | null,
  announcement_ends_at: null as number | null,
  // registration_mode is authoritative; registration_open is kept in sync (true <=> 'open').
  registration_open: true,
  registration_mode: 'open' as RegistrationMode,
  blocklist: [] as BlocklistEntry[],
  maintenance_mode: false,
  maintenance_message: '',
  app_name: 'SillyChat',
  accent_color: '',
  welcome_message: '',
  ai_usage: {} as Record<string, { day: string; count: number }>,
  // ---- v4: roles, guardrails, username changes ----
  role_permissions: DEFAULT_ROLE_PERMISSIONS as RolePermissions, // owner-only: which permissions admin and mod hold
  safety_require_reason: true,          // ban/suspend/delete (single or bulk) need a reason of >= 3 characters
  safety_destructive_per_hour: 20,      // per actor: bans + suspensions + deletions over a rolling hour; 0 = unlimited
  safety_owner_only_delete: true,       // only the owner may delete accounts
  safety_transcript_reason: false,      // admin transcript views need ?reason= (>= 3 characters)
  owner_approval: [] as string[],       // ---- owner powers ---- kinds of staff action that wait for the owner (approvals.ts)
  safety_notify_owner: true,            // destructive actions by others push staff:action to the owner
  allow_username_change: true,
  edit_history_visibility: 'everyone' as 'everyone' | 'staff' | 'off', // ---- chatfx ---- owner only
  name_ai_check: true,                  // ---- name holds ---- AI also checks account names (when moderation is on; manage_ai)
  deleted_retention_days: 30,           // ---- deleted retention ---- days staff can still view deleted messages (0 = keep nothing; owner only)
  spectating_enabled: true,             // ---- spectate ---- staff with spectate_conversations may watch chats live (owner only; the owner always may)
  severe_filter: true,                  // built-in pre-AI slur filter (manage_blocklist)
  chat_send_limit: true, // send speed limit in DMs and groups (off = only scripts are stopped)
  spam_dupe_filter: true,               // ---- algo ---- refuse near-duplicate repeats (SimHash, 2 min window; staff exempt) (manage_blocklist)
  default_theme: 'bubblegum',           // theme for accounts set to Auto
  voice_retention_hours: 0,             // ---- media ---- 0 = keep voice messages forever; else auto-delete after N hours (max 8760)
  themes_unlock_all: false,             // everyone gets every theme without unlocking          // users may change their own @handle (PATCH /api/users/me {username})
  cf_analytics_token: '',               // Cloudflare API token (Account Analytics: Read) for the D1 usage card. Write-only.
  klipy_api_key: '',                    // KLIPY GIF key (write-only; env fallback KLIPY_API_KEY). Never returned.
  gifs_enabled: true,                   // effective only when a KLIPY key is set
  // ---- image scan ---- AI check of sent photos (image-scan.ts; manage_ai). Needs moderation_enabled and the AI binding.
  image_ai_scan: true,                  // scan image attachments after sending (never blocks sending)
  image_ai_model: '@cf/google/gemma-4-26b-a4b-it', // Workers AI vision model (Gemma 4 accepts image_url parts)
  image_ai_autohide: true,              // hide the message pending review on a confident severe verdict
  image_ai_autohide_confidence: 0.85,   // confidence needed to auto-hide (sexual/nudity, gore, self-harm only)
  image_ai_daily_limit: 40,             // scans per UTC day (0 = no cap); vision calls are neuron-heavy, so this keeps the free allocation for text
  image_ai_usage: { day: '', count: 0 } as { day: string; count: number }, // internal counter (one row, one write per scan)
};
export type Settings = typeof SETTING_DEFAULTS;
export type SettingKey = keyof Settings;
const SECRET_KEYS = ['openrouter_api_key', 'gemini_api_key', 'groq_api_key', 'cerebras_api_key', 'mistral_api_key', 'github_api_key', 'custom_api_key', 'klipy_api_key', 'cf_analytics_token'] as const;
const REGISTRATION_MODES: readonly RegistrationMode[] = ['open', 'invite', 'closed'];

/** Load all settings in one query. Env secrets fill in API keys that weren't set in the admin UI. */
// D1 free tier (5M rows read/day): settings were read on almost every request. Cached per isolate for a few seconds;
// writes from this isolate clear it at once, other isolates see a change within SETTINGS_TTL_MS.
const SETTINGS_TTL_MS = 60_000;
let settingsCache: { at: number; rows: { key: string; value: string }[] } | null = null;
export function invalidateSettings() { settingsCache = null; }
export async function getAllSettings(env: Env): Promise<Settings> {
  const fresh = settingsCache && Date.now() - settingsCache.at < SETTINGS_TTL_MS ? settingsCache.rows : null;
  const rows = fresh ?? await all<{ key: string; value: string }>(env.DB, 'SELECT key, value FROM settings');
  if (!fresh) settingsCache = { at: Date.now(), rows };
  const s: any = { ...SETTING_DEFAULTS, ai_usage: {} };
  const stored = new Set<string>();
  for (const r of rows) {
    if (!(r.key in SETTING_DEFAULTS)) continue;
    stored.add(r.key);
    try { s[r.key] = JSON.parse(r.value); } catch { s[r.key] = r.value; }
  }
  // Databases that only have the legacy registration_open flag map onto the new mode.
  if (!stored.has('registration_mode')) s.registration_mode = s.registration_open === false ? 'closed' : 'open';
  if (!REGISTRATION_MODES.includes(s.registration_mode)) s.registration_mode = 'open';
  s.registration_open = s.registration_mode === 'open';
  if (!Array.isArray(s.blocklist)) s.blocklist = [];
  s.role_permissions = normalizeRolePermissions(s.role_permissions);
  if (!s.openrouter_api_key && env.OPENROUTER_API_KEY) s.openrouter_api_key = env.OPENROUTER_API_KEY;
  if (!s.gemini_api_key && env.GEMINI_API_KEY) s.gemini_api_key = env.GEMINI_API_KEY;
  if (!s.groq_api_key && env.GROQ_API_KEY) s.groq_api_key = env.GROQ_API_KEY;
  if (!s.cerebras_api_key && env.CEREBRAS_API_KEY) s.cerebras_api_key = env.CEREBRAS_API_KEY;
  if (!s.mistral_api_key && env.MISTRAL_API_KEY) s.mistral_api_key = env.MISTRAL_API_KEY;
  if (!s.klipy_api_key && env.KLIPY_API_KEY) s.klipy_api_key = env.KLIPY_API_KEY;
  return s;
}
export async function getSetting<K extends SettingKey>(env: Env, key: K): Promise<Settings[K]> {
  return (await getAllSettings(env))[key];
}
export async function setSetting(env: Env, key: SettingKey, value: unknown) {
  invalidateSettings();
  if (!(key in SETTING_DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  await run(env.DB, 'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
export async function getPublicSettings(env: Env, preloaded?: Settings) {
  const s = preloaded ?? (await getAllSettings(env));
  const hint = (x: string) => {
    const ks = String(x || '').split(/[\s,]+/).filter(Boolean);
    if (!ks.length) return '';
    return ks.length > 1 ? `${ks.length} keys · ${ks.map((k) => `…${k.slice(-4)}`).join(' ')}` : `${ks[0].slice(0, 6)}…${ks[0].slice(-4)}`;
  };
  const out: any = { ...s, ai_usage: undefined, image_ai_usage: undefined };
  for (const k of SECRET_KEYS) out[k] = undefined;
  Object.assign(out, {
    openrouter_key_set: !!s.openrouter_api_key, openrouter_key_hint: hint(s.openrouter_api_key),
    gemini_key_set: !!s.gemini_api_key, gemini_key_hint: hint(s.gemini_api_key),
    groq_key_set: !!s.groq_api_key, groq_key_hint: hint(s.groq_api_key),
    cerebras_key_set: !!s.cerebras_api_key, cerebras_key_hint: hint(s.cerebras_api_key),
    mistral_key_set: !!s.mistral_api_key, mistral_key_hint: hint(s.mistral_api_key),
    github_key_set: !!s.github_api_key, github_key_hint: hint(s.github_api_key),
    custom_key_set: !!s.custom_api_key, custom_key_hint: hint(s.custom_api_key),
    // KLIPY: last 4 characters only in the hint.
    klipy_key_set: !!s.klipy_api_key, klipy_key_hint: s.klipy_api_key ? `…${s.klipy_api_key.slice(-4)}` : '',
    cf_analytics_key_set: !!s.cf_analytics_token, cf_analytics_key_hint: s.cf_analytics_token ? `…${s.cf_analytics_token.slice(-4)}` : '',
    workers_ai_available: !!env.AI,
    image_ai_scanned_today: s.image_ai_usage?.day === new Date().toISOString().slice(0, 10) ? Number(s.image_ai_usage.count) || 0 : 0, // ---- image scan ----
  });
  return out;
}

/** True while the scheduled announcement window (ms bounds, null = open) contains `t`. */
export function announcementWindowOpen(s: Pick<Settings, 'announcement_starts_at' | 'announcement_ends_at'>, t = Date.now()) {
  const a = s.announcement_starts_at;
  const b = s.announcement_ends_at;
  return (a == null || t >= a) && (b == null || t <= b);
}

/** Maintenance state as served to clients: `{on, message}`. */
export function maintenanceOf(s: Pick<Settings, 'maintenance_mode' | 'maintenance_message'>) {
  return { on: s.maintenance_mode === true, message: s.maintenance_message || MAINTENANCE_DEFAULT_MESSAGE };
}

export async function audit(env: Env, adminId: number | null, action: string, targetType: string | null = null, targetId: number | null = null, details: unknown = {}) {
  await run(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    adminId, action, targetType, targetId, JSON.stringify(details), Date.now());
}
/** True when an owner account exists (the instance always has exactly one once the v4 migration has run). */
export const hasOwner = async (env: Env) => !!(await first(env.DB, "SELECT 1 AS x FROM users WHERE role = 'owner'"));

/** The stored role_permissions (normalized). One single-key query. */
export async function rolePermissionsOf(env: Env): Promise<RolePermissions> {
  const row = await first<{ value: string }>(env.DB, "SELECT value FROM settings WHERE key = 'role_permissions'");
  if (!row) return DEFAULT_ROLE_PERMISSIONS;
  let parsed: unknown = null;
  try { parsed = JSON.parse(row.value); } catch { parsed = null; }
  return normalizeRolePermissions(parsed);
}
/** Base-role permissions. Only admin and mod depend on the stored lists, so the owner and plain users cost no query. */
export async function basePermissionsFor(env: Env, role: string | null | undefined): Promise<string[]> {
  if (role === 'admin' || role === 'mod' || role === 'trial') return basePermissions(role, await rolePermissionsOf(env));
  return basePermissions(role);
}
/**
 * Effective permissions of a user: base role plus custom roles. The custom roles come from the row's custom_roles_json
 * column (requireAuth and the user queries that matter select it); a row without it costs one extra query.
 */
export async function permissionsFor(env: Env, user: { id: number; role: string }): Promise<string[]> {
  if (user.role === 'owner') return effectivePermissions('owner');
  const [rp] = await Promise.all([
    user.role === 'admin' || user.role === 'mod' || user.role === 'trial' ? rolePermissionsOf(env) : Promise.resolve(DEFAULT_ROLE_PERMISSIONS),
    loadCustomRoles(env.DB, user),
  ]);
  return effectivePermissions(user.role, rp, user);
}
