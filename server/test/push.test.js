import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { createServer } from 'node:http';
import crypto from 'node:crypto';
import { Server } from 'socket.io';
import { createApp, makeUser, connectSocket } from './helpers.js';
import { attachSocket } from '../src/socket.js';
import { db } from '../src/db.js';
import { notifyNewMessage } from '../src/push.js';
import { generateVapidKeys, encryptPayload, vapidAuthHeader, b64uEncode, b64uDecode } from '../src/webpush.js';

let app, io, httpServer, base;
const sockets = [];
const realFetch = globalThis.fetch;
let pushCalls = [];
let pushStatus = {}; // endpoint -> status (default 201)
let vapidKeys;

/** A fake browser subscription (real P-256 key + auth secret) so payloads can be decrypted. */
function fakeSub(id) {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { endpoint: `https://push.test/send/${id}-${crypto.randomBytes(4).toString('hex')}`, ecdh, authBuf: auth,
    keys: { p256dh: b64uEncode(ecdh.getPublicKey()), auth: b64uEncode(auth) } };
}

/** Independent RFC 8291 receiver (node:crypto, not the code under test). */
function decrypt(sub, body) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPub = body.subarray(21, 21 + idlen);
  const cipher = body.subarray(21 + idlen);
  const secret = sub.ecdh.computeSecret(asPub);
  const uaPub = sub.ecdh.getPublicKey();
  const prk = Buffer.from(crypto.hkdfSync('sha256', secret, sub.authBuf, Buffer.concat([Buffer.from('WebPush: info\0'), uaPub, asPub]), 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', prk, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(cipher.subarray(cipher.length - 16));
  const plain = Buffer.concat([d.update(cipher.subarray(0, cipher.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

beforeAll(async () => {
  vapidKeys = await generateVapidKeys();
  process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.VAPID_SUBJECT = 'https://chat.example.test';
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  attachSocket(io);
  httpServer.on('request', app);
  await new Promise((r) => httpServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${httpServer.address().port}`;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://push.test/')) {
      pushCalls.push({ url: String(url), headers: init.headers, body: Buffer.from(init.body) });
      return new Response(null, { status: pushStatus[url] ?? 201 });
    }
    return realFetch(url, init);
  };
});
afterAll(async () => {
  globalThis.fetch = realFetch;
  delete process.env.VAPID_PUBLIC_KEY; delete process.env.VAPID_PRIVATE_KEY; delete process.env.VAPID_SUBJECT;
  for (const s of sockets) s.close();
  io.disconnectSockets(true);
  await new Promise((r) => io.close(() => r()));
  await new Promise((r) => httpServer.close(() => r()));
});
afterEach(() => { pushCalls = []; pushStatus = {}; });

async function subscribe(u, sub, extra = {}) {
  const res = await u.agent.post('/api/push/subscribe').send({ endpoint: sub.endpoint, keys: sub.keys, ...extra });
  expect(res.status).toBe(200);
}
/** Sender + N recipients in a group, each recipient with a subscription. */
async function setup(n = 1) {
  const sender = await makeUser(app, { prefix: 'ps' });
  const rcpts = [];
  for (let i = 0; i < n; i++) {
    const u = await makeUser(app, { prefix: 'pr' });
    u.sub = fakeSub(i);
    await subscribe(u, u.sub);
    rcpts.push(u);
  }
  const conv = (await sender.agent.post('/api/conversations').send({ type: 'group', name: 'Pals', memberIds: rcpts.map((r) => r.user.id) })).body.conversation;
  return { sender, rcpts, conv };
}
async function send(sender, conv, body, extra = {}) {
  const res = await sender.agent.post(`/api/conversations/${conv.id}/messages`).send({ body, ...extra });
  expect(res.status).toBe(201);
  await vi.waitFor(() => {}, { timeout: 50 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 120));
  return res.body.message;
}

describe('push crypto', () => {
  it('round-trips an aes128gcm payload through an independent RFC 8291 decrypt', async () => {
    const sub = fakeSub('rt');
    const text = JSON.stringify({ title: 'Héllo', body: 'x'.repeat(500) });
    const body = await encryptPayload(new TextEncoder().encode(text), sub.keys.p256dh, sub.keys.auth);
    expect(new DataView(body.buffer, body.byteOffset).getUint32(16)).toBe(4096);
    expect(body[20]).toBe(65);
    expect(decrypt(sub, Buffer.from(body))).toBe(text);
  });

  it('matches the RFC 8291 appendix A test vector', async () => {
    const te = new TextEncoder();
    const uaPriv = b64uDecode('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94');
    const uaPub = b64uDecode('BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
    const auth = 'BTBZMqHH6r4Tts7J_aSIgg';
    const asPriv = b64uDecode('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw');
    const asPub = b64uDecode('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    const x = (b) => b64uEncode(b.slice(1, 33)), y = (b) => b64uEncode(b.slice(33, 65));
    const ephemeral = {
      publicKey: await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: x(asPub), y: y(asPub) }, { name: 'ECDH', namedCurve: 'P-256' }, true, []),
      privateKey: await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x: x(asPub), y: y(asPub), d: b64uEncode(asPriv) }, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']),
    };
    const salt = b64uDecode('DGv6ra1nlYgDCS1FRnbzlw');
    const out = await encryptPayload(te.encode('When I grow up, I want to be a watermelon'), b64uEncode(uaPub), auth, { ephemeral, salt });
    expect(b64uEncode(out)).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
    void uaPriv;
  });

  it('produces a verifiable VAPID ES256 JWT', async () => {
    const vapid = { ...vapidKeys, subject: 'https://chat.example.test' };
    const header = await vapidAuthHeader('https://push.test/send/abc', vapid, 1_700_000_000);
    const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    expect(m).toBeTruthy();
    expect(m[4]).toBe(vapidKeys.publicKey);
    expect(JSON.parse(Buffer.from(m[2], 'base64url'))).toEqual({ aud: 'https://push.test', exp: 1_700_000_000 + 43200, sub: 'https://chat.example.test' });
    const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64uEncode(b64uDecode(vapidKeys.publicKey).slice(1, 33)), y: b64uEncode(b64uDecode(vapidKeys.publicKey).slice(33)) }, format: 'jwk' });
    expect(crypto.verify('sha256', Buffer.from(`${m[1]}.${m[2]}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(m[3], 'base64url'))).toBe(true);
  });
});

describe('push API', () => {
  it('requires auth and reports the key', async () => {
    const { default: request } = await import('supertest');
    expect((await request(app).get('/api/push/key')).status).toBe(401);
    const u = await makeUser(app);
    const res = await u.agent.get('/api/push/key');
    expect(res.body).toEqual({ enabled: true, publicKey: vapidKeys.publicKey });
    expect((await u.agent.get('/api/meta')).body.pushEnabled).toBe(true);
  });

  it('is disabled gracefully without keys', async () => {
    const saved = process.env.VAPID_PRIVATE_KEY;
    delete process.env.VAPID_PRIVATE_KEY;
    try {
      const u = await makeUser(app);
      expect((await u.agent.get('/api/push/key')).body.enabled).toBe(false);
      expect((await u.agent.get('/api/meta')).body.pushEnabled).toBe(false);
      expect(await notifyNewMessage(1)).toBe(0);
    } finally { process.env.VAPID_PRIVATE_KEY = saved; }
  });

  it('validates subscriptions', async () => {
    const u = await makeUser(app);
    const s = fakeSub('v');
    const post = (b) => u.agent.post('/api/push/subscribe').send(b);
    expect((await post({ endpoint: 'http://push.test/x', keys: s.keys })).status).toBe(400);
    expect((await post({ endpoint: 'https://push.test/' + 'a'.repeat(1000), keys: s.keys })).status).toBe(400);
    expect((await post({ endpoint: s.endpoint, keys: { p256dh: 'abc', auth: s.keys.auth } })).status).toBe(400);
    expect((await post({ endpoint: s.endpoint, keys: { p256dh: b64uEncode(crypto.randomBytes(65)).replace(/^./, 'B'), auth: 'x' } })).status).toBe(400);
    expect((await post({ endpoint: s.endpoint })).status).toBe(400);
    expect((await post({ endpoint: s.endpoint, keys: s.keys, previews: false })).body).toEqual({ ok: true });
    expect(db.prepare('SELECT previews FROM push_subscriptions WHERE endpoint = ?').get(s.endpoint).previews).toBe(0);
    // re-subscribing the same endpoint updates in place
    await post({ endpoint: s.endpoint, keys: s.keys });
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?').get(s.endpoint).n).toBe(1);
    expect((await u.agent.delete('/api/push/subscribe').send({ endpoint: s.endpoint })).body).toEqual({ ok: true });
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?').get(s.endpoint).n).toBe(0);
  });

  it('keeps at most 10 subscriptions per user, dropping the oldest', async () => {
    const u = await makeUser(app);
    const subs = Array.from({ length: 12 }, (_, i) => fakeSub(i));
    for (const s of subs) await subscribe(u, s);
    const rows = db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id = ?').all(u.user.id).map((r) => r.endpoint);
    expect(rows).toHaveLength(10);
    expect(rows).not.toContain(subs[0].endpoint);
    expect(rows).toContain(subs[11].endpoint);
  });

  it('cannot delete another user\'s subscription', async () => {
    const a = await makeUser(app); const b = await makeUser(app);
    const s = fakeSub('o'); await subscribe(a, s);
    await b.agent.delete('/api/push/subscribe').send({ endpoint: s.endpoint });
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE endpoint = ?').get(s.endpoint).n).toBe(1);
  });
});

describe('who gets a push', () => {
  it('sends an encrypted, correctly shaped payload to an offline member only', async () => {
    const { sender, rcpts, conv } = await setup(1);
    const m = await send(sender, conv, 'hello there');
    expect(pushCalls).toHaveLength(1);
    const call = pushCalls[0];
    expect(call.url).toBe(rcpts[0].sub.endpoint);
    expect(call.headers['Content-Encoding']).toBe('aes128gcm');
    expect(call.headers.Authorization).toMatch(/^vapid t=.+, k=/);
    const payload = JSON.parse(decrypt(rcpts[0].sub, call.body));
    expect(payload).toMatchObject({ body: 'hello there', conversationId: conv.id, messageId: m.id, tag: `sillychat-conv-${conv.id}` });
    expect(payload.title).toContain('Pals');
    expect(db.prepare('SELECT last_used_at FROM push_subscriptions WHERE endpoint = ?').get(rcpts[0].sub.endpoint).last_used_at).toBeTruthy();
  });

  it('never pushes to the sender', async () => {
    const { sender, conv } = await setup(1);
    await subscribe(sender, fakeSub('self'));
    await send(sender, conv, 'hi');
    expect(pushCalls.every((c) => !c.url.includes('self'))).toBe(true);
  });

  it('skips members who are connected', async () => {
    const { sender, rcpts, conv } = await setup(2);
    const s = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${rcpts[0].token}` } });
    sockets.push(s);
    await send(sender, conv, 'online test');
    expect(pushCalls.map((c) => c.url)).toEqual([rcpts[1].sub.endpoint]);
  });

  it('skips muted and notify=none members, and mentions-only unless mentioned', async () => {
    const { sender, rcpts, conv } = await setup(3);
    const setNotify = (u, v) => db.prepare('UPDATE conversation_members SET notify = ? WHERE conversation_id = ? AND user_id = ?').run(v, conv.id, u.user.id);
    setNotify(rcpts[0], 'none');
    setNotify(rcpts[1], 'mentions');
    db.prepare('UPDATE conversation_members SET muted = 1 WHERE conversation_id = ? AND user_id = ?').run(conv.id, rcpts[2].user.id);
    await send(sender, conv, 'nothing special');
    expect(pushCalls).toHaveLength(0);
    await send(sender, conv, `hey @${rcpts[1].user.username} look`);
    expect(pushCalls.map((c) => c.url)).toEqual([rcpts[1].sub.endpoint]);
  });

  it('skips members who blocked the sender', async () => {
    const { sender, rcpts, conv } = await setup(2);
    db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(rcpts[0].user.id, sender.user.id, Date.now());
    await send(sender, conv, 'blocked?');
    expect(pushCalls.map((c) => c.url)).toEqual([rcpts[1].sub.endpoint]);
  });

  it('hides text when previews are off, and for attachments uses a generic label', async () => {
    const { sender, rcpts, conv } = await setup(1);
    await subscribe(rcpts[0], rcpts[0].sub, { previews: false });
    await send(sender, conv, 'secret text');
    expect(JSON.parse(decrypt(rcpts[0].sub, pushCalls[0].body)).body).toBe('New message');
    pushCalls = [];
    await subscribe(rcpts[0], rcpts[0].sub, { previews: true });
    await send(sender, conv, '', { attachment: { url: 'https://static.klipy.com/a/b.gif', name: 'x.gif', type: 'image/gif' } });
    expect(JSON.parse(decrypt(rcpts[0].sub, pushCalls[0].body)).body).toBe('Sent a GIF');
  });

  it('truncates long previews to 120 chars', async () => {
    const { sender, rcpts, conv } = await setup(1);
    await send(sender, conv, 'y'.repeat(400));
    expect(JSON.parse(decrypt(rcpts[0].sub, pushCalls[0].body)).body.length).toBeLessThanOrEqual(120);
  });

  it('deletes subscriptions the push service reports as gone (404/410), keeps others on 500', async () => {
    const { sender, rcpts, conv } = await setup(3);
    pushStatus[rcpts[0].sub.endpoint] = 410;
    pushStatus[rcpts[1].sub.endpoint] = 404;
    pushStatus[rcpts[2].sub.endpoint] = 500;
    await send(sender, conv, 'cleanup');
    const left = db.prepare('SELECT endpoint FROM push_subscriptions WHERE user_id IN (?, ?, ?)').all(...rcpts.map((r) => r.user.id)).map((r) => r.endpoint);
    expect(left).toEqual([rcpts[2].sub.endpoint]);
  });
});
