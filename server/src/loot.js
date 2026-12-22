// The item economy: free daily finds, invite-only items, a member market and sets. Mirrored in worker/src/loot.ts.
// Nothing random is ever paid for: finds are free, and on the market you see exactly what you buy.
// Credits leave through the market fee; they enter through sets, which use the items up.
import crypto from 'node:crypto';
import { db, now, tx } from './db.js';

/** cap = highest market price. It keeps a fake sale from being a way to pour credits into one account. */
export const SETS = {
  snacks: { name: 'Snacks', reward: 40, cap: 100, weight: 60, title: 'snacklord', items: { fries: ['Cold Fries', '🍟'], donut: ['Half a Donut', '🍩'], bento: ['Fancy Lunch', '🍱'], juice: ['Suspicious Juice', '🧃'] } },
  pond: { name: 'Pond', reward: 80, cap: 200, weight: 30, title: 'pondboss', items: { duck: ['Rubber Duck', '🦆'], frog: ['Damp Frog', '🐸'], turtle: ['Slow Turtle', '🐢'], swan: ['Angry Swan', '🦢'] } },
  space: { name: 'Space', reward: 200, cap: 500, weight: 10, title: 'cadet', items: { planet: ['Pocket Planet', '🪐'], rocket: ['Borrowed Rocket', '🚀'], ufo: ['Parked UFO', '🛸'], comet: ['Lost Comet', '☄️'] } },
  legends: { name: 'Legends', reward: 500, cap: 5000, weight: 0, title: 'living', items: { crown: ['Crown of Nonsense', '👑'], unicorn: ['Tax-Free Unicorn', '🦄'], dragon: ['Office Dragon', '🐉'], statue: ['Judging Statue', '🗿'] } },
};
const SET_OF = Object.fromEntries(Object.entries(SETS).flatMap(([s, d]) => Object.keys(d.items).map((i) => [i, s])));
export const lootName = (item) => { const [n, e] = SETS[SET_OF[item]].items[item]; return `${e} ${n}`; };
export const capOf = (item) => SETS[SET_OF[item]].cap;
export const FEE = 0.1;
/** What the seller gets. */
export const netOf = (price) => price - Math.max(1, Math.ceil(price * FEE));

export const CHAT_NEEDED = 5; // messages today for a find
export const FRIEND_NEEDED = 3; // messages today for an invited friend to count
export const FRIEND_MAX = 3; // extra finds a day
const LISTINGS_MAX = 20;
const DAY = 86_400_000;
const LEGENDS = Object.keys(SETS.legends.items);
const SPACE = Object.keys(SETS.space.items);
const pick = (list) => list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];
function randomFind() {
  let n = crypto.getRandomValues(new Uint32Array(1))[0] % 100;
  for (const d of Object.values(SETS)) { if (n < d.weight) return pick(Object.keys(d.items)); n -= d.weight; }
  return 'fries';
}

const all = (sql, ...p) => db.prepare(sql).all(...p);
const get = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p).changes;
const VISIBLE = `u.banned_at IS NULL AND u.name_held_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM blocks b WHERE (b.blocker_id = ?1 AND b.blocked_id = u.id) OR (b.blocker_id = u.id AND b.blocked_id = ?1))`;

function pending(me) {
  const day = Math.floor(now() / DAY), from = day * DAY;
  const sent = get(`SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE user_id = ? AND created_at >= ? AND kind = 'user' AND deleted_at IS NULL LIMIT ${CHAT_NEEDED})`, me, from).n;
  const active = Math.min(FRIEND_MAX, get(`SELECT COUNT(*) AS n FROM referrals r WHERE r.inviter_id = ? AND r.rewarded_at IS NOT NULL
    AND (SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.user_id = r.invitee_id AND m.created_at >= ? AND m.kind = 'user' AND m.deleted_at IS NULL LIMIT ${FRIEND_NEEDED})) >= ${FRIEND_NEEDED}`, me, from).n);
  const invites = all('SELECT inviter_id, invitee_id FROM referrals WHERE (inviter_id = ?1 OR invitee_id = ?1) AND rewarded_at IS NOT NULL ORDER BY rewarded_at, invitee_id', me);
  const want = [];
  if (sent >= CHAT_NEEDED) for (let i = 0; i <= active; i++) want.push({ source: `find:${me}:${day}:${i}`, item: randomFind });
  invites.filter((x) => x.inviter_id === me).forEach((x, i) => want.push({ source: `invite:${x.invitee_id}`, item: () => LEGENDS[i % LEGENDS.length] }));
  if (invites.some((x) => x.invitee_id === me)) want.push({ source: `joined:${me}`, item: () => pick(SPACE) });
  const had = new Set(all('SELECT source FROM loot WHERE source IN (SELECT value FROM json_each(?))', JSON.stringify(want.map((w) => w.source))).map((x) => x.source));
  return { sent, active, day, ready: want.filter((w) => !had.has(w.source)) };
}

export function lootState(me) {
  const p = pending(me);
  return {
    ready: p.ready.length, sent: p.sent, needed: CHAT_NEEDED, friendNeeded: FRIEND_NEEDED, friendMax: FRIEND_MAX, activeFriends: p.active, resetsAt: (p.day + 1) * DAY,
    mine: all('SELECT id, item, price FROM loot WHERE owner_id = ? ORDER BY id', me),
    sets: Object.entries(SETS).map(([id, s]) => ({ id, name: s.name, reward: s.reward, cap: s.cap, inviteOnly: s.weight === 0, items: Object.entries(s.items).map(([i, [name, emoji]]) => ({ id: i, name, emoji })) })),
    market: all(`SELECT l.id, l.item, l.price, u.id AS seller_id, u.display_name AS seller FROM loot l JOIN users u ON u.id = l.owner_id
      WHERE l.price IS NOT NULL AND ${VISIBLE} ORDER BY l.listed_at DESC LIMIT 60`, me)
      .map((m) => ({ id: m.id, item: m.item, price: m.price, seller: m.seller, mine: m.seller_id === me })),
  };
}

export function claimLoot(me) {
  const { ready, day } = pending(me);
  const found = [];
  for (const w of ready.slice(0, 20)) {
    const item = w.item();
    if (run('INSERT OR IGNORE INTO loot (owner_id, item, source, created_at) VALUES (?, ?, ?, ?)', me, item, w.source, now())) found.push(item);
  }
  if (found.length) run("DELETE FROM loot WHERE owner_id IS NULL AND created_at < ? AND source LIKE 'find:%'", (day - 2) * DAY);
  return found;
}

/** Lists an item for sale, changes its price, or takes it back (price null). */
export function sellLoot(me, id, price) {
  const it = get('SELECT item FROM loot WHERE id = ? AND owner_id = ?', id, me);
  if (!it) return 'gone';
  if (price !== null && price > capOf(it.item)) return 'price';
  if (price !== null && get('SELECT COUNT(*) AS n FROM loot WHERE owner_id = ? AND price IS NOT NULL AND id != ?', me, id).n >= LISTINGS_MAX) return 'many';
  run('UPDATE loot SET price = ?, listed_at = ? WHERE id = ?', price, price === null ? null : now(), id);
  return 'ok';
}

const pay = (user, kind, ref, amount) => run('INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, ?, ?, ?, ?)', user, kind, ref, amount, now());

export const buyLoot = (me, id, price) => tx(() => {
  const it = get(`SELECT l.item, l.owner_id FROM loot l JOIN users u ON u.id = l.owner_id WHERE l.id = ?2 AND l.price = ?3 AND l.owner_id != ?1 AND ${VISIBLE}`, me, id, price);
  if (!it) return 'gone';
  if (get('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_ledger WHERE user_id = ?', me).n < price) return 'poor';
  const mark = crypto.randomUUID(), net = netOf(price);
  run('UPDATE loot SET owner_id = ?, price = NULL, listed_at = NULL, mark = ? WHERE id = ?', me, mark, id);
  pay(me, 'buy', mark, -price); pay(it.owner_id, 'sale', mark, net);
  return { seller: it.owner_id, item: it.item, net };
});

/** Trades in one of each item in a set for credits and the set's title. The items are used up. */
export const tradeSet = (me, setId) => tx(() => {
  const s = SETS[setId], items = Object.keys(s.items);
  const rows = all('SELECT MIN(id) AS id FROM loot WHERE owner_id = ? AND price IS NULL AND item IN (SELECT value FROM json_each(?)) GROUP BY item', me, JSON.stringify(items));
  if (rows.length < items.length) return false;
  const mark = crypto.randomUUID();
  for (const x of rows) run('UPDATE loot SET owner_id = NULL, mark = ? WHERE id = ?', mark, x.id);
  pay(me, 'set', mark, s.reward); pay(me, 'title', s.title, 0);
  return true;
});
