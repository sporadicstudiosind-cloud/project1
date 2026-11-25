import request from 'supertest';
import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
let owner;
let modU;
let plain;

// Minimal valid-looking headers (content sniffing only looks at the magic bytes).
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const GIF = Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(32)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(32)]);

const addEmoji = (u, shortcode, file = PNG, filename = 'e.png') => {
  const r = u.agent.post('/api/admin/emoji');
  if (shortcode !== null) r.field('shortcode', shortcode);
  if (file) r.attach('file', file, { filename, contentType: 'image/png' });
  return r;
};

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'eo' }); // first account of this file = owner
  modU = await makeUser(app, { prefix: 'em' });
  expect((await owner.agent.patch(`/api/admin/users/${modU.user.id}`).send({ role: 'mod' })).status).toBe(200);
  plain = await makeUser(app, { prefix: 'ep' });
});

describe('custom emoji', () => {
  it('uploads PNG, GIF and WebP, lists them, and serves the file with safe headers', async () => {
    for (const [code, buf, name] of [['party_png', PNG, 'a.png'], ['wave_gif', GIF, 'a.gif'], ['smile_webp', WEBP, 'a.webp']]) {
      const res = await addEmoji(owner, code, buf, name);
      expect(res.status).toBe(201);
      expect(res.body.emoji.shortcode).toBe(code);
      expect(res.body.emoji.url).toMatch(/^\/uploads\/[a-f0-9]{32}\.(png|gif|webp)$/);
    }
    const list = await plain.agent.get('/api/emoji');
    expect(list.status).toBe(200);
    expect(list.body.emoji.map((e) => e.shortcode)).toEqual(['party_png', 'smile_webp', 'wave_gif']);
    expect(list.headers['cache-control']).toMatch(/must-revalidate/);
    const served = await request(app).get(list.body.emoji[0].url);
    expect(served.status).toBe(200);
    expect(served.headers['x-content-type-options']).toBe('nosniff');
    expect(served.headers['content-security-policy']).toMatch(/sandbox/);
    const audit = db.prepare("SELECT action FROM audit_log WHERE action = 'emoji.create'").all();
    expect(audit.length).toBeGreaterThanOrEqual(3);
  });

  it('requires auth to list', async () => {
    expect((await request(app).get('/api/emoji')).status).toBe(401);
  });

  it('validates shortcode and file', async () => {
    expect((await addEmoji(owner, 'a')).status).toBe(400);
    expect((await addEmoji(owner, 'x'.repeat(33))).status).toBe(400);
    expect((await addEmoji(owner, 'bad-code')).status).toBe(400);
    expect((await addEmoji(owner, 'has space')).status).toBe(400);
    expect((await addEmoji(owner, null)).status).toBe(400);
    expect((await addEmoji(owner, 'nofile', null)).status).toBe(400);
    // wrong content, even with a .png name and image content type
    expect((await addEmoji(owner, 'fake_png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'x.png')).status).toBe(400);
    expect((await addEmoji(owner, 'fake_html', Buffer.from('<html></html>'), 'x.png')).status).toBe(400);
    // > 256 KB
    const big = Buffer.concat([PNG, Buffer.alloc(256 * 1024)]);
    expect((await addEmoji(owner, 'too_big', big)).status).toBe(413);
  });

  it('normalises case and rejects duplicates (409)', async () => {
    expect((await addEmoji(owner, 'DupMe')).status).toBe(201);
    const dup = await addEmoji(owner, 'dupme');
    expect(dup.status).toBe(409);
  });

  it('403 for plain users and mods without manage_settings; 401 anonymous', async () => {
    const p = await addEmoji(plain, 'nope_user');
    expect(p.status).toBe(403);
    const m = await addEmoji(modU, 'nope_mod');
    expect(m.status).toBe(403);
    expect(m.body.permission).toBe('manage_settings');
    expect((await plain.agent.delete('/api/admin/emoji/party_png')).status).toBe(403);
    expect((await modU.agent.delete('/api/admin/emoji/party_png')).status).toBe(403);
    expect((await request(app).post('/api/admin/emoji').field('shortcode', 'anon_x').attach('file', PNG, 'a.png')).status).toBe(401);
  });

  it('reactions accept :shortcode: but reject other long strings', async () => {
    const dm = await createDM(owner, plain);
    const msg = (await owner.agent.post(`/api/conversations/${dm.id}/messages`).send({ body: 'hi :party_png:' })).body.message;
    const url = `/api/conversations/${dm.id}/messages/${msg.id}/reactions`;
    const ok = await plain.agent.post(url).send({ emoji: ':party_png:' });
    expect(ok.status).toBe(200);
    expect(ok.body.message.reactions).toEqual([expect.objectContaining({ emoji: ':party_png:', count: 1 })]);
    expect((await plain.agent.post(url).send({ emoji: ':Bad Code With Spaces:' })).status).toBe(400);
    expect((await plain.agent.post(url).send({ emoji: 'x'.repeat(20) })).status).toBe(400);
    expect((await plain.agent.post(url).send({ emoji: '👍' })).status).toBe(200);
  });

  it('delete removes the emoji and audits; unknown is 404', async () => {
    expect((await owner.agent.delete('/api/admin/emoji/dupme')).status).toBe(204);
    expect((await owner.agent.delete('/api/admin/emoji/dupme')).status).toBe(404);
    const list = await owner.agent.get('/api/emoji');
    expect(list.body.emoji.find((e) => e.shortcode === 'dupme')).toBeUndefined();
    expect(db.prepare("SELECT 1 FROM audit_log WHERE action = 'emoji.delete'").get()).toBeTruthy();
  });

  it('enforces the 200 emoji limit', async () => {
    const have = db.prepare('SELECT COUNT(*) AS n FROM custom_emoji').get().n;
    const ins = db.prepare("INSERT INTO custom_emoji (shortcode, url, created_by, created_at) VALUES (?, '/uploads/x.png', NULL, 0)");
    for (let i = have; i < 200; i++) ins.run(`filler_${i}`);
    const res = await addEmoji(owner, 'one_too_many');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/limit/i);
    db.prepare("DELETE FROM custom_emoji WHERE shortcode LIKE 'filler_%'").run();
  });
});

describe('quiz polls', () => {
  let a;
  let b;
  let c;
  let conv;
  const mkPoll = (extra = {}) => a.agent.post(`/api/conversations/${conv.id}/polls`)
    .send({ question: 'Capital of France?', options: ['Paris', 'Rome', 'Oslo'], quiz: { correctOptionIndex: 0, explanation: 'Obviously' }, ...extra });
  const vote = (u, mid, optionIds) => u.agent.post(`/api/polls/${mid}/vote`).send({ optionIds });

  beforeAll(async () => {
    a = await makeUser(app, { prefix: 'qa' });
    b = await makeUser(app, { prefix: 'qb' });
    c = await makeUser(app, { prefix: 'qc' });
    const res = await a.agent.post('/api/conversations').send({ type: 'group', name: 'quizzers', memberIds: [b.user.id, c.user.id] });
    conv = res.body.conversation;
  });

  it('validates quiz input', async () => {
    expect((await mkPoll({ quiz: { correctOptionIndex: 3 } })).status).toBe(400);
    expect((await mkPoll({ quiz: { correctOptionIndex: -1 } })).status).toBe(400);
    expect((await mkPoll({ multiple: true })).status).toBe(400);
    expect((await mkPoll({ quiz: { correctOptionIndex: 0, explanation: 'x'.repeat(201) } })).status).toBe(400);
  });

  it('hides the answer from non-voters (including the creator response) and reveals it to voters', async () => {
    const created = await mkPoll();
    expect(created.status).toBe(201);
    const mid = created.body.message.id;
    expect(created.body.message.poll.quiz).toEqual({ answered: false });
    expect(JSON.stringify(created.body)).not.toContain('Obviously');

    const bView = await b.agent.get(`/api/conversations/${conv.id}/messages`);
    const bMsg = bView.body.messages.find((m) => m.id === mid);
    expect(bMsg.poll.quiz).toEqual({ answered: false });
    expect(JSON.stringify(bMsg)).not.toContain('Obviously');

    const v = await vote(b, mid, [bMsg.poll.options[1].id]); // wrong answer
    expect(v.status).toBe(200);
    expect(v.body.message.poll.quiz).toMatchObject({
      answered: true, correctOptionIndex: 0, correctOptionId: bMsg.poll.options[0].id, explanation: 'Obviously',
    });

    // c has not voted: still hidden
    const cMsg = (await c.agent.get(`/api/conversations/${conv.id}/messages`)).body.messages.find((m) => m.id === mid);
    expect(cMsg.poll.quiz).toEqual({ answered: false });
  });

  it("can't change or repeat a vote", async () => {
    const mid = (await mkPoll({ quiz: { correctOptionIndex: 1 } })).body.message.id;
    const opts = (await c.agent.get(`/api/conversations/${conv.id}/messages`)).body.messages.find((m) => m.id === mid).poll.options;
    expect((await vote(c, mid, [opts[1].id])).status).toBe(200);
    expect((await vote(c, mid, [opts[0].id])).status).toBe(409);
    expect((await vote(c, mid, [opts[0].id, opts[1].id])).status).toBe(409);
    expect((await vote(c, mid, [opts[1].id])).status).toBe(409);
  });

  it('non-quiz polls are unaffected (quiz null, votes changeable)', async () => {
    const res = await mkPoll({ quiz: undefined });
    const m = res.body.message;
    expect(m.poll.quiz).toBeNull();
    expect((await vote(b, m.id, [m.poll.options[0].id])).status).toBe(200);
    expect((await vote(b, m.id, [m.poll.options[1].id])).status).toBe(200);
  });
});
