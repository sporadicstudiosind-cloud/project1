import type { Env } from './env';
import { all, batch, first, now, run, stmt } from './db';
import { emitToUsers } from './hub';
import { hashDevice } from './devices';
import { itemOf, SHOP_ITEMS, type ItemKind } from './cosmetics';
import { THEMES, themePrice, themeState } from './themes';

// Member invite links and credits. Mirrored in server/src/referrals.js.
// A friend counts once they have sent NEEDED messages. That is checked when either side opens Home or Invite (no work
// on the send path). Credits live in credit_ledger; its primary key makes each reward and purchase happen only once.
export const REWARD_INVITER = 100;
export const REWARD_INVITEE = 50;
export const NEEDED = 5;
export const DAILY_MAX = 20; // paid invites per inviter per 24 h; the rest are paid later
export const EFFECT_PRICES = { glow: 50, pulse: 100, ocean: 150, ice: 200, toxic: 250, fire: 300, neon: 350, rainbow: 400, gold: 500, galaxy: 750 } as const;
export type Effect = keyof typeof EFFECT_PRICES;
/** Name colours. A custom role's name colour wins over these. */
export const NAME_COLORS: Record<string, { hex: string; price: number }> = {
  cherry: { hex: '#e11d48', price: 100 }, tangerine: { hex: '#ea580c', price: 100 }, lemon: { hex: '#ca8a04', price: 100 },
  lime: { hex: '#4d9c0f', price: 100 }, mint: { hex: '#0d9f84', price: 150 }, sky: { hex: '#0284c7', price: 150 },
  royal: { hex: '#4f46e5', price: 200 }, grape: { hex: '#9333ea', price: 200 }, bubblegum: { hex: '#db2777', price: 200 },
};
export const REF_CODE_RE = /^[a-z0-9]{4,16}$/;

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no look-alikes: i l o 0 1
const newCode = () => [...crypto.getRandomValues(new Uint8Array(7))].map((b) => ALPHABET[b % ALPHABET.length]).join('');

export async function refCodeFor(env: Env, userId: number): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const row = await first<{ ref_code: string | null }>(env.DB, 'SELECT ref_code FROM users WHERE id = ?', userId);
    if (row?.ref_code) return row.ref_code;
    if (env.VIEW_ONLY) return ''; // staff looking at someone who has none yet: nothing may be saved
    try { await run(env.DB, 'UPDATE users SET ref_code = ? WHERE id = ? AND ref_code IS NULL', newCode(), userId); } catch { /* code taken: retry */ }
  }
  throw new Error('Could not make an invite code');
}

/** The (not banned) owner of a code, or null. */
export const inviterByCode = (db: D1Database, code: string) => (REF_CODE_RE.test(code)
  ? first<any>(db, 'SELECT * FROM users WHERE ref_code = ? AND banned_at IS NULL AND deleted_at IS NULL', code) : Promise.resolve(null));

/** At sign-up, BEFORE the device is linked: a device that already has an account earns nothing. Returns the inviter. */
export async function recordReferral(env: Env, code: string, invitee: { id: number; display_name: string }, deviceId: string) {
  const inviter = await inviterByCode(env.DB, code);
  if (!inviter || inviter.id === invitee.id) return null;
  const seen = await first(env.DB, 'SELECT 1 AS x FROM device_links WHERE device_hash = ? LIMIT 1', await hashDevice(deviceId));
  await run(env.DB, 'INSERT OR IGNORE INTO referrals (invitee_id, inviter_id, eligible, created_at) VALUES (?, ?, ?, ?)', invitee.id, inviter.id, seen ? 0 : 1, now());
  return inviter as { id: number };
}

/** Pays every invite involving this user whose friend is now active. */
export async function settleReferrals(env: Env, userId: number) {
  const due = await all<{ invitee_id: number; inviter_id: number; name: string }>(env.DB, `SELECT r.invitee_id, r.inviter_id, u.display_name AS name
    FROM referrals r JOIN users u ON u.id = r.invitee_id JOIN users i ON i.id = r.inviter_id
    WHERE (r.inviter_id = ?1 OR r.invitee_id = ?1) AND r.rewarded_at IS NULL AND r.eligible = 1
      AND u.banned_at IS NULL AND u.deleted_at IS NULL AND i.banned_at IS NULL AND i.deleted_at IS NULL
      AND (SELECT COUNT(*) FROM referrals p WHERE p.inviter_id = r.inviter_id AND p.rewarded_at > ?2) < ?3
      AND (SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.user_id = r.invitee_id AND m.kind = 'user' AND m.deleted_at IS NULL LIMIT ?4)) >= ?4
    ORDER BY r.created_at LIMIT ?3`, userId, now() - 86_400_000, DAILY_MAX, NEEDED);
  if (!due.length) return;
  const t = now();
  const pay = 'INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, ?, ?, ?, ?)';
  await batch(env.DB, due.flatMap((d) => [
    stmt(env.DB, pay, d.inviter_id, 'invite', String(d.invitee_id), REWARD_INVITER, t),
    stmt(env.DB, pay, d.invitee_id, 'welcome', '1', REWARD_INVITEE, t),
    stmt(env.DB, 'UPDATE referrals SET rewarded_at = ? WHERE invitee_id = ? AND rewarded_at IS NULL', t, d.invitee_id),
  ]));
  for (const d of due) if (d.inviter_id !== userId) await emitToUsers(env, [d.inviter_id], 'referral:update', { kind: 'reward', name: d.name, credits: REWARD_INVITER });
}

/** Buys an effect with one atomic statement (balance check and spend together). True when it is owned afterwards. */
export async function buyEffect(env: Env, userId: number, effect: Effect): Promise<boolean> {
  const price = EFFECT_PRICES[effect];
  await run(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'effect', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`, userId, effect, -price, now(), price);
  return ownsEffect(env, userId, effect);
}
export const ownsEffect = async (env: Env, userId: number, effect: string) =>
  !!(await first(env.DB, "SELECT 1 AS x FROM credit_ledger WHERE user_id = ? AND kind = 'effect' AND ref = ?", userId, effect));
/** An effect the owner gave for free stays available after switching away from it. */
export const keepGift = (env: Env, userId: number, effect: string) =>
  run(env.DB, "INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'effect', ?, 0, ?)", userId, effect, now());

// ---- 1.7: achievements pay credits, credits buy themes ----
export const ACHIEVEMENT_PAY = 25;
export const ULTRA_PAY = 250;
/** Friends brought in, and lifetime credits earned (spending never lowers these). */
export const INVITE_GOALS = [
  { id: 'inv1', title: 'Plus One', emoji: '🤝', count: 1, reward: 25 },
  { id: 'inv5', title: 'Party Starter', emoji: '🎉', count: 5, reward: 150 },
  { id: 'inv10', title: 'Crowd Puller', emoji: '📣', count: 10, reward: 300 },
];
export const CREDIT_GOALS = [
  { id: 'cr250', title: 'Piggy Bank', emoji: '🐷', count: 250 },
  { id: 'cr500', title: 'High Roller', emoji: '🎲', count: 500 },
  { id: 'cr1000', title: 'Tycoon', emoji: '💰', count: 1000 },
  { id: 'cr2500', title: 'Credit Legend', emoji: '🏦', count: 2500 },
];
export type Ledger = { kind: string; ref: string; amount: number };
export const ledgerOf = (env: Env, userId: number) => all<Ledger>(env.DB, 'SELECT kind, ref, amount FROM credit_ledger WHERE user_id = ?', userId);
export const earnedOf = (l: Ledger[]) => l.reduce((n, x) => n + (x.kind === 'grant' || x.kind === 'sale' ? 0 : Math.max(0, x.amount)), 0) // credits the owner hands out can be spent, but do not rank;

/** Pays achievements not paid yet and returns the full list with progress. Only what was really earned pays (not gifts). */
export async function achievements(env: Env, userId: number) {
  let ledger = await ledgerOf(env, userId);
  const { themes, stats } = await themeState(env, userId);
  const invited = ledger.filter((l) => l.kind === 'invite').length;
  const paid = new Set(ledger.filter((l) => l.kind === 'achievement').map((l) => l.ref));
  const st = stats as Record<string, number>;
  const real = themes.filter((t) => t.achievement && t.requirement && t.requirement.stat !== 'all');
  const met = (t: (typeof themes)[number]) => (st[t.requirement!.stat] ?? -1) >= t.requirement!.count;
  const metAll = real.filter(met).length;
  const list = [
    ...INVITE_GOALS.map((g) => ({ id: g.id, title: g.title, emoji: g.emoji, label: g.count === 1 ? 'Bring in 1 friend' : `Bring in ${g.count} friends`, progress: Math.min(invited, g.count), count: g.count, reward: g.reward })),
    ...themes.filter((t) => t.achievement && t.requirement).map((t) => {
      const ultra = t.requirement!.stat === 'all';
      return { id: t.id, title: t.achievement!.title, emoji: t.achievement!.emoji, label: t.requirement!.label, count: t.requirement!.count,
        progress: ultra ? metAll : Math.min(st[t.requirement!.stat] ?? 0, t.requirement!.count), reward: ultra ? ULTRA_PAY : ACHIEVEMENT_PAY };
    }),
  ];
  const due = list.filter((a) => a.progress >= a.count && !paid.has(a.id));
  if (due.length) {
    const t = now();
    await batch(env.DB, due.map((a) => stmt(env.DB, "INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'achievement', ?, ?, ?)", userId, a.id, a.reward, t)));
    ledger = await ledgerOf(env, userId);
  }
  const earned = earnedOf(ledger);
  return {
    ledger, earned,
    list: [...list, ...CREDIT_GOALS.map((g) => ({ id: g.id, title: g.title, emoji: g.emoji, label: `Earn ${g.count} credits in total`, progress: Math.min(earned, g.count), count: g.count, reward: 0 }))]
      .map((a) => ({ ...a, done: a.progress >= a.count })),
  };
}

/** Same single-statement purchase as effects. Null = not for sale. */
export async function buyTheme(env: Env, userId: number, id: string): Promise<boolean | null> {
  const t = THEMES.find((x) => x.id === id);
  const price = t ? themePrice(t) : null;
  if (price === null) return null;
  await run(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'theme', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`, userId, id, -price, now(), price);
  return !!(await first(env.DB, "SELECT 1 AS x FROM credit_ledger WHERE user_id = ? AND kind = 'theme' AND ref = ?", userId, id));
}

/** Buys a name colour, like an effect. True when it is owned afterwards. */
export async function buyColor(env: Env, userId: number, id: string): Promise<boolean> {
  const price = NAME_COLORS[id].price;
  await run(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'color', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`, userId, id, -price, now(), price);
  return ownsColor(env, userId, id);
}
export const ownsColor = async (env: Env, userId: number, id: string) =>
  !!(await first(env.DB, "SELECT 1 AS x FROM credit_ledger WHERE user_id = ? AND kind = 'color' AND ref = ?", userId, id));

/** Owner grant (or, with a negative amount, takes credits back without going below 0). Returns the new balance, or null when refused. */
export async function grantCredits(env: Env, userId: number, amount: number): Promise<number | null> {
  const res = await env.DB.prepare(`INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'grant', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) + ?3 >= 0`).bind(userId, crypto.randomUUID(), amount, now()).run();
  if (!res.meta.changes) return null;
  return (await first<{ n: number }>(env.DB, 'SELECT SUM(amount) AS n FROM credit_ledger WHERE user_id = ?', userId))!.n;
}

export const ownsItem = async (env: Env, userId: number, kind: string, id: string) =>
  !!(await first(env.DB, 'SELECT 1 AS x FROM credit_ledger WHERE user_id = ? AND kind = ? AND ref = ?', userId, kind, id));
export async function buyItem(env: Env, userId: number, kind: ItemKind, id: string): Promise<boolean> {
  const { price, tier = 0 } = itemOf(kind, id)!;
  await run(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, ?6, ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`, userId, id, -price, now(), Math.max(price, tier), kind);
  return ownsItem(env, userId, kind, id);
}

// ---- gifts ----
export const GIFT_KINDS = ['effect', 'color', 'theme', 'title', 'bubble', 'send', 'sound'] as const;
export type GiftKind = (typeof GIFT_KINDS)[number];
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
/** Price and a name that reads well in a sentence ("the Galaxy effect"), or null when it is not for sale. */
export function giftInfo(kind: GiftKind, id: string): { price: number; label: string } | null {
  if (kind === 'effect') return Object.hasOwn(EFFECT_PRICES, id) ? { price: EFFECT_PRICES[id as Effect], label: `the ${cap(id)} picture effect` } : null;
  if (kind === 'color') return Object.hasOwn(NAME_COLORS, id) ? { price: NAME_COLORS[id].price, label: `the ${cap(id)} name colour` } : null;
  if (kind === 'theme') { const t = THEMES.find((x) => x.id === id); const price = t ? themePrice(t) : null; return t && price !== null ? { price, label: t.id.startsWith('ultra') ? `the ${t.id === 'ultra' ? 'Liquid Chrome' : t.name} ULTRA effect` : `the ${t.name} theme` } : null; }
  const x = itemOf(kind, id);
  const label = { title: (n: string) => `the title "${n}"`, bubble: (n: string) => `${n} chat bubbles`, send: (n: string) => `the ${n} send animation`, sound: (n: string) => `the ${n} sound` }[kind];
  return x && !x.goal && !x.set ? { price: x.price, label: label(x.name) } : null;
}
/** Pays and hands over in one transaction: 'ok', 'owned' (they have it) or 'poor' (not enough credits). */
export async function giveGift(env: Env, from: number, to: number, kind: GiftKind, id: string): Promise<'ok' | 'owned' | 'poor'> {
  const { price } = giftInfo(kind, id)!;
  if (await ownsItem(env, to, kind, id)) return 'owned';
  if (kind === 'effect' && (await first<{ e: string | null }>(env.DB, 'SELECT pfp_effect AS e FROM users WHERE id = ?', to))?.e === id) return 'owned';
  if (kind === 'theme' && (await themeState(env, to)).themes.find((t) => t.id === id)?.unlocked) return 'owned';
  const t = now(), ref = `${to}:${kind}:${id}`;
  const [paid] = await batch(env.DB, [
    stmt(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
      SELECT ?1, 'gift', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5
        AND NOT EXISTS (SELECT 1 FROM credit_ledger WHERE user_id = ?6 AND kind = ?7 AND ref = ?8)`, from, ref, -price, t, price, to, kind, id),
    stmt(env.DB, `INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
      SELECT ?1, ?2, ?3, 0, ?4 WHERE EXISTS (SELECT 1 FROM credit_ledger WHERE user_id = ?5 AND kind = 'gift' AND ref = ?6)`, to, kind, id, t, from, ref),
  ]);
  if (paid.meta.changes) return 'ok';
  return (await ownsItem(env, to, kind, id)) ? 'owned' : 'poor';
}
/** For the shop list. */
export const itemList = (ledger: Ledger[]) => Object.entries(SHOP_ITEMS).flatMap(([kind, list]) =>
  Object.entries(list).map(([id, x]) => ({ kind, id, ...x, owned: ledger.some((l) => l.kind === kind && l.ref === id) })));

/** Site owner: hands a wealth tag to someone and puts it on, or takes it away (a bought one is refunded with its ledger row). */
export async function setWealthTag(env: Env, userId: number, id: string, on: boolean) {
  await batch(env.DB, on ? [
    stmt(env.DB, "INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'tag', ?, 0, ?)", userId, id, now()),
    stmt(env.DB, "UPDATE users SET cosmetics = json_patch(COALESCE(cosmetics, '{}'), ?) WHERE id = ?", JSON.stringify({ tag: id }), userId),
  ] : [
    stmt(env.DB, "DELETE FROM credit_ledger WHERE user_id = ? AND kind = 'tag' AND ref = ?", userId, id),
    stmt(env.DB, "UPDATE users SET cosmetics = json_remove(cosmetics, '$.tag') WHERE id = ? AND json_extract(cosmetics, '$.tag') = ?", userId, id),
  ]);
}
