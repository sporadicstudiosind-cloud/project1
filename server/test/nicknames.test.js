import { describe, it, expect } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { setSetting } from '../src/settings.js';

const app = createApp();
// Base64 so no offensive term appears in readable form in the repo or test output.
const dec = (s) => Buffer.from(s, 'base64').toString('utf8');
const SEVERE = dec('cDBybmh1Yg==');

async function trio() {
  const a = await makeUser(app, { prefix: 'na', displayName: 'Maya' });
  const b = await makeUser(app, { prefix: 'nb', displayName: 'Jules' });
  const c = await makeUser(app, { prefix: 'nc', displayName: 'Third' });
  const res = await a.agent.post('/api/conversations').send({ type: 'group', name: 'Nick group', memberIds: [b.user.id, c.user.id] });
  return { a, b, c, conv: res.body.conversation };
}
const nick = (u, convId, userId, nickname) => u.agent.patch(`/api/conversations/${convId}/members/${userId}`).send({ nickname });
const memberOf = (conv, id) => conv.members.find((m) => m.id === id);

describe('nicknames', () => {
  it('any member can set and clear another member\'s nickname', async () => {
    const { a, b, c, conv } = await trio();
    expect(memberOf(conv, b.user.id).nickname).toBeNull();
    const set = await nick(c, conv.id, b.user.id, '  Jojo  ');
    expect(set.status).toBe(200);
    expect(memberOf(set.body.conversation, b.user.id).nickname).toBe('Jojo');
    // visible to everyone in the conversation payload
    const seen = await a.agent.get(`/api/conversations/${conv.id}`);
    expect(memberOf(seen.body.conversation, b.user.id).nickname).toBe('Jojo');
    const cleared = await nick(b, conv.id, b.user.id, null);
    expect(cleared.status).toBe(200);
    expect(memberOf(cleared.body.conversation, b.user.id).nickname).toBeNull();
    await nick(a, conv.id, b.user.id, 'Again');
    expect(memberOf((await nick(a, conv.id, b.user.id, '')).body.conversation, b.user.id).nickname).toBeNull();
  });

  it('is per conversation', async () => {
    const { a, b, conv } = await trio();
    const dm = await createDM(a, b);
    await nick(a, conv.id, b.user.id, 'GroupOnly');
    const dmNow = await a.agent.get(`/api/conversations/${dm.id}`);
    expect(memberOf(dmNow.body.conversation, b.user.id).nickname).toBeNull();
  });

  it('validates length and membership', async () => {
    const { a, b, conv } = await trio();
    expect((await nick(a, conv.id, b.user.id, 'x'.repeat(33))).status).toBe(400);
    expect((await nick(a, conv.id, b.user.id, 'x'.repeat(32))).status).toBe(200);
    expect((await nick(a, conv.id, b.user.id, 42)).status).toBe(400);
    const outsider = await makeUser(app, { prefix: 'no' });
    expect((await nick(outsider, conv.id, b.user.id, 'hi')).status).toBe(403);
    expect((await nick(a, conv.id, outsider.user.id, 'hi')).status).toBe(404);
  });

  it('rejects severe words without echoing them', async () => {
    const { a, b, conv } = await trio();
    const res = await nick(a, conv.id, b.user.id, SEVERE);
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain(SEVERE);
    const after = await a.agent.get(`/api/conversations/${conv.id}`);
    expect(memberOf(after.body.conversation, b.user.id).nickname).toBeNull();
  });

  it('applies the admin blocklist', async () => {
    const { a, b, conv } = await trio();
    setSetting('blocklist', [{ id: 1, pattern: 'bannednick', isRegex: false, action: 'block', severity: 'high' }]);
    try {
      const res = await nick(a, conv.id, b.user.id, 'my BannedNick');
      expect(res.status).toBe(400);
      expect(res.body.error).not.toMatch(/bannednick/i);
    } finally {
      setSetting('blocklist', []);
    }
  });

  it('blocked users cannot set each other\'s nicknames (either direction)', async () => {
    const { a, b, c, conv } = await trio();
    expect((await a.agent.post(`/api/blocks/${b.user.id}`)).status).toBeLessThan(300);
    expect((await nick(a, conv.id, b.user.id, 'nope')).status).toBe(403);
    expect((await nick(b, conv.id, a.user.id, 'nope')).status).toBe(403);
    expect((await nick(b, conv.id, c.user.id, 'fine')).status).toBe(200);
    expect((await nick(b, conv.id, b.user.id, 'self')).status).toBe(200);
  });

  it('posts a system message', async () => {
    const { a, b, conv } = await trio();
    await nick(a, conv.id, b.user.id, 'Jojo');
    await nick(a, conv.id, b.user.id, null);
    await nick(a, conv.id, a.user.id, 'Mm');
    const msgs = (await a.agent.get(`/api/conversations/${conv.id}/messages`)).body.messages.filter((m) => m.kind === 'system');
    expect(msgs.map((m) => m.body)).toEqual([
      'Maya set Jules\'s nickname to "Jojo"',
      'Maya cleared Jules\'s nickname',
      'Maya set their own nickname to "Mm"',
    ]);
  });

  it('rate limits to 20 changes per minute per user', async () => {
    const { a, b, conv } = await trio();
    let last = 200;
    for (let i = 0; i < 25; i++) last = (await nick(a, conv.id, b.user.id, `n${i}`)).status;
    expect(last).toBe(429);
  });
});
