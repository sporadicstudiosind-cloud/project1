// Group invite links and group goals. Mirrored in server/src/groups.js.
import type { Env } from './env';
import { cached } from './kv-cache';
import { all, batch, first, now, run, stmt } from './db';
import { goalItem, type ItemKind } from './cosmetics';
import { conversationMemberIds, emitToUsers } from './hub';
import { serializeMessageForViewers } from './serialize';

export const GROUP_MAX = 200;
export const GROUP_CODE_RE = /^[a-z0-9]{10}$/;
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export const newGroupCode = () => [...crypto.getRandomValues(new Uint8Array(10))].map((b) => ALPHABET[b % ALPHABET.length]).join('');
export const groupByCode = (env: Env, code: string) => (GROUP_CODE_RE.test(code)
  ? first<any>(env.DB, "SELECT * FROM conversations WHERE invite_code = ? AND type = 'group' AND is_global = 0", code) : Promise.resolve(null));

/** Someone counts as active with this many messages in the group in the last 7 days. */
export const ACTIVE_MESSAGES = 3;
const WEEK = 7 * 86_400_000;
export const GOALS: { people: number; kind: ItemKind; id: string }[] = [
  { people: 3, kind: 'title', id: 'crew' }, { people: 5, kind: 'send', id: 'fireworks' },
  { people: 10, kind: 'bubble', id: 'trophy' }, { people: 20, kind: 'title', id: 'party' },
];
const LABEL: Record<string, string> = { title: 'title', send: 'send animation', bubble: 'chat bubbles' };
export const goalReward = (g: { kind: ItemKind; id: string }) => `${goalItem(g.kind, g.id).name} ${LABEL[g.kind]}`;

/** Counting reads a busy group's whole week of messages, so the answer is kept: 5 minutes for a quiet group, up to 2 hours
 *  for a very busy one (about 2 seconds per message read). */
export const activeCount = async (env: Env, convId: number) => (await cached(env.DB, `active:${convId}`,
  (v: { n: number; msgs: number }) => Math.min(7_200_000, Math.max(300_000, v.msgs * 2000)), () => countActive(env, convId))).n;
const countActive = async (env: Env, convId: number) => (await first<{ n: number; msgs: number }>(env.DB, `SELECT COALESCE(SUM(x.c >= ?), 0) AS n, COALESCE(SUM(x.c), 0) AS msgs FROM (
  SELECT COUNT(*) AS c FROM messages m JOIN conversation_members cm ON cm.conversation_id = m.conversation_id AND cm.user_id = m.user_id
  WHERE m.conversation_id = ? AND m.created_at >= ? AND m.kind = 'user' AND m.deleted_at IS NULL GROUP BY m.user_id) x`,
ACTIVE_MESSAGES, convId, now() - WEEK)) ?? { n: 0, msgs: 0 };
const reachedGoals = async (env: Env, convId: number) => (await all<{ people: number }>(env.DB, 'SELECT people FROM group_goals WHERE conversation_id = ?', convId)).map((x) => x.people);

/** Unlocks any goal the group has just reached, for everyone in it right now, and says so in the chat. `by` is any member. */
export async function checkGoals(env: Env, convId: number, by: number): Promise<{ active: number; reached: number[] }> {
  const active = await activeCount(env, convId);
  const reached = await reachedGoals(env, convId);
  for (const g of GOALS) {
    if (active < g.people || reached.includes(g.people)) continue;
    const t = now();
    // Grant first: INSERT OR IGNORE makes a retry harmless, and only the run that records the goal announces it.
    const res = await batch(env.DB, [
      stmt(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
        SELECT user_id, ?1, ?2, 0, ?3 FROM conversation_members WHERE conversation_id = ?4
          AND NOT EXISTS (SELECT 1 FROM group_goals WHERE conversation_id = ?4 AND people = ?5)`, g.kind, g.id, t, convId, g.people),
      stmt(env.DB, 'INSERT OR IGNORE INTO group_goals (conversation_id, people, reached_at) VALUES (?, ?, ?)', convId, g.people, t),
    ]);
    reached.push(g.people);
    if (res[1].meta.changes) await systemMessage(env, convId, by, `🎯 ${g.people} people were active here this week! Everyone in the group unlocked the ${goalReward(g)}`);
  }
  return { active, reached };
}

/** After a message: at most one look every 2 minutes per group and isolate, and none once every goal is done. */
const lastLook = new Map<number, number>();
export async function goalTick(env: Env, convId: number, by: number) {
  const t = now();
  if (t - (lastLook.get(convId) ?? 0) < 120_000) return;
  if (lastLook.size > 2000) lastLook.clear();
  lastLook.set(convId, t);
  const next = GOALS[(await reachedGoals(env, convId)).length];
  if (!next) { lastLook.set(convId, t + 86_400_000); return; }
  if ((await conversationMemberIds(env, convId)).length >= next.people) await checkGoals(env, convId, by);
}

export async function systemMessage(env: Env, convId: number, by: number, text: string) {
  const t = now();
  const id = (await run(env.DB, "INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, ?, ?, 'system')", convId, by, text, t)).lastInsertRowid;
  await run(env.DB, 'UPDATE conversations SET updated_at = ? WHERE id = ?', t, convId);
  const [row, viewers] = await Promise.all([
    first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', id),
    all<{ id: number; role: string }>(env.DB, 'SELECT u.id, u.role FROM conversation_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ?', convId),
  ]);
  if (row) await emitToUsers(env, viewers.map((v) => v.id), 'message:new', null, await serializeMessageForViewers(env, row, viewers, new Set()));
}
