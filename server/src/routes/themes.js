import { Router } from 'express';
import { requireAuth } from '../middleware.js';
import { themeState } from '../themes.js';

const router = Router();
// GET /api/themes -> {themes:[{id,name,requirement,progress,unlocked}], stats, unlockAll, defaultTheme}
router.get('/', requireAuth, (req, res) => res.json(themeState(req.user.id)));
export default router;
