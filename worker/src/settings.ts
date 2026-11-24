import type { Env } from './env';
import { first, all, run } from './db';

// Same keys and defaults as server/src/settings.js, plus `workers_ai_*` for Cloudflare's built-in AI.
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
  registration_open: true,
  ai_usage: {} as Record<string, { day: string; count: number }>,
};
export type Settings = typeof SETTING_DEFAULTS;
export type SettingKey = keyof Settings;
const SECRET_KEYS = ['openrouter_api_key', 'gemini_api_key'] as const;

/** Load all settings in one query. Env secrets fill in API keys that weren't set in the admin UI. */
export async function getAllSettings(env: Env): Promise<Settings> {
  const rows = await all<{ key: string; value: string }>(env.DB, 'SELECT key, value FROM settings');
  const s: any = { ...SETTING_DEFAULTS, ai_usage: {} };
  for (const r of rows) if (r.key in SETTING_DEFAULTS) { try { s[r.key] = JSON.parse(r.value); } catch { s[r.key] = r.value; } }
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
export async function getPublicSettings(env: Env) {
  const s = await getAllSettings(env);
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
export async function audit(env: Env, adminId: number | null, action: string, targetType: string | null = null, targetId: number | null = null, details: unknown = {}) {
  await run(env.DB, 'INSERT INTO audit_log(admin_id, action, target_type, target_id, details, created_at) VALUES (?,?,?,?,?,?)',
    adminId, action, targetType, targetId, JSON.stringify(details), Date.now());
}
export const hasAdmin = async (env: Env) => !!(await first(env.DB, "SELECT 1 AS x FROM users WHERE role = 'admin'"));
