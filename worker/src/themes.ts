import type { Env } from './env';
import { first } from './db';
import { getAllSettings } from './settings';

// Theme catalog and unlock rules. Mirrors server/src/themes.js; palettes live in client/src/themes.css.
type Req = { stat: 'messages' | 'reactions' | 'people' | 'groups' | 'days'; count: number; label: string };
export const THEMES: { id: string; name: string; req: Req | null }[] = [
  { id: 'bubblegum', name: 'Bubblegum', req: null },
  { id: 'ocean', name: 'Ocean', req: null },
  { id: 'forest', name: 'Forest', req: null },
  { id: 'sunset', name: 'Sunset', req: { stat: 'messages', count: 50, label: 'Send 50 messages' } },
  { id: 'retro', name: 'Retro', req: { stat: 'reactions', count: 25, label: 'React to 25 messages' } },
  { id: 'aurora', name: 'Aurora', req: { stat: 'people', count: 10, label: 'Chat with 10 different people' } },
  { id: 'mono', name: 'Mono', req: { stat: 'groups', count: 3, label: 'Start 3 group chats' } },
  { id: 'royal', name: 'Royal', req: { stat: 'days', count: 14, label: 'Be a member for 14 days' } },
  { id: 'neon', name: 'Neon Night', req: { stat: 'messages', count: 500, label: 'Send 500 messages' } },
];
export const THEME_IDS = THEMES.map((t) => t.id);

/** All stats in one D1 query. */
export async function themeStats(env: Env, userId: number) {
  const r = await first<any>(env.DB, `SELECT
    (SELECT created_at FROM users WHERE id = ?1) AS created_at,
    (SELECT COUNT(*) FROM messages WHERE user_id = ?1 AND deleted_at IS NULL AND kind = 'user') AS messages,
    (SELECT COUNT(DISTINCT message_id) FROM reactions WHERE user_id = ?1) AS reactions,
    (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != ?1
       AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = ?1)) AS people,
    (SELECT COUNT(*) FROM conversations WHERE created_by = ?1 AND type = 'group') AS groups_n`, userId);
  return {
    messages: r?.messages ?? 0, reactions: r?.reactions ?? 0, people: r?.people ?? 0, groups: r?.groups_n ?? 0,
    days: r?.created_at ? Math.floor((Date.now() - r.created_at) / 86400000) : 0,
  };
}

export async function themeState(env: Env, userId: number) {
  const [stats, s] = await Promise.all([themeStats(env, userId), getAllSettings(env)]);
  const unlockAll = s.themes_unlock_all === true;
  const themes = THEMES.map((t) => ({
    id: t.id, name: t.name, requirement: t.req,
    progress: t.req ? Math.min(stats[t.req.stat], t.req.count) : null,
    unlocked: unlockAll || !t.req || stats[t.req.stat] >= t.req.count,
  }));
  const defaultTheme = THEME_IDS.includes(s.default_theme) ? s.default_theme : 'bubblegum';
  return { themes, stats, unlockAll, defaultTheme };
}

export async function canUseTheme(env: Env, userId: number, id: string | null) {
  if (id === null) return true;
  if (!THEME_IDS.includes(id)) return false;
  return (await themeState(env, userId)).themes.find((t) => t.id === id)?.unlocked === true;
}
