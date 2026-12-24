import { cached } from './kv-cache';
import type { Env, UserRow } from './env';
import { all, first, run } from './db';
import { getAllSettings } from './settings';

// Theme catalog and unlock rules. Mirrors server/src/themes.js; palettes live in client/src/themes.css.
// 'all' is Ultra's requirement: every other achievement (see achieved/progressOf). Mirrored in server/src/themes.js.
type Req = { stat: 'messages' | 'reactions' | 'people' | 'groups' | 'replies' | 'gifs' | 'days' | 'all' | 'shop'; count: number; label: string };
export const THEMES: { id: string; name: string; req: Req | null; achievement?: { title: string; emoji: string } }[] = [
  { id: 'bubblegum', name: 'Bubblegum', req: null },
  { id: 'ocean', name: 'Ocean', req: null },
  { id: 'forest', name: 'Forest', req: null },
  { id: 'sunset', name: 'Sunset', req: { stat: 'messages', count: 50, label: 'Send 50 messages' }, achievement: { title: 'Warming Up', emoji: '🌇' } },
  { id: 'retro', name: 'Retro', req: { stat: 'reactions', count: 25, label: 'React to 25 messages' }, achievement: { title: 'Reaction Rookie', emoji: '👾' } },
  { id: 'aurora', name: 'Aurora', req: { stat: 'people', count: 10, label: 'Chat with 10 different people' }, achievement: { title: 'Social Spark', emoji: '🌌' } },
  { id: 'mono', name: 'Mono', req: { stat: 'groups', count: 3, label: 'Start 3 group chats' }, achievement: { title: 'Group Starter', emoji: '🎞️' } },
  { id: 'royal', name: 'Royal', req: { stat: 'days', count: 14, label: 'Be a member for 14 days' }, achievement: { title: 'Loyal Subject', emoji: '👑' } },
  { id: 'neon', name: 'Neon Night', req: { stat: 'messages', count: 500, label: 'Send 500 messages' }, achievement: { title: 'Night Owl', emoji: '🌃' } },
  { id: 'matcha', name: 'Matcha', req: null },
  // 1.5 additions (free).
  { id: 'mint', name: 'Mint', req: null },
  { id: 'citrus', name: 'Citrus', req: null },
  { id: 'cocoa', name: 'Cocoa', req: null },
  { id: 'grape', name: 'Grape Soda', req: null },
  // 1.7 shop themes: only with credits (or a staff gift). Not achievements, so ULTRA does not need them.
  { id: 'sakura', name: 'Sakura', req: { stat: 'shop', count: 200, label: '200 credits' } },
  { id: 'blueberry', name: 'Blueberry', req: { stat: 'shop', count: 200, label: '200 credits' } },
  { id: 'lava', name: 'Lava Lamp', req: { stat: 'shop', count: 300, label: '300 credits' } },
  { id: 'vapor', name: 'Vaporwave', req: { stat: 'shop', count: 400, label: '400 credits' } },
  { id: 'noir', name: 'Noir', req: { stat: 'shop', count: 400, label: '400 credits' } },
  { id: 'prism', name: 'Prism', req: { stat: 'shop', count: 600, label: '600 credits' } },
  // ULTRA effects: live scenes over any theme, bought one at a time. 'ultra' itself (Liquid Chrome) is the last entry.
  { id: 'ultra-aurora', name: 'Satin', req: { stat: 'shop', count: 1500, label: '1500 credits' } },
  { id: 'ultra-stardust', name: 'Stardust', req: { stat: 'shop', count: 1500, label: '1500 credits' } },
  { id: 'ultra-parallax', name: 'Brushed Metal', req: { stat: 'shop', count: 2000, label: '2000 credits' } },
  { id: 'lagoon', name: 'Lagoon', req: { stat: 'messages', count: 100, label: 'Send 100 messages' }, achievement: { title: 'Chatterbox', emoji: '🐠' } },
  { id: 'cherry', name: 'Cherry Soda', req: { stat: 'reactions', count: 100, label: 'React to 100 messages' }, achievement: { title: 'Reaction Machine', emoji: '🍒' } },
  { id: 'candy', name: 'Candy Floss', req: { stat: 'people', count: 25, label: 'Chat with 25 different people' }, achievement: { title: 'Social Butterfly', emoji: '🦋' } },
  { id: 'space', name: 'Space', req: { stat: 'messages', count: 1000, label: 'Send 1000 messages' }, achievement: { title: 'Cosmic Chatter', emoji: '🚀' } },
  { id: 'ember', name: 'Ember', req: { stat: 'days', count: 30, label: 'Be a member for 30 days' }, achievement: { title: 'Keeper of the Flame', emoji: '🔥' } },
  { id: 'peach', name: 'Peach Fuzz', req: { stat: 'messages', count: 10, label: 'Send 10 messages' }, achievement: { title: 'Icebreaker', emoji: '🍑' } },
  { id: 'glacier', name: 'Glacier', req: { stat: 'replies', count: 25, label: 'Send 25 replies' }, achievement: { title: 'Thread Puller', emoji: '🧊' } },
  { id: 'lavender', name: 'Lavender Haze', req: { stat: 'gifs', count: 10, label: 'Send 10 GIFs' }, achievement: { title: 'GIF Goblin', emoji: '🪄' } },
  { id: 'midnight', name: 'Midnight Ink', req: { stat: 'messages', count: 250, label: 'Send 250 messages' }, achievement: { title: 'Ink Slinger', emoji: '🖋️' } },
  { id: 'golden', name: 'Golden Hour', req: { stat: 'days', count: 60, label: 'Be a member for 60 days' }, achievement: { title: 'Long Shadows', emoji: '🌅' } },
  { id: 'deepsea', name: 'Deep Sea', req: { stat: 'messages', count: 2500, label: 'Send 2500 messages' }, achievement: { title: 'Abyssal Orator', emoji: '🐙' } },
  // count = number of other achievements (themes with a stat req). Keep in sync; server/test/ultra-theme.test.js checks it.
  { id: 'ultra', name: 'ULTRA', req: { stat: 'all', count: 17, label: 'Unlock every other achievement' }, achievement: { title: 'Ascended', emoji: '💎' } },
];
export const THEME_IDS = THEMES.map((t) => t.id);
type Theme = (typeof THEMES)[number];

/** The achievements Ultra ('all') needs: every other theme with a stat requirement. Free themes and Ultra itself are excluded. */
const otherAchievements = (id: string) => THEMES.filter((t) => t.req && t.req.stat !== 'all' && t.req.stat !== 'shop' && t.id !== id);

/** Which theme entry unlocks each ULTRA scene (prefs.ultra). */
export const ULTRA_SCENES: Record<string, string> = { liquid: 'ultra', aurora: 'ultra-aurora', particles: 'ultra-stardust', parallax: 'ultra-parallax' };
export const ULTRA_PRICE = 2500;
export const isUltraEffect = (id: string) => id.startsWith('ultra-');
/** ULTRA costs credits: earning every achievement still pays credits, but only buying it or a staff gift unlocks it. A gift of 'ultra' covers all four. */
const has = (t: Theme, stats: Record<string, number>, granted: string[], owned: string[]) => owned.includes(t.id)
  || (t.id === 'ultra' || isUltraEffect(t.id) ? granted.includes(t.id) || granted.includes('ultra') : achieved(t, stats, granted));

/** What a theme costs in credits; null = free. */
export const themePrice = (t: Theme): number | null => {
  if (!t.req) return null;
  if (t.req.stat === 'all') return ULTRA_PRICE;
  if (t.req.stat === 'shop') return t.req.count;
  return (t.req.stat === 'messages' && t.req.count >= 500) || (t.req.stat === 'days' && t.req.count >= 30) ? 300 : 150;
};

/** Has the user earned this theme? A staff grant counts; stats are checked against the count. */
export function achieved(t: Theme, stats: Record<string, number>, granted: string[]): boolean {
  if (!t.req) return true;
  if (granted.includes(t.id)) return true;
  if (t.req.stat === 'all') return otherAchievements(t.id).every((o) => achieved(o, stats, granted));
  return (stats[t.req.stat] ?? -1) >= t.req.count;
}

/** Progress toward the requirement (null for free themes). Ultra counts the other achievements met. */
export function progressOf(t: Theme, stats: Record<string, number>, granted: string[]): number | null {
  if (!t.req) return null;
  if (granted.includes(t.id)) return t.req.count;
  if (t.req.stat === 'shop') return null;
  if (t.req.stat === 'all') return otherAchievements(t.id).filter((o) => achieved(o, stats, granted)).length;
  return Math.min(stats[t.req.stat], t.req.count);
}

// D1 free tier: these counts scan a user's messages, and profiles/themes ask for them often. Cached per isolate.
const STATS_TTL_MS = 5 * 60_000;
const statsCache = new Map<number, { at: number; v: Awaited<ReturnType<typeof themeStatsUncached>> }>();
// Also persisted in users.stats_json for STATS_DB_TTL_MS: other isolates read one row instead of re-counting.
const STATS_DB_TTL_MS = 3 * 3600_000;
export async function themeStats(env: Env, userId: number) {
  const hit = statsCache.get(userId);
  if (hit && Date.now() - hit.at < STATS_TTL_MS) return hit.v;
  let v: Awaited<ReturnType<typeof themeStatsUncached>> | null = null;
  try {
    const row = await first<{ stats_json: string | null }>(env.DB, 'SELECT stats_json FROM users WHERE id = ?', userId);
    const c = row?.stats_json ? JSON.parse(row.stats_json) : null;
    if (c && Date.now() - c.at < STATS_DB_TTL_MS) v = c.v;
  } catch { /* column missing or bad JSON: recount */ }
  if (!v) {
    v = await themeStatsUncached(env, userId);
    await run(env.DB, 'UPDATE users SET stats_json = ? WHERE id = ?', JSON.stringify({ at: Date.now(), v }), userId).catch(() => {});
  }
  if (statsCache.size > 5000) statsCache.clear();
  statsCache.set(userId, { at: Date.now(), v });
  return v;
}

/** All stats in one D1 query. */
async function themeStatsUncached(env: Env, userId: number) {
  const r = await first<any>(env.DB, `SELECT
    (SELECT created_at FROM users WHERE id = ?1) AS created_at,
    m.messages, m.replies, m.gifs,
    (SELECT COUNT(DISTINCT message_id) FROM reactions WHERE user_id = ?1) AS reactions,
    (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != ?1
       AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = ?1)) AS people,
    (SELECT COUNT(*) FROM conversations WHERE created_by = ?1 AND type = 'group') AS groups_n
    FROM (SELECT COUNT(*) AS messages, COALESCE(SUM(reply_to_id IS NOT NULL), 0) AS replies,
      COALESCE(SUM(attachment_url LIKE 'https://static.klipy.com/%'), 0) AS gifs
      FROM messages WHERE user_id = ?1 AND deleted_at IS NULL AND kind = 'user') m`, userId);
  return {
    messages: r?.messages ?? 0, reactions: r?.reactions ?? 0, people: r?.people ?? 0, groups: r?.groups_n ?? 0, replies: r?.replies ?? 0, gifs: r?.gifs ?? 0,
    days: r?.created_at ? Math.floor((Date.now() - r.created_at) / 86400000) : 0,
  };
}

export function parseGranted(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a.filter((x) => THEME_IDS.includes(x)) : []; } catch { return []; }
}

export async function themeState(env: Env, userId: number) {
  const [stats, s, g, bought] = await Promise.all([
    themeStats(env, userId), getAllSettings(env),
    first<{ granted_themes: string | null }>(env.DB, 'SELECT granted_themes FROM users WHERE id = ?', userId),
    all<{ ref: string }>(env.DB, "SELECT ref FROM credit_ledger WHERE user_id = ? AND kind = 'theme'", userId),
  ]);
  const owned = new Set(bought.map((b) => b.ref));
  const granted = parseGranted(g?.granted_themes);
  const unlockAll = s.themes_unlock_all === true;
  const themes = THEMES.map((t) => {
    const isGranted = !!t.req && granted.includes(t.id);
    return {
      id: t.id, name: t.name, requirement: t.req, achievement: t.achievement ?? null,
      progress: progressOf(t, stats, granted),
      unlocked: unlockAll || has(t, stats, granted, [...owned]),
      price: themePrice(t), owned: owned.has(t.id),
      granted: isGranted,
    };
  });
  const defaultTheme = THEME_IDS.includes(s.default_theme) ? s.default_theme : 'bubblegum';
  return { themes, stats, unlockAll, defaultTheme };
}

/**
 * Themes unlocked for EVERY one of the given users. One D1 query for all members (a single json_array bound
 * parameter, so no per-member params) with per-user stat subqueries and the granted_themes column.
 */
export async function themesUnlockedForAll(env: Env, userIds: number[]): Promise<Set<string>> {
  const s = await getAllSettings(env);
  if (s.themes_unlock_all === true) return new Set(THEME_IDS);
  // Cached 30 min per member set (one row read on a hit): this counts every member's messages, reactions and people.
  const ids = [...new Set(userIds)].sort((a, b) => a - b);
  let h = 0; for (const ch of ids.join(',')) h = (Math.imul(h, 31) + ch.charCodeAt(0)) | 0;
  const list = await cached(env.DB, `tfa:${ids.length}:${h >>> 0}`, 30 * 60_000, () => themesUnlockedForAllUncached(env, ids));
  return new Set(list);
}
async function themesUnlockedForAllUncached(env: Env, userIds: number[]): Promise<string[]> {
  const ok = new Set(THEME_IDS);
  const rows = await all<any>(env.DB, `SELECT u.id, u.created_at, u.granted_themes,
    (SELECT json_group_array(l.ref) FROM credit_ledger l WHERE l.user_id = u.id AND l.kind = 'theme') AS bought,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.deleted_at IS NULL AND m.kind = 'user') AS messages,
    (SELECT COUNT(DISTINCT r.message_id) FROM reactions r WHERE r.user_id = u.id) AS reactions,
    (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != u.id
       AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = u.id)) AS people,
    (SELECT COUNT(*) FROM conversations c WHERE c.created_by = u.id AND c.type = 'group') AS groups_n,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.deleted_at IS NULL AND m.kind = 'user' AND m.reply_to_id IS NOT NULL) AS replies,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.deleted_at IS NULL AND m.kind = 'user' AND m.attachment_url LIKE 'https://static.klipy.com/%') AS gifs
    FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(userIds));
  for (const r of rows) {
    const stats: Record<string, number> = { messages: r.messages, reactions: r.reactions, people: r.people, groups: r.groups_n, replies: r.replies, gifs: r.gifs, days: Math.floor((Date.now() - r.created_at) / 86400000) };
    const granted = parseGranted(r.granted_themes);
    const owned = parseGranted(r.bought);
    for (const t of THEMES) if (!has(t, stats, granted, owned)) ok.delete(t.id);
  }
  return [...ok];
}

export async function canUseTheme(env: Env, userId: number, id: string | null) {
  if (id === null) return true;
  if (!THEME_IDS.includes(id) || isUltraEffect(id)) return false; // an effect sits on top of a theme, it is not one
  return (await themeState(env, userId)).themes.find((t) => t.id === id)?.unlocked === true;
}

/** Emoji badges for achievements earned by stats or granted by staff (ignores the unlock-all switch). Two D1 queries. */
export async function earnedBadges(env: Env, userId: number): Promise<string[]> {
  const [stats, g] = await Promise.all([
    themeStats(env, userId),
    first<{ granted_themes: string | null }>(env.DB, 'SELECT granted_themes FROM users WHERE id = ?', userId),
  ]);
  const granted = parseGranted(g?.granted_themes);
  return THEMES.filter((t) => t.req && t.achievement && achieved(t, stats, granted))
    .map((t) => t.achievement!.emoji).slice(0, 12);
}

/** Whether this account may switch an ULTRA scene on. */
export async function canUseUltra(env: Env, userId: number, scene: string) {
  if (scene === 'off') return true;
  return (await themeState(env, userId)).themes.find((t) => t.id === ULTRA_SCENES[scene])?.unlocked === true;
}
