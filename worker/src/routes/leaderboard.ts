import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth, online } from '../http';
import { toPublicUser } from '../serialize';
import { leaderboardRanking } from '../themes';

// ---- prefs ---- GET /api/leaderboard -> top 25 by achievements earned, then messages. Banned and staff-hidden users are excluded.
const r = new Hono<AppEnv>();
r.use('*', requireAuth);

r.get('/', async (c) => {
  const meId = c.get('user').id;
  const [all, on] = await Promise.all([leaderboardRanking(c.env), online(c)]);
  const ranked = all.filter((e) => !e.hidden);
  const entries = ranked.slice(0, 25).map((e) => ({ user: toPublicUser(e.row, on)!, achievements: e.achievements, badges: e.badges, messages: e.messages }));
  const idx = ranked.findIndex((e) => e.row.id === meId);
  const achievements = idx >= 0 ? ranked[idx].achievements : (all.find((e) => e.row.id === meId)?.achievements ?? 0);
  return c.json({ entries, me: { rank: idx >= 0 ? idx + 1 : null, achievements } });
});

export default r;
