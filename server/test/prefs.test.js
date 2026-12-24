import { describe, it, expect } from 'vitest';
import { createApp, makeUser } from './helpers.js';

const app = createApp();

describe('account prefs', () => {
  it('starts empty and merges partial patches', async () => {
    const u = await makeUser(app, { prefix: 'pf' });
    expect((await u.agent.get('/api/auth/me')).body.user.prefs).toEqual({});
    let r = await u.agent.patch('/api/users/me').send({ prefs: { mode: 'dark', chatBg: 'dots' } });
    expect(r.status).toBe(200);
    expect(r.body.user.prefs).toEqual({ mode: 'dark', chatBg: 'dots' });
    r = await u.agent.patch('/api/users/me').send({ prefs: { fontSize: 'L', reduceMotion: null, density: 'compact' } });
    expect(r.body.user.prefs).toEqual({ mode: 'dark', chatBg: 'dots', fontSize: 'L', reduceMotion: null, density: 'compact' });
    r = await u.agent.patch('/api/users/me').send({ prefs: { mode: 'system' } });
    expect(r.body.user.prefs.mode).toBe('system');
    expect(r.body.user.prefs.chatBg).toBe('dots');
  });

  it('rejects unknown keys and invalid values', async () => {
    const u = await makeUser(app, { prefix: 'pfb' });
    for (const prefs of [{ mode: 'purple' }, { chatBg: 'nope' }, { density: 'huge' }, { fontSize: 'XXL' }, { accent: 'red' }, { bubble: 'star' }, { font: 'comic' }, { evil: 1 }, { reduceMotion: 'yes' }]) {
      expect((await u.agent.patch('/api/users/me').send({ prefs })).status).toBe(400);
    }
    expect((await u.agent.get('/api/auth/me')).body.user.prefs).toEqual({});
  });
});

describe('own look', () => {
  it('keeps an accent, bubble shape and lettering, and the accent can go back to the theme', async () => {
    const u = await makeUser(app, { prefix: 'pfl' });
    let r = await u.agent.patch('/api/users/me').send({ prefs: { accent: '#15803d', bubble: 'soft', font: 'serif', fontSize: 'XL' } });
    expect(r.status).toBe(200);
    r = await u.agent.patch('/api/users/me').send({ prefs: { accent: null } });
    expect((await u.agent.get('/api/auth/me')).body.user.prefs).toEqual({ accent: null, bubble: 'soft', font: 'serif', fontSize: 'XL' });
  });
});

describe('sign-up handle check', () => {
  it('says free, taken with a free suggestion, or not allowed', async () => {
    const u = await makeUser(app, { prefix: 'hnd' });
    const ask = async (n) => (await u.agent.get(`/api/auth/handle/${n}`)).body;
    expect(await ask('nobody_here_1')).toEqual({ free: true, suggestion: null });
    expect(await ask('x')).toEqual({ free: false, suggestion: null });
    const taken = await ask(u.user.username.toUpperCase());
    expect(taken.free).toBe(false);
    expect((await ask(taken.suggestion)).free).toBe(true);
  });
});

describe('banner color', () => {
  it('sets, normalises, clears and validates', async () => {
    const u = await makeUser(app, { prefix: 'bn' });
    expect((await u.agent.get('/api/auth/me')).body.user.bannerColor).toBeNull();
    let r = await u.agent.patch('/api/users/me').send({ bannerColor: '#FF8800' });
    expect(r.status).toBe(200);
    expect(r.body.user.bannerColor).toBe('#ff8800');
    const other = await makeUser(app, { prefix: 'bno' });
    const prof = await other.agent.get(`/api/users/${u.user.id}`);
    expect(prof.body.user.bannerColor).toBe('#ff8800');
    for (const bad of ['red', '#fff', '#gggggg', 5]) {
      expect((await u.agent.patch('/api/users/me').send({ bannerColor: bad })).status).toBe(400);
    }
    r = await u.agent.patch('/api/users/me').send({ bannerColor: null });
    expect(r.body.user.bannerColor).toBeNull();
  });
});
