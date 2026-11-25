import { db } from './db.js';
import { getSetting } from './settings.js';

// Theme catalog and unlock rules. Mirrored in worker/src/themes.ts; palettes live in client/src/themes.css.
export const THEMES = [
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

export function themeStats(userId) {
  const u = db.prepare('SELECT created_at FROM users WHERE id = ?').get(userId);
  const messages = db.prepare("SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND deleted_at IS NULL AND kind = 'user'").get(userId).n;
  const reactions = db.prepare('SELECT COUNT(DISTINCT message_id) AS n FROM reactions WHERE user_id = ?').get(userId).n;
  const people = db.prepare(`SELECT COUNT(DISTINCT b.user_id) AS n FROM conversation_members b
    WHERE b.user_id != ? AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = ?)`).get(userId, userId).n;
  const groups = db.prepare("SELECT COUNT(*) AS n FROM conversations WHERE created_by = ? AND type = 'group'").get(userId).n;
  const days = u ? Math.floor((Date.now() - u.created_at) / 86400000) : 0;
  return { messages, reactions, people, groups, days };
}

export function themeState(userId) {
  const stats = themeStats(userId);
  const unlockAll = getSetting('themes_unlock_all') === true;
  const themes = THEMES.map((t) => ({
    id: t.id, name: t.name, requirement: t.req,
    progress: t.req ? Math.min(stats[t.req.stat], t.req.count) : null,
    unlocked: unlockAll || !t.req || stats[t.req.stat] >= t.req.count,
  }));
  return { themes, stats, unlockAll, defaultTheme: defaultTheme() };
}

export function defaultTheme() {
  const d = getSetting('default_theme');
  return THEME_IDS.includes(d) ? d : 'bubblegum';
}

/** True when the user may select this theme (null = follow the site default). */
export function canUseTheme(userId, id) {
  if (id === null) return true;
  if (!THEME_IDS.includes(id)) return false;
  return themeState(userId).themes.find((t) => t.id === id)?.unlocked === true;
}
