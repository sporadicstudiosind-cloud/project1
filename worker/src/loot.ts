// The item economy: free daily finds, invite-only items, a member market and sets. Mirrored in server/src/loot.js.
// Nothing random is ever paid for: finds are free, and on the market you see exactly what you buy.
// Credits leave through the market fee; they enter through sets, which use the items up.
import type { Env } from './env';
import { all, batch, first, now, run, stmt } from './db';

type SetDef = { name: string; reward: number; cap: number; weight: number; title: string; items: Record<string, [string, string]> };
/** cap = highest market price. It keeps a fake sale from being a way to pour credits into one account. */
export const SETS: Record<string, SetDef> = {
  snacks: { name: 'Snacks', reward: 40, cap: 100, weight: 60, title: 'snacklord', items: { fries: ['Cold Fries', '🍟'], donut: ['Half a Donut', '🍩'], bento: ['Fancy Lunch', '🍱'], juice: ['Suspicious Juice', '🧃'] } },
  pond: { name: 'Pond', reward: 80, cap: 200, weight: 30, title: 'pondboss', items: { duck: ['Rubber Duck', '🦆'], frog: ['Damp Frog', '🐸'], turtle: ['Slow Turtle', '🐢'], swan: ['Angry Swan', '🦢'] } },
  space: { name: 'Space', reward: 200, cap: 500, weight: 10, title: 'cadet', items: { planet: ['Pocket Planet', '🪐'], rocket: ['Borrowed Rocket', '🚀'], ufo: ['Parked UFO', '🛸'], comet: ['Lost Comet', '☄️'] } },
  legends: { name: 'Legends', reward: 500, cap: 5000, weight: 0, title: 'living', items: { crown: ['Crown of Nonsense', '👑'], unicorn: ['Tax-Free Unicorn', '🦄'], dragon: ['Office Dragon', '🐉'], statue: ['Judging Statue', '🗿'] } },
};
const SET_OF: Record<string, string> = Object.fromEntries(Object.entries(SETS).flatMap(([s, d]) => Object.keys(d.items).map((i) => [i, s])));
export const lootName = (item: string) => { const [n, e] = SETS[SET_OF[item]].items[item]; return `${e} ${n}`; };
export const capOf = (item: string) => SETS[SET_OF[item]].cap;
export const FEE = 0.1;
/** What the seller gets. */
export const netOf = (price: number) => price - Math.max(1, Math.ceil(price * FEE));

export const CHAT_NEEDED = 5; // messages today for a find
export const FRIEND_NEEDED = 3; // messages today for an invited friend to count
export const FRIEND_MAX = 3; // extra finds a day
const LISTINGS_MAX = 20;
const DAY = 86_400_000;
const LEGENDS = Object.keys(SETS.legends.items);
const SPACE = Object.keys(SETS.space.items);
const pick = <T>(list: T[]): T => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];
function randomFind(): string {
  let n = crypto.getRandomValues(new Uint32Array(1))[0] % 100;
  for (const d of Object.values(SETS)) { if (n < d.weight) return pick(Object.keys(d.items)); n -= d.weight; }
  return 'fries';
}

/** What this person can pick up right now: today's finds, one legend per friend who became active, one space item for having been invited. */
async function pending(env: Env, me: number) {
  const day = Math.floor(now() / DAY), from = day * DAY;
  const [row, friends, invites] = await Promise.all([
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE user_id = ? AND created_at >= ? AND kind = 'user' AND deleted_at IS NULL LIMIT ${CHAT_NEEDED})`, me, from),
    first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM referrals r WHERE r.inviter_id = ? AND r.rewarded_at IS NOT NULL
      AND (SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.user_id = r.invitee_id AND m.created_at >= ? AND m.kind = 'user' AND m.deleted_at IS NULL LIMIT ${FRIEND_NEEDED})) >= ${FRIEND_NEEDED}`, me, from),
    all<{ inviter_id: number; invitee_id: number }>(env.DB, 'SELECT inviter_id, invitee_id FROM referrals WHERE (inviter_id = ?1 OR invitee_id = ?1) AND rewarded_at IS NOT NULL ORDER BY rewarded_at, invitee_id', me),
  ]);
  const sent = row?.n ?? 0, active = Math.min(FRIEND_MAX, friends?.n ?? 0);
  const want: { source: string; item: () => string }[] = [];
  if (sent >= CHAT_NEEDED) for (let i = 0; i <= active; i++) want.push({ source: `find:${me}:${day}:${i}`, item: randomFind });
  invites.filter((x) => x.inviter_id === me).forEach((x, i) => want.push({ source: `invite:${x.invitee_id}`, item: () => LEGENDS[i % LEGENDS.length] }));
  if (invites.some((x) => x.invitee_id === me)) want.push({ source: `joined:${me}`, item: () => pick(SPACE) });
  const had = new Set((await all<{ source: string }>(env.DB, 'SELECT source FROM loot WHERE source IN (SELECT value FROM json_each(?))', JSON.stringify(want.map((w) => w.source)))).map((x) => x.source));
  return { sent, active, day, ready: want.filter((w) => !had.has(w.source)) };
}

export async function lootState(env: Env, me: number) {
  const [p, mine, market] = await Promise.all([
    pending(env, me),
    all<{ id: number; item: string; price: number | null }>(env.DB, 'SELECT id, item, price FROM loot WHERE owner_id = ? ORDER BY id', me),
    all<{ id: number; item: string; price: number; seller_id: number; seller: string }>(env.DB, `SELECT l.id, l.item, l.price, u.id AS seller_id, u.display_name AS seller
      FROM loot l JOIN users u ON u.id = l.owner_id WHERE l.price IS NOT NULL AND u.banned_at IS NULL AND u.name_held_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ?1 AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?1))
      ORDER BY l.listed_at DESC LIMIT 60`, me),
  ]);
  return {
    ready: p.ready.length, sent: p.sent, needed: CHAT_NEEDED, friendNeeded: FRIEND_NEEDED, friendMax: FRIEND_MAX, activeFriends: p.active, resetsAt: (p.day + 1) * DAY,
    mine,
    sets: Object.entries(SETS).map(([id, s]) => ({ id, name: s.name, reward: s.reward, cap: s.cap, inviteOnly: s.weight === 0, items: Object.entries(s.items).map(([i, [name, emoji]]) => ({ id: i, name, emoji })) })),
    market: market.map((m) => ({ id: m.id, item: m.item, price: m.price, seller: m.seller, mine: m.seller_id === me })),
  };
}

export async function claimLoot(env: Env, me: number): Promise<string[]> {
  const { ready, day } = await pending(env, me);
  const found: string[] = [];
  for (const w of ready.slice(0, 20)) {
    const item = w.item();
    if ((await run(env.DB, 'INSERT OR IGNORE INTO loot (owner_id, item, source, created_at) VALUES (?, ?, ?, ?)', me, item, w.source, now())).changes) found.push(item);
  }
  if (found.length) await run(env.DB, "DELETE FROM loot WHERE owner_id IS NULL AND created_at < ? AND source LIKE 'find:%'", (day - 2) * DAY);
  return found;
}

/** Lists an item for sale, changes its price, or takes it back (price null). */
export async function sellLoot(env: Env, me: number, id: number, price: number | null): Promise<'ok' | 'gone' | 'price' | 'many'> {
  const it = await first<{ item: string }>(env.DB, 'SELECT item FROM loot WHERE id = ? AND owner_id = ?', id, me);
  if (!it) return 'gone';
  if (price !== null && price > capOf(it.item)) return 'price';
  if (price !== null && (await first<{ n: number }>(env.DB, 'SELECT COUNT(*) AS n FROM loot WHERE owner_id = ? AND price IS NOT NULL AND id != ?', me, id))!.n >= LISTINGS_MAX) return 'many';
  return (await run(env.DB, 'UPDATE loot SET price = ?, listed_at = ? WHERE id = ? AND owner_id = ?', price, price === null ? null : now(), id, me)).changes ? 'ok' : 'gone';
}

/** One transaction: the item moves only if it is still for sale at the price shown and the buyer can pay; the credits follow the item. */
export async function buyLoot(env: Env, me: number, id: number, price: number): Promise<{ seller: number; item: string; net: number } | 'gone' | 'poor'> {
  const it = await first<{ item: string; owner_id: number }>(env.DB, `SELECT l.item, l.owner_id FROM loot l JOIN users u ON u.id = l.owner_id WHERE l.id = ?2 AND l.price = ?3 AND l.owner_id != ?1
    AND u.banned_at IS NULL AND u.name_held_at IS NULL AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ?1 AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?1))`, me, id, price);
  if (!it) return 'gone';
  const mark = crypto.randomUUID(), t = now(), net = netOf(price);
  const pay = 'INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) SELECT ?1, ?2, ?3, ?4, ?5 WHERE EXISTS (SELECT 1 FROM loot WHERE id = ?6 AND mark = ?3)';
  const [moved] = await batch(env.DB, [
    stmt(env.DB, `UPDATE loot SET owner_id = ?1, price = NULL, listed_at = NULL, mark = ?2 WHERE id = ?3 AND price = ?4 AND owner_id = ?5
      AND (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?4`, me, mark, id, price, it.owner_id),
    stmt(env.DB, pay, me, 'buy', mark, -price, t, id),
    stmt(env.DB, pay, it.owner_id, 'sale', mark, net, t, id),
  ]);
  if (moved.meta.changes) return { seller: it.owner_id, item: it.item, net };
  return (await first(env.DB, 'SELECT 1 AS x FROM loot WHERE id = ? AND price = ? AND owner_id = ?', id, price, it.owner_id)) ? 'poor' : 'gone';
}

/** Trades in one of each item in a set for credits and the set's title. The items are used up. */
export async function tradeSet(env: Env, me: number, setId: string): Promise<boolean> {
  const s = SETS[setId], items = Object.keys(s.items);
  const rows = await all<{ id: number }>(env.DB, 'SELECT MIN(id) AS id FROM loot WHERE owner_id = ? AND price IS NULL AND item IN (SELECT value FROM json_each(?)) GROUP BY item', me, JSON.stringify(items));
  if (rows.length < items.length) return false;
  const ids = JSON.stringify(rows.map((x) => x.id)), mark = crypto.randomUUID(), t = now();
  const all4 = `(SELECT COUNT(*) FROM loot WHERE id IN (SELECT value FROM json_each(?5)) AND mark = ?6) = ${items.length}`;
  const pay = `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) SELECT ?1, ?2, ?3, ?7, ?4 WHERE ${all4}`;
  const [used] = await batch(env.DB, [
    stmt(env.DB, `UPDATE loot SET owner_id = NULL, mark = ?1 WHERE id IN (SELECT value FROM json_each(?2)) AND owner_id = ?3 AND price IS NULL
      AND (SELECT COUNT(*) FROM loot x WHERE x.id IN (SELECT value FROM json_each(?2)) AND x.owner_id = ?3 AND x.price IS NULL) = ${items.length}`, mark, ids, me),
    stmt(env.DB, pay, me, 'set', mark, t, ids, mark, s.reward),
    stmt(env.DB, pay, me, 'title', s.title, t, ids, mark, 0),
  ]);
  return used.meta.changes === items.length;
}
