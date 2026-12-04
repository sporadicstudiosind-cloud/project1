import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db } from '../src/db.js';
import { setSetting } from '../src/settings.js';

const app = createApp();
let owner;

beforeAll(async () => { owner = await makeUser(app, { prefix: 'cton' }); }); // first account = owner

const setTheme = (u, convId, theme) => u.agent.patch(`/api/conversations/${convId}`).send({ theme });
const options = async (u, convId) => (await u.agent.get(`/api/conversations/${convId}/themes`)).body;
const give = (userId, themeId) => db.prepare('UPDATE users SET granted_themes = ? WHERE id = ?').run(JSON.stringify([themeId]), userId);
function sendMessages(userId, convId, n) {
  const ins = db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, 'x', ?, 'user')");
  for (let i = 0; i < n; i++) ins.run(convId, userId, Date.now());
}

describe('per-chat themes', () => {
  it('free themes are always allowed; the update reaches every member with a system message', async () => {
    const a = await makeUser(app, { prefix: 'ca', displayName: 'Maya' });
    const b = await makeUser(app, { prefix: 'cb' });
    const dm = await createDM(a, b);
    expect(dm.theme).toBeNull();
    const res = await setTheme(b, dm.id, 'ocean');
    expect(res.status).toBe(200);
    expect(res.body.conversation.theme).toBe('ocean');
    expect((await a.agent.get(`/api/conversations/${dm.id}`)).body.conversation.theme).toBe('ocean');
    const sys = db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND kind = 'system' ORDER BY id DESC").get(dm.id);
    expect(sys.body).toContain('changed the chat theme to Ocean');
    const reset = await setTheme(a, dm.id, null);
    expect(reset.body.conversation.theme).toBeNull();
    expect(db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND kind = 'system' ORDER BY id DESC").get(dm.id).body)
      .toBe('Maya reset the chat theme');
  });

  it('rejects unknown ids and non-members', async () => {
    const a = await makeUser(app, { prefix: 'cc' });
    const b = await makeUser(app, { prefix: 'cd' });
    const out = await makeUser(app, { prefix: 'ce' });
    const dm = await createDM(a, b);
    expect((await setTheme(a, dm.id, 'nope')).status).toBe(400);
    expect((await setTheme(out, dm.id, 'ocean')).status).toBe(403);
  });

  it('a locked theme needs every member to have it; 403 when one lacks it', async () => {
    const a = await makeUser(app, { prefix: 'cf' });
    const b = await makeUser(app, { prefix: 'cg' });
    const c = await makeUser(app, { prefix: 'ch' });
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'G', memberIds: [b.user.id, c.user.id] })).body.conversation;
    sendMessages(a.user.id, g.id, 50);
    sendMessages(b.user.id, g.id, 50);
    const denied = await setTheme(a, g.id, 'sunset');
    expect(denied.status).toBe(403);
    expect(denied.body.error).toBe('Not everyone in this chat has unlocked that theme yet');
    let opts = await options(a, g.id);
    expect(opts.themes.find((t) => t.id === 'sunset').availableForAll).toBe(false);
    expect(opts.themes.find((t) => t.id === 'ocean').availableForAll).toBe(true);
    expect(opts.current).toBeNull();
    sendMessages(c.user.id, g.id, 50);
    expect((await setTheme(a, g.id, 'sunset')).status).toBe(200);
    opts = await options(b, g.id);
    expect(opts).toMatchObject({ current: 'sunset' });
    expect(opts.themes.find((t) => t.id === 'sunset').availableForAll).toBe(true);
  });

  it('staff grants count as unlocked', async () => {
    const a = await makeUser(app, { prefix: 'ci' });
    const b = await makeUser(app, { prefix: 'cj' });
    const dm = await createDM(a, b);
    give(a.user.id, 'neon');
    expect((await setTheme(a, dm.id, 'neon')).status).toBe(403);
    give(b.user.id, 'neon');
    expect((await setTheme(a, dm.id, 'neon')).status).toBe(200);
  });

  it('themes_unlock_all allows every theme', async () => {
    const a = await makeUser(app, { prefix: 'ck' });
    const b = await makeUser(app, { prefix: 'cl' });
    const dm = await createDM(a, b);
    expect((await setTheme(a, dm.id, 'royal')).status).toBe(403);
    setSetting('themes_unlock_all', true);
    try {
      expect((await setTheme(a, dm.id, 'royal')).status).toBe(200);
      expect((await options(a, dm.id)).themes.every((t) => t.availableForAll)).toBe(true);
    } finally { setSetting('themes_unlock_all', false); }
  });

  it('the suggestion box: only staff can theme it, and staff can override locks', async () => {
    const box = db.prepare("SELECT id FROM conversations WHERE global_kind = 'suggestions'").get();
    expect(box).toBeTruthy();
    const plain = await makeUser(app, { prefix: 'cm' });
    expect((await setTheme(plain, box.id, 'ocean')).status).toBe(403);
    give(owner.user.id, 'neon');
    // Owner/admin override: staff may set any theme, even ones not everyone has unlocked.
    expect((await setTheme(owner, box.id, 'neon')).status).toBe(200);
    expect((await setTheme(owner, box.id, 'forest')).status).toBe(200);
    const opts = await options(owner, box.id);
    expect(opts.themes.filter((t) => t.availableForAll).map((t) => t.id)).toEqual(['bubblegum', 'ocean', 'forest', 'matcha', 'mint', 'citrus', 'cocoa', 'grape']);
  });
});
