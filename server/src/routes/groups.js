import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { assertCanPost, HttpError, requireAuth, requireMember, validate } from '../middleware.js';
import { ACTIVE_MESSAGES, checkGoals, GOALS, goalReward, GROUP_MAX, groupByCode, newGroupCode, systemMessage } from '../groups.js';
import { refCodeFor } from '../referrals.js';
import { isNameHeld, serializeConversation } from '../serialize.js';
import { currentMemberIds, joinMembers } from './conversations.js';

// Group invite links and goals. Mirrors worker/src/routes/groups.ts. Mounted before the conversations router.
const router = Router();
const isManager = (role) => role === 'owner' || role === 'admin';
function requireGroup(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'Invalid id');
  const { conv, member } = requireMember(id, req.user.id);
  if (conv.type !== 'group' || conv.is_global) throw new HttpError(400, 'Only for group chats');
  return { id, conv, member };
}

router.get('/api/conversations/:id/crew', requireAuth, (req, res) => {
  const { id, conv, member } = requireGroup(req);
  const goals = checkGoals(req.app.get('io'), id, req.user.id);
  res.json({
    code: conv.invite_code ?? null, ref: refCodeFor(req.user.id), canManage: isManager(member.role) || req.user.role === 'owner', active: goals.active, needed: ACTIVE_MESSAGES,
    goals: GOALS.map((g) => ({ people: g.people, reward: goalReward(g), reached: goals.reached.includes(g.people) })),
  });
});

router.post('/api/conversations/:id/invite', requireAuth, validate(z.strictObject({ action: z.enum(['on', 'new', 'off']) })), (req, res) => {
  const { id, conv, member } = requireGroup(req);
  if (!isManager(member.role) && req.user.role !== 'owner') throw new HttpError(403, 'Owner or admin only');
  const { action } = req.body;
  if (action !== 'off') assertCanPost(req.user);
  const code = action === 'off' ? null : action === 'on' && conv.invite_code ? conv.invite_code : newGroupCode();
  db.prepare('UPDATE conversations SET invite_code = ? WHERE id = ?').run(code, id);
  res.json({ code });
});

router.get('/api/group-invites/:code', (req, res) => {
  const conv = groupByCode(req.params.code.toLowerCase());
  res.json({ group: conv ? { id: conv.id, name: conv.name, members: currentMemberIds(conv.id).length } : null });
});

router.post('/api/group-invites/:code', requireAuth, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  assertCanPost(u);
  const conv = groupByCode(req.params.code.toLowerCase());
  if (!conv) throw new HttpError(404, 'That group link no longer works. Ask for a new one.');
  const before = currentMemberIds(conv.id);
  if (!before.includes(u.id)) {
    if (db.prepare('SELECT 1 FROM group_bans WHERE conversation_id = ? AND user_id = ?').get(conv.id, u.id)) throw new HttpError(403, 'You were removed from this group, so the link does not work for you');
    if (before.length >= GROUP_MAX) throw new HttpError(409, 'This group is full');
    joinMembers(req, conv, conv.id, u.id, [u.id], before);
    systemMessage(req.app.get('io'), conv.id, u.id, `${isNameHeld(u) ? 'Someone' : u.display_name} joined with the group link`);
  }
  res.json({ conversation: serializeConversation(conv.id, u.id) });
});

export default router;
