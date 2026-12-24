import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { all } from '../db';
import { cached } from '../kv-cache';
import { online, requireAuth } from '../http';
import { toPublicUser } from '../serialize';
import { crCol } from '../custom-roles';
import { THEMES } from '../themes';
import { CREDIT_GOALS, INVITE_GOALS } from '../referrals';

// The parts of Home that are not already in the browser: #general highlights, what is happening on SillyChat, and
// pictures from the viewer's own chats. What everyone shares is worked out once per half hour / 10 minutes and kept as
// ids only: names, text and pictures are read fresh, so something deleted, hidden or blocked never shows from a cache.
const r = new Hono<AppEnv>();
const DAY = 86_400_000;
const PARTS = ['general', 'happening', 'photos'] as const;
const BADGES = new Map<string, { title: string; emoji: string }>([
  ...THEMES.filter((t) => t.achievement).map((t) => [t.id, t.achievement!] as const),
  ...INVITE_GOALS.map((g) => [g.id, g] as const), ...CREDIT_GOALS.map((g) => [g.id, g] as const),
]);

type Top = { conv: number | null; ids: { id: number; reactions: number; replies: number }[] };
const topOfGeneral = (db: D1Database) => cached<Top>(db, 'home:general', 30 * 60_000, async () => {
  const gen = (await all<{ id: number }>(db, "SELECT id FROM conversations WHERE global_kind = 'general' LIMIT 1"))[0];
  if (!gen) return { conv: null, ids: [] };
  const ids = await all<Top['ids'][number]>(db, `SELECT * FROM (SELECT m.id,
      (SELECT COUNT(DISTINCT x.user_id) FROM reactions x WHERE x.message_id = m.id AND x.user_id != m.user_id) AS reactions,
      (SELECT COUNT(DISTINCT y.user_id) FROM messages y WHERE y.reply_to_id = m.id AND y.user_id != m.user_id AND y.deleted_at IS NULL) AS replies
    FROM (SELECT id, user_id FROM messages WHERE conversation_id = ?1 AND created_at > ?2 AND kind = 'user' AND deleted_at IS NULL AND hidden_at IS NULL
      ORDER BY created_at DESC LIMIT 1500) m)
    WHERE reactions + replies > 0 ORDER BY reactions + replies * 2 DESC, id DESC LIMIT 12`, gen.id, Date.now() - 5 * DAY);
  return { conv: gen.id, ids };
});

type Event = { kind: 'joined' | 'badge' | 'news'; user?: number; ref?: string; more?: number; id?: number; at: number };
const events = (db: D1Database) => cached<Event[]>(db, 'home:events', 10 * 60_000, async () => {
  const since = Date.now() - 14 * DAY;
  const open = 'u.banned_at IS NULL AND u.deleted_at IS NULL AND u.discoverable != 0';
  const [joined, badges, goals, news] = await Promise.all([
    all<Event>(db, `SELECT 'joined' AS kind, u.id AS user, u.created_at AS at FROM users u WHERE u.created_at > ? AND ${open} ORDER BY u.created_at DESC LIMIT 8`, since),
    all<Event>(db, `SELECT 'badge' AS kind, l.user_id AS user, l.ref, l.created_at AS at FROM credit_ledger l JOIN users u ON u.id = l.user_id
      WHERE l.kind = 'achievement' AND l.created_at > ? AND ${open} ORDER BY l.created_at DESC LIMIT 12`, since),
    // The day someone's earnings (never what staff handed out) first passed each credit goal.
    all<Event>(db, `SELECT 'badge' AS kind, user, ref, MIN(at) AS at FROM (SELECT l.user_id AS user, l.created_at AS at, SUM(l.amount) OVER (PARTITION BY l.user_id ORDER BY l.created_at, l.kind, l.ref) AS total
        FROM credit_ledger l JOIN users u ON u.id = l.user_id WHERE l.amount > 0 AND l.kind NOT IN ('grant', 'sale') AND ${open}) t
      JOIN (SELECT 'cr250' AS ref, 250 AS need UNION ALL SELECT 'cr500', 500 UNION ALL SELECT 'cr1000', 1000 UNION ALL SELECT 'cr2500', 2500) g ON t.total >= g.need
      GROUP BY user, ref HAVING MIN(at) > ? ORDER BY at DESC LIMIT 8`, since),
    all<Event>(db, "SELECT 'news' AS kind, id, created_at AS at FROM announcements WHERE deleted_at IS NULL AND created_at > ? ORDER BY id DESC LIMIT 3", since),
  ]);
  // One line per person: their newest badge, and how many more came with it.
  const mine = new Map<number, Event>();
  for (const b of [...badges, ...goals].sort((a, b) => b.at - a.at)) {
    const has = mine.get(b.user!);
    if (has) has.more = (has.more ?? 0) + 1; else mine.set(b.user!, b);
  }
  return [...joined, ...mine.values(), ...news].sort((a, b) => b.at - a.at).slice(0, 18);
});

r.get('/api/home/feed', requireAuth, async (c) => {
  const db = c.env.DB;
  const me = c.get('user').id;
  const want = new Set((c.req.query('want') ?? PARTS.join(',')).split(','));
  const [top, ev, media] = await Promise.all([
    want.has('general') ? topOfGeneral(db) : null,
    want.has('happening') ? events(db) : null,
    want.has('photos') ? all<any>(db, `SELECT m.id, m.conversation_id AS conv, m.user_id AS user, m.attachment_url AS url, m.attachment_type AS type, m.created_at AS at
      FROM conversation_members cm JOIN messages m ON m.id IN (SELECT x.id FROM messages x WHERE x.conversation_id = cm.conversation_id AND x.attachment_url IS NOT NULL ORDER BY x.id DESC LIMIT 6)
      WHERE cm.user_id = ? AND cm.archived = 0 AND m.deleted_at IS NULL AND m.hidden_at IS NULL AND m.attachment_type LIKE 'image/%' AND m.created_at > ? ORDER BY m.id DESC LIMIT 14`, me, Date.now() - 30 * DAY) : null,
  ]);
  const [msgs, news, blocked] = await Promise.all([
    top?.ids.length ? all<any>(db, `SELECT id, user_id AS user, body, attachment_type AS type, created_at AS at FROM messages
      WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL AND hidden_at IS NULL`, JSON.stringify(top.ids.map((x) => x.id))) : [],
    ev?.some((e) => e.kind === 'news') ? all<any>(db, 'SELECT id, title, body FROM announcements WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))', JSON.stringify(ev.filter((e) => e.kind === 'news').map((e) => e.id))) : [],
    all<{ id: number }>(db, 'SELECT blocked_id AS id FROM blocks WHERE blocker_id = ?1 UNION SELECT blocker_id FROM blocks WHERE blocked_id = ?1', me),
  ]);
  const hide = new Set(blocked.map((b) => b.id));
  const ids = [...new Set([...msgs, ...(ev ?? []), ...(media ?? [])].map((x) => x.user).filter((x): x is number => !!x && !hide.has(x)))];
  const on = await online(c);
  const people = ids.length ? await all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?)) AND u.banned_at IS NULL AND u.deleted_at IS NULL`, JSON.stringify(ids)) : [];
  const users = new Map(people.map((u) => [u.id as number, toPublicUser(u, on)] as const));
  const byId = new Map(msgs.map((m) => [m.id as number, m] as const));
  return c.json({
    general: top && { conversationId: top.conv, items: top.ids.flatMap((t) => {
      const m = byId.get(t.id); const user = m && users.get(m.user);
      return user ? [{ id: t.id, user, body: String(m.body).slice(0, 240), hasImage: String(m.type ?? '').startsWith('image/'), at: m.at, reactions: t.reactions, replies: t.replies }] : [];
    }).slice(0, 6) },
    happening: ev && ev.flatMap((e): object[] => {
      if (e.kind === 'news') { const n = news.find((x) => x.id === e.id); return n ? [{ kind: 'news', id: n.id, title: n.title || String(n.body).slice(0, 80), at: e.at }] : []; }
      const user = users.get(e.user!); const badge = e.ref ? BADGES.get(e.ref) : null;
      if (!user || (e.kind === 'badge' && !badge)) return [];
      return [{ kind: e.kind, user, at: e.at, ...(badge ? { badge: { title: badge.title, emoji: badge.emoji, more: e.more ?? 0 } } : {}) }];
    }).slice(0, 8),
    photos: media && media.filter((m) => users.has(m.user)).slice(0, 10).map((m) => ({ id: m.id, conversationId: m.conv, user: users.get(m.user), url: m.url, type: m.type, at: m.at })),
  });
});

export default r;
