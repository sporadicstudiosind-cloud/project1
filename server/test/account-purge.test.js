// Complete account deletion + retroactive sweep (server/src/account-purge.js).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// A private upload directory (the sweep removes unreferenced old files, so never share one with other test files).
const DIR = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sc-account-purge-'));
process.env.UPLOAD_DIR = DIR;
const { createApp, makeUser, createDM, PASSWORD } = await import('./helpers.js');
const { db, now } = await import('../src/db.js');
const { hashDevice } = await import('../src/devices.js');
const P = await import('../src/account-purge.js');

const app = createApp();
const DAY = 86_400_000;
let owner;

const hexKey = (ext = 'png') => `${crypto.randomBytes(16).toString('hex')}.${ext}`;
function putFile(ageDays = 0, ext = 'png') {
  const key = hexKey(ext);
  const p = path.join(DIR, key);
  fs.writeFileSync(p, Buffer.alloc(16, 1));
  const t = new Date(Date.now() - ageDays * DAY);
  fs.utimesSync(p, t, t);
  return key;
}
const exists = (key) => fs.existsSync(path.join(DIR, key));
const count = (sql, ...a) => db.prepare(sql).get(...a).n;
async function send(u, convId, body, attachmentKey, extra = {}) {
  const r = await u.agent.post(`/api/conversations/${convId}/messages`).send({
    body, ...(attachmentKey ? { attachment: { url: `/uploads/${attachmentKey}`, name: attachmentKey, type: 'image/png' } } : {}), ...extra,
  });
  expect(r.status).toBe(201);
  return r.body.message;
}
async function group(creator, others, name = 'g') {
  const r = await creator.agent.post('/api/conversations').send({ type: 'group', name, memberIds: others.map((o) => o.user.id) });
  expect([200, 201]).toContain(r.status);
  return r.body.conversation;
}
const deviceOf = (agent) => {
  const c = agent.jar.getCookie('sc_dev', { domain: '127.0.0.1', path: '/', script: false, secure: false });
  return c?.value ?? null;
};
const counterOk = (cid) => db.prepare('SELECT message_count AS n FROM conversations WHERE id = ?').get(cid).n
  === count('SELECT COUNT(*) AS n FROM messages WHERE conversation_id = ?', cid);
/** Re-arms the one-time sweep (tests only). */
const resetSweep = () => db.prepare('DELETE FROM account_sweep').run();

beforeAll(async () => {
  owner = await makeUser(app, { prefix: 'ap_own' });
  // The sweep is one-time; finish the initial pass on this (clean) database first so each test starts from "done".
  P.drainAccountPurges();
});
afterAll(() => { fs.rmSync(DIR, { recursive: true, force: true }); });

describe('self-delete erases everything the account owns', () => {
  it('messages, uploads (files on disk), avatar, prefs, reactions, votes, stars, bookmarks, scheduled, push, flags', async () => {
    const a = await makeUser(app, { prefix: 'ap_a' });
    const b = await makeUser(app, { prefix: 'ap_b' });
    const d = await makeUser(app, { prefix: 'ap_d' });
    const dmAD = await createDM(a, d);
    const g = await group(d, [a, b], 'D group');
    // A joined before B in the group (longest-standing remaining member).
    db.prepare('UPDATE conversation_members SET joined_at = joined_at - 1000 WHERE conversation_id = ? AND user_id = ?').run(g.id, a.user.id);

    const photo = putFile(), voice = putFile(0, 'webm'), avatar = putFile(), shared = putFile();
    const dMsg1 = await send(d, dmAD.id, 'hello from d', photo);
    const dMsg2 = await send(d, g.id, 'group words', voice);
    const dMsg3 = await send(d, g.id, '', shared);
    await send(d, g.id, 'nobody replied to this');
    const aMsg = await send(a, g.id, 'a reply', null, { replyToId: dMsg2.id });
    const aDm = await send(a, dmAD.id, 'a in dm');
    // Someone forwarded D's photo: their copy keeps the file alive.
    expect((await a.agent.post(`/api/messages/${dMsg3.id}/forward`).send({ conversationIds: [g.id] })).status).toBeLessThan(300);
    db.prepare("UPDATE users SET avatar_url = ?, prefs = '{\"fontSize\":\"large\"}' WHERE id = ?").run(`/uploads/${avatar}`, d.user.id);

    // D's activity on other people's content.
    db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(aMsg.id, d.user.id, '👍', now());
    const poll = await a.agent.post(`/api/conversations/${g.id}/polls`).send({ question: 'Q?', options: ['x', 'y'] });
    expect(poll.status).toBe(201);
    const pollMsg = poll.body.message;
    const optId = pollMsg.poll.options[0].id;
    expect((await d.agent.post(`/api/polls/${pollMsg.id}/vote`).send({ optionIds: [optId] })).status).toBeLessThan(300);
    expect((await d.agent.post(`/api/messages/${aMsg.id}/star`).send({ starred: true })).status).toBeLessThan(300);
    expect((await d.agent.put(`/api/messages/${aMsg.id}/bookmark`)).status).toBeLessThan(300);
    db.prepare('INSERT INTO scheduled_messages (conversation_id, user_id, body, send_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(g.id, d.user.id, 'later', now() + DAY, now());
    db.prepare('INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(d.user.id, `https://push.example/${d.user.id}`, 'k', 'a', now());
    db.prepare("INSERT INTO moderation_flags (message_id, user_id, conversation_id, message_body, source, created_at) VALUES (?, ?, ?, 'x', 'admin', ?)")
      .run(dMsg1.id, d.user.id, dmAD.id, now());
    db.prepare("INSERT INTO deleted_messages (message_id, conversation_id, user_id, body, deleted_at) VALUES (?, ?, ?, 'old words', ?)")
      .run(9_000_000 + d.user.id, g.id, d.user.id, now());
    expect(count('SELECT COUNT(*) AS n FROM device_links WHERE user_id = ?', d.user.id)).toBeGreaterThan(0);

    const res = await d.agent.delete('/api/auth/account').send({ password: PASSWORD });
    expect(res.status).toBe(204);
    const uid = d.user.id;

    // Immediately: account gone, cannot sign in, content gone.
    expect(db.prepare('SELECT 1 FROM users WHERE id = ?').get(uid)).toBeUndefined();
    expect((await request(app).post('/api/auth/login').send({ username: d.user.username, password: PASSWORD })).status).toBe(401);
    expect(count('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', uid)).toBe(0);
    for (const t of ['reactions', 'poll_votes', 'stars', 'bookmarks', 'scheduled_messages', 'push_subscriptions', 'moderation_flags',
      'conversation_members', 'device_links', 'message_mentions']) {
      expect(count(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ?`, uid), t).toBe(0);
    }
    // The replied-to message is an empty placeholder; the reply still renders with a "deleted" quote.
    const ph = db.prepare('SELECT * FROM messages WHERE id = ?').get(dMsg2.id);
    expect(ph).toMatchObject({ user_id: null, body: '', attachment_url: null });
    expect(ph.deleted_at).not.toBeNull();
    expect(db.prepare('SELECT 1 FROM messages WHERE id = ?').get(dMsg1.id)).toBeUndefined();
    const list = await a.agent.get(`/api/conversations/${g.id}/messages`);
    expect(list.status).toBe(200);
    const reply = list.body.messages.find((m) => m.id === aMsg.id);
    expect(reply.replyTo).toMatchObject({ id: dMsg2.id, deleted: true, body: '' });
    const placeholder = list.body.messages.find((m) => m.id === dMsg2.id);
    expect(placeholder).toMatchObject({ deleted: true, body: '', attachment: null, userId: null });
    expect(placeholder.author.displayName).toBe('Deleted account');
    expect(JSON.stringify(list.body)).not.toContain('group words');

    // Group handed to the longest-standing member; other people's messages survive; DM kept (A wrote in it).
    expect(db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(g.id, a.user.id).role).toBe('owner');
    expect(db.prepare('SELECT role FROM conversation_members WHERE conversation_id = ? AND user_id = ?').get(g.id, b.user.id).role).toBe('member');
    expect(db.prepare('SELECT 1 AS x FROM messages WHERE id = ?').get(aMsg.id)).toBeTruthy();
    expect(db.prepare('SELECT 1 AS x FROM messages WHERE id = ?').get(aDm.id)).toBeTruthy();
    expect(db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(dmAD.id)).toBeTruthy();
    expect(db.prepare('SELECT 1 AS x FROM polls WHERE message_id = ?').get(pollMsg.id)).toBeTruthy();
    // Counters stay consistent.
    expect(counterOk(g.id)).toBe(true);
    expect(counterOk(dmAD.id)).toBe(true);
    const convs = await a.agent.get('/api/conversations');
    expect(convs.body.conversations.find((c) => c.id === dmAD.id).unreadCount).toBe(0);

    // Stage 2 (chunked): kept deletes and files.
    expect(db.prepare('SELECT step FROM account_purges WHERE user_id = ?').get(uid).step).toBe('retained');
    P.drainAccountPurges();
    expect(db.prepare('SELECT done_at FROM account_purges WHERE user_id = ?').get(uid).done_at).not.toBeNull();
    expect(exists(photo)).toBe(false);
    expect(exists(voice)).toBe(false);
    expect(exists(avatar)).toBe(false);
    expect(exists(shared)).toBe(true); // A's forwarded copy still uses it
    expect(count('SELECT COUNT(*) AS n FROM deleted_messages WHERE user_id = ?', uid)).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM purge_files WHERE user_id = ?', uid)).toBe(0);
  });

  it('a DM where only the deleted account wrote is removed; a group with nobody left is removed', async () => {
    const a = await makeUser(app, { prefix: 'ap_a2' });
    const d = await makeUser(app, { prefix: 'ap_d2' });
    const dm = await createDM(d, a);
    await send(d, dm.id, 'only me here');
    const solo = await group(d, [a], 'solo');
    expect((await a.agent.delete(`/api/conversations/${solo.id}/members/${a.user.id}`)).status).toBeLessThan(300);
    expect((await d.agent.delete('/api/auth/account').send({ password: PASSWORD })).status).toBe(204);
    expect(db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(dm.id)).toBeUndefined();
    expect(db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(solo.id)).toBeUndefined();
  });
});

describe('device bans and sign-up pauses survive the delete', () => {
  it('a device ban on the account stays; a suspended account cannot self-delete its way to a new sign-up', async () => {
    const d = await makeUser(app, { prefix: 'ap_ban' });
    const dev = deviceOf(d.agent);
    expect(dev).toBeTruthy();
    const hash = hashDevice(dev);
    db.prepare('INSERT INTO device_bans (device_hash, user_id, banned_by, reason, created_at, expires_at) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(`${hash.slice(0, 60)}ffff`, d.user.id, owner.user.id, 'test', now()); // a ban issued through this account (other device)
    db.prepare('UPDATE users SET suspended_until = ? WHERE id = ?').run(now() + DAY, d.user.id);
    expect((await d.agent.delete('/api/auth/account').send({ password: PASSWORD })).status).toBe(204);
    expect(count('SELECT COUNT(*) AS n FROM device_bans WHERE user_id = ?', d.user.id)).toBe(1);
    expect(db.prepare('SELECT until FROM device_signup_holds WHERE device_hash = ?').get(hash).until).toBeGreaterThan(now());
    // Same browser (same sc_dev cookie) tries to sign up again.
    const again = await d.agent.post('/api/auth/register').send({ username: `apx${Date.now() % 1e6}`, password: PASSWORD, displayName: 'x' });
    expect(again.status).toBe(403);
    P.drainAccountPurges();
    expect(count('SELECT COUNT(*) AS n FROM device_bans WHERE user_id = ?', d.user.id)).toBe(1);
  });
});

describe('admin delete', () => {
  it('runs the same purge (owner deletes a user)', async () => {
    const d = await makeUser(app, { prefix: 'ap_adm' });
    const a = await makeUser(app, { prefix: 'ap_adm_a' });
    const dm = await createDM(a, d);
    const key = putFile();
    await send(d, dm.id, 'bye', key);
    await send(a, dm.id, 'hi');
    const r = await owner.agent.delete(`/api/admin/users/${d.user.id}`).send({ reason: 'test' });
    expect(r.status).toBe(204);
    expect(count('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', d.user.id)).toBe(0);
    expect(db.prepare('SELECT source FROM account_purges WHERE user_id = ?').get(d.user.id).source).toBe('admin');
    // The audit row about the account keeps its id and name (accountability).
    expect(db.prepare("SELECT target_id FROM audit_log WHERE action = 'user.delete' AND target_id = ?").get(d.user.id)).toBeTruthy();
    P.drainAccountPurges();
    expect(exists(key)).toBe(false);
  });
});

describe('chunked, resumable, idempotent purge', () => {
  it('processes files in chunks, resumes where it stopped, and re-running changes nothing', async () => {
    const d = await makeUser(app, { prefix: 'ap_chunk' });
    const a = await makeUser(app, { prefix: 'ap_chunk_a' });
    const dm = await createDM(a, d);
    await send(a, dm.id, 'keep me');
    const keys = Array.from({ length: 7 }, () => putFile());
    const ins = db.prepare(`INSERT INTO messages (conversation_id, user_id, body, attachment_url, attachment_name, attachment_type, created_at)
      VALUES (?, ?, '', ?, 'f', 'image/png', ?)`);
    for (const k of keys) ins.run(dm.id, d.user.id, `/uploads/${k}`, now());
    expect((await d.agent.delete('/api/auth/account').send({ password: PASSWORD })).status).toBe(204);
    const uid = d.user.id;
    expect(count('SELECT COUNT(*) AS n FROM purge_files WHERE user_id = ?', uid)).toBe(7);

    expect(P.purgeStep({ fileLimit: 3 })).toMatchObject({ did: 'retained', more: true });
    expect(P.purgeStep({ fileLimit: 3 })).toMatchObject({ did: 'files', more: true });
    expect(keys.filter(exists).length).toBe(4);
    expect(db.prepare('SELECT done_at FROM account_purges WHERE user_id = ?').get(uid).done_at).toBeNull();
    // "Crash" here: the next run picks up the remaining queue.
    P.purgeStep({ fileLimit: 3 });
    P.purgeStep({ fileLimit: 3 });
    expect(keys.filter(exists).length).toBe(0);
    expect(db.prepare('SELECT done_at FROM account_purges WHERE user_id = ?').get(uid).done_at).not.toBeNull();

    // Idempotent: erasing the same id again, and draining again, are no-ops for everyone else.
    const before = count('SELECT COUNT(*) AS n FROM messages');
    P.eraseAccount(uid, { source: 'self' });
    P.drainAccountPurges();
    expect(count('SELECT COUNT(*) AS n FROM messages')).toBe(before);
    expect(db.prepare('SELECT done_at FROM account_purges WHERE user_id = ?').get(uid).done_at).not.toBeNull();
    expect(counterOk(dm.id)).toBe(true);
  });
});

describe('retroactive sweep', () => {
  it('cleans content and files left behind by an already-deleted account, in chunks, once', async () => {
    const a = await makeUser(app, { prefix: 'ap_sw_a' });
    const b = await makeUser(app, { prefix: 'ap_sw_b' });
    const g = await group(a, [b], 'sweep group');
    const aMsg = await send(a, g.id, 'a stays');
    const ghost = 990_000 + Math.floor(Math.random() * 1000);
    const oldOrphanFile = putFile(30), youngOrphanFile = putFile(0), usedOldFile = putFile(30), ghostAttachment = putFile(30);
    await send(a, g.id, 'uses an old file', usedOldFile);

    // Simulate an account deleted without the cascade (foreign keys off, as on an old import).
    db.exec('PRAGMA foreign_keys = OFF');
    const t = now();
    const gm = Number(db.prepare(`INSERT INTO messages (conversation_id, user_id, body, attachment_url, attachment_name, attachment_type, created_at)
      VALUES (?, ?, 'ghost words', ?, 'f', 'image/png', ?)`).run(g.id, ghost, `/uploads/${ghostAttachment}`, t).lastInsertRowid);
    for (let i = 0; i < 3; i++) db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at) VALUES (?, ?, 'more ghost', ?)").run(g.id, ghost, t);
    db.prepare('INSERT INTO reactions (message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)').run(aMsg.id, ghost, '🙂', t);
    db.prepare('INSERT INTO stars (user_id, message_id, created_at) VALUES (?, ?, ?)').run(ghost, aMsg.id, t);
    db.prepare('INSERT INTO bookmarks (user_id, message_id, created_at) VALUES (?, ?, ?)').run(ghost, aMsg.id, t);
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(g.id, ghost, t);
    db.prepare("INSERT INTO deleted_messages (message_id, conversation_id, user_id, body, deleted_at) VALUES (?, ?, ?, 'kept ghost', ?)").run(8_000_000 + ghost, g.id, ghost, t);
    // A conversation nobody is in any more, and a dead DM (one member, no messages).
    const empty = Number(db.prepare("INSERT INTO conversations (type, name, created_at, updated_at) VALUES ('group', 'empty', ?, ?)").run(t, t).lastInsertRowid);
    const deadDm = Number(db.prepare("INSERT INTO conversations (type, created_at, updated_at) VALUES ('dm', ?, ?)").run(t, t).lastInsertRowid);
    db.prepare("INSERT INTO conversation_members (conversation_id, user_id, role, joined_at) VALUES (?, ?, 'member', ?)").run(deadDm, a.user.id, t);
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare('UPDATE conversations SET message_count = (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = conversations.id) WHERE id = ?').run(g.id);

    resetSweep();
    // One step at a time: phases advance and progress is persisted (resumable).
    const first = P.sweepStep();
    expect(first.more).toBe(true);
    expect(db.prepare('SELECT phase FROM account_sweep').get().phase).not.toBe('orphans');
    expect(count('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', ghost)).toBe(0);
    P.drainAccountPurges();

    const status = P.purgeStatus();
    expect(status.sweep).toMatchObject({ phase: 'done', done: true });
    expect(status.sweep.counts.accounts).toBeGreaterThanOrEqual(1);
    for (const tb of ['reactions', 'stars', 'bookmarks', 'conversation_members', 'deleted_messages']) {
      expect(count(`SELECT COUNT(*) AS n FROM ${tb} WHERE user_id = ?`, ghost), tb).toBe(0);
    }
    expect(db.prepare('SELECT 1 AS x FROM messages WHERE id = ?').get(gm)).toBeUndefined();
    expect(db.prepare('SELECT 1 AS x FROM messages WHERE id = ?').get(aMsg.id)).toBeTruthy();
    expect(db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(empty)).toBeUndefined();
    expect(db.prepare('SELECT 1 AS x FROM conversations WHERE id = ?').get(deadDm)).toBeUndefined();
    expect(counterOk(g.id)).toBe(true);
    expect(exists(ghostAttachment)).toBe(false);
    expect(exists(oldOrphanFile)).toBe(false);
    expect(exists(youngOrphanFile)).toBe(true); // too new: may be about to be sent
    expect(exists(usedOldFile)).toBe(true);

    // Done means done: further steps are a no-op and do not restart it.
    expect(P.sweepStep()).toEqual({ phase: 'done', more: false });
    const finishedAt = P.purgeStatus().sweep.finishedAt;
    P.drainAccountPurges();
    expect(P.purgeStatus().sweep.finishedAt).toBe(finishedAt);
  });

  it('GET /api/admin/system/account-purge is owner only', async () => {
    const r = await owner.agent.get('/api/admin/system/account-purge');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ jobs: expect.any(Object), filesQueued: expect.any(Number), sweep: { phase: 'done' } });
    const u = await makeUser(app, { prefix: 'ap_plain' });
    expect((await u.agent.get('/api/admin/system/account-purge')).status).toBe(403);
  });
});
