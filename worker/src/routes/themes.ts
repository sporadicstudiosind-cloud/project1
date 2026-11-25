import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireAuth } from '../http';
import { themeState } from '../themes';

const r = new Hono<AppEnv>();
r.use('*', requireAuth);
// GET /api/themes -> {themes:[{id,name,requirement,progress,unlocked}], stats, unlockAll, defaultTheme}
r.get('/', async (c) => c.json(await themeState(c.env, c.get('user').id)));
export default r;
