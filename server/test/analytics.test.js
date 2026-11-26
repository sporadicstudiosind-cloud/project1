import { describe, it, expect, beforeAll } from 'vitest';
import { createApp, makeUser } from './helpers.js';
import { db } from '../src/db.js';

const app = createApp();
let owner, admin, alice, bob, carol, dm, grp, m1;
const SECRET = 'a private message body that must never leak into conversation analytics';

const insertFlag = (o) => Number(db.prepare(`INSERT INTO moderation_flags
  (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, status, created_at)
  VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(o.messageId ?? null, o.userId, o.conversationId, o.body ?? 'x', JSON.stringify(o.categories ?? ['harassment']),
  o.severity ?? 'medium', 'r', o.source ?? 'ai', o.reporterId ?? null, o.status ?? 'open', o.at ?? Date.now()).lastInsertRowid);
const post = (u, conv, body, extra = {}) => u.agent.post(`/api/conversations/${conv.id}/messages`).send({ body, ...extra });
const auditCount = (where = '', ...p) => db.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'analytics.view' ${where}`).get(...p).n;

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'anown' });
  admin = await makeUser(app, { prefix: 'anadm' });
  alice = await makeUser(app, { prefix: 'anali', displayName: 'Alice A' });
  bob = await makeUser(app, { prefix: 'anbob', displayName: 'Bob B' });
  carol = await makeUser(app, { prefix: 'ancar', displayName: 'Carol C' });
  await owner.agent.patch(`/api/admin/users/${admin.user.id}`).send({ role: 'admin' });
  dm = (await alice.agent.post('/api/conversations').send({ type: 'dm', userId: bob.user.id })).body.conversation;
  grp = (await alice.agent.post('/api/conversations').send({ type: 'group', name: 'Study group', memberIds: [bob.user.id, carol.user.id] })).body.conversation;
  m1 = (await post(alice, dm, SECRET)).body.message;
  await post(alice, dm, 'second');
  await post(bob, dm, 'a reply', { replyToId: m1.id });
  await post(bob, dm, `hello @${alice.user.username}`);
  await post(alice, grp, 'group hi');
  await post(carol, grp, 'carol here');
  await owner.agent.patch(`/api/admin/users/${bob.user.id}`).send({ role: 'mod' });
  await owner.agent.patch(`/api/admin/users/${bob.user.id}`).send({ role: 'user' });
  insertFlag({ messageId: m1.id, userId: alice.user.id, conversationId: dm.id, body: 'x'.repeat(300), severity: 'high' });
  insertFlag({ userId: alice.user.id, conversationId: grp.id, source: 'report', reporterId: bob.user.id, status: 'upheld', categories: ['spam', 'harassment'] });
  db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?,?,?)').run(bob.user.id, alice.user.id, Date.now());
  db.prepare('DELETE FROM audit_log WHERE action = ?').run('analytics.view');
});

const URLS = () => [
  '/api/admin/analytics/overview', '/api/admin/analytics/conversations', `/api/admin/analytics/conversations/${dm.id}`, `/api/admin/analytics/users/${alice.user.id}`,
];

describe('analytics access', () => {
  it('is owner-only on every endpoint', async () => {
    for (const url of URLS()) {
      expect((await owner.agent.get(url)).status).toBe(200);
      const a = await admin.agent.get(url);
      expect(a.status).toBe(403);
      expect(a.body.error).toBe('Only the owner can see analytics');
      expect((await alice.agent.get(url)).status).toBe(403);
    }
  });
  it('404s unknown targets and 400s bad params', async () => {
    expect((await owner.agent.get('/api/admin/analytics/users/99999')).status).toBe(404);
    expect((await owner.agent.get('/api/admin/analytics/conversations/99999')).status).toBe(404);
    expect((await owner.agent.get('/api/admin/analytics/overview?days=5')).status).toBe(400);
  });
});

describe('per-user analytics', () => {
  it('returns the seeded counts', async () => {
    const r = (await owner.agent.get(`/api/admin/analytics/users/${alice.user.id}`)).body;
    expect(r.user).toMatchObject({ username: alice.user.username, status: 'active', role: 'user' });
    expect(r.messages).toMatchObject({ total: 3 });
    expect(r.messages.avgLength).toBeGreaterThan(0);
    expect(r.replies).toEqual({ sent: 0, received: 1 });
    expect(r.mentions).toEqual({ sent: 0, received: 1 });
    expect(r.blocks).toEqual({ given: 0, received: 1 });
    expect(r.reports).toEqual({ filed: 0, against: 1 });
    expect(r.moderation).toMatchObject({ flags: 2, open: 1, upheld: 1 });
    expect(r.daily30).toHaveLength(30);
    expect(r.daily30.at(-1).count).toBe(3);
    expect(r.heatmap.timezone).toBe('UTC');
    expect(r.heatmap.cells).toHaveLength(7);
    expect(r.heatmap.cells.flat().reduce((a, b) => a + b, 0)).toBe(3);
    expect(r.topConversations[0]).toMatchObject({ id: dm.id, count: 2 });
    expect(r.topConversations[0].name).toBe('Bob B');
    expect(r.topPeople.map((p) => p.id)).toContain(bob.user.id);
    expect(r.flags).toHaveLength(2);
  });
  it('shows flagged excerpts truncated to 140 characters, from the snapshot only', async () => {
    const r = (await owner.agent.get(`/api/admin/analytics/users/${alice.user.id}`)).body;
    const high = r.flags.find((f) => f.severity === 'high');
    expect(high.excerpt).toBe(`${'x'.repeat(140)}…`);
    expect(high.conversation.name).toBe('Bob B');
    const rep = r.flags.find((f) => f.source === 'report');
    expect(rep.categories).toEqual(['spam', 'harassment']);
    expect(JSON.stringify(r)).not.toContain(SECRET);
  });
  it('lists account history from the audit log', async () => {
    const r = (await owner.agent.get(`/api/admin/analytics/users/${bob.user.id}`)).body;
    const roles = r.history.filter((h) => h.action === 'user.role');
    expect(roles).toHaveLength(2);
    expect(roles[0]).toMatchObject({ detail: 'mod → user' });
    expect(roles[0].by.id).toBe(owner.user.id);
    expect(r.reports.filed).toBe(1);
    expect(r.blocks.given).toBe(1);
  });
});

describe('site-wide analytics', () => {
  it('counts the seeded site', async () => {
    const r = (await owner.agent.get('/api/admin/analytics/overview?days=7')).body;
    expect(r.days).toBe(7);
    expect(r.totals).toMatchObject({ users: 5, messages: 6, groups: 1, activeToday: 3, active7: 3 });
    expect(r.totals.dms).toBeGreaterThanOrEqual(1);
    expect(r.messagesPerDay).toHaveLength(7);
    expect(r.messagesPerDay.at(-1).count).toBe(6);
    expect(r.signupsPerDay.at(-1).count).toBe(5);
    expect(r.flagsPerDay.at(-1).count).toBe(2);
    expect(r.hourly).toHaveLength(24);
    expect(r.hourly.reduce((a, b) => a + b, 0)).toBe(6);
    expect(r.topUsers[0]).toMatchObject({ id: alice.user.id, count: 3, flags: 2 });
    expect(r.topConversations[0]).toMatchObject({ id: dm.id, count: 4 });
    expect(r.moderation).toMatchObject({ total: 2, open: 1, upheld: 1, dismissed: 0, bySource: { ai: 1, report: 1, admin: 0 }, bySeverity: { high: 1, medium: 1, low: 0 } });
    expect(r.moderation.byCategory).toEqual([{ category: 'harassment', count: 2 }, { category: 'spam', count: 1 }]);
    expect(Array.isArray(r.aiUsage)).toBe(true);
    expect(r.totals.blocklist).toBe(0);
    expect(r.totals.storedBytes).toBeGreaterThanOrEqual(0);
  });
});

describe('per-conversation analytics', () => {
  it('lists conversations sorted by activity', async () => {
    const r = (await owner.agent.get('/api/admin/analytics/conversations?sort=active&days=30')).body;
    expect(r.conversations[0]).toMatchObject({ id: dm.id, type: 'dm', members: 2, messages: 4, flags: 1, openFlags: 1 });
    const g = r.conversations.find((c) => c.id === grp.id);
    expect(g).toMatchObject({ name: 'Study group', members: 3, messages: 2, flags: 1, openFlags: 0 });
    const byFlags = (await owner.agent.get('/api/admin/analytics/conversations?sort=members')).body;
    const ids = byFlags.conversations.map((c) => c.id);
    expect(ids.indexOf(grp.id)).toBeLessThan(ids.indexOf(dm.id));
    expect(byFlags.conversations[0].members).toBeGreaterThanOrEqual(byFlags.conversations[1].members);
    const q = (await owner.agent.get('/api/admin/analytics/conversations?q=Study')).body;
    expect(q.conversations.map((c) => c.id)).toEqual([grp.id]);
  });
  it('gives detail without any message body', async () => {
    const res = await owner.agent.get(`/api/admin/analytics/conversations/${dm.id}`);
    const r = res.body;
    expect(r.conversation).toMatchObject({ type: 'dm', isSuggestionBox: false, memberCount: 2, slowModeSeconds: 0 });
    expect(r.counts.messages).toBe(4);
    expect(r.members.map((m) => m.messages).sort()).toEqual([2, 2]);
    expect(r.topPosters).toHaveLength(2);
    expect(r.daily30).toHaveLength(30);
    expect(r.heatmap.cells.flat().reduce((a, b) => a + b, 0)).toBe(4);
    expect(r.flags).toHaveLength(1);
    expect(r.flags[0].excerpt.length).toBeLessThanOrEqual(141);
    expect(res.text).not.toContain(SECRET);
    expect(res.text).not.toContain('second');
    expect(res.text).not.toContain('carol here');
  });
  it('identifies the suggestion box', async () => {
    const list = (await owner.agent.get('/api/admin/analytics/conversations')).body.conversations;
    const box = list.find((c) => c.isSuggestionBox);
    if (box) expect((await owner.agent.get(`/api/admin/analytics/conversations/${box.id}`)).body.conversation.isSuggestionBox).toBe(true);
  });
});

describe('analytics audit trail', () => {
  it('writes one analytics.view row per target per 10 minutes', async () => {
    db.prepare('DELETE FROM audit_log WHERE action = ?').run('analytics.view');
    for (let i = 0; i < 3; i++) {
      await owner.agent.get(`/api/admin/analytics/users/${alice.user.id}`);
      await owner.agent.get(`/api/admin/analytics/conversations/${dm.id}`);
      await owner.agent.get('/api/admin/analytics/overview');
      await owner.agent.get('/api/admin/analytics/conversations');
    }
    expect(auditCount()).toBe(4);
    expect(auditCount("AND target_type = 'user' AND target_id = ?", alice.user.id)).toBe(1);
    await owner.agent.get(`/api/admin/analytics/users/${bob.user.id}`);
    expect(auditCount()).toBe(5);
    // Once the window has passed, the next view is logged again.
    db.prepare("UPDATE audit_log SET created_at = created_at - 11 * 60 * 1000 WHERE action = 'analytics.view'").run();
    await owner.agent.get(`/api/admin/analytics/users/${alice.user.id}`);
    expect(auditCount()).toBe(6);
    // Failed lookups and refused requests leave no trace.
    await owner.agent.get('/api/admin/analytics/users/99999');
    await admin.agent.get(`/api/admin/analytics/users/${alice.user.id}`);
    expect(auditCount()).toBe(6);
  });
});
