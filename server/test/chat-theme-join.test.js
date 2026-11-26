import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
let owner;
beforeAll(async () => { owner = await makeUser(app, { prefix: 'ctjo' }); }); // first account = owner

const setTheme = (u, id, theme) => u.agent.patch(`/api/conversations/${id}`).send({ theme });
const addMembers = (u, id, ...users) => u.agent.post(`/api/conversations/${id}/members`).send({ userIds: users.map((x) => x.user.id) });
function sendMessages(userId, convId, n) {
  const ins = db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind) VALUES (?, ?, 'x', ?, 'user')");
  for (let i = 0; i < n; i++) ins.run(convId, userId, Date.now());
}
const lastSystem = (id) => db.prepare("SELECT body FROM messages WHERE conversation_id = ? AND kind = 'system' ORDER BY id DESC").get(id)?.body;
const themeOf = (id) => db.prepare('SELECT theme, theme_by_staff FROM conversations WHERE id = ?').get(id);

async function unlockedGroup(prefix, theme) {
  const a = await makeUser(app, { prefix: `${prefix}a` });
  const b = await makeUser(app, { prefix: `${prefix}b` });
  const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'G', memberIds: [b.user.id] })).body.conversation;
  sendMessages(a.user.id, g.id, 50);
  sendMessages(b.user.id, g.id, 50);
  expect((await setTheme(a, g.id, theme)).status).toBe(200);
  return { a, b, g };
}

describe('chat theme re-check on join', () => {
  it('resets a theme the newcomer has not unlocked and posts a system message', async () => {
    const { a, g } = await unlockedGroup('ctj1', 'sunset');
    const c = await makeUser(app, { prefix: 'ctj1c' });
    expect(themeOf(g.id).theme).toBe('sunset');
    const res = await addMembers(a, g.id, c);
    expect(res.status).toBe(200);
    expect(res.body.conversation.theme).toBeNull();
    expect(themeOf(g.id).theme).toBeNull();
    expect(lastSystem(g.id)).toBe('Chat theme reset: not everyone has Sunset');
  });

  it('keeps the theme when the newcomer has it unlocked (or it is a free theme)', async () => {
    const { a, g } = await unlockedGroup('ctj2', 'sunset');
    const c = await makeUser(app, { prefix: 'ctj2c' });
    db.prepare('UPDATE users SET granted_themes = ? WHERE id = ?').run(JSON.stringify(['sunset']), c.user.id);
    await addMembers(a, g.id, c);
    expect(themeOf(g.id).theme).toBe('sunset');
    const free = await unlockedGroup('ctj3', 'ocean');
    const d = await makeUser(app, { prefix: 'ctj3d' });
    await addMembers(free.a, free.g.id, d);
    expect(themeOf(free.g.id).theme).toBe('ocean');
  });

  it('a staff-set theme survives the join', async () => {
    const a = await makeUser(app, { prefix: 'ctj4a' });
    const b = await makeUser(app, { prefix: 'ctj4b' });
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'S', memberIds: [b.user.id, owner.user.id] })).body.conversation;
    const res = await setTheme(owner, g.id, 'space'); // nobody has unlocked it: staff override
    expect(res.status).toBe(200);
    expect(themeOf(g.id)).toEqual({ theme: 'space', theme_by_staff: 1 });
    const c = await makeUser(app, { prefix: 'ctj4c' });
    await addMembers(a, g.id, c);
    expect(themeOf(g.id).theme).toBe('space');
  });

  it('staff choosing a theme everyone has is not flagged as staff-set', async () => {
    const a = await makeUser(app, { prefix: 'ctj5a' });
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'F', memberIds: [owner.user.id] })).body.conversation;
    await setTheme(owner, g.id, 'ocean');
    expect(themeOf(g.id)).toEqual({ theme: 'ocean', theme_by_staff: 0 });
  });
});
