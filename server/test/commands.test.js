import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { setSetting } from '../src/settings.js';
import { applyCommand, BALL_ANSWERS } from '../src/commands.js';

const app = createApp();
let a, dm;
const send = (body) => a.agent.post(`/api/conversations/${dm.id}/messages`).send({ body });

beforeAll(async () => {
  a = await makeUser(app, { prefix: 'cmda' });
  const b = await makeUser(app, { prefix: 'cmdb' });
  dm = await createDM(a, b);
});

describe('fun commands', () => {
  it('/roll defaults to 1d6 and marks the message', async () => {
    const res = await send('/roll');
    expect(res.status).toBe(201);
    expect(res.body.message.command).toBe('roll');
    expect(res.body.message.body).toMatch(/^🎲 rolled 1d6: \*\*[1-6]\*\*$/);
  });

  it('/roll NdM sums the dice, always within bounds (server-side randomness)', async () => {
    for (let i = 0; i < 25; i++) {
      const res = await send('/roll 2d6');
      const m = /^🎲 rolled 2d6: (\d+) \+ (\d+) = \*\*(\d+)\*\*$/.exec(res.body.message.body);
      expect(m).not.toBeNull();
      const [x, y, total] = m.slice(1).map(Number);
      expect(x).toBeGreaterThanOrEqual(1); expect(x).toBeLessThanOrEqual(6);
      expect(y).toBeGreaterThanOrEqual(1); expect(y).toBeLessThanOrEqual(6);
      expect(total).toBe(x + y);
    }
    const big = await send('/roll 10d1000');
    expect(big.status).toBe(201);
  });

  it('/roll rejects out-of-range or malformed dice', async () => {
    for (const bad of ['/roll 11d6', '/roll 2d1001', '/roll 0d6', '/roll banana', '/roll 2d0']) {
      expect((await send(bad)).status).toBe(400);
    }
  });

  it('a client cannot supply its own result: the raw command is replaced', async () => {
    const res = await send('/roll 1d6');
    expect(res.body.message.body).not.toContain('/roll');
  });

  it('/flip gives heads or tails and both occur', async () => {
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
      const res = await send('/flip');
      expect(res.body.message.command).toBe('flip');
      const m = /^🪙 flipped \*\*(heads|tails)\*\*$/.exec(res.body.message.body);
      expect(m).not.toBeNull();
      seen.add(m[1]);
    }
    expect(seen.size).toBe(2);
  });

  it('/8ball answers with one of the classic 20 answers', async () => {
    expect(BALL_ANSWERS).toHaveLength(20);
    const res = await send('/8ball Will it rain?');
    expect(res.status).toBe(201);
    expect(res.body.message.command).toBe('8ball');
    const m = /^🎱 \*Will it rain\?\* — \*\*(.+)\*\*$/.exec(res.body.message.body);
    expect(m).not.toBeNull();
    expect(BALL_ANSWERS).toContain(m[1]);
    expect((await send('/8ball')).status).toBe(400);
  });

  it('/shrug appends the shrug', async () => {
    const res = await send('/shrug hi');
    expect(res.body.message.command).toBe('shrug');
    expect(res.body.message.body).toBe('hi ¯\\_(ツ)_/¯');
    expect((await send('/shrug')).body.message.body).toBe('¯\\_(ツ)_/¯');
  });

  it('unknown commands and look-alikes are sent as normal text', async () => {
    for (const text of ['/dance now', '/rolling', '/flipper', 'hey /roll', '//roll']) {
      const res = await send(text);
      expect(res.status).toBe(201);
      expect(res.body.message.command).toBeNull();
      expect(res.body.message.body).toBe(text);
    }
  });

  it('command results cannot be edited into a faked roll', async () => {
    const m = (await send('/roll')).body.message;
    const res = await a.agent.patch(`/api/conversations/${dm.id}/messages/${m.id}`).send({ body: '🎲 rolled 1d6: **6**' });
    expect(res.status).toBe(400);
  });

  describe('moderation still applies', () => {
    beforeAll(() => setSetting('blocklist', [{ id: 'cmdt', pattern: 'zzblockedzz', isRegex: false, action: 'block', severity: 'high' }]));
    afterAll(() => setSetting('blocklist', []));

    it('the 8ball question and shrug text go through the blocklist', async () => {
      expect((await send('/8ball is zzblockedzz ok?')).status).toBe(400);
      expect((await send('/shrug zzblockedzz')).status).toBe(400);
      expect((await send('/8ball is this ok?')).status).toBe(201);
    });
  });

  it('applyCommand is deterministic for a fixed rng', () => {
    expect(applyCommand('/roll 3d4', () => 0).body).toBe('🎲 rolled 3d4: 1 + 1 + 1 = **3**');
    expect(applyCommand('/flip', () => 1).body).toBe('🪙 flipped **tails**');
    expect(applyCommand('plain text')).toBeNull();
  });
});
