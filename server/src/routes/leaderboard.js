import { Router } from 'express';
import { requireAuth } from '../middleware.js';
import { toPublicUser } from '../serialize.js';
import { leaderboardRanking } from '../themes.js';

// ---- prefs ---- GET /api/leaderboard -> top 25 by achievements earned, then messages. Banned and staff-hidden users are excluded.
const router = Router();
router.use(requireAuth);

router.get('/', (req, res) => {
  const ranked = leaderboardRanking().filter((e) => !e.hidden);
  const entries = ranked.slice(0, 25).map((e) => ({ user: toPublicUser(e.row), achievements: e.achievements, badges: e.badges, messages: e.messages }));
  const idx = ranked.findIndex((e) => e.row.id === req.user.id);
  let me = { rank: idx >= 0 ? idx + 1 : null, achievements: idx >= 0 ? ranked[idx].achievements : 0 };
  if (idx < 0) me.achievements = leaderboardRanking().find((e) => e.row.id === req.user.id)?.achievements ?? 0;
  res.json({ entries, me });
});

export default router;
