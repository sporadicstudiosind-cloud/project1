import { describe, it, expect } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createApp, makeUser, createDM } from './helpers.js';
import featuresRouter from '../src/routes/features.js';
import { saveMentions, emitMentions } from '../src/mentions.js';
import { db } from '../src/db.js';

// The features router is mounted before the app's /api 404 handler, and it needs cookies parsed first.
const app = express();
app.use(express.json());
app.use(cookieParser());
app.use(featuresRouter);
// Same JSON error shape as createApp's handler (errors from this router reach it in app.js).
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  res.status(err.status || 500).json({ error: err.status && err.status < 500 ? err.message : 'Internal server error' });
});
app.use(createApp());

const mk = (prefix) => makeUser(app, { prefix });
const msgUrl = (convId) => `/api/conversations/${convId}/messages`;

async function group(owner, members, name = 'grp') {
  const res = await owner.agent.post('/api/conversations').send({
    type: 'group', name, memberIds: members.map((m) => m.user.id),
  });
  expect(res.status).toBe(201);
  return res.body.conversation;
}

async function post(user, convId, body) {
  const res = await user.agent.post(msgUrl(convId)).send({ body });
  expect(res.status).toBe(201);
  return res.body.message;
}

async function getConv(user, convId) {
  const res = await user.agent.get(`/api/conversations/${convId}`);
  expect(res.status).toBe(200);
  return res.body.conversation;
}

async function listMessages(user, convId) {
  const res = await user.agent.get(msgUrl(convId));
  expect(res.status).toBe(200);
  return res.body.messages;
}

const pollUrl = (mid) => `/api/polls/${mid}`;

async function createPoll(user, convId, payload) {
  return user.agent.post(`/api/conversations/${convId}/polls`).send(payload);
}

// ---------------------------------------------------------------- mentions
describe('mentions', () => {
  it('parses @username case-insensitively, ignores emails, excludes the author', async () => {
    const alice = await mk('ma');
    const bob = await mk('mb');
    const carol = await mk('mc');
    const g = await group(alice, [bob, carol]);
    const m = await post(alice, g.id, 'hello');

    const ids = saveMentions(m.id, g.id,
      `hi @${bob.user.username} and @${bob.user.username.toUpperCase()} x@${bob.user.username} @${carol.user.username} @nobody_here @${alice.user.username}`);
    expect([...ids].sort((a, b) => a - b)).toEqual([bob.user.id, carol.user.id].sort((a, b) => a - b));
    expect((await listMessages(alice, g.id)).find((x) => x.id === m.id).mentions.sort()).toEqual(
      [bob.user.id, carol.user.id].sort(),
    );
  });

  it('@everyone and @all expand to all members in groups (author excluded)', async () => {
    const alice = await mk('ea');
    const bob = await mk('eb');
    const carol = await mk('ec');
    const g = await group(alice, [bob, carol]);
    const m = await post(alice, g.id, 'ping');
    expect(saveMentions(m.id, g.id, 'hey @everyone').sort()).toEqual([bob.user.id, carol.user.id].sort());
    expect(saveMentions(m.id, g.id, 'hey @all').sort()).toEqual([bob.user.id, carol.user.id].sort());

    const m2 = await post(bob, g.id, 'pong');
    expect(saveMentions(m2.id, g.id, '@all').sort()).toEqual([alice.user.id, carol.user.id].sort());
  });

  it('@everyone is plain text in a DM; a direct @username still mentions', async () => {
    const a = await mk('da');
    const b = await mk('db');
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, 'hi');
    expect(saveMentions(m.id, dm.id, '@everyone @all')).toEqual([]);
    expect(saveMentions(m.id, dm.id, `ping @${b.user.username}`)).toEqual([b.user.id]);
  });

  it('ignores users who are not members of the conversation', async () => {
    const a = await mk('na');
    const b = await mk('nb');
    const outsider = await mk('no');
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, 'x');
    expect(saveMentions(m.id, dm.id, `@${outsider.user.username}`)).toEqual([]);
  });

  it('replaces previous mention rows on re-save and never throws on bad input', async () => {
    const a = await mk('ra');
    const b = await mk('rb');
    const c = await mk('rc');
    const g = await group(a, [b, c]);
    const m = await post(a, g.id, 'x');
    saveMentions(m.id, g.id, `@${b.user.username}`);
    saveMentions(m.id, g.id, `@${c.user.username}`);
    const rows = db.prepare('SELECT user_id FROM message_mentions WHERE message_id = ?').all(m.id).map((r) => r.user_id);
    expect(rows).toEqual([c.user.id]);

    expect(saveMentions(undefined, undefined, null)).toEqual([]);
    expect(saveMentions('abc', -1, 42)).toEqual([]);
    expect(() => emitMentions(undefined, 1, 1, 1, 'not-an-array')).not.toThrow();
    expect(() => emitMentions(undefined, 1, 1, null, [1, 2])).not.toThrow();
  });
});

// ---------------------------------------------------------------- pins
describe('pins', () => {
  it('any DM member can pin; GET conversation lists pinnedMessages (max 3, oldest evicted)', async () => {
    const a = await mk('pa');
    const b = await mk('pb');
    const dm = await createDM(a, b);
    const m1 = await post(a, dm.id, 'one');
    const m2 = await post(a, dm.id, 'two');
    const m3 = await post(a, dm.id, 'three');
    const m4 = await post(a, dm.id, 'four');
    const pin = (u, m, pinned = true) => u.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/pin`).send({ pinned });

    const r1 = await pin(b, m1);
    expect(r1.status).toBe(200);
    expect(r1.body.message.pinned).toEqual({ at: expect.any(Number), by: b.user.id });
    await pin(a, m2);
    await pin(a, m3);
    expect((await getConv(a, dm.id)).pinnedMessages).toHaveLength(3);

    expect((await pin(a, m4)).status).toBe(200);
    const conv = await getConv(b, dm.id);
    const ids = conv.pinnedMessages.map((m) => m.id);
    expect(ids).toHaveLength(3);
    expect(ids).toContain(m4.id);
    expect(ids).not.toContain(m1.id);
    expect(conv.pinnedMessages.every((m) => m.pinned !== null)).toBe(true);
  });

  it('unpinning clears the pin', async () => {
    const a = await mk('ua');
    const b = await mk('ub');
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, 'x');
    await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/pin`).send({ pinned: true });
    const res = await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/pin`).send({ pinned: false });
    expect(res.status).toBe(200);
    expect(res.body.message.pinned).toBeNull();
    expect((await getConv(a, dm.id)).pinnedMessages).toHaveLength(0);
  });

  it('in groups only owner/admin may pin; members get 403', async () => {
    const owner = await mk('go');
    const member = await mk('gm');
    const g = await group(owner, [member]);
    const m = await post(owner, g.id, 'announcement');
    const url = `/api/conversations/${g.id}/messages/${m.id}/pin`;
    expect((await member.agent.post(url).send({ pinned: true })).status).toBe(403);
    expect((await owner.agent.post(url).send({ pinned: true })).status).toBe(200);
  });

  it('rejects non-members (403), deleted messages (400), and messages from other conversations (404)', async () => {
    const a = await mk('xa');
    const b = await mk('xb');
    const outsider = await mk('xo');
    const dm = await createDM(a, b);
    const other = await createDM(a, outsider);
    const m = await post(a, dm.id, 'x');
    const url = `/api/conversations/${dm.id}/messages/${m.id}/pin`;
    expect((await outsider.agent.post(url).send({ pinned: true })).status).toBe(403);

    const foreign = await post(a, other.id, 'elsewhere');
    expect((await a.agent.post(`/api/conversations/${dm.id}/messages/${foreign.id}/pin`).send({ pinned: true })).status).toBe(404);

    await a.agent.delete(`/api/conversations/${dm.id}/messages/${m.id}`);
    expect((await a.agent.post(url).send({ pinned: true })).status).toBe(400);
  });

  it('validates the body and numeric ids', async () => {
    const a = await mk('va');
    const b = await mk('vb');
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, 'x');
    expect((await a.agent.post(`/api/conversations/${dm.id}/messages/${m.id}/pin`).send({})).status).toBe(400);
    expect((await a.agent.post(`/api/conversations/abc/messages/${m.id}/pin`).send({ pinned: true })).status).toBe(400);
    expect((await a.agent.post(`/api/conversations/${dm.id}/messages/0/pin`).send({ pinned: true })).status).toBe(400);
  });
});

// ---------------------------------------------------------------- polls
describe('polls', () => {
  it('create validates question and options', async () => {
    const a = await mk('cv');
    const b = await mk('cw');
    const dm = await createDM(a, b);
    const ok = ['Red', 'Blue'];
    expect((await createPoll(a, dm.id, { question: 'Pick', options: ['Only one'] })).status).toBe(400);
    expect((await createPoll(a, dm.id, { question: 'Pick', options: ['Yes', 'yes'] })).status).toBe(400);
    expect((await createPoll(a, dm.id, { question: '   ', options: ok })).status).toBe(400);
    expect((await createPoll(a, dm.id, { question: 'Pick', options: Array.from({ length: 11 }, (_, i) => `o${i}`) })).status).toBe(400);
    expect((await createPoll(a, dm.id, { question: 'Pick', options: ['', 'x'] })).status).toBe(400);
    expect((await createPoll(a, dm.id, { question: 'Q'.repeat(201), options: ok })).status).toBe(400);
  });

  it('creates a poll message (201) and returns the poll with trimmed text', async () => {
    const a = await mk('cp');
    const b = await mk('cq');
    const dm = await createDM(a, b);
    const res = await createPoll(a, dm.id, { question: '  Lunch?  ', options: [' Pizza ', 'Sushi'] });
    expect(res.status).toBe(201);
    const m = res.body.message;
    expect(m.body).toBe('Lunch?');
    expect(m.poll).toMatchObject({
      question: 'Lunch?', multiple: false, anonymous: false, closed: false, totalVoters: 0,
    });
    expect(m.poll.options.map((o) => o.text)).toEqual(['Pizza', 'Sushi']);
  });

  it('non-members cannot create polls (403)', async () => {
    const a = await mk('cn');
    const b = await mk('co');
    const outsider = await mk('cx');
    const dm = await createDM(a, b);
    expect((await createPoll(outsider, dm.id, { question: 'Q', options: ['a', 'b'] })).status).toBe(403);
  });

  it('single choice: vote, change vote; requires exactly one option', async () => {
    const a = await mk('sv');
    const b = await mk('sw');
    const dm = await createDM(a, b);
    const poll = (await createPoll(a, dm.id, { question: 'Q', options: ['A', 'B'] })).body.message;
    const [optA, optB] = poll.poll.options.map((o) => o.id);
    const vote = (u, ids) => u.agent.post(`${pollUrl(poll.id)}/vote`).send({ optionIds: ids });

    expect((await vote(b, [optA, optB])).status).toBe(400);
    expect((await vote(b, [])).status).toBe(400);

    const r1 = await vote(b, [optA]);
    expect(r1.status).toBe(200);
    expect(r1.body.message.poll.options[0]).toMatchObject({ votes: 1, mine: true });
    expect(r1.body.message.poll.totalVoters).toBe(1);

    const r2 = await vote(b, [optB]);
    expect(r2.body.message.poll.options.map((o) => o.votes)).toEqual([0, 1]);
    expect(r2.body.message.poll.options[1].mine).toBe(true);
    expect(r2.body.message.poll.totalVoters).toBe(1);
  });

  it('multiple choice accepts several options and an empty list retracts', async () => {
    const a = await mk('mv');
    const b = await mk('mw');
    const dm = await createDM(a, b);
    const poll = (await createPoll(a, dm.id, { question: 'Q', options: ['A', 'B', 'C'], multiple: true })).body.message;
    const [optA, optB] = poll.poll.options.map((o) => o.id);
    const vote = (u, ids) => u.agent.post(`${pollUrl(poll.id)}/vote`).send({ optionIds: ids });

    const r1 = await vote(b, [optA, optB]);
    expect(r1.status).toBe(200);
    expect(r1.body.message.poll.multiple).toBe(true);
    expect(r1.body.message.poll.options.map((o) => o.votes)).toEqual([1, 1, 0]);

    const r2 = await vote(b, []);
    expect(r2.status).toBe(200);
    expect(r2.body.message.poll.totalVoters).toBe(0);
    expect(r2.body.message.poll.options.every((o) => o.votes === 0 && o.mine === false)).toBe(true);
  });

  it('rejects options that belong to another poll (400)', async () => {
    const a = await mk('ov');
    const b = await mk('ow');
    const dm = await createDM(a, b);
    const p1 = (await createPoll(a, dm.id, { question: 'Q1', options: ['A', 'B'] })).body.message;
    const p2 = (await createPoll(a, dm.id, { question: 'Q2', options: ['C', 'D'] })).body.message;
    const foreign = p2.poll.options[0].id;
    expect((await b.agent.post(`${pollUrl(p1.id)}/vote`).send({ optionIds: [foreign] })).status).toBe(400);
  });

  it('anonymous polls hide voterIds but still count votes', async () => {
    const a = await mk('av');
    const b = await mk('aw');
    const dm = await createDM(a, b);
    const poll = (await createPoll(a, dm.id, { question: 'Secret', options: ['A', 'B'], anonymous: true })).body.message;
    const optA = poll.poll.options[0].id;
    const res = await b.agent.post(`${pollUrl(poll.id)}/vote`).send({ optionIds: [optA] });
    expect(res.status).toBe(200);
    expect(res.body.message.poll.anonymous).toBe(true);
    expect(res.body.message.poll.options[0]).toMatchObject({ votes: 1, voterIds: [], mine: true });
    expect(res.body.message.poll.totalVoters).toBe(1);
    const fromList = (await listMessages(a, dm.id)).find((m) => m.id === poll.id);
    expect(fromList.poll.options[0].voterIds).toEqual([]);
  });

  it('non-members cannot vote (403) and voting on a non-poll is 404', async () => {
    const a = await mk('nv');
    const b = await mk('nw');
    const outsider = await mk('nx');
    const dm = await createDM(a, b);
    const poll = (await createPoll(a, dm.id, { question: 'Q', options: ['A', 'B'] })).body.message;
    const optA = poll.poll.options[0].id;
    expect((await outsider.agent.post(`${pollUrl(poll.id)}/vote`).send({ optionIds: [optA] })).status).toBe(403);
    const plain = await post(a, dm.id, 'not a poll');
    expect((await b.agent.post(`${pollUrl(plain.id)}/vote`).send({ optionIds: [optA] })).status).toBe(404);
  });

  it('closing: creator can close; others get 403; voting on closed poll is 400', async () => {
    const a = await mk('cl');
    const b = await mk('cm');
    const dm = await createDM(a, b);
    const poll = (await createPoll(a, dm.id, { question: 'Q', options: ['A', 'B'] })).body.message;
    expect((await b.agent.post(`${pollUrl(poll.id)}/close`)).status).toBe(403);

    const closed = await a.agent.post(`${pollUrl(poll.id)}/close`);
    expect(closed.status).toBe(200);
    expect(closed.body.message.poll.closed).toBe(true);

    const vote = await b.agent.post(`${pollUrl(poll.id)}/vote`).send({ optionIds: [poll.poll.options[0].id] });
    expect(vote.status).toBe(400);
  });

  it('in a group the owner can close a member-created poll', async () => {
    const owner = await mk('gcO');
    const member = await mk('gcM');
    const g = await group(owner, [member]);
    const poll = (await createPoll(member, g.id, { question: 'Q', options: ['A', 'B'] })).body.message;
    const res = await owner.agent.post(`${pollUrl(poll.id)}/close`);
    expect(res.status).toBe(200);
    expect(res.body.message.poll.closed).toBe(true);
  });
});

// ---------------------------------------------------------------- forward
describe('forward', () => {
  async function uploadAttachment(user) {
    const up = await user.agent
      .post('/api/uploads')
      .attach('file', Buffer.from('forward me'), { filename: 'fwd.txt', contentType: 'text/plain' });
    expect(up.status).toBe(201);
    return { url: up.body.url, name: 'fwd.txt', type: 'text/plain' };
  }

  it('copies body and attachment to every target, marks forwarded', async () => {
    const a = await mk('fa');
    const b = await mk('fb');
    const c = await mk('fc');
    const dm = await createDM(a, b);
    const att = await uploadAttachment(a);
    const orig = (await a.agent.post(msgUrl(dm.id)).send({ body: 'original', attachment: att })).body.message;

    const g2 = await group(a, [b], 'target one');
    const dmAC = await createDM(a, c);
    const res = await a.agent.post(`/api/messages/${orig.id}/forward`).send({ conversationIds: [g2.id, dmAC.id] });
    expect(res.status).toBe(201);
    expect(res.body.messages).toHaveLength(2);
    const [m1, m2] = res.body.messages;
    expect(m1.conversationId).toBe(g2.id);
    expect(m2.conversationId).toBe(dmAC.id);
    for (const m of res.body.messages) {
      expect(m.body).toBe('original');
      expect(m.attachment).toEqual(att);
      expect(m.forwarded).toBe(true);
      expect(m.userId).toBe(a.user.id);
    }

    // Forwarding a forwarded copy keeps pointing at the original message.
    const again = await a.agent.post(`/api/messages/${m1.id}/forward`).send({ conversationIds: [dmAC.id] });
    expect(again.status).toBe(201);
    const row = db.prepare('SELECT forwarded_from_id FROM messages WHERE id = ?').get(again.body.messages[0].id);
    expect(row.forwarded_from_id).toBe(orig.id);
  });

  it('a non-member target is 403 and nothing is written to any target', async () => {
    const a = await mk('fn');
    const b = await mk('fo');
    const c = await mk('fp');
    const dm = await createDM(a, b);
    const orig = await post(a, dm.id, 'hi');
    const good = await group(a, [b], 'good');
    const bad = await group(b, [c], 'not mine');
    const before = (await listMessages(a, good.id)).length;

    const res = await a.agent.post(`/api/messages/${orig.id}/forward`).send({ conversationIds: [good.id, bad.id] });
    expect(res.status).toBe(403);
    expect((await listMessages(a, good.id)).length).toBe(before);
  });

  it('validates conversationIds (empty, duplicates) and rejects forwarding deleted messages', async () => {
    const a = await mk('fv');
    const b = await mk('fw');
    const dm = await createDM(a, b);
    const orig = await post(a, dm.id, 'hi');
    const url = `/api/messages/${orig.id}/forward`;
    expect((await a.agent.post(url).send({ conversationIds: [] })).status).toBe(400);
    expect((await a.agent.post(url).send({ conversationIds: [dm.id, dm.id] })).status).toBe(400);

    await a.agent.delete(msgUrl(dm.id) + `/${orig.id}`);
    expect((await a.agent.post(url).send({ conversationIds: [dm.id] })).status).toBe(400);
  });

  it('forwarding into an archived chat un-archives it for the other members', async () => {
    const a = await mk('fu');
    const b = await mk('fx');
    const dm = await createDM(a, b);
    const other = await mk('fy');
    const dmOther = await createDM(a, other);
    const orig = await post(a, dm.id, 'hi');
    await other.agent.patch(`/api/conversations/${dmOther.id}/prefs`).send({ archived: true }).expect(200);
    await a.agent.patch(`/api/conversations/${dmOther.id}/prefs`).send({ archived: true }).expect(200);
    const res = await a.agent.post(`/api/messages/${orig.id}/forward`).send({ conversationIds: [dmOther.id] });
    expect(res.status).toBe(201);
    expect((await getConv(other, dmOther.id)).archived).toBe(false);
  });
});

// ---------------------------------------------------------------- blocks
describe('blocks', () => {
  it('lists, adds (idempotent) and removes blocks; self and unknown users are rejected', async () => {
    const x = await mk('bx');
    const y = await mk('by');

    const empty = await x.agent.get('/api/blocks');
    expect(empty.status).toBe(200);
    expect(empty.body.users).toEqual([]);

    expect((await x.agent.post(`/api/blocks/${x.user.id}`)).status).toBe(400);
    expect((await x.agent.post('/api/blocks/999999999')).status).toBe(404);

    expect((await x.agent.post(`/api/blocks/${y.user.id}`)).status).toBe(204);
    expect((await x.agent.post(`/api/blocks/${y.user.id}`)).status).toBe(204);

    const list = await x.agent.get('/api/blocks');
    expect(list.body.users.map((u) => u.id)).toEqual([y.user.id]);
    expect(list.body.users[0]).toMatchObject({ username: y.user.username, displayName: y.user.displayName });

    expect((await x.agent.delete(`/api/blocks/${y.user.id}`)).status).toBe(204);
    expect((await x.agent.delete(`/api/blocks/${y.user.id}`)).status).toBe(204);
    expect((await x.agent.get('/api/blocks')).body.users).toEqual([]);
  });

  it('requires auth', async () => {
    expect((await request(app).get('/api/blocks')).status).toBe(401);
  });

  it('a block (either direction) stops DM posting, polls and forwards into that DM', async () => {
    const x = await mk('dbx');
    const z = await mk('dbz');
    const dm = await createDM(x, z);
    const orig = await post(z, dm.id, 'hi');

    expect((await x.agent.post(`/api/blocks/${z.user.id}`)).status).toBe(204);

    const poll = await createPoll(z, dm.id, { question: 'Q', options: ['A', 'B'] });
    expect(poll.status).toBe(403);
    expect(poll.body.error).toBe('You cannot message this user');

    const other = await mk('dbo');
    const dmOther = await createDM(z, other);
    const fwd = await z.agent.post(`/api/messages/${orig.id}/forward`).send({ conversationIds: [dmOther.id] });
    expect(fwd.status).toBe(201);
    const fwdToBlocked = await z.agent.post(`/api/messages/${orig.id}/forward`).send({ conversationIds: [dm.id] });
    expect(fwdToBlocked.status).toBe(403);
  });
});

// ---------------------------------------------------------------- prefs
describe('conversation prefs', () => {
  it('pin and archive are per member and show up in GET /api/conversations', async () => {
    const a = await mk('pra');
    const b = await mk('prb');
    const dm = await createDM(a, b);
    const url = `/api/conversations/${dm.id}/prefs`;

    const pinned = await a.agent.patch(url).send({ pinned: true });
    expect(pinned.status).toBe(200);
    expect(pinned.body.conversation.pinned).toBe(true);
    expect((await getConv(a, dm.id)).pinned).toBe(true);
    expect((await getConv(b, dm.id)).pinned).toBe(false);

    await a.agent.patch(url).send({ archived: true }).expect(200);
    const mine = (await a.agent.get('/api/conversations')).body.conversations.find((c) => c.id === dm.id);
    expect(mine).toMatchObject({ pinned: true, archived: true });

    await a.agent.patch(url).send({ archived: false, pinned: false }).expect(200);
    const after = (await a.agent.get('/api/conversations')).body.conversations.find((c) => c.id === dm.id);
    expect(after).toMatchObject({ pinned: false, archived: false });
  });

  it('requires at least one field, membership, and valid types', async () => {
    const a = await mk('prv');
    const b = await mk('prw');
    const outsider = await mk('prx');
    const dm = await createDM(a, b);
    const url = `/api/conversations/${dm.id}/prefs`;
    expect((await a.agent.patch(url).send({})).status).toBe(400);
    expect((await a.agent.patch(url).send({ pinned: 'yes' })).status).toBe(400);
    expect((await outsider.agent.patch(url).send({ pinned: true })).status).toBe(403);
  });
});
