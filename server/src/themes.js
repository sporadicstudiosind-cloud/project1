import { db } from './db.js';
import { getSetting } from './settings.js';

// Theme catalog and unlock rules. Mirrored in worker/src/themes.ts; palettes live in client/src/themes.css.
export const THEMES = [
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
  { id: 'lagoon', name: 'Lagoon', req: { stat: 'messages', count: 100, label: 'Send 100 messages' }, achievement: { title: 'Chatterbox', emoji: '🐠' } },
  { id: 'cherry', name: 'Cherry Soda', req: { stat: 'reactions', count: 100, label: 'React to 100 messages' }, achievement: { title: 'Reaction Machine', emoji: '🍒' } },
  { id: 'candy', name: 'Candy Floss', req: { stat: 'people', count: 25, label: 'Chat with 25 different people' }, achievement: { title: 'Social Butterfly', emoji: '🦋' } },
  { id: 'space', name: 'Space', req: { stat: 'messages', count: 1000, label: 'Send 1000 messages' }, achievement: { title: 'Cosmic Chatter', emoji: '🚀' } },
  { id: 'ember', name: 'Ember', req: { stat: 'days', count: 30, label: 'Be a member for 30 days' }, achievement: { title: 'Keeper of the Flame', emoji: '🔥' } },
];
export const THEME_IDS = THEMES.map((t) => t.id);

export function parseGranted(raw) {
  if (!raw) return [];
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a.filter((x) => THEME_IDS.includes(x)) : []; } catch { return []; }
}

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

export function grantedThemes(userId) {
  return parseGranted(db.prepare('SELECT granted_themes FROM users WHERE id = ?').get(userId)?.granted_themes);
}

export function themeState(userId) {
  const stats = themeStats(userId);
  const granted = grantedThemes(userId);
  const unlockAll = getSetting('themes_unlock_all') === true;
  const themes = THEMES.map((t) => {
    const isGranted = !!t.req && granted.includes(t.id);
    return {
      id: t.id, name: t.name, requirement: t.req, achievement: t.achievement ?? null,
      progress: t.req ? (isGranted ? t.req.count : Math.min(stats[t.req.stat], t.req.count)) : null,
      unlocked: unlockAll || !t.req || isGranted || stats[t.req.stat] >= t.req.count,
      granted: isGranted,
    };
  });
  return { themes, stats, unlockAll, defaultTheme: defaultTheme() };
}

/**
 * Themes unlocked for EVERY one of the given users, as a Set of ids. One query for all members (a single json_array
 * bound parameter, correlated stat subqueries per user) plus the granted_themes column.
 */
export function themesUnlockedForAll(userIds) {
  const free = THEMES.filter((t) => !t.req).map((t) => t.id);
  if (getSetting('themes_unlock_all') === true) return new Set(THEME_IDS);
  const ok = new Set(THEME_IDS);
  const rows = db.prepare(`SELECT u.id, u.created_at, u.granted_themes,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.deleted_at IS NULL AND m.kind = 'user') AS messages,
    (SELECT COUNT(DISTINCT r.message_id) FROM reactions r WHERE r.user_id = u.id) AS reactions,
    (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != u.id
       AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = u.id)) AS people,
    (SELECT COUNT(*) FROM conversations c WHERE c.created_by = u.id AND c.type = 'group') AS groups_n
    FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(userIds));
  for (const r of rows) {
    const stats = { messages: r.messages, reactions: r.reactions, people: r.people, groups: r.groups_n, days: Math.floor((Date.now() - r.created_at) / 86400000) };
    const granted = parseGranted(r.granted_themes);
    for (const t of THEMES) {
      if (t.req && !granted.includes(t.id) && stats[t.req.stat] < t.req.count) ok.delete(t.id);
    }
  }
  for (const f of free) ok.add(f);
  return ok;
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

/** Emoji badges for achievements earned by stats or granted by staff (ignores the unlock-all switch). */
export function earnedBadges(userId) {
  const stats = themeStats(userId);
  const granted = grantedThemes(userId);
  return THEMES.filter((t) => t.req && t.achievement && (granted.includes(t.id) || stats[t.req.stat] >= t.req.count))
    .map((t) => t.achievement.emoji).slice(0, 12);
}

// ---- prefs ---- Achievement leaderboard: stats for every non-banned user in ONE statement, ranked in JS.
export function leaderboardRanking() {
  const rows = db.prepare(`SELECT u.*,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id AND m.deleted_at IS NULL AND m.kind = 'user') AS stat_messages,
    (SELECT COUNT(DISTINCT r.message_id) FROM reactions r WHERE r.user_id = u.id) AS stat_reactions,
    (SELECT COUNT(DISTINCT b.user_id) FROM conversation_members b WHERE b.user_id != u.id
       AND b.conversation_id IN (SELECT DISTINCT conversation_id FROM messages WHERE user_id = u.id)) AS stat_people,
    (SELECT COUNT(*) FROM conversations c WHERE c.created_by = u.id AND c.type = 'group') AS stat_groups
    FROM users u WHERE u.banned_at IS NULL`).all();
  const now = Date.now();
  const list = rows.map((r) => {
    const stats = { messages: r.stat_messages, reactions: r.stat_reactions, people: r.stat_people, groups: r.stat_groups, days: Math.floor((now - r.created_at) / 86400000) };
    const granted = parseGranted(r.granted_themes);
    const earned = THEMES.filter((t) => t.req && t.achievement && (granted.includes(t.id) || stats[t.req.stat] >= t.req.count));
    return { row: r, hidden: r.leaderboard_hidden === 1, achievements: earned.length, badges: earned.map((t) => t.achievement.emoji).slice(0, 12), messages: r.stat_messages };
  });
  list.sort((a, b) => b.achievements - a.achievements || b.messages - a.messages || a.row.id - b.row.id);
  return list;
}
