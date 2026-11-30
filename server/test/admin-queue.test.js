import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, createDM } from './helpers.js';
import { db, now } from '../src/db.js';

// GET /api/admin/queue and /api/admin/queue/count: the unified mod queue. Flags are inserted directly with neutral
// placeholder text (no filter words). The first account of this file is the owner.

const app = createApp();
let owner;
let adminU;
let modU;
let plain;
let spammer;
let other;
let dm;

async function withRole(role) {
  const u = await makeUser(app, { prefix: role });
  expect((await owner.agent.patch(`/api/admin/users/${u.user.id}`).send({ role })).status).toBe(200);
  return u;
}

async function send(user, convId, body) {
  const res = await user.agent.post(`/api/conversations/${convId}/messages`).send({ body });
  expect(res.status).toBe(201);
  return res.body.message.id;
}

/** Inserts a flag row like flagMessage would (without side effects). */
function flag({ userId, messageId = null, conversationId = null, source = 'ai', severity = 'medium', model = null, reason = '', status = 'open', at = now() }) {
  return Number(db.prepare(`INSERT INTO moderation_flags (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, model, status, created_at)
    VALUES (?, ?, ?, 'placeholder text', '[]', ?, ?, ?, ?, ?, ?)`).run(messageId, userId, conversationId, severity, reason, source, model, status, at).lastInsertRowid);
}

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'qown' });
  adminU = await withRole('admin');
  modU = await withRole('mod');
  plain = await makeUser(app, { prefix: 'qplain' });
  spammer = await makeUser(app, { prefix: 'qspam' });
  other = await makeUser(app, { prefix: 'qother' });
  dm = await createDM(spammer, other);
  const t = now() - 10_000;
  // The spammer: 6 open AI flags + one image flag. The other user: a report, a filter flag, a name flag.
  for (let i = 0; i < 6; i += 1) {
    const mid = await send(spammer, dm.id, `placeholder spam ${i}`);
    flag({ userId: spammer.user.id, messageId: mid, conversationId: dm.id, severity: i === 0 ? 'high' : 'low', at: t + i });
  }
  flag({ userId: spammer.user.id, source: 'ai', model: 'image:workers_ai:test', reason: 'Image scan: placeholder', at: t + 10 });
  const om = await send(other, dm.id, 'placeholder other');
  flag({ userId: other.user.id, messageId: om, conversationId: dm.id, source: 'report', reporterId: spammer.user.id, at: t + 20 });
  flag({ userId: other.user.id, source: 'admin', model: 'blocklist', severity: 'low', at: t + 21 });
  flag({ userId: other.user.id, source: 'ai', model: 'name-check', at: t + 22 });
  flag({ userId: other.user.id, status: 'dismissed', at: t + 23 });
  // A flag on a mod (for the rank checks).
  flag({ userId: modU.user.id, severity: 'medium', at: t + 30 });
});

describe('GET /api/admin/queue', () => {
  it('needs review_flags', async () => {
    expect((await plain.agent.get('/api/admin/queue')).status).toBe(403);
    expect((await plain.agent.get('/api/admin/queue/count')).status).toBe(403);
    expect((await request(app).get('/api/admin/queue')).status).toBe(401);
    expect((await modU.agent.get('/api/admin/queue')).status).toBe(200);
  });

  it('groups by author, newest first, with per-type counts', async () => {
    const res = await owner.agent.get('/api/admin/queue');
    expect(res.status).toBe(200);
    const { groups, counts, total } = res.body;
    expect(total).toBe(3); // spammer, other, mod
    expect(groups.map((g) => g.user.id)).toEqual([modU.user.id, other.user.id, spammer.user.id]);
    const spam = groups.find((g) => g.user.id === spammer.user.id);
    expect(spam.count).toBe(7);
    expect(spam.flagIds).toHaveLength(7);
    expect(spam.flags).toHaveLength(5); // capped per group
    expect(spam.maxSeverity).toBe('high');
    expect(spam.flags[0].type).toBe('image'); // newest first
    expect(spam.flags[1].conversation).toMatchObject({ id: dm.id, type: 'dm' });
    expect(counts).toMatchObject({ all: 11, ai: 7, image: 1, report: 1, filter: 1, name: 1 });
  });

  it('filters by type and severity, sorts by severity, ungroups', async () => {
    const reports = await owner.agent.get('/api/admin/queue?type=report');
    expect(reports.body.groups).toHaveLength(1);
    expect(reports.body.groups[0].flags[0].type).toBe('report');
    const names = await owner.agent.get('/api/admin/queue?type=name');
    expect(names.body.groups[0].flags[0].type).toBe('name');
    const high = await owner.agent.get('/api/admin/queue?severity=high');
    expect(high.body.groups).toHaveLength(1);
    expect(high.body.groups[0].count).toBe(1);
    const bySev = await owner.agent.get('/api/admin/queue?sort=severity');
    expect(bySev.body.groups[0].user.id).toBe(spammer.user.id);
    expect(bySev.body.groups[0].flags[0].severity).toBe('high');
    const flat = await owner.agent.get('/api/admin/queue?group=none');
    expect(flat.body.total).toBe(11);
    expect(flat.body.groups.every((g) => g.count === 1 && g.flags.length === 1)).toBe(true);
    const dismissed = await owner.agent.get('/api/admin/queue?status=dismissed');
    expect(dismissed.body.total).toBe(1);
    expect((await owner.agent.get('/api/admin/queue?type=bogus')).status).toBe(400);
  });

  it('paginates groups', async () => {
    const p2 = await owner.agent.get('/api/admin/queue?group=none&page=2');
    expect(p2.body.pageSize).toBe(20);
    expect(p2.body.groups).toHaveLength(0);
  });

  it('reports the actions the viewer may use, with the rank rules', async () => {
    const asMod = (await modU.agent.get('/api/admin/queue')).body.groups;
    const spamForMod = asMod.find((g) => g.user.id === spammer.user.id);
    // Mod defaults: suspend yes, ban no, hide + delete yes.
    expect(spamForMod.can).toMatchObject({ review: true, hide: true, delete: true, warn: true, suspend: true, ban: false });
    const selfForMod = asMod.find((g) => g.user.id === modU.user.id);
    expect(selfForMod.can).toMatchObject({ suspend: false, ban: false, warn: false, resetName: false });

    const asAdmin = (await adminU.agent.get('/api/admin/queue')).body.groups;
    expect(asAdmin.find((g) => g.user.id === spammer.user.id).can).toMatchObject({ suspend: true, ban: true });
    // An admin outranks a mod.
    expect(asAdmin.find((g) => g.user.id === modU.user.id).can).toMatchObject({ suspend: true, ban: true });
  });

  it('the action the queue offers is the one the endpoint allows (mod cannot suspend a mod)', async () => {
    const res = await modU.agent.patch(`/api/admin/users/${modU.user.id}`).send({ suspendedUntil: now() + 3600e3, reason: 'placeholder' });
    expect(res.status).toBe(400); // own account
    const peer = await withRole('mod');
    flag({ userId: peer.user.id });
    const g = (await modU.agent.get('/api/admin/queue')).body.groups.find((x) => x.user.id === peer.user.id);
    expect(g.can.suspend).toBe(false);
    expect((await modU.agent.patch(`/api/admin/users/${peer.user.id}`).send({ suspendedUntil: now() + 3600e3, reason: 'placeholder' })).status).toBe(403);
  });

  it('count follows reviews (live badge)', async () => {
    const before = (await owner.agent.get('/api/admin/queue/count')).body.open;
    const spam = (await owner.agent.get('/api/admin/queue')).body.groups.find((g) => g.user.id === spammer.user.id);
    const res = await owner.agent.post('/api/admin/flags/bulk-review').send({ ids: spam.flagIds, action: 'dismiss' });
    expect(res.status).toBe(200);
    expect((await owner.agent.get('/api/admin/queue/count')).body.open).toBe(before - spam.flagIds.length);
    const after = (await owner.agent.get('/api/admin/queue')).body.groups;
    expect(after.some((g) => g.user.id === spammer.user.id)).toBe(false);
  });
});
