import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, createDM, sleep } from './helpers.js';

const app = createApp();
const mk = (prefix) => makeUser(app, { prefix });
const convUrl = (id) => `/api/conversations/${id}`;
const msgUrl = (id) => `/api/conversations/${id}/messages`;

async function sendMsg(user, convId, body) {
  const res = await user.agent.post(msgUrl(convId)).send({ body });
  expect(res.status).toBe(201);
  return res.body.message;
}

describe('creating DMs', () => {
  it('creates a DM with 201 and returns the same conversation on re-create with 200', async () => {
    const a = await mk('a');
    const b = await mk('b');
    const r1 = await a.agent.post('/api/conversations').send({ type: 'dm', userId: b.user.id });
    expect(r1.status).toBe(201);
    expect(r1.body.conversation.type).toBe('dm');
    expect(r1.body.conversation.members.map((m) => m.id).sort()).toEqual([a.user.id, b.user.id].sort());

    const r2 = await a.agent.post('/api/conversations').send({ type: 'dm', userId: b.user.id });
    expect(r2.status).toBe(200);
    expect(r2.body.conversation.id).toBe(r1.body.conversation.id);

    const r3 = await b.agent.post('/api/conversations').send({ type: 'dm', userId: a.user.id });
    expect(r3.status).toBe(200);
    expect(r3.body.conversation.id).toBe(r1.body.conversation.id);
  });

  it('cannot create a DM with yourself (400)', async () => {
    const a = await mk('self');
    const res = await a.agent.post('/api/conversations').send({ type: 'dm', userId: a.user.id });
    expect(res.status).toBe(400);
  });
});

describe('creating groups', () => {
  it('creates a group with 201; creator is owner and a member', async () => {
    const a = await mk('ga');
    const b = await mk('gb');
    const c = await mk('gc');
    const res = await a.agent.post('/api/conversations').send({
      type: 'group',
      name: 'Team Alpha',
      memberIds: [b.user.id, c.user.id],
    });
    expect(res.status).toBe(201);
    const conv = res.body.conversation;
    expect(conv).toMatchObject({ type: 'group', name: 'Team Alpha', myRole: 'owner', createdBy: a.user.id });
    const roles = Object.fromEntries(conv.members.map((m) => [m.id, m.role]));
    expect(roles[a.user.id]).toBe('owner');
    expect(roles[b.user.id]).toBe('member');
    expect(roles[c.user.id]).toBe('member');
  });

  it('rejects a group with an empty name', async () => {
    const a = await mk('gname');
    const b = await mk('gnameb');
    const res = await a.agent.post('/api/conversations').send({ type: 'group', name: '', memberIds: [b.user.id] });
    expect(res.status).toBe(400);
  });
});

describe('listing and reading conversations', () => {
  it('lists conversations sorted by updatedAt desc (most recent activity first)', async () => {
    const a = await mk('list');
    const b = await mk('listb');
    const c = await mk('listc');
    const dm1 = await createDM(a, b);
    const dm2 = await createDM(a, c);

    await sleep(5);
    await sendMsg(a, dm1.id, 'bump');

    const res = await a.agent.get('/api/conversations');
    expect(res.status).toBe(200);
    const list = res.body.conversations;
    const ids = list.map((x) => x.id);
    expect(ids).toContain(dm1.id);
    expect(ids).toContain(dm2.id);
    expect(ids.indexOf(dm1.id)).toBeLessThan(ids.indexOf(dm2.id));
    for (let i = 1; i < list.length; i++) {
      expect(list[i - 1].updatedAt).toBeGreaterThanOrEqual(list[i].updatedAt);
    }
  });

  it('GET by id returns the conversation for a member', async () => {
    const a = await mk('getm');
    const b = await mk('getmb');
    const dm = await createDM(a, b);
    const res = await b.agent.get(convUrl(dm.id));
    expect(res.status).toBe(200);
    expect(res.body.conversation.id).toBe(dm.id);
  });

  it('returns 403 for a non-member', async () => {
    const a = await mk('nm');
    const b = await mk('nmb');
    const outsider = await mk('nmo');
    const dm = await createDM(a, b);
    const res = await outsider.agent.get(convUrl(dm.id));
    expect(res.status).toBe(403);
  });

  it('returns 404 for a missing conversation', async () => {
    const a = await mk('miss');
    const res = await a.agent.get(convUrl(999999999));
    expect(res.status).toBe(404);
  });
});

describe('group management', () => {
  it('owner and plain members can rename a group', async () => {
    const a = await mk('ren');
    const b = await mk('renb');
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'Old', memberIds: [b.user.id] })).body.conversation;

    const byOwner = await a.agent.patch(convUrl(g.id)).send({ name: 'Renamed' });
    expect(byOwner.status).toBe(200);
    expect(byOwner.body.conversation.name).toBe('Renamed');

    const byMember = await b.agent.patch(convUrl(g.id)).send({ name: 'By member' });
    expect(byMember.status).toBe(200);

    const check = await a.agent.get(convUrl(g.id));
    expect(check.body.conversation.name).toBe('By member');
  });

  it('any member can add people to a group, but not undo an admin\'s removal', async () => {
    const a = await mk('addm');
    const b = await mk('addmb');
    const c = await mk('addmc');
    const d = await mk('addmd');
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'Adders', memberIds: [b.user.id] })).body.conversation;

    const res = await a.agent.post(`${convUrl(g.id)}/members`).send({ userIds: [c.user.id, d.user.id] });
    expect(res.status).toBe(200);
    const ids = res.body.conversation.members.map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining([a.user.id, b.user.id, c.user.id, d.user.id]));

    const e = await mk('addme');
    const byMember = await b.agent.post(`${convUrl(g.id)}/members`).send({ userIds: [e.user.id] });
    expect(byMember.status).toBe(200);
    expect((await a.agent.delete(`${convUrl(g.id)}/members/${e.user.id}`)).status).toBe(204);
    expect((await b.agent.post(`${convUrl(g.id)}/members`).send({ userIds: [e.user.id] })).status).toBe(403);
    expect((await e.agent.post(`${convUrl(g.id)}/members`).send({ userIds: [e.user.id] })).status).toBe(403); // not a member
  });

  it('owner can remove another member; removed user loses access', async () => {
    const a = await mk('remm');
    const b = await mk('remmb');
    const c = await mk('remmc');
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'Removers', memberIds: [b.user.id, c.user.id] })).body.conversation;

    const res = await a.agent.delete(`${convUrl(g.id)}/members/${b.user.id}`);
    expect([200, 204]).toContain(res.status);

    const after = await b.agent.get(convUrl(g.id));
    expect(after.status).toBe(403);

    const remaining = await a.agent.get(convUrl(g.id));
    expect(remaining.body.conversation.members.map((m) => m.id)).not.toContain(b.user.id);
  });

  it('a plain member cannot remove someone else (403)', async () => {
    const a = await mk('rmb');
    const b = await mk('rmbb');
    const c = await mk('rmbc');
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'NoRemove', memberIds: [b.user.id, c.user.id] })).body.conversation;
    const res = await b.agent.delete(`${convUrl(g.id)}/members/${c.user.id}`);
    expect(res.status).toBe(403);
  });

  it('owner leaving promotes the oldest remaining member to owner', async () => {
    const a = await mk('leave');
    const b = await mk('leaveb');
    const c = await mk('leavec');
    const g = (await a.agent.post('/api/conversations').send({ type: 'group', name: 'Leavers', memberIds: [b.user.id, c.user.id] })).body.conversation;

    const res = await a.agent.delete(`${convUrl(g.id)}/members/${a.user.id}`);
    expect([200, 204]).toContain(res.status);

    const view = await b.agent.get(convUrl(g.id));
    expect(view.status).toBe(200);
    const members = view.body.conversation.members;
    expect(members.map((m) => m.id)).not.toContain(a.user.id);
    const owners = members.filter((m) => m.role === 'owner');
    expect(owners).toHaveLength(1);
    expect([b.user.id, c.user.id]).toContain(owners[0].id);
    expect(view.body.conversation.myRole === 'owner').toBe(owners[0].id === b.user.id);

    const gone = await a.agent.get(convUrl(g.id));
    expect(gone.status).toBe(403);
  });
});

describe('unread counts', () => {
  it('recipient unread increases with each message and resets after POST /read', async () => {
    const a = await mk('unr');
    const b = await mk('unrb');
    const dm = await createDM(a, b);

    const m1 = await sendMsg(a, dm.id, 'one');
    await sendMsg(a, dm.id, 'two');
    const m3 = await sendMsg(a, dm.id, 'three');

    const bView = await b.agent.get(convUrl(dm.id));
    expect(bView.body.conversation.unreadCount).toBe(3);
    const aView = await a.agent.get(convUrl(dm.id));
    expect(aView.body.conversation.unreadCount).toBe(0);

    const read = await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: m3.id });
    expect(read.status).toBe(204);
    expect((await b.agent.get(convUrl(dm.id))).body.conversation.unreadCount).toBe(0);

    // Read marker is monotonic: marking an older message does not increase unread again.
    await b.agent.post(`${convUrl(dm.id)}/read`).send({ messageId: m1.id });
    expect((await b.agent.get(convUrl(dm.id))).body.conversation.unreadCount).toBe(0);

    await sendMsg(a, dm.id, 'four');
    expect((await b.agent.get(convUrl(dm.id))).body.conversation.unreadCount).toBe(1);
  });
});

describe('mute', () => {
  it('PATCH /mute toggles the muted flag for the caller only', async () => {
    const a = await mk('mute');
    const b = await mk('muteb');
    const dm = await createDM(a, b);

    const on = await a.agent.patch(`${convUrl(dm.id)}/mute`).send({ muted: true });
    expect(on.status).toBe(204);
    expect((await a.agent.get(convUrl(dm.id))).body.conversation.muted).toBe(true);
    expect((await b.agent.get(convUrl(dm.id))).body.conversation.muted).toBe(false);

    const off = await a.agent.patch(`${convUrl(dm.id)}/mute`).send({ muted: false });
    expect(off.status).toBe(204);
    expect((await a.agent.get(convUrl(dm.id))).body.conversation.muted).toBe(false);
  });
});

// Keep `request` import used for unauthenticated checks.
describe('auth', () => {
  it('requires authentication for listing conversations', async () => {
    const res = await request(app).get('/api/conversations');
    expect(res.status).toBe(401);
  });
});
