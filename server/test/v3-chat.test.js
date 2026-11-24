import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, uniq, sleep, connectSocket, waitForEvent, expectNoEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';
import { db } from '../src/db.js';

// The first account registered in this file is the site admin (db.js promotes the lowest id).
const app = createApp();
const msgs = (convId) => `/api/conversations/${convId}/messages`;
const post = (u, convId, payload) => u.agent.post(msgs(convId)).send(payload);

async function newGroup(owner, others = []) {
  const res = await owner.agent.post('/api/conversations').send({
    type: 'group', name: uniq('grp'), memberIds: others.map((o) => o.user.id),
  });
  expect(res.status).toBe(201);
  return res.body.conversation;
}

async function upload(u, name, type, content = 'x') {
  const res = await u.agent.post('/api/uploads').attach('file', Buffer.from(content), { filename: name, contentType: type });
  expect(res.status).toBe(201);
  return res.body.url;
}

function setBlocklist(entries) {
  db.prepare("INSERT INTO settings(key, value) VALUES('blocklist', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(JSON.stringify(entries));
}
const flagsFor = (messageId) => db.prepare('SELECT * FROM moderation_flags WHERE message_id = ? ORDER BY id').all(messageId);

let root; // site admin
beforeAll(async () => {
  root = await makeUser(app, { prefix: 'root' });
  expect(root.user.role).toBe('owner');
});
beforeEach(() => {
  db.prepare("DELETE FROM settings WHERE key = 'blocklist'").run();
});

// ------------------------------------------------------------------ idempotency (clientId)
describe('clientId idempotency', () => {
  it('returns the existing message (200) for a retry with the same clientId', async () => {
    const a = await makeUser(app, { prefix: 'cid' });
    const b = await makeUser(app, { prefix: 'cidb' });
    const dm = await createDM(a, b);
    const first = await post(a, dm.id, { body: 'hi', clientId: 'abc-1' });
    expect(first.status).toBe(201);
    expect(first.body.message.clientId).toBe('abc-1');
    const retry = await post(a, dm.id, { body: 'hi', clientId: 'abc-1' });
    expect(retry.status).toBe(200);
    expect(retry.body.message.id).toBe(first.body.message.id);
    const list = await a.agent.get(msgs(dm.id));
    expect(list.body.messages.filter((m) => m.clientId === 'abc-1')).toHaveLength(1);
  });

  it('scopes the key to the sender: another user with the same clientId gets a new message', async () => {
    const a = await makeUser(app, { prefix: 'cida' });
    const b = await makeUser(app, { prefix: 'cidb2' });
    const dm = await createDM(a, b);
    const m1 = await post(a, dm.id, { body: 'from a', clientId: 'same' });
    const m2 = await post(b, dm.id, { body: 'from b', clientId: 'same' });
    expect(m2.status).toBe(201);
    expect(m2.body.message.id).not.toBe(m1.body.message.id);
  });

  it('scopes the key to the conversation', async () => {
    const a = await makeUser(app, { prefix: 'cidc' });
    const b = await makeUser(app, { prefix: 'cidd' });
    const c = await makeUser(app, { prefix: 'cide' });
    const dm1 = await createDM(a, b);
    const dm2 = await createDM(a, c);
    const m1 = await post(a, dm1.id, { body: 'one', clientId: 'k' });
    const m2 = await post(a, dm2.id, { body: 'two', clientId: 'k' });
    expect(m2.status).toBe(201);
    expect(m2.body.message.id).not.toBe(m1.body.message.id);
    expect(m2.body.message.conversationId).toBe(dm2.id);
  });

  it('rejects a clientId longer than 64 characters', async () => {
    const a = await makeUser(app, { prefix: 'cidl' });
    const b = await makeUser(app, { prefix: 'cidlb' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'x', clientId: 'a'.repeat(65) })).status).toBe(400);
    expect((await post(a, dm.id, { body: 'x', clientId: 'a'.repeat(64) })).status).toBe(201);
  });

  it('messages without a clientId have clientId null', async () => {
    const a = await makeUser(app, { prefix: 'cidn' });
    const b = await makeUser(app, { prefix: 'cidnb' });
    const dm = await createDM(a, b);
    const res = await post(a, dm.id, { body: 'plain' });
    expect(res.body.message.clientId).toBeNull();
  });
});

// ------------------------------------------------------------------ slow mode
describe('slow mode', () => {
  it('owner sets slowModeSeconds; the conversation reports it', async () => {
    const owner = await makeUser(app, { prefix: 'smo' });
    const m = await makeUser(app, { prefix: 'smm' });
    const g = await newGroup(owner, [m]);
    const res = await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    expect(res.status).toBe(200);
    expect(res.body.conversation.slowModeSeconds).toBe(30);
    const fresh = await m.agent.get(`/api/conversations/${g.id}`);
    expect(fresh.body.conversation.slowModeSeconds).toBe(30);
  });

  it('validates the range (0-3600, integer)', async () => {
    const owner = await makeUser(app, { prefix: 'smr' });
    const g = await newGroup(owner, [await makeUser(app, { prefix: 'smr2' })]);
    const url = `/api/conversations/${g.id}`;
    expect((await owner.agent.patch(url).send({ slowModeSeconds: 3601 })).status).toBe(400);
    expect((await owner.agent.patch(url).send({ slowModeSeconds: -1 })).status).toBe(400);
    expect((await owner.agent.patch(url).send({ slowModeSeconds: 1.5 })).status).toBe(400);
    expect((await owner.agent.patch(url).send({ slowModeSeconds: 3600 })).status).toBe(200);
    expect((await owner.agent.patch(url).send({ slowModeSeconds: 0 })).status).toBe(200);
  });

  it('only group owner/admin (or site admin) may change it', async () => {
    const owner = await makeUser(app, { prefix: 'smp' });
    const member = await makeUser(app, { prefix: 'smp2' });
    const outsider = await makeUser(app, { prefix: 'smp3' });
    const g = await newGroup(owner, [member]);
    const url = `/api/conversations/${g.id}`;
    expect((await member.agent.patch(url).send({ slowModeSeconds: 5 })).status).toBe(403);
    expect((await outsider.agent.patch(url).send({ slowModeSeconds: 5 })).status).toBe(403);
    expect((await root.agent.patch(url).send({ slowModeSeconds: 5 })).status).toBe(200); // site admin, non-member
  });

  it('cannot be set on a direct message', async () => {
    const a = await makeUser(app, { prefix: 'smdm' });
    const b = await makeUser(app, { prefix: 'smdm2' });
    const dm = await createDM(a, b);
    expect((await a.agent.patch(`/api/conversations/${dm.id}`).send({ slowModeSeconds: 5 })).status).toBe(400);
  });

  it('429 with retryAfter for a regular member posting inside the window', async () => {
    const owner = await makeUser(app, { prefix: 'sm429' });
    const m = await makeUser(app, { prefix: 'sm429m' });
    const g = await newGroup(owner, [m]);
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    expect((await post(m, g.id, { body: 'first' })).status).toBe(201);
    const second = await post(m, g.id, { body: 'second' });
    expect(second.status).toBe(429);
    expect(second.body.retryAfter).toBeGreaterThan(0);
    expect(second.body.retryAfter).toBeLessThanOrEqual(30);
    expect(second.body.error).toBe(`Slow mode is on: wait ${second.body.retryAfter}s`);
  });

  it('is per sender: another member is not limited by my post', async () => {
    const owner = await makeUser(app, { prefix: 'smps' });
    const m1 = await makeUser(app, { prefix: 'smps1' });
    const m2 = await makeUser(app, { prefix: 'smps2' });
    const g = await newGroup(owner, [m1, m2]);
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    expect((await post(m1, g.id, { body: 'a' })).status).toBe(201);
    expect((await post(m2, g.id, { body: 'b' })).status).toBe(201);
  });

  it('exempts the group owner and group admins', async () => {
    const owner = await makeUser(app, { prefix: 'smex' });
    const adm = await makeUser(app, { prefix: 'smex2' });
    const g = await newGroup(owner, [adm]);
    db.prepare("UPDATE conversation_members SET role = 'admin' WHERE conversation_id = ? AND user_id = ?").run(g.id, adm.user.id);
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    expect((await post(owner, g.id, { body: '1' })).status).toBe(201);
    expect((await post(owner, g.id, { body: '2' })).status).toBe(201);
    expect((await post(adm, g.id, { body: '1' })).status).toBe(201);
    expect((await post(adm, g.id, { body: '2' })).status).toBe(201);
  });

  it('exempts site admins even as a plain member', async () => {
    const owner = await makeUser(app, { prefix: 'smsa' });
    const site = await makeUser(app, { prefix: 'smsa2' });
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(site.user.id);
    const g = await newGroup(owner, [site]);
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    expect((await post(site, g.id, { body: '1' })).status).toBe(201);
    expect((await post(site, g.id, { body: '2' })).status).toBe(201);
    db.prepare("UPDATE users SET role = 'user' WHERE id = ?").run(site.user.id);
  });

  it('a clientId retry is not limited (returns the stored message)', async () => {
    const owner = await makeUser(app, { prefix: 'smid' });
    const m = await makeUser(app, { prefix: 'smid2' });
    const g = await newGroup(owner, [m]);
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 30 });
    const first = await post(m, g.id, { body: 'one', clientId: 'retry-me' });
    expect(first.status).toBe(201);
    const retry = await post(m, g.id, { body: 'one', clientId: 'retry-me' });
    expect(retry.status).toBe(200);
    expect(retry.body.message.id).toBe(first.body.message.id);
  });

  it('off (0) imposes no limit', async () => {
    const owner = await makeUser(app, { prefix: 'smoff' });
    const m = await makeUser(app, { prefix: 'smoff2' });
    const g = await newGroup(owner, [m]);
    expect((await post(m, g.id, { body: '1' })).status).toBe(201);
    expect((await post(m, g.id, { body: '2' })).status).toBe(201);
  });
});

// ------------------------------------------------------------------ blocklist
describe('blocklist', () => {
  it('block: a plain word (case-insensitive) rejects the message with 400 and stores nothing', async () => {
    setBlocklist([{ id: 'b1', pattern: 'badword', isRegex: false, action: 'block', severity: 'high' }]);
    const a = await makeUser(app, { prefix: 'bl1' });
    const b = await makeUser(app, { prefix: 'bl1b' });
    const dm = await createDM(a, b);
    const res = await post(a, dm.id, { body: 'this is BadWord!' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Your message contains a blocked word or phrase');
    const list = await a.agent.get(msgs(dm.id));
    expect(list.body.messages).toHaveLength(0);
  });

  it('plain words respect word boundaries', async () => {
    setBlocklist([{ id: 'b2', pattern: 'cat', isRegex: false, action: 'block', severity: 'low' }]);
    const a = await makeUser(app, { prefix: 'bl2' });
    const b = await makeUser(app, { prefix: 'bl2b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'concatenate the strings' })).status).toBe(201);
    expect((await post(a, dm.id, { body: 'the cat sat' })).status).toBe(400);
    expect((await post(a, dm.id, { body: 'cats are fine' })).status).toBe(201);
  });

  it('multi-word phrases match across any whitespace', async () => {
    setBlocklist([{ id: 'b3', pattern: 'go away', isRegex: false, action: 'block', severity: 'low' }]);
    const a = await makeUser(app, { prefix: 'bl3' });
    const b = await makeUser(app, { prefix: 'bl3b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'please GO   away now' })).status).toBe(400);
    expect((await post(a, dm.id, { body: 'go nowhere' })).status).toBe(201);
  });

  it('regex entries match case-insensitively', async () => {
    setBlocklist([{ id: 'r1', pattern: 'colou?r\\s+bomb', isRegex: true, action: 'block', severity: 'high' }]);
    const a = await makeUser(app, { prefix: 'bl4' });
    const b = await makeUser(app, { prefix: 'bl4b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'COLOR bomb' })).status).toBe(400);
    expect((await post(a, dm.id, { body: 'colour bomb' })).status).toBe(400);
    expect((await post(a, dm.id, { body: 'color cannon' })).status).toBe(201);
  });

  it('invalid, over-long and empty-matching regex entries are ignored without error', async () => {
    setBlocklist([
      { id: 'x1', pattern: '(', isRegex: true, action: 'block', severity: 'high' },
      { id: 'x2', pattern: 'a'.repeat(201), isRegex: true, action: 'block', severity: 'high' },
      { id: 'x3', pattern: 'z*', isRegex: true, action: 'block', severity: 'high' },
      { id: 'x4', pattern: 'x'.repeat(201), isRegex: false, action: 'block', severity: 'high' },
    ]);
    const a = await makeUser(app, { prefix: 'bl5' });
    const b = await makeUser(app, { prefix: 'bl5b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'hello (world' })).status).toBe(201);
    expect((await post(a, dm.id, { body: 'nothing to see' })).status).toBe(201);
    expect((await post(a, dm.id, { body: 'x'.repeat(201) })).status).toBe(201);
  });

  it('malformed blocklist settings are ignored', async () => {
    db.prepare("INSERT INTO settings(key, value) VALUES('blocklist', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify({ not: 'an array' }));
    const a = await makeUser(app, { prefix: 'bl6' });
    const b = await makeUser(app, { prefix: 'bl6b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'anything' })).status).toBe(201);
  });

  it('flag: stores the message, records an admin/blocklist flag and hides it from other members', async () => {
    setBlocklist([{ id: 'f1', pattern: 'flagword', isRegex: false, action: 'flag', severity: 'high' }]);
    const a = await makeUser(app, { prefix: 'bf1' });
    const b = await makeUser(app, { prefix: 'bf1b' });
    const dm = await createDM(a, b);
    const res = await post(a, dm.id, { body: 'contains flagword here' });
    expect(res.status).toBe(201);
    expect(res.body.message.moderation.hidden).toBe(true);
    const flags = flagsFor(res.body.message.id);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ source: 'admin', model: 'blocklist', reason: 'Blocklist: flagword', severity: 'high', status: 'open' });
    const seenByB = await b.agent.get(msgs(dm.id));
    expect(seenByB.body.messages[0].body).toBe('');
    const seenByA = await a.agent.get(msgs(dm.id));
    expect(seenByA.body.messages[0].body).toBe('contains flagword here');
  });

  it('flag with low severity records the flag but does not hide the message', async () => {
    setBlocklist([{ id: 'f2', pattern: 'mildword', isRegex: false, action: 'flag', severity: 'low' }]);
    const a = await makeUser(app, { prefix: 'bf2' });
    const b = await makeUser(app, { prefix: 'bf2b' });
    const dm = await createDM(a, b);
    const res = await post(a, dm.id, { body: 'a mildword' });
    expect(res.status).toBe(201);
    expect(res.body.message.moderation.hidden).toBe(false);
    expect(flagsFor(res.body.message.id)[0].severity).toBe('low');
  });

  it('block wins over flag when both match', async () => {
    setBlocklist([
      { id: 'f3', pattern: 'alpha', isRegex: false, action: 'flag', severity: 'high' },
      { id: 'b4', pattern: 'beta', isRegex: false, action: 'block', severity: 'low' },
    ]);
    const a = await makeUser(app, { prefix: 'bf3' });
    const b = await makeUser(app, { prefix: 'bf3b' });
    const dm = await createDM(a, b);
    expect((await post(a, dm.id, { body: 'alpha beta' })).status).toBe(400);
  });

  it('applies on PATCH: a blocked edit is refused and the body is unchanged', async () => {
    const a = await makeUser(app, { prefix: 'bp1' });
    const b = await makeUser(app, { prefix: 'bp1b' });
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, { body: 'fine text' });
    setBlocklist([{ id: 'b5', pattern: 'forbidden', isRegex: false, action: 'block', severity: 'high' }]);
    const res = await a.agent.patch(`${msgs(dm.id)}/${m.body.message.id}`).send({ body: 'now forbidden' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Your message contains a blocked word or phrase');
    const list = await a.agent.get(msgs(dm.id));
    expect(list.body.messages[0].body).toBe('fine text');
  });

  it('applies on PATCH: a flagged edit is recorded and hidden', async () => {
    const a = await makeUser(app, { prefix: 'bp2' });
    const b = await makeUser(app, { prefix: 'bp2b' });
    const dm = await createDM(a, b);
    const m = await post(a, dm.id, { body: 'clean' });
    setBlocklist([{ id: 'f4', pattern: 'sketchy', isRegex: false, action: 'flag', severity: 'medium' }]);
    const res = await a.agent.patch(`${msgs(dm.id)}/${m.body.message.id}`).send({ body: 'sketchy edit' });
    expect(res.status).toBe(200);
    expect(res.body.message.moderation.hidden).toBe(true);
    expect(flagsFor(m.body.message.id).map((f) => f.reason)).toEqual(['Blocklist: sketchy']);
  });

  it('applies to poll questions and options', async () => {
    setBlocklist([{ id: 'b6', pattern: 'nope', isRegex: false, action: 'block', severity: 'high' }]);
    const a = await makeUser(app, { prefix: 'bpoll' });
    const b = await makeUser(app, { prefix: 'bpoll2' });
    const dm = await createDM(a, b);
    const res = await a.agent.post(`/api/conversations/${dm.id}/polls`).send({ question: 'Ok?', options: ['yes', 'nope'] });
    expect(res.status).toBe(400);
    const ok = await a.agent.post(`/api/conversations/${dm.id}/polls`).send({ question: 'Ok?', options: ['yes', 'no'] });
    expect(ok.status).toBe(201);
  });

  it('the admin matcher export is reusable and pure', async () => {
    const { matchBlocklist, blocklistEntryError } = await import('../src/blocklist.js');
    const hits = matchBlocklist('Hello BAD world', [
      { id: 1, pattern: 'bad', isRegex: false, action: 'flag', severity: 'low' },
      { id: 2, pattern: 'zzz', isRegex: false, action: 'block', severity: 'high' },
    ]);
    expect(hits).toEqual([{ id: 1, pattern: 'bad', action: 'flag', severity: 'low' }]);
    expect(blocklistEntryError({ pattern: '(', isRegex: true, action: 'block', severity: 'low' })).toMatch(/invalid regular expression/);
    expect(blocklistEntryError({ pattern: 'ok', isRegex: false, action: 'block', severity: 'low' })).toBeNull();
  });
});

// ------------------------------------------------------------------ around / after windows
describe('message windows (around / after / before)', () => {
  async function thread(n) {
    const a = await makeUser(app, { prefix: 'win' });
    const b = await makeUser(app, { prefix: 'winb' });
    const dm = await createDM(a, b);
    const ids = [];
    for (let i = 1; i <= n; i++) {
      const res = await post(i % 2 ? a : b, dm.id, { body: `m${i}` });
      ids.push(res.body.message.id);
    }
    return { a, b, dm, ids };
  }
  const bodies = (res) => res.body.messages.map((m) => m.body);

  it('around= centres the window on the message', async () => {
    const { a, dm, ids } = await thread(9);
    const res = await a.agent.get(`${msgs(dm.id)}?around=${ids[4]}&limit=5`);
    expect(res.status).toBe(200);
    expect(bodies(res)).toEqual(['m3', 'm4', 'm5', 'm6', 'm7']);
    expect(res.body.hasMore).toBe(true);
    expect(res.body.hasNewer).toBe(true);
  });

  it('around= the first message has no older messages', async () => {
    const { a, dm, ids } = await thread(9);
    const res = await a.agent.get(`${msgs(dm.id)}?around=${ids[0]}&limit=5`);
    expect(bodies(res)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(res.body.hasMore).toBe(false);
    expect(res.body.hasNewer).toBe(true);
  });

  it('around= the last message has no newer messages', async () => {
    const { a, dm, ids } = await thread(9);
    const res = await a.agent.get(`${msgs(dm.id)}?around=${ids[8]}&limit=5`);
    expect(bodies(res)).toEqual(['m5', 'm6', 'm7', 'm8', 'm9']);
    expect(res.body.hasNewer).toBe(false);
    expect(res.body.hasMore).toBe(true);
  });

  it('around= with an id from another conversation is 404', async () => {
    const { a, dm } = await thread(3);
    const other = await thread(2);
    const res = await a.agent.get(`${msgs(dm.id)}?around=${other.ids[0]}`);
    expect(res.status).toBe(404);
  });

  it('after= returns the newer page ascending with hasNewer', async () => {
    const { a, dm, ids } = await thread(9);
    const page = await a.agent.get(`${msgs(dm.id)}?after=${ids[3]}&limit=3`);
    expect(bodies(page)).toEqual(['m5', 'm6', 'm7']);
    expect(page.body.hasNewer).toBe(true);
    expect(page.body.hasMore).toBeUndefined();
    const last = await a.agent.get(`${msgs(dm.id)}?after=${ids[7]}&limit=3`);
    expect(bodies(last)).toEqual(['m9']);
    expect(last.body.hasNewer).toBe(false);
  });

  it('default page is the latest; before= pages older and reports hasNewer truthfully', async () => {
    const { a, dm, ids } = await thread(9);
    const latest = await a.agent.get(`${msgs(dm.id)}?limit=3`);
    expect(bodies(latest)).toEqual(['m7', 'm8', 'm9']);
    expect(latest.body.hasMore).toBe(true);
    expect(latest.body.hasNewer).toBe(false);
    const older = await a.agent.get(`${msgs(dm.id)}?before=${ids[6]}&limit=3`);
    expect(bodies(older)).toEqual(['m4', 'm5', 'm6']);
    expect(older.body.hasMore).toBe(true);
    expect(older.body.hasNewer).toBe(true);
  });

  it('around/after reject non-numeric ids', async () => {
    const { a, dm } = await thread(2);
    expect((await a.agent.get(`${msgs(dm.id)}?around=abc`)).status).toBe(400);
    expect((await a.agent.get(`${msgs(dm.id)}?after=0`)).status).toBe(400);
  });

  it('around= for a message that does not exist is 404', async () => {
    const { a, dm } = await thread(2);
    expect((await a.agent.get(`${msgs(dm.id)}?around=999999999`)).status).toBe(404);
  });
});

// ------------------------------------------------------------------ replies
describe('replies', () => {
  it('lists replies ascending and exposes replyCount on the parent', async () => {
    const a = await makeUser(app, { prefix: 'rep' });
    const b = await makeUser(app, { prefix: 'repb' });
    const dm = await createDM(a, b);
    const parent = (await post(a, dm.id, { body: 'parent' })).body.message;
    const r1 = await post(b, dm.id, { body: 'reply one', replyToId: parent.id });
    const r2 = await post(a, dm.id, { body: 'reply two', replyToId: parent.id });
    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    const res = await b.agent.get(`${msgs(dm.id)}/${parent.id}/replies`);
    expect(res.status).toBe(200);
    expect(res.body.messages.map((m) => m.body)).toEqual(['reply one', 'reply two']);
    const list = await a.agent.get(msgs(dm.id));
    expect(list.body.messages.find((m) => m.id === parent.id).replyCount).toBe(2);
    expect(list.body.messages.find((m) => m.id === r1.body.message.id).replyCount).toBe(0);
  });

  it('returns an empty list when there are no replies', async () => {
    const a = await makeUser(app, { prefix: 'rep2' });
    const b = await makeUser(app, { prefix: 'rep2b' });
    const dm = await createDM(a, b);
    const parent = (await post(a, dm.id, { body: 'lonely' })).body.message;
    const res = await a.agent.get(`${msgs(dm.id)}/${parent.id}/replies`);
    expect(res.body.messages).toEqual([]);
  });

  it('is limited to the conversation and to members', async () => {
    const a = await makeUser(app, { prefix: 'rep3' });
    const b = await makeUser(app, { prefix: 'rep3b' });
    const outsider = await makeUser(app, { prefix: 'rep3o' });
    const dm = await createDM(a, b);
    const parent = (await post(a, dm.id, { body: 'p' })).body.message;
    expect((await outsider.agent.get(`${msgs(dm.id)}/${parent.id}/replies`)).status).toBe(403);
    expect((await a.agent.get(`${msgs(dm.id)}/999999/replies`)).status).toBe(404);
  });

  it('a reply to a message in another conversation is refused', async () => {
    const a = await makeUser(app, { prefix: 'rep4' });
    const b = await makeUser(app, { prefix: 'rep4b' });
    const c = await makeUser(app, { prefix: 'rep4c' });
    const dm1 = await createDM(a, b);
    const dm2 = await createDM(a, c);
    const foreign = (await post(a, dm1.id, { body: 'elsewhere' })).body.message;
    expect((await post(a, dm2.id, { body: 'x', replyToId: foreign.id })).status).toBe(400);
  });
});

// ------------------------------------------------------------------ stars
describe('stars', () => {
  it('stars are per viewer: the starrer sees starred=true, others false', async () => {
    const a = await makeUser(app, { prefix: 'st1' });
    const b = await makeUser(app, { prefix: 'st1b' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'keep this' })).body.message;
    expect((await b.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(204);
    const forB = await b.agent.get(msgs(dm.id));
    expect(forB.body.messages[0].starred).toBe(true);
    const forA = await a.agent.get(msgs(dm.id));
    expect(forA.body.messages[0].starred).toBe(false);
    const listA = await a.agent.get('/api/stars');
    expect(listA.body.messages.map((x) => x.id)).toEqual([]);
    const listB = await b.agent.get('/api/stars');
    expect(listB.body.messages.map((x) => x.id)).toEqual([m.id]);
    expect(listB.body.messages[0].starred).toBe(true);
  });

  it('unstar clears the flag', async () => {
    const a = await makeUser(app, { prefix: 'st2' });
    const b = await makeUser(app, { prefix: 'st2b' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'x' })).body.message;
    await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: true });
    expect((await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: false })).status).toBe(204);
    expect((await a.agent.get('/api/stars')).body.messages).toEqual([]);
  });

  it('starring is idempotent', async () => {
    const a = await makeUser(app, { prefix: 'st3' });
    const b = await makeUser(app, { prefix: 'st3b' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'x' })).body.message;
    expect((await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(204);
    expect((await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(204);
    expect((await a.agent.get('/api/stars')).body.messages).toHaveLength(1);
  });

  it('non-members cannot star (403); unknown messages 404; deleted messages cannot be starred', async () => {
    const a = await makeUser(app, { prefix: 'st4' });
    const b = await makeUser(app, { prefix: 'st4b' });
    const outsider = await makeUser(app, { prefix: 'st4o' });
    const dm = await createDM(a, b);
    const m = (await post(a, dm.id, { body: 'x' })).body.message;
    expect((await outsider.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(403);
    expect((await a.agent.post('/api/messages/999999/star').send({ starred: true })).status).toBe(404);
    await a.agent.delete(`${msgs(dm.id)}/${m.id}`);
    expect((await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: true })).status).toBe(400);
  });

  it('GET /api/stars paginates newest first with before=<messageId>', async () => {
    const a = await makeUser(app, { prefix: 'st5' });
    const b = await makeUser(app, { prefix: 'st5b' });
    const dm = await createDM(a, b);
    const ids = [];
    for (let i = 0; i < 3; i++) {
      const m = (await post(a, dm.id, { body: `s${i}` })).body.message;
      ids.push(m.id);
      await a.agent.post(`/api/messages/${m.id}/star`).send({ starred: true });
    }
    const first = await a.agent.get('/api/stars?limit=2');
    expect(first.body.messages.map((m) => m.id)).toEqual([ids[2], ids[1]]);
    expect(first.body.hasMore).toBe(true);
    const second = await a.agent.get(`/api/stars?limit=2&before=${first.body.messages[1].id}`);
    expect(second.body.messages.map((m) => m.id)).toEqual([ids[0]]);
    expect(second.body.hasMore).toBe(false);
  });

  it('stars disappear for a user who has left the conversation', async () => {
    const owner = await makeUser(app, { prefix: 'st6' });
    const member = await makeUser(app, { prefix: 'st6m' });
    const g = await newGroup(owner, [member]);
    const m = (await post(member, g.id, { body: 'in group' })).body.message;
    await member.agent.post(`/api/messages/${m.id}/star`).send({ starred: true });
    expect((await member.agent.get('/api/stars')).body.messages).toHaveLength(1);
    await member.agent.delete(`/api/conversations/${g.id}/members/${member.user.id}`);
    expect((await member.agent.get('/api/stars')).body.messages).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ media
describe('media (images, files, links)', () => {
  async function fixture() {
    const a = await makeUser(app, { prefix: 'med' });
    const b = await makeUser(app, { prefix: 'medb' });
    const dm = await createDM(a, b);
    const png = await upload(a, 'pic.png', 'image/png', 'png-bytes');
    const txt = await upload(a, 'notes.txt', 'text/plain', 'notes');
    const imgMsg = (await post(a, dm.id, { body: '', attachment: { url: png, name: 'pic.png', type: 'image/png' } })).body.message;
    const fileMsg = (await post(b, dm.id, { body: '', attachment: { url: txt, name: 'notes.txt', type: 'text/plain' } })).body.message;
    const linkMsg = (await post(a, dm.id, { body: 'see https://example.com/a and https://example.org/b.' })).body.message;
    return { a, b, dm, png, txt, imgMsg, fileMsg, linkMsg };
  }

  it('images: image attachments only, newest first, with author and attachment', async () => {
    const { a, dm, png, imgMsg } = await fixture();
    const res = await a.agent.get(`/api/conversations/${dm.id}/media?kind=images`);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    const item = res.body.items[0];
    expect(item.messageId).toBe(imgMsg.id);
    expect(item.attachment).toEqual({ url: png, name: 'pic.png', type: 'image/png' });
    expect(item.url).toBeUndefined();
    expect(item.author.id).toBe(a.user.id);
    expect(typeof item.createdAt).toBe('number');
    expect(res.body.hasMore).toBe(false);
  });

  it('files: non-image attachments', async () => {
    const { b, dm, txt, fileMsg } = await fixture();
    const res = await b.agent.get(`/api/conversations/${dm.id}/media?kind=files`);
    expect(res.body.items.map((i) => i.messageId)).toEqual([fileMsg.id]);
    expect(res.body.items[0].attachment.url).toBe(txt);
  });

  it('links: http(s) URLs from bodies, trailing punctuation stripped, one item per URL', async () => {
    const { a, dm, linkMsg } = await fixture();
    const res = await a.agent.get(`/api/conversations/${dm.id}/media?kind=links`);
    expect(res.body.items.map((i) => i.url)).toEqual(['https://example.com/a', 'https://example.org/b'].reverse().reverse());
    expect(res.body.items.every((i) => i.messageId === linkMsg.id)).toBe(true);
    expect(res.body.items.every((i) => i.attachment === null)).toBe(true);
  });

  it('pages by message id: before= the last item messageId', async () => {
    const a = await makeUser(app, { prefix: 'medp' });
    const b = await makeUser(app, { prefix: 'medpb' });
    const dm = await createDM(a, b);
    for (const u of ['https://one.example', 'https://two.example', 'https://three.example']) {
      await post(a, dm.id, { body: `link ${u}` });
    }
    const page1 = await a.agent.get(`/api/conversations/${dm.id}/media?kind=links&limit=2`);
    expect(page1.body.items.map((i) => i.url)).toEqual(['https://three.example', 'https://two.example']);
    expect(page1.body.hasMore).toBe(true);
    const page2 = await a.agent.get(`/api/conversations/${dm.id}/media?kind=links&limit=2&before=${page1.body.items[1].messageId}`);
    expect(page2.body.items.map((i) => i.url)).toEqual(['https://one.example']);
    expect(page2.body.hasMore).toBe(false);
  });

  it('excludes deleted messages and messages hidden from non-admin viewers', async () => {
    const { a, b, dm, linkMsg } = await fixture();
    setBlocklist([{ id: 'mh', pattern: 'hideme', isRegex: false, action: 'flag', severity: 'high' }]);
    const hidden = (await post(a, dm.id, { body: 'hideme https://hidden.example' })).body.message;
    expect((await b.agent.get(`/api/conversations/${dm.id}/media?kind=links`)).body.items.map((i) => i.messageId))
      .not.toContain(hidden.id);
    expect((await a.agent.get(`/api/conversations/${dm.id}/media?kind=links`)).body.items.map((i) => i.messageId))
      .toContain(hidden.id);
    await a.agent.delete(`${msgs(dm.id)}/${linkMsg.id}`);
    expect((await a.agent.get(`/api/conversations/${dm.id}/media?kind=links`)).body.items.map((i) => i.messageId))
      .not.toContain(linkMsg.id);
  });

  it('validates kind and requires membership', async () => {
    const { a, dm } = await fixture();
    const outsider = await makeUser(app, { prefix: 'medo' });
    expect((await a.agent.get(`/api/conversations/${dm.id}/media?kind=videos`)).status).toBe(400);
    expect((await a.agent.get(`/api/conversations/${dm.id}/media`)).status).toBe(400);
    expect((await outsider.agent.get(`/api/conversations/${dm.id}/media?kind=images`)).status).toBe(403);
  });
});

// ------------------------------------------------------------------ custom status
describe('custom status', () => {
  it('sets, returns on /users/me and on other users’ profiles, and clears with null', async () => {
    const a = await makeUser(app, { prefix: 'cs1' });
    const b = await makeUser(app, { prefix: 'cs1b' });
    await createDM(a, b);
    const expiresAt = Date.now() + 3600e3;
    const set = await a.agent.patch('/api/users/me').send({ customStatus: { text: 'In a meeting', emoji: '📅', expiresAt } });
    expect(set.status).toBe(200);
    expect(set.body.user.customStatus).toEqual({ text: 'In a meeting', emoji: '📅', expiresAt });
    const profile = await b.agent.get(`/api/users/${a.user.id}`);
    expect(profile.body.user.customStatus).toEqual({ text: 'In a meeting', emoji: '📅', expiresAt });
    const conv = await b.agent.get('/api/conversations');
    const member = conv.body.conversations[0].members.find((m) => m.id === a.user.id);
    expect(member.customStatus.text).toBe('In a meeting');

    const cleared = await a.agent.patch('/api/users/me').send({ customStatus: null });
    expect(cleared.body.user.customStatus).toBeNull();
    expect((await b.agent.get(`/api/users/${a.user.id}`)).body.user.customStatus).toBeNull();
  });

  it('an empty text and emoji is the same as clearing', async () => {
    const a = await makeUser(app, { prefix: 'cs2' });
    const res = await a.agent.patch('/api/users/me').send({ customStatus: { text: '', emoji: '' } });
    expect(res.body.user.customStatus).toBeNull();
  });

  it('expired statuses read as null', async () => {
    const a = await makeUser(app, { prefix: 'cs3' });
    const b = await makeUser(app, { prefix: 'cs3b' });
    await createDM(a, b);
    const expiresAt = Date.now() + 250;
    await a.agent.patch('/api/users/me').send({ customStatus: { text: 'brb', emoji: '', expiresAt } });
    expect((await b.agent.get(`/api/users/${a.user.id}`)).body.user.customStatus).not.toBeNull();
    await sleep(350);
    expect((await b.agent.get(`/api/users/${a.user.id}`)).body.user.customStatus).toBeNull();
  });

  it('rejects an expiry in the past and invalid lengths', async () => {
    const a = await makeUser(app, { prefix: 'cs4' });
    expect((await a.agent.patch('/api/users/me').send({ customStatus: { text: 'x', emoji: '', expiresAt: Date.now() - 1000 } })).status).toBe(400);
    expect((await a.agent.patch('/api/users/me').send({ customStatus: { text: 'a'.repeat(81), emoji: '' } })).status).toBe(400);
    expect((await a.agent.patch('/api/users/me').send({ customStatus: { text: 'ok', emoji: 'e'.repeat(17) } })).status).toBe(400);
  });

  it('expiresAt defaults to null (no expiry)', async () => {
    const a = await makeUser(app, { prefix: 'cs5' });
    const res = await a.agent.patch('/api/users/me').send({ customStatus: { text: 'forever' } });
    expect(res.body.user.customStatus).toEqual({ text: 'forever', emoji: '', expiresAt: null });
  });
});

// ------------------------------------------------------------------ notify / muted sync
describe('notify and muted', () => {
  it('defaults to notify=all, muted=false', async () => {
    const a = await makeUser(app, { prefix: 'nt1' });
    const b = await makeUser(app, { prefix: 'nt1b' });
    const dm = await createDM(a, b);
    expect(dm.notify).toBe('all');
    expect(dm.muted).toBe(false);
    expect(dm.slowModeSeconds).toBe(0);
  });

  it('PATCH prefs notify drives muted: none <=> muted', async () => {
    const a = await makeUser(app, { prefix: 'nt2' });
    const b = await makeUser(app, { prefix: 'nt2b' });
    const dm = await createDM(a, b);
    const url = `/api/conversations/${dm.id}/prefs`;
    let r = await a.agent.patch(url).send({ notify: 'mentions' });
    expect(r.body.conversation).toMatchObject({ notify: 'mentions', muted: false });
    r = await a.agent.patch(url).send({ notify: 'none' });
    expect(r.body.conversation).toMatchObject({ notify: 'none', muted: true });
    r = await a.agent.patch(url).send({ notify: 'all' });
    expect(r.body.conversation).toMatchObject({ notify: 'all', muted: false });
  });

  it('PATCH mute keeps notify in sync', async () => {
    const a = await makeUser(app, { prefix: 'nt3' });
    const b = await makeUser(app, { prefix: 'nt3b' });
    const dm = await createDM(a, b);
    await a.agent.patch(`/api/conversations/${dm.id}/mute`).send({ muted: true });
    let conv = (await a.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(conv).toMatchObject({ notify: 'none', muted: true });
    await a.agent.patch(`/api/conversations/${dm.id}/mute`).send({ muted: false });
    conv = (await a.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(conv).toMatchObject({ notify: 'all', muted: false });
  });

  it('unmuting keeps a mentions level set by prefs', async () => {
    const a = await makeUser(app, { prefix: 'nt4' });
    const b = await makeUser(app, { prefix: 'nt4b' });
    const dm = await createDM(a, b);
    await a.agent.patch(`/api/conversations/${dm.id}/prefs`).send({ notify: 'mentions' });
    await a.agent.patch(`/api/conversations/${dm.id}/mute`).send({ muted: false });
    const conv = (await a.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(conv.notify).toBe('mentions');
  });

  it('is per member: my level does not change the other member', async () => {
    const a = await makeUser(app, { prefix: 'nt5' });
    const b = await makeUser(app, { prefix: 'nt5b' });
    const dm = await createDM(a, b);
    await a.agent.patch(`/api/conversations/${dm.id}/prefs`).send({ notify: 'none' });
    const forB = (await b.agent.get(`/api/conversations/${dm.id}`)).body.conversation;
    expect(forB).toMatchObject({ notify: 'all', muted: false });
  });

  it('prefs still accepts pinned/archived alone, and rejects an empty or invalid body', async () => {
    const a = await makeUser(app, { prefix: 'nt6' });
    const b = await makeUser(app, { prefix: 'nt6b' });
    const dm = await createDM(a, b);
    const url = `/api/conversations/${dm.id}/prefs`;
    expect((await a.agent.patch(url).send({ pinned: true })).body.conversation.pinned).toBe(true);
    expect((await a.agent.patch(url).send({ notify: 'loud' })).status).toBe(400);
    expect((await a.agent.patch(url).send({})).status).toBe(400);
  });
});

// ------------------------------------------------------------------ GET /users/:id
describe('user profile', () => {
  it('returns bio, createdAt and the conversations we share', async () => {
    const a = await makeUser(app, { prefix: 'pf1' });
    const b = await makeUser(app, { prefix: 'pf1b' });
    const stranger = await makeUser(app, { prefix: 'pf1s' });
    const dm = await createDM(a, b);
    const grp = await newGroup(a, [b]);
    await newGroup(a, [stranger]); // not shared with b
    await a.agent.patch('/api/users/me').send({ bio: 'hello bio' });
    const res = await b.agent.get(`/api/users/${a.user.id}`);
    expect(res.status).toBe(200);
    expect(res.body.user.bio).toBe('hello bio');
    expect(typeof res.body.user.createdAt).toBe('number');
    expect(res.body.user.customStatus).toBeNull();
    const ids = res.body.mutualConversations.map((c) => c.id).sort((x, y) => x - y);
    expect(ids).toEqual([dm.id, grp.id].sort((x, y) => x - y));
    expect(res.body.mutualConversations.find((c) => c.id === grp.id)).toMatchObject({ type: 'group' });
  });

  it('404 for unknown users', async () => {
    const a = await makeUser(app, { prefix: 'pf2' });
    expect((await a.agent.get('/api/users/999999')).status).toBe(404);
    expect((await a.agent.get('/api/users/abc')).status).toBe(404);
  });
});

// ------------------------------------------------------------------ realtime
describe('realtime events', () => {
  let httpServer;
  let io;
  let ioApp;
  let base;
  const sockets = [];
  const connectAs = (u) => connectSocket(base, { extraHeaders: { cookie: `sc_token=${u.token}` } }).then((s) => { sockets.push(s); return s; });

  beforeAll(async () => {
    httpServer = createServer();
    io = new Server(httpServer);
    ioApp = createApp({ io });
    attachSocket(io);
    httpServer.on('request', ioApp);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${httpServer.address().port}`;
  });
  afterAll(async () => {
    for (const s of sockets) s.close();
    io.disconnectSockets(true);
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => httpServer.close(() => resolve()));
  });

  it('message:new carries clientId and is serialized per recipient (starred false for them)', async () => {
    const a = await makeUser(ioApp, { prefix: 'rt1' });
    const b = await makeUser(ioApp, { prefix: 'rt1b' });
    const dm = await createDM(a, b);
    const sb = await connectAs(b);
    const got = waitForEvent(sb, 'message:new', { predicate: (p) => p.conversationId === dm.id });
    await a.agent.post(msgs(dm.id)).send({ body: 'realtime', clientId: 'rt-42' });
    const payload = await got;
    expect(payload.clientId).toBe('rt-42');
    expect(payload.starred).toBe(false);
  });

  it('a star syncs to the starrer’s other tabs via message:updated, and not to other members', async () => {
    const a = await makeUser(ioApp, { prefix: 'rt2' });
    const b = await makeUser(ioApp, { prefix: 'rt2b' });
    const dm = await createDM(a, b);
    const m = (await a.agent.post(msgs(dm.id)).send({ body: 'star me' })).body.message;
    const sa = await connectAs(a);
    const sb = await connectAs(b);
    const forB = waitForEvent(sb, 'message:updated', { predicate: (p) => p.id === m.id && p.starred === true });
    const notForA = expectNoEvent(sa, 'message:updated', 400);
    await b.agent.post(`/api/messages/${m.id}/star`).send({ starred: true });
    expect((await forB).starred).toBe(true);
    await notForA;
  });

  it('notify change goes only to the caller; slow mode change goes to all members', async () => {
    const owner = await makeUser(ioApp, { prefix: 'rt3' });
    const m = await makeUser(ioApp, { prefix: 'rt3m' });
    const g = await newGroup(owner, [m]);
    const so = await connectAs(owner);
    const sm = await connectAs(m);

    const otherSeesPrefs = expectNoEvent(so, 'conversation:updated', 400);
    const selfGets = waitForEvent(sm, 'conversation:updated', { predicate: (p) => p.id === g.id && p.notify === 'mentions' });
    await m.agent.patch(`/api/conversations/${g.id}/prefs`).send({ notify: 'mentions' });
    expect((await selfGets).notify).toBe('mentions');
    await otherSeesPrefs;

    const ownerGets = waitForEvent(so, 'conversation:updated', { predicate: (p) => p.id === g.id && p.slowModeSeconds === 15 });
    const memberGets = waitForEvent(sm, 'conversation:updated', { predicate: (p) => p.id === g.id && p.slowModeSeconds === 15 });
    await owner.agent.patch(`/api/conversations/${g.id}`).send({ slowModeSeconds: 15 });
    await ownerGets;
    await memberGets;
  });

  it('custom status change emits user:updated to people who share a conversation', async () => {
    const a = await makeUser(ioApp, { prefix: 'rt4' });
    const b = await makeUser(ioApp, { prefix: 'rt4b' });
    await createDM(a, b);
    const sb = await connectAs(b);
    const got = waitForEvent(sb, 'user:updated', { predicate: (p) => p.id === a.user.id });
    await a.agent.patch('/api/users/me').send({ customStatus: { text: 'coding', emoji: '💻' } });
    expect((await got).customStatus).toMatchObject({ text: 'coding', emoji: '💻' });
  });
});

// ------------------------------------------------------------------ schema
describe('schema', () => {
  it('has the v3 columns and tables', () => {
    const col = (t, n) => db.prepare(`PRAGMA table_info(${t})`).all().find((c) => c.name === n);
    expect(col('messages', 'client_id')).toBeTruthy();
    expect(col('conversation_members', 'notify').dflt_value).toBe("'all'");
    expect(col('conversations', 'slow_mode_seconds')).toBeTruthy();
    expect(col('users', 'status_text')).toBeTruthy();
    expect(col('users', 'status_emoji')).toBeTruthy();
    expect(col('users', 'status_expires_at')).toBeTruthy();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    for (const t of ['stars', 'user_notes', 'invites']) expect(tables).toContain(t);
  });
});
