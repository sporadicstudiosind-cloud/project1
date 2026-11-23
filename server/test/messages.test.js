import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, createDM, uniq } from './helpers.js';

const app = createApp();
const msgUrl = (convId) => `/api/conversations/${convId}/messages`;

async function setup() {
  const a = await makeUser(app, { prefix: 'ma' });
  const b = await makeUser(app, { prefix: 'mb' });
  const dm = await createDM(a, b);
  return { a, b, convId: dm.id, base: msgUrl(dm.id) };
}

async function post(user, base, payload) {
  return user.agent.post(base).send(payload);
}

describe('sending messages', () => {
  it('POST returns 201 with a trimmed body and the author', async () => {
    const { a, base } = await setup();
    const res = await post(a, base, { body: '  hello there  ' });
    expect(res.status).toBe(201);
    const m = res.body.message;
    expect(m.body).toBe('hello there');
    expect(m.userId).toBe(a.user.id);
    expect(m.author.id).toBe(a.user.id);
    expect(m.deleted).toBe(false);
    expect(m.attachment).toBeNull();
    expect(m.replyTo).toBeNull();
    expect(m.reactions).toEqual([]);
    expect(m.editedAt).toBeNull();
    expect(m.createdAt).toBeTypeOf('number');
  });

  it('rejects an empty body with no attachment (400)', async () => {
    const { a, base } = await setup();
    expect((await post(a, base, { body: '' })).status).toBe(400);
    expect((await post(a, base, { body: '   ' })).status).toBe(400);
    expect((await post(a, base, {})).status).toBe(400);
  });

  it('accepts an attachment-only message', async () => {
    const { a, base } = await setup();
    // The server only accepts attachment URLs that point at real uploads, so upload first.
    const up = await a.agent
      .post('/api/uploads')
      .attach('file', Buffer.from('attachment body'), { filename: 'notes.txt', contentType: 'text/plain' });
    expect(up.status).toBe(201);
    const att = { url: up.body.url, name: 'notes.txt', type: 'text/plain' };
    const res = await post(a, base, { body: '', attachment: att });
    expect(res.status).toBe(201);
    expect(res.body.message.attachment).toEqual(att);
    expect(res.body.message.body).toBe('');
  });

  it('returns 403 for a non-member', async () => {
    const { base } = await setup();
    const outsider = await makeUser(app, { prefix: 'mo' });
    expect((await post(outsider, base, { body: 'sneak' })).status).toBe(403);
  });

  it('supports reply_to (replyToId)', async () => {
    const { a, b, base } = await setup();
    const original = (await post(a, base, { body: 'original text' })).body.message;
    const res = await post(b, base, { body: 'a reply', replyToId: original.id });
    expect(res.status).toBe(201);
    expect(res.body.message.replyTo).toMatchObject({
      id: original.id,
      body: 'original text',
      author: { id: a.user.id },
    });
  });
});

describe('listing messages', () => {
  it('returns messages in ascending order', async () => {
    const { a, base } = await setup();
    const sent = [];
    for (const t of ['first', 'second', 'third']) sent.push((await post(a, base, { body: t })).body.message.id);
    const res = await a.agent.get(base);
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m) => m.id)).toEqual(sent);
    expect(res.body.messages.map((m) => m.body)).toEqual(['first', 'second', 'third']);
    expect(res.body.hasMore).toBe(false);
  });

  it('paginates with limit and before (7 messages, limit 3)', async () => {
    const { a, base } = await setup();
    const ids = [];
    for (let i = 1; i <= 7; i++) ids.push((await post(a, base, { body: `m${i}` })).body.message.id);

    const page1 = await a.agent.get(base).query({ limit: 3 });
    expect(page1.status).toBe(200);
    expect(page1.body.messages.map((m) => m.id)).toEqual(ids.slice(4));
    expect(page1.body.hasMore).toBe(true);

    const page2 = await a.agent.get(base).query({ limit: 3, before: page1.body.messages[0].id });
    expect(page2.body.messages.map((m) => m.id)).toEqual(ids.slice(1, 4));
    expect(page2.body.hasMore).toBe(true);

    const page3 = await a.agent.get(base).query({ limit: 3, before: page2.body.messages[0].id });
    expect(page3.body.messages.map((m) => m.id)).toEqual([ids[0]]);
    expect(page3.body.hasMore).toBe(false);
  });

  it('default limit returns all when fewer than 50 messages', async () => {
    const { a, base } = await setup();
    for (let i = 0; i < 4; i++) await post(a, base, { body: `d${i}` });
    const res = await a.agent.get(base);
    expect(res.body.messages).toHaveLength(4);
    expect(res.body.hasMore).toBe(false);
  });

  it('rejects limit above 100 or below 1 with 400', async () => {
    const { a, base } = await setup();
    expect((await a.agent.get(base).query({ limit: 0 })).status).toBe(400);
    expect((await a.agent.get(base).query({ limit: 101 })).status).toBe(400);
  });

  it('returns 403 for a non-member', async () => {
    const { base } = await setup();
    const outsider = await makeUser(app, { prefix: 'mlo' });
    expect((await outsider.agent.get(base)).status).toBe(403);
  });
});

describe('editing messages', () => {
  it('author can edit (sets editedAt); others get 403', async () => {
    const { a, b, base } = await setup();
    const msg = (await post(a, base, { body: 'typo' })).body.message;

    const other = await b.agent.patch(`${base}/${msg.id}`).send({ body: 'hacked' });
    expect(other.status).toBe(403);

    const res = await a.agent.patch(`${base}/${msg.id}`).send({ body: 'fixed' });
    expect(res.status).toBe(200);
    expect(res.body.message.body).toBe('fixed');
    expect(res.body.message.editedAt).toBeTypeOf('number');

    const list = await a.agent.get(base);
    expect(list.body.messages.find((m) => m.id === msg.id).body).toBe('fixed');
  });

  it('rejects an empty edit body with 400', async () => {
    const { a, base } = await setup();
    const msg = (await post(a, base, { body: 'something' })).body.message;
    expect((await a.agent.patch(`${base}/${msg.id}`).send({ body: '' })).status).toBe(400);
  });
});

describe('deleting messages', () => {
  it('author soft-deletes: body becomes empty and deleted=true, message stays in list', async () => {
    const { a, base } = await setup();
    const msg = (await post(a, base, { body: 'to be deleted' })).body.message;
    const res = await a.agent.delete(`${base}/${msg.id}`);
    expect(res.status).toBe(204);

    const list = await a.agent.get(base);
    const found = list.body.messages.find((m) => m.id === msg.id);
    expect(found).toBeDefined();
    expect(found.body).toBe('');
    expect(found.deleted).toBe(true);
    expect(found.attachment).toBeNull();
  });

  it('a plain member in a DM cannot delete another user\'s message (403)', async () => {
    const { a, b, base } = await setup();
    const msg = (await post(a, base, { body: 'mine' })).body.message;
    expect((await b.agent.delete(`${base}/${msg.id}`)).status).toBe(403);
  });

  it('cannot edit a deleted message', async () => {
    const { a, base } = await setup();
    const msg = (await post(a, base, { body: 'gone' })).body.message;
    await a.agent.delete(`${base}/${msg.id}`);
    expect((await a.agent.patch(`${base}/${msg.id}`).send({ body: 'resurrect' })).status).toBe(400);
  });
});

describe('reactions', () => {
  it('toggles a reaction on and off, with counts and userIds', async () => {
    const { a, b, base } = await setup();
    const msg = (await post(a, base, { body: 'react to me' })).body.message;
    const url = `${base}/${msg.id}/reactions`;

    const on = await a.agent.post(url).send({ emoji: '👍' });
    expect(on.status).toBe(200);
    expect(on.body.message.reactions).toEqual([{ emoji: '👍', count: 1, userIds: [a.user.id] }]);

    const both = await b.agent.post(url).send({ emoji: '👍' });
    expect(both.body.message.reactions).toEqual([{ emoji: '👍', count: 2, userIds: expect.arrayContaining([a.user.id, b.user.id]) }]);

    const offA = await a.agent.post(url).send({ emoji: '👍' });
    expect(offA.body.message.reactions).toEqual([{ emoji: '👍', count: 1, userIds: [b.user.id] }]);

    const offB = await b.agent.post(url).send({ emoji: '👍' });
    expect(offB.body.message.reactions).toEqual([]);
  });

  it('keeps separate counts per emoji', async () => {
    const { a, base } = await setup();
    const msg = (await post(a, base, { body: 'multi' })).body.message;
    const url = `${base}/${msg.id}/reactions`;
    await a.agent.post(url).send({ emoji: '🎉' });
    const res = await a.agent.post(url).send({ emoji: '🔥' });
    const byEmoji = Object.fromEntries(res.body.message.reactions.map((r) => [r.emoji, r.count]));
    expect(byEmoji).toEqual({ '🎉': 1, '🔥': 1 });
  });

  it('rejects a non-member reacting (403)', async () => {
    const { a, base } = await setup();
    const outsider = await makeUser(app, { prefix: 'mrx' });
    const msg = (await post(a, base, { body: 'x' })).body.message;
    expect((await outsider.agent.post(`${base}/${msg.id}/reactions`).send({ emoji: '👍' })).status).toBe(403);
  });
});

describe('search', () => {
  it('finds a message for members only and ignores deleted messages', async () => {
    const { a, b, base } = await setup();
    const outsider = await makeUser(app, { prefix: 'msrch' });
    const token = uniq('zorkword');
    const msg = (await post(a, base, { body: `the ${token} is here` })).body.message;

    const forA = await a.agent.get('/api/conversations/search/messages').query({ q: token });
    expect(forA.status).toBe(200);
    expect(forA.body.results.map((m) => m.id)).toContain(msg.id);

    const forB = await b.agent.get('/api/conversations/search/messages').query({ q: token });
    expect(forB.body.results.map((m) => m.id)).toContain(msg.id);

    const forOutsider = await outsider.agent.get('/api/conversations/search/messages').query({ q: token });
    expect(forOutsider.status).toBe(200);
    expect(forOutsider.body.results.map((m) => m.id)).not.toContain(msg.id);

    await a.agent.delete(`${base}/${msg.id}`);
    const afterDelete = await a.agent.get('/api/conversations/search/messages').query({ q: token });
    expect(afterDelete.body.results.map((m) => m.id)).not.toContain(msg.id);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/conversations/search/messages').query({ q: 'x' });
    expect(res.status).toBe(401);
  });
});
