import crypto from 'node:crypto';
import { db, now, tx } from './db.js';
import { hashDevice } from './devices.js';
import { emitToUser } from './socket.js';
import { itemOf, SHOP_ITEMS } from './cosmetics.js';
import { THEMES, themePrice, themeState } from './themes.js';

// Member invite links and credits. Mirrored in worker/src/referrals.ts (see there for how it works).
export const REWARD_INVITER = 100;
export const REWARD_INVITEE = 50;
export const NEEDED = 5;
export const DAILY_MAX = 20;
export const EFFECT_PRICES = { glow: 50, pulse: 100, ocean: 150, ice: 200, toxic: 250, fire: 300, neon: 350, rainbow: 400, gold: 500, galaxy: 750 };
const REF_CODE_RE = /^[a-z0-9]{4,16}$/;
/** Name colours. A custom role's name colour wins over these. */
export const NAME_COLORS = {
  cherry: { hex: '#e11d48', price: 100 }, tangerine: { hex: '#ea580c', price: 100 }, lemon: { hex: '#ca8a04', price: 100 },
  lime: { hex: '#4d9c0f', price: 100 }, mint: { hex: '#0d9f84', price: 150 }, sky: { hex: '#0284c7', price: 150 },
  royal: { hex: '#4f46e5', price: 200 }, grape: { hex: '#9333ea', price: 200 }, bubblegum: { hex: '#db2777', price: 200 },
};
const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const newCode = () => [...crypto.randomBytes(7)].map((b) => ALPHABET[b % ALPHABET.length]).join('');

export function refCodeFor(userId) {
  for (let i = 0; i < 5; i++) {
    const code = db.prepare('SELECT ref_code FROM users WHERE id = ?').get(userId)?.ref_code;
    if (code) return code;
    try { db.prepare('UPDATE users SET ref_code = ? WHERE id = ? AND ref_code IS NULL').run(newCode(), userId); } catch { /* code taken: retry */ }
  }
  throw new Error('Could not make an invite code');
}

export const inviterByCode = (code) => (REF_CODE_RE.test(code)
  ? db.prepare('SELECT * FROM users WHERE ref_code = ? AND banned_at IS NULL').get(code) ?? null : null);

export function recordReferral(code, invitee, deviceId) {
  const inviter = inviterByCode(code);
  if (!inviter || inviter.id === invitee.id) return null;
  const seen = db.prepare('SELECT 1 FROM device_links WHERE device_hash = ? LIMIT 1').get(hashDevice(deviceId));
  db.prepare('INSERT OR IGNORE INTO referrals (invitee_id, inviter_id, eligible, created_at) VALUES (?, ?, ?, ?)').run(invitee.id, inviter.id, seen ? 0 : 1, now());
  return inviter;
}

export function settleReferrals(io, userId) {
  const due = db.prepare(`SELECT r.invitee_id, r.inviter_id, u.display_name AS name
    FROM referrals r JOIN users u ON u.id = r.invitee_id JOIN users i ON i.id = r.inviter_id
    WHERE (r.inviter_id = ?1 OR r.invitee_id = ?1) AND r.rewarded_at IS NULL AND r.eligible = 1
      AND u.banned_at IS NULL AND i.banned_at IS NULL
      AND (SELECT COUNT(*) FROM referrals p WHERE p.inviter_id = r.inviter_id AND p.rewarded_at > ?2) < ?3
      AND (SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.user_id = r.invitee_id AND m.kind = 'user' AND m.deleted_at IS NULL LIMIT ?4)) >= ?4
    ORDER BY r.created_at LIMIT ?3`).all(userId, now() - 86_400_000, DAILY_MAX, NEEDED);
  if (!due.length) return;
  const t = now();
  const pay = db.prepare('INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, ?, ?, ?, ?)');
  tx(() => {
    for (const d of due) {
      pay.run(d.inviter_id, 'invite', String(d.invitee_id), REWARD_INVITER, t);
      pay.run(d.invitee_id, 'welcome', '1', REWARD_INVITEE, t);
      db.prepare('UPDATE referrals SET rewarded_at = ? WHERE invitee_id = ? AND rewarded_at IS NULL').run(t, d.invitee_id);
    }
  });
  if (io) for (const d of due) if (d.inviter_id !== userId) emitToUser(io, d.inviter_id, 'referral:update', { kind: 'reward', name: d.name, credits: REWARD_INVITER });
}

export const ownsEffect = (userId, effect) =>
  !!db.prepare("SELECT 1 FROM credit_ledger WHERE user_id = ? AND kind = 'effect' AND ref = ?").get(userId, effect);
export function buyEffect(userId, effect) {
  const price = EFFECT_PRICES[effect];
  db.prepare(`INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'effect', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`).run(userId, effect, -price, now(), price);
  return ownsEffect(userId, effect);
}
export const keepGift = (userId, effect) =>
  db.prepare("INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'effect', ?, 0, ?)").run(userId, effect, now());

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
export const ledgerOf = (userId) => db.prepare('SELECT kind, ref, amount FROM credit_ledger WHERE user_id = ?').all(userId);
const earnedOf = (l) => l.reduce((n, x) => n + (x.kind === 'grant' || x.kind === 'sale' ? 0 : Math.max(0, x.amount)), 0);

export function achievements(userId) {
  let ledger = ledgerOf(userId);
  const { themes, stats } = themeState(userId);
  const invited = ledger.filter((l) => l.kind === 'invite').length;
  const paid = new Set(ledger.filter((l) => l.kind === 'achievement').map((l) => l.ref));
  const withGoal = themes.filter((t) => t.achievement && t.requirement);
  const metAll = withGoal.filter((t) => t.requirement.stat !== 'all' && (stats[t.requirement.stat] ?? -1) >= t.requirement.count).length;
  const list = [
    ...INVITE_GOALS.map((g) => ({ id: g.id, title: g.title, emoji: g.emoji, label: g.count === 1 ? 'Bring in 1 friend' : `Bring in ${g.count} friends`, progress: Math.min(invited, g.count), count: g.count, reward: g.reward })),
    ...withGoal.map((t) => {
      const ultra = t.requirement.stat === 'all';
      return { id: t.id, title: t.achievement.title, emoji: t.achievement.emoji, label: t.requirement.label, count: t.requirement.count,
        progress: ultra ? metAll : Math.min(stats[t.requirement.stat] ?? 0, t.requirement.count), reward: ultra ? ULTRA_PAY : ACHIEVEMENT_PAY };
    }),
  ];
  const due = list.filter((a) => a.progress >= a.count && !paid.has(a.id));
  if (due.length) {
    const pay = db.prepare("INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'achievement', ?, ?, ?)");
    tx(() => { for (const a of due) pay.run(userId, a.id, a.reward, now()); });
    ledger = ledgerOf(userId);
  }
  const earned = earnedOf(ledger);
  return {
    ledger, earned,
    list: [...list, ...CREDIT_GOALS.map((g) => ({ id: g.id, title: g.title, emoji: g.emoji, label: `Earn ${g.count} credits in total`, progress: Math.min(earned, g.count), count: g.count, reward: 0 }))]
      .map((a) => ({ ...a, done: a.progress >= a.count })),
  };
}

export function buyTheme(userId, id) {
  const t = THEMES.find((x) => x.id === id);
  const price = t ? themePrice(t) : null;
  if (price === null) return null;
  db.prepare(`INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'theme', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`).run(userId, id, -price, now(), price);
  return !!db.prepare("SELECT 1 FROM credit_ledger WHERE user_id = ? AND kind = 'theme' AND ref = ?").get(userId, id);
}

export function buyColor(userId, id) {
  const { price } = NAME_COLORS[id];
  db.prepare(`INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'color', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`).run(userId, id, -price, Date.now(), price);
  return ownsColor(userId, id);
}
export const ownsColor = (userId, id) => !!db.prepare("SELECT 1 FROM credit_ledger WHERE user_id = ? AND kind = 'color' AND ref = ?").get(userId, id);
export function grantCredits(userId, amount) {
  const r = db.prepare(`INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, 'grant', ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) + ?3 >= 0`).run(userId, crypto.randomUUID(), amount, Date.now());
  return r.changes ? db.prepare('SELECT SUM(amount) AS n FROM credit_ledger WHERE user_id = ?').get(userId).n : null;
}

export const ownsItem = (userId, kind, id) => !!db.prepare('SELECT 1 FROM credit_ledger WHERE user_id = ? AND kind = ? AND ref = ?').get(userId, kind, id);
export function buyItem(userId, kind, id) {
  const { price, tier = 0 } = itemOf(kind, id);
  db.prepare(`INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at)
    SELECT ?1, ?6, ?2, ?3, ?4 WHERE (SELECT COALESCE(SUM(amount), 0) FROM credit_ledger WHERE user_id = ?1) >= ?5`).run(userId, id, -price, now(), Math.max(price, tier), kind);
  return ownsItem(userId, kind, id);
}

// ---- gifts ----
export const GIFT_KINDS = ['effect', 'color', 'theme', 'title', 'bubble', 'send', 'sound'];
const cap = (s) => s[0].toUpperCase() + s.slice(1);
export function giftInfo(kind, id) {
  if (kind === 'effect') return Object.hasOwn(EFFECT_PRICES, id) ? { price: EFFECT_PRICES[id], label: `the ${cap(id)} picture effect` } : null;
  if (kind === 'color') return Object.hasOwn(NAME_COLORS, id) ? { price: NAME_COLORS[id].price, label: `the ${cap(id)} name colour` } : null;
  if (kind === 'theme') { const t = THEMES.find((x) => x.id === id); const price = t ? themePrice(t) : null; return t && price !== null ? { price, label: t.id.startsWith('ultra') ? `the ${t.id === 'ultra' ? 'Liquid Chrome' : t.name} ULTRA effect` : `the ${t.name} theme` } : null; }
  const x = itemOf(kind, id);
  const label = { title: (n) => `the title "${n}"`, bubble: (n) => `${n} chat bubbles`, send: (n) => `the ${n} send animation`, sound: (n) => `the ${n} sound` }[kind];
  return x && !x.goal && !x.set ? { price: x.price, label: label(x.name) } : null;
}
export function giveGift(from, to, kind, id) {
  const { price } = giftInfo(kind, id);
  if (ownsItem(to, kind, id)) return 'owned';
  if (kind === 'effect' && db.prepare('SELECT pfp_effect AS e FROM users WHERE id = ?').get(to)?.e === id) return 'owned';
  if (kind === 'theme' && themeState(to).themes.find((t) => t.id === id)?.unlocked) return 'owned';
  const pay = db.prepare('INSERT INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, ?, ?, ?, ?)');
  if (db.prepare('SELECT COALESCE(SUM(amount), 0) AS n FROM credit_ledger WHERE user_id = ?').get(from).n < price) return 'poor';
  tx(() => { pay.run(from, 'gift', `${to}:${kind}:${id}`, -price, now()); pay.run(to, kind, id, 0, now()); });
  return 'ok';
}
export const itemList = (ledger) => Object.entries(SHOP_ITEMS).flatMap(([kind, list]) =>
  Object.entries(list).map(([id, x]) => ({ kind, id, ...x, owned: ledger.some((l) => l.kind === kind && l.ref === id) })));

/** Site owner: hands a wealth tag to someone and puts it on, or takes it away (a bought one is refunded with its ledger row). */
export function setWealthTag(userId, id, on) {
  tx(() => {
    if (on) {
      db.prepare("INSERT OR IGNORE INTO credit_ledger (user_id, kind, ref, amount, created_at) VALUES (?, 'tag', ?, 0, ?)").run(userId, id, now());
      db.prepare("UPDATE users SET cosmetics = json_patch(COALESCE(cosmetics, '{}'), ?) WHERE id = ?").run(JSON.stringify({ tag: id }), userId);
    } else {
      db.prepare("DELETE FROM credit_ledger WHERE user_id = ? AND kind = 'tag' AND ref = ?").run(userId, id);
      db.prepare("UPDATE users SET cosmetics = json_remove(cosmetics, '$.tag') WHERE id = ? AND json_extract(cosmetics, '$.tag') = ?").run(userId, id);
    }
  });
}
