import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { first, run } from '../db';
import { assertCanPost, body, HttpError, later, online, requireAuth, requireMember, type Ctx } from '../http';
import { ACTIVE_MESSAGES, checkGoals, GOALS, goalReward, GROUP_MAX, groupByCode, newGroupCode, systemMessage } from '../groups';
import { conversationMemberIds } from '../hub';
import { refCodeFor } from '../referrals';
import { isNameHeld, serializeConversation } from '../serialize';
import { joinMembers } from './conversations';

// Group invite links and goals. Port of server/src/routes/groups.js. Mounted before the conversations router.
const r = new Hono<AppEnv>();
const isManager = (role: string) => role === 'owner' || role === 'admin';
const convIdOf = (c: Ctx) => { const n = Number(c.req.param('id')); if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, 'Invalid id'); return n; };
async function requireGroup(c: Ctx) {
  const id = convIdOf(c);
  const { conv, member } = await requireMember(c, id);
  if (conv.type !== 'group' || conv.is_global) throw new HttpError(400, 'Only for group chats');
  return { id, conv, member };
}

// The link and the goals, for the group's own members.
r.get('/api/conversations/:id/crew', requireAuth, async (c) => {
  const me = c.get('user').id;
  const { id, conv, member } = await requireGroup(c);
  const [ref, goals] = await Promise.all([refCodeFor(c.env, me), checkGoals(c.env, id, me)]);
  return c.json({
    code: conv.invite_code ?? null, ref, canManage: isManager(member.role) || c.get('user').role === 'owner', active: goals.active, needed: ACTIVE_MESSAGES,
    goals: GOALS.map((g) => ({ people: g.people, reward: goalReward(g), reached: goals.reached.includes(g.people) })),
  });
});

// Owner or admin: turn the link on, replace it, or turn it off.
r.post('/api/conversations/:id/invite', requireAuth, async (c) => {
  const { id, conv, member } = await requireGroup(c);
  if (!isManager(member.role) && c.get('user').role !== 'owner') throw new HttpError(403, 'Owner or admin only');
  const { action } = await body(c, z.strictObject({ action: z.enum(['on', 'new', 'off']) }));
  if (action !== 'off') assertCanPost(c.get('user'));
  const code = action === 'off' ? null : action === 'on' && conv.invite_code ? conv.invite_code : newGroupCode();
  await run(c.env.DB, 'UPDATE conversations SET invite_code = ? WHERE id = ?', code, id);
  return c.json({ code });
});

// Public: what the sign-up page and the "Join?" question show. Only someone holding the link can ask.
r.get('/api/group-invites/:code', async (c) => {
  const conv = await groupByCode(c.env, c.req.param('code').toLowerCase());
  return c.json({ group: conv ? { id: conv.id, name: conv.name, members: (await conversationMemberIds(c.env, conv.id)).length } : null });
});

r.post('/api/group-invites/:code', requireAuth, async (c) => {
  const u = c.get('user');
  assertCanPost(u);
  const conv = await groupByCode(c.env, c.req.param('code').toLowerCase());
  if (!conv) throw new HttpError(404, 'That group link no longer works. Ask for a new one.');
  const before = await conversationMemberIds(c.env, conv.id);
  if (!before.includes(u.id)) {
    if (await first(c.env.DB, 'SELECT 1 AS x FROM group_bans WHERE conversation_id = ? AND user_id = ?', conv.id, u.id)) throw new HttpError(403, 'You were removed from this group, so the link does not work for you');
    if (before.length >= GROUP_MAX) throw new HttpError(409, 'This group is full');
    if (await joinMembers(c, conv, conv.id, u.id, [u.id], before)) {
      later(c, systemMessage(c.env, conv.id, u.id, `${isNameHeld(u) ? 'Someone' : u.display_name} joined with the group link`));
    }
  }
  return c.json({ conversation: await serializeConversation(c.env, conv.id, u.id, await online(c)) });
});

export default r;
