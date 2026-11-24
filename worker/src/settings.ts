import type { Env } from './env';
import { first, all, run } from './db';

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
  moderation_provider: 'workers_ai' as 'workers_ai' | 'openrouter' | 'gemini', // primary
  moderation_fallback: true,
  workers_ai_model: '@cf/google/gemma-4-26b-a4b-it',
  workers_ai_daily_limit: 0,          // 0 = rely on Cloudflare's free daily neuron allocation errors
  gemini_api_key: '',
  gemini_model: 'gemma-4-26b-a4b-it',
  openrouter_daily_limit: 50,
  gemini_daily_limit: 0,
  openrouter_zero_retention: false,
  moderation_batch_size: 10,
  moderation_batch_wait_seconds: 5,
  moderation_mode: 'async' as 'async' | 'block',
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
};
export type Settings = typeof SETTING_DEFAULTS;
export type SettingKey = keyof Settings;
const SECRET_KEYS = ['openrouter_api_key', 'gemini_api_key'] as const;
const REGISTRATION_MODES: readonly RegistrationMode[] = ['open', 'invite', 'closed'];

/** Load all settings in one query. Env secrets fill in API keys that weren't set in the admin UI. */
export async function getAllSettings(env: Env): Promise<Settings> {
  const rows = await all<{ key: string; value: string }>(env.DB, 'SELECT key, value FROM settings');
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
  if (!s.openrouter_api_key && env.OPENROUTER_API_KEY) s.openrouter_api_key = env.OPENROUTER_API_KEY;
  if (!s.gemini_api_key && env.GEMINI_API_KEY) s.gemini_api_key = env.GEMINI_API_KEY;
  return s;
}
export async function getSetting<K extends SettingKey>(env: Env, key: K): Promise<Settings[K]> {
  return (await getAllSettings(env))[key];
}
export async function setSetting(env: Env, key: SettingKey, value: unknown) {
  if (!(key in SETTING_DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  await run(env.DB, 'INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
}
export async function getPublicSettings(env: Env, preloaded?: Settings) {
  const s = preloaded ?? (await getAllSettings(env));
  const hint = (x: string) => (x ? `${x.slice(0, 6)}…${x.slice(-4)}` : '');
  const out: any = { ...s, ai_usage: undefined };
  for (const k of SECRET_KEYS) out[k] = undefined;
  Object.assign(out, {
    openrouter_key_set: !!s.openrouter_api_key, openrouter_key_hint: hint(s.openrouter_api_key),
    gemini_key_set: !!s.gemini_api_key, gemini_key_hint: hint(s.gemini_api_key),
    workers_ai_available: !!env.AI,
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
export const hasAdmin = async (env: Env) => !!(await first(env.DB, "SELECT 1 AS x FROM users WHERE role = 'admin'"));
