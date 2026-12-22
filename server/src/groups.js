// Group invite links and group goals. Mirrors worker/src/groups.ts.
import crypto from 'node:crypto';
import { db, now, tx } from './db.js';
import { goalItem } from './cosmetics.js';
import { emitMessageToMembers } from './serialize.js';

export const GROUP_MAX = 200;
const GROUP_CODE_RE = /^[a-z0-9]{10}$/;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newGroupCode = () => [...crypto.randomBytes(10)].map((b) => ALPHABET[b % ALPHABET.length]).join('');
export const groupByCode = (code) => (GROUP_CODE_RE.test(code)
  ? db.prepare("SELECT * FROM conversations WHERE invite_code = ? AND type = 'group' AND is_global = 0").get(code) ?? null : null);

export const ACTIVE_MESSAGES = 3;
const WEEK = 7 * 86_400_000;
export const GOALS = [
  { people: 3, kind: 'title', id: 'crew' }, { people: 5, kind: 'send', id: 'fireworks' },
  { people: 10, kind: 'bubble', id: 'trophy' }, { people: 20, kind: 'title', id: 'party' },
];
const LABEL = { title: 'title', send: 'send animation', bubble: 'chat bubbles' };
export const goalReward = (g) => `${goalItem(g.kind, g.id).name} ${LABEL[g.kind]}`;

const activeCount = (convId) => db.prepare(`SELECT COUNT(*) AS n FROM (
  SELECT m.user_id FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = m.user_id
  WHERE m.conversation_id = ? AND m.created_at >= ? AND m.kind = 'user' AND m.deleted_at IS NULL GROUP BY m.user_id HAVING COUNT(*) >= ?)`)
  .get(convId, now() - WEEK, ACTIVE_MESSAGES).n;
const reachedGoals = (convId) => db.prepare('SELECT people FROM group_goals WHERE conversation_id = ?').all(convId).map((x) => x.people);

export function checkGoals(io, convId, by) {
  const active = activeCount(convId);
  const reached = reachedGoals(convId);
  for (const g of GOALS) {
    if (active < g.people || reached.includes(g.people)) continue;
    const t = now();
    tx(() => {
      db.prepare(`INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
        SELECT user_id, ?, ?, 0, ? FROM conversation_members WHERE conversation_id = ?`).run(g.kind, g.id, t, convId);
      db.prepare('INSERT OR IGNORE INTO group_goals (conversation_id, people, reached_at) VALUES (?, ?, ?)').run(convId, g.people, t);
    });
    reached.push(g.people);
    systemMessage(io, convId, by, `🎯 ${g.people} people were active here this week! Everyone in the group unlocked the ${goalReward(g)}`);
  }
  return { active, reached };
}

const lastLook = new Map();
export function goalTick(io, convId, by) {
  const t = now();
  if (t - (lastLook.get(convId) ?? 0) < 120_000) return;
  if (lastLook.size > 2000) lastLook.clear();
  lastLook.set(convId, t);
  if (reachedGoals(convId).length < GOALS.length) checkGoals(io, convId, by);
}

export function systemMessage(io, convId, by, text) {
  const t = now();
  const id = Number(db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')").run(convId, by, text, t).lastInsertRowid);
  db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(t, convId);
  if (io) emitMessageToMembers(io, convId, 'message:new', id);
}
