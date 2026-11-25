import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';
import { sweepScheduled, SCHEDULE_MAX_PENDING } from '../src/schedule.js';

let app;
beforeAll(() => { app = createApp(); });

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const sched = (u, convId, payload) => u.agent.post(`/api/conversations/${convId}/scheduled`).send(payload);
const lastMessages = async (u, convId) => (await u.agent.get(`/api/conversations/${convId}/messages`)).body.messages;

async function setup() {
  const a = await makeUser(app, { prefix: 'sca' });
  const b = await makeUser(app, { prefix: 'scb' });
  const dm = await createDM(a, b);
  return { a, b, dm };
}

describe('scheduled messages: API', () => {
  it('creates, lists, edits and cancels', async () => {
    const { a, dm } = await setup();
    const at = Date.now() + HOUR;
    const created = await sched(a, dm.id, { body: '  later  ', sendAt: at });
    expect(created.status).toBe(201);
    expect(created.body.scheduled).toMatchObject({ conversationId: dm.id, body: 'later', sendAt: at, replyToId: null });
    const id = created.body.scheduled.id;

    const list = await a.agent.get(`/api/scheduled?conversationId=${dm.id}`);
    expect(list.status).toBe(200);
    expect(list.body.scheduled.map((s) => s.id)).toEqual([id]);
    expect((await a.agent.get('/api/scheduled')).body.scheduled).toHaveLength(1);

    const patched = await a.agent.patch(`/api/scheduled/${id}`).send({ body: 'edited', sendAt: at + HOUR });
    expect(patched.status).toBe(200);
    expect(patched.body.scheduled).toMatchObject({ body: 'edited', sendAt: at + HOUR });
    const bodyOnly = await a.agent.patch(`/api/scheduled/${id}`).send({ body: 'again' });
    expect(bodyOnly.body.scheduled).toMatchObject({ body: 'again', sendAt: at + HOUR });

    expect((await a.agent.delete(`/api/scheduled/${id}`)).status).toBe(204);
    expect((await a.agent.get('/api/scheduled')).body.scheduled).toHaveLength(0);
    expect((await a.agent.delete(`/api/scheduled/${id}`)).status).toBe(404);
  });

  it('validates body, time window, reply target and membership', async () => {
    const { a, b, dm } = await setup();
    const c = await makeUser(app, { prefix: 'scc' });
    expect((await sched(a, dm.id, { body: '   ', sendAt: Date.now() + HOUR })).status).toBe(400);
    expect((await sched(a, dm.id, { body: 'x'.repeat(4001), sendAt: Date.now() + HOUR })).status).toBe(400);
    expect((await sched(a, dm.id, { body: 'x' })).status).toBe(400);
    expect((await sched(a, dm.id, { body: 'x', sendAt: Date.now() + 10 * 1000 })).status).toBe(400);
    expect((await sched(a, dm.id, { body: 'x', sendAt: Date.now() + 31 * DAY })).status).toBe(400);
    expect((await sched(a, dm.id, { body: 'x', sendAt: Date.now() + 29 * DAY })).status).toBe(201);
    expect((await sched(a, dm.id, { body: 'x', sendAt: Date.now() + HOUR, replyToId: 999999 })).status).toBe(400);
    expect((await sched(c, dm.id, { body: 'x', sendAt: Date.now() + HOUR })).status).toBe(403);
    expect((await sched(a, 999999, { body: 'x', sendAt: Date.now() + HOUR })).status).toBe(404);
    expect((await a.agent.patch('/api/scheduled/abc').send({ body: 'y' })).status).toBe(400);
    const own = await sched(b, dm.id, { body: 'mine', sendAt: Date.now() + HOUR });
    // Someone else's scheduled message is invisible and untouchable.
    expect((await a.agent.patch(`/api/scheduled/${own.body.scheduled.id}`).send({ body: 'hijack' })).status).toBe(404);
    expect((await a.agent.delete(`/api/scheduled/${own.body.scheduled.id}`)).status).toBe(404);
    expect((await a.agent.patch(`/api/scheduled/${own.body.scheduled.id}`).send({ sendAt: 1 })).status).toBe(404);
    expect((await a.agent.get('/api/scheduled')).body.scheduled.every((s) => s.body !== 'mine')).toBe(true);
  });

  it('requires auth', async () => {
    const request = (await import('supertest')).default;
    expect((await request(app).get('/api/scheduled')).status).toBe(401);
    expect((await request(app).post('/api/conversations/1/scheduled').send({})).status).toBe(401);
  });

  it('applies the blocklist', async () => {
    const { a, dm } = await setup();
    const { setSetting } = await import('../src/settings.js');
    setSetting('blocklist', [{ id: 1, pattern: 'forbiddenword', isRegex: false, action: 'block', severity: 'high' }]);
    try {
      const res = await sched(a, dm.id, { body: 'a forbiddenword here', sendAt: Date.now() + HOUR });
      expect(res.status).toBe(400);
    } finally { setSetting('blocklist', []); }
  });

  it(`caps pending at ${SCHEDULE_MAX_PENDING} per user`, async () => {
    const { a, dm } = await setup();
    for (let i = 0; i < SCHEDULE_MAX_PENDING; i++) {
      expect((await sched(a, dm.id, { body: `m${i}`, sendAt: Date.now() + HOUR })).status).toBe(201);
    }
    const over = await sched(a, dm.id, { body: 'one too many', sendAt: Date.now() + HOUR });
    expect(over.status).toBe(400);
  });
});

describe('scheduled messages: delivery', () => {
  it('delivers due messages via the normal send path, in order, once', async () => {
    const { a, b, dm } = await setup();
    const first = Date.now() + 2 * MIN;
    await sched(a, dm.id, { body: 'second @' + b.user.username, sendAt: first + MIN });
    const s1 = await sched(a, dm.id, { body: 'first', sendAt: first });
    await sched(a, dm.id, { body: 'much later', sendAt: Date.now() + DAY });

    expect(await sweepScheduled(null, { at: Date.now() })).toBe(0); // nothing due yet
    expect(await sweepScheduled(null, { at: first + 2 * MIN })).toBe(2);
    expect(await sweepScheduled(null, { at: first + 2 * MIN })).toBe(0);

    const msgs = await lastMessages(b, dm.id);
    expect(msgs.map((m) => m.body)).toEqual(['first', 'second @' + b.user.username]);
    expect(msgs[0].userId).toBe(a.user.id);
    // Same pipeline as a normal send: mentions saved, sender's read state advanced.
    expect(msgs[1].mentions).toContain(b.user.id);
    const convs = (await a.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(convs).toBeTruthy();
    const read = db.prepare('SELECT last_read_message_id AS r FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(dm.id, a.user.id).r;
    expect(read).toBe(msgs[1].id);
    expect((await a.agent.get('/api/scheduled')).body.scheduled.map((s) => s.body)).toEqual(['much later']);
    expect((await a.agent.delete(`/api/scheduled/${s1.body.scheduled.id}`)).status).toBe(404);
  });

  it('delivers replies to the target message', async () => {
    const { a, b, dm } = await setup();
    const parent = (await a.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'parent' })).body.message;
    await sched(b, dm.id, { body: 'child', sendAt: Date.now() + 2 * MIN, replyToId: parent.id });
    expect(await sweepScheduled(null, { at: Date.now() + 3 * MIN })).toBe(1);
    const msgs = await lastMessages(a, dm.id);
    expect(msgs.at(-1).replyTo.id).toBe(parent.id);
  });

  it('drops the message when the author was removed from the conversation', async () => {
    const { a, b } = await setup();
    const c = await makeUser(app, { prefix: 'scd' });
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'grp', memberIds: [b.user.id, c.user.id] })).body.conversation;
    expect((await sched(b, g.id, { body: 'from b', sendAt: Date.now() + 2 * MIN })).status).toBe(201);
    expect((await sched(c, g.id, { body: 'from c', sendAt: Date.now() + 2 * MIN })).status).toBe(201);
    expect((await a.agent.delete(`/api/conversations/${g.id}/members/${b.user.id}`)).status).toBe(204);
    expect(await sweepScheduled(null, { at: Date.now() + 3 * MIN })).toBe(1);
    expect((await lastMessages(a, g.id)).map((m) => m.body)).toEqual(['from c']);
    expect(db.prepare('SELECT COUNT(*) AS n FROM scheduled_messages WHERE user_id = ?').get(b.user.id).n).toBe(0);
  });

  it('drops the message when the author was banned or suspended', async () => {
    const { a, b, dm } = await setup();
    await sched(a, dm.id, { body: 'banned', sendAt: Date.now() + 2 * MIN });
    await sched(b, dm.id, { body: 'suspended', sendAt: Date.now() + 2 * MIN });
    db.prepare('UPDATE users SET banned_at = ? WHERE id = ?').run(Date.now(), a.user.id);
    db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(Date.now() + DAY, b.user.id);
    expect(await sweepScheduled(null, { at: Date.now() + 3 * MIN })).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(dm.id).n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM scheduled_messages WHERE conversation_id = ?').get(dm.id).n).toBe(0);
  });

  it('drops the message when a DM block appeared after scheduling', async () => {
    const { a, b, dm } = await setup();
    await sched(a, dm.id, { body: 'blocked later', sendAt: Date.now() + 2 * MIN });
    db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(b.user.id, a.user.id, Date.now());
    expect(await sweepScheduled(null, { at: Date.now() + 3 * MIN })).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?').get(dm.id).n).toBe(0);
  });

  it('re-queues instead of dropping when slow mode is active', async () => {
    const { a, b } = await setup();
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'slow', memberIds: [b.user.id] })).body.conversation;
    db.prepare('UPDATE conversations SET slow_mode_seconds = 60 WHERE id = ?').run(g.id);
    await b.agent.post(`/api/conversations/${g.id}/messages`).send({ body: 'just now' });
    await sched(b, g.id, { body: 'slowed', sendAt: Date.now() + 2 * MIN });
    const at = Date.now() + 2 * MIN + 1000;
    expect(await sweepScheduled(null, { at: at - 100 * MIN })).toBe(0);
    // Slow window (60s) is anchored to real time, so at real now+... the last message is still recent only if due now.
    db.prepare('UPDATE scheduled_messages SET send_at = ? WHERE user_id = ?').run(Date.now() - 1, b.user.id);
    expect(await sweepScheduled(null, { at: Date.now() })).toBe(0);
    const row = db.prepare('SELECT send_at FROM scheduled_messages WHERE user_id = ?').get(b.user.id);
    expect(row.send_at).toBeGreaterThan(Date.now());
  });
});
