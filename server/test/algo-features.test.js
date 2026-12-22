// ---- algo ---- Near-duplicate filter, flood buckets and Suggestion box voting through the HTTP API.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';
import { setSetting } from '../src/settings.js';
import { resetFlood } from '../src/flood.js';

const app = createApp();
const send = (u, convId, body) => u.agent.post(`/api/conversations/${convId}/messages`).send({ body });
const LONG = 'Check out my brand new channel, link in my profile';
const DUPE = "Looks like you're repeating yourself, try saying something new.";

// The first account on a fresh database becomes the owner (staff, exempt): make it now so test users are regular.
await makeUser(app, { prefix: 'first' });

async function pair() {
  const a = await makeUser(app, { prefix: 'al' });
  const b = await makeUser(app, { prefix: 'al' });
  const dm = await createDM(a, b);
  return { a, b, dm };
}

afterEach(() => {
  vi.useRealTimers();
  setSetting('spam_dupe_filter', true);
  setSetting('chat_send_limit', true);
  resetFlood();
});

it('chat_send_limit off: fast typing is fine in DMs and groups, scripts are still stopped, #general keeps the limit', async () => {
  const { a, dm } = await pair();
  const burst = async (id, n) => { let ok = 0; for (let i = 0; i < n; i++) if ((await send(a, id, `w${i}`)).status === 201) ok++; return ok; };
  expect(await burst(dm.id, 15)).toBeLessThan(15);
  resetFlood(); setSetting('chat_send_limit', false);
  expect(await burst(dm.id, 20)).toBe(20);
  expect(await burst(dm.id, 60)).toBeLessThan(60);
  resetFlood();
  const general = db.prepare("SELECT id FROM conversations WHERE global_kind = 'general'").get();
  db.prepare('UPDATE conversations SET slow_mode_seconds = 0 WHERE id = ?').run(general.id);
  expect(await burst(general.id, 15)).toBeLessThan(15);
});

describe('near-duplicate filter (SimHash)', () => {
  it('refuses a repeat (exact or near) with 429 and the friendly message', async () => {
    const { a, dm } = await pair();
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    const again = await send(a, dm.id, LONG);
    expect(again.status).toBe(429);
    expect(again.body.error).toBe(DUPE);
    expect(again.body.reason).toBe('duplicate');
    const near = await send(a, dm.id, 'CHECK OUT my brand new channel!! link in my profile');
    expect(near.status).toBe(429);
    expect(near.body.error).toBe(DUPE);
  });

  it('lets a different message through', async () => {
    const { a, dm } = await pair();
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    expect((await send(a, dm.id, 'Totally unrelated: who is up for games tonight?')).status).toBe(201);
  });

  it('exempts short messages', async () => {
    const { a, dm } = await pair();
    for (const body of ['lol', 'lol', 'same 😭', 'same 😭', 'ok', 'ok']) expect((await send(a, dm.id, body)).status).toBe(201);
  });

  it('forgets after the 2-minute window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { a, dm } = await pair();
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    vi.setSystemTime(Date.now() + 119_000);
    expect((await send(a, dm.id, LONG)).status).toBe(429);
    vi.setSystemTime(Date.now() + 2_000); // 121 s after the first send
    expect((await send(a, dm.id, LONG)).status).toBe(201);
  });

  it('only compares with the last 5 messages', async () => {
    const { a, dm } = await pair();
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    for (let i = 0; i < 5; i++) expect((await send(a, dm.id, `Message ${i}: a completely different sentence ${i * 13}`)).status).toBe(201);
    expect((await send(a, dm.id, LONG)).status).toBe(201);
  });

  it('is off when spam_dupe_filter is off', async () => {
    setSetting('spam_dupe_filter', false);
    const { a, dm } = await pair();
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    expect((await send(a, dm.id, LONG)).status).toBe(201);
  });

  it('exempts staff (mod and above)', async () => {
    const { a, dm } = await pair();
    db.prepare("UPDATE users SET role = 'mod' WHERE id = ?").run(a.user.id);
    expect((await send(a, dm.id, LONG)).status).toBe(201);
    expect((await send(a, dm.id, LONG)).status).toBe(201);
  });

  it('a clientId retry is not a repeat', async () => {
    const { a, dm } = await pair();
    const first = await a.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: LONG, clientId: 'c-1' });
    expect(first.status).toBe(201);
    const retry = await a.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: LONG, clientId: 'c-1' });
    expect(retry.status).toBe(200);
    expect(retry.body.message.id).toBe(first.body.message.id);
  });

  it('the setting is in /admin/settings and needs manage_blocklist', async () => {
    const owner = await makeUser(app, { prefix: 'ow' });
    db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(owner.user.id);
    expect((await owner.agent.get('/api/admin/settings')).body.spam_dupe_filter).toBe(true);
    const off = await owner.agent.patch('/api/admin/settings').send({ spam_dupe_filter: false });
    expect(off.status).toBe(200);
    expect(off.body.spam_dupe_filter).toBe(false);
    const mod = await makeUser(app, { prefix: 'md' });
    db.prepare("UPDATE users SET role = 'mod' WHERE id = ?").run(mod.user.id);
    expect((await mod.agent.patch('/api/admin/settings').send({ spam_dupe_filter: true })).status).toBe(403);
  });
});

describe('token-bucket flood limit (fake time)', () => {
  it('allows a burst of 8 then 429 with retryAfter, and refills', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { a, dm } = await pair();
    for (let i = 0; i < 8; i++) expect((await send(a, dm.id, `burst ${i}`)).status).toBe(201);
    const r = await send(a, dm.id, 'one too many');
    expect(r.status).toBe(429);
    expect(r.body.error).toBe("You're sending messages too fast");
    expect(r.body.reason).toBe('rate_limited');
    expect(r.body.retryAfter).toBeGreaterThanOrEqual(1);
    vi.setSystemTime(Date.now() + 1500);
    expect((await send(a, dm.id, 'after refill')).status).toBe(201);
    expect((await send(a, dm.id, 'and again too soon')).status).toBe(429);
  });

  it('the bypass_slow_mode perk does not exempt; staff are exempt', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { a, b, dm } = await pair();
    const t = Date.now();
    const role = db.prepare(`INSERT INTO custom_roles (name, symbol, color, position, permissions, perks, stats, created_at)
      VALUES ('Fast', '', '#123456', 1, '[]', '{"bypass_slow_mode":true}', '[]', ?)`).run(t);
    db.prepare('INSERT INTO user_custom_roles (user_id, role_id, assigned_at) VALUES (?, ?, ?)').run(a.user.id, Number(role.lastInsertRowid), t);
    const { invalidateCustomRoles } = await import('../src/custom-roles.js');
    invalidateCustomRoles?.();
    for (let i = 0; i < 8; i++) expect((await send(a, dm.id, `perk ${i}`)).status).toBe(201);
    expect((await send(a, dm.id, 'perk 9')).status).toBe(429);
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(b.user.id);
    for (let i = 0; i < 12; i++) expect((await send(b, dm.id, `staff ${i}`)).status).toBe(201);
  });

  it('reactions have their own looser bucket', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { a, b, dm } = await pair();
    const m = (await send(b, dm.id, 'react to me')).body.message;
    const emojis = ['👍', '❤️'];
    for (let i = 0; i < 20; i++) {
      const r = await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/reactions`).send({ emoji: emojis[i % 2] });
      expect(r.status).toBe(200);
    }
    const over = await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/reactions`).send({ emoji: '👍' });
    expect(over.status).toBe(429);
    expect(over.body.retryAfter).toBe(1);
    // messages still have their full bucket
    expect((await send(a, dm.id, 'messages are separate')).status).toBe(201);
    vi.setSystemTime(Date.now() + 250);
    expect((await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/reactions`).send({ emoji: '👍' })).status).toBe(200);
  });
});

describe('suggestion box votes (Wilson)', () => {
  const boxId = () => db.prepare("SELECT id FROM conversations WHERE global_kind = 'suggestions'").get().id;
  // The box has slow mode; insert suggestions directly.
  const suggest = (userId, body, replyTo = null) => Number(db.prepare(`INSERT INTO messages (conversation_id, user_id, body, created_at, reply_to_id)
    VALUES (?, ?, ?, ?, ?)`).run(boxId(), userId, body, Date.now(), replyTo).lastInsertRowid);
  const vote = (u, mid, value) => u.agent.post(`/api/conversations/${boxId()}/messages/${mid}/vote`).send({ value });

  it('one vote per user, toggleable, never on your own message', async () => {
    const author = await makeUser(app, { prefix: 'va' });
    const v = await makeUser(app, { prefix: 'vb' });
    const mid = suggest(author.user.id, 'Add dark mode');
    let r = await vote(v, mid, 1);
    expect(r.status).toBe(200);
    expect(r.body.votes).toEqual({ up: 1, down: 0, mine: 1 });
    r = await vote(v, mid, 1); // same again clears
    expect(r.body.votes).toEqual({ up: 0, down: 0, mine: 0 });
    r = await vote(v, mid, -1);
    expect(r.body.votes).toEqual({ up: 0, down: 1, mine: -1 });
    r = await vote(v, mid, 1); // switch
    expect(r.body.votes).toEqual({ up: 1, down: 0, mine: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM suggestion_votes WHERE message_id = ?').get(mid).n).toBe(1);
    const own = await vote(author, mid, 1);
    expect(own.status).toBe(400);
    expect(own.body.error).toBe("You can't vote on your own suggestion");
    // the message payload carries the counts and the viewer's vote
    const list = await v.agent.get(`/api/conversations/${boxId()}/messages?around=${mid}&limit=1`);
    expect(list.body.messages[0].votes).toEqual({ up: 1, down: 0, mine: 1 });
  });

  it('only top-level messages in the suggestion box', async () => {
    const author = await makeUser(app, { prefix: 'vc' });
    const v = await makeUser(app, { prefix: 'vd' });
    const parent = suggest(author.user.id, 'Parent');
    const reply = suggest(author.user.id, 'A reply', parent);
    expect((await vote(v, reply, 1)).status).toBe(400);
    const dm = await createDM(author, v);
    const m = (await send(author, dm.id, 'not a suggestion')).body.message;
    expect((await v.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/vote`).send({ value: 1 })).status).toBe(404);
  });

  it('Top sorts by the Wilson lower bound, paginated', async () => {
    const author = await makeUser(app, { prefix: 've' });
    const voters = [];
    for (let i = 0; i < 6; i++) voters.push(await makeUser(app, { prefix: 'vv' }));
    const a = suggest(author.user.id, 'A: 1 up');
    const b = suggest(author.user.id, 'B: 5 up 1 down');
    const c = suggest(author.user.id, 'C: 2 down');
    const d = suggest(author.user.id, 'D: no votes');
    expect((await vote(voters[0], a, 1)).status).toBe(200);
    for (let i = 0; i < 5; i++) await vote(voters[i], b, 1);
    await vote(voters[5], b, -1);
    await vote(voters[0], c, -1);
    await vote(voters[1], c, -1);
    const top = await voters[0].agent.get(`/api/conversations/${boxId()}/top?page=0`);
    expect(top.status).toBe(200);
    const ids = top.body.messages.map((m) => m.id);
    expect(ids.indexOf(b)).toBeLessThan(ids.indexOf(a));
    expect(ids.indexOf(a)).toBeLessThan(ids.indexOf(d));
    expect(ids.indexOf(d)).toBeLessThan(ids.indexOf(c)); // tie at 0: net votes decide
    expect(top.body.messages[0].score).toBeGreaterThan(0);
    expect(typeof top.body.hasMore).toBe('boolean');
  });

  it('live update via message:votes is emitted (route returns counts)', async () => {
    const author = await makeUser(app, { prefix: 'vf' });
    const v = await makeUser(app, { prefix: 'vg' });
    const mid = suggest(author.user.id, 'Live');
    const r = await vote(v, mid, -1);
    expect(r.body).toEqual({ messageId: mid, votes: { up: 0, down: 1, mine: -1 } });
  });
});
