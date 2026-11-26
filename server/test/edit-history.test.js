import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';
import { setSetting } from '../src/settings.js';

const app = createApp();
let owner, author, member, mod, dm;
const url = (c, m) => `/api/conversations/${c}/messages/${m}`;

async function group(creator, others, name = 'G') {
  return (await creator.agent.post('/api/conversations').send({ type: 'group', name, memberIds: others.map((o) => o.user.id) })).body.conversation;
}
async function edited(conv, ...bodies) {
  const m = (await author.agent.post(url(conv.id, '').slice(0, -1)).send({ body: bodies[0] })).body.message;
  for (const b of bodies.slice(1)) {
    const r = await author.agent.patch(url(conv.id, m.id)).send({ body: b });
    expect(r.status).toBe(200);
  }
  return m;
}

let g;
beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'ehown' }); // first account = owner
  author = await makeUser(app, { prefix: 'eha' });
  member = await makeUser(app, { prefix: 'ehm' });
  mod = await makeUser(app, { prefix: 'ehmod' });
  db.prepare("UPDATE users SET role = 'mod' WHERE id = ?").run(mod.user.id);
  g = await group(author, [member, mod, owner]);
});
afterAll(() => setSetting('edit_history_visibility', 'everyone'));

describe('edit history', () => {
  it('stores previous bodies, oldest first', async () => {
    const m = await edited(g, 'one', 'two', 'three');
    const res = await member.agent.get(`${url(g.id, m.id)}/edits`);
    expect(res.status).toBe(200);
    expect(res.body.edits.map((e) => e.body)).toEqual(['one', 'two']);
    expect(res.body.edits[0].editedAt).toBeTypeOf('number');
    expect(res.body.edits[0].editedAt).toBeLessThanOrEqual(res.body.edits[1].editedAt);
  });

  it('members only', async () => {
    const m = await edited(g, 'a1', 'a2');
    const out = await makeUser(app, { prefix: 'ehout' });
    expect((await out.agent.get(`${url(g.id, m.id)}/edits`)).status).toBe(403);
  });

  it('visibility modes: everyone / staff / off, author always sees own', async () => {
    const m = await edited(g, 'v1', 'v2');
    const get = (u) => u.agent.get(`${url(g.id, m.id)}/edits`);
    setSetting('edit_history_visibility', 'staff');
    expect((await get(member)).status).toBe(403);
    expect((await get(mod)).status).toBe(200); // delete_messages by default
    expect((await get(owner)).status).toBe(200);
    expect((await get(author)).status).toBe(200);
    setSetting('edit_history_visibility', 'off');
    expect((await get(member)).status).toBe(403);
    expect((await get(owner)).status).toBe(403);
    expect((await get(author)).status).toBe(200);
    setSetting('edit_history_visibility', 'everyone');
    expect((await get(member)).status).toBe(200);
  });

  it('never leaks the text of a hidden message to non-staff', async () => {
    const m = await edited(g, 'secret-before', 'secret-after');
    db.prepare('UPDATE messages SET hidden_at = ? WHERE id = ?').run(Date.now(), m.id);
    const get = (u) => u.agent.get(`${url(g.id, m.id)}/edits`);
    const r = await get(member);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain('secret');
    expect((await get(mod)).status).toBe(403); // same rule as the message body itself (site admins and the author)
    expect((await get(owner)).body.edits.map((e) => e.body)).toEqual(['secret-before']);
    expect((await get(author)).status).toBe(200);
  });

  it('staff can clear history (audited); others cannot', async () => {
    const m = await edited(g, 'c1', 'c2');
    expect((await member.agent.delete(`${url(g.id, m.id)}/edits`)).status).toBe(403);
    expect((await author.agent.delete(`${url(g.id, m.id)}/edits`)).status).toBe(403);
    expect((await mod.agent.delete(`${url(g.id, m.id)}/edits`)).status).toBe(204);
    expect((await member.agent.get(`${url(g.id, m.id)}/edits`)).body.edits).toEqual([]);
    const row = db.prepare("SELECT * FROM audit_log WHERE action = 'message.edits_clear' AND target_id = ?").get(m.id);
    expect(row.admin_id).toBe(mod.user.id);
  });

  it('deleting a message deletes its history', async () => {
    const m = await edited(g, 'd1', 'd2');
    expect(db.prepare('SELECT COUNT(*) n FROM message_edits WHERE message_id = ?').get(m.id).n).toBe(1);
    expect((await author.agent.delete(url(g.id, m.id))).status).toBe(204);
    expect(db.prepare('SELECT COUNT(*) n FROM message_edits WHERE message_id = ?').get(m.id).n).toBe(0);
  });

  it('only the owner can change the visibility setting', async () => {
    const admin = await makeUser(app, { prefix: 'ehadm' });
    db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.user.id);
    expect((await admin.agent.patch('/api/admin/settings').send({ edit_history_visibility: 'off' })).status).toBe(403);
    const ok = await owner.agent.patch('/api/admin/settings').send({ edit_history_visibility: 'staff' });
    expect(ok.status).toBe(200);
    expect((await owner.agent.get('/api/admin/settings')).body.edit_history_visibility).toBe('staff');
    expect((await owner.agent.patch('/api/admin/settings').send({ edit_history_visibility: 'bogus' })).status).toBe(400);
    setSetting('edit_history_visibility', 'everyone');
  });
});
