import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { createApp, makeUser, createDM, connectSocket, waitForEvent, expectNoEvent } from './helpers.js';
import { attachSocket } from '../src/socket.js';
import { setModerationIo } from '../src/moderation.js';
import { db } from '../src/db.js';
import { resetFlood } from '../src/flood.js';
import { setSetting, getPublicSettings } from '../src/settings.js';
import {
  setImageScanner, settleImageScans, parseImageVerdict, decideImageAction, scannableKey, imagesScannedToday,
} from '../src/image-scan.js';

// ---- image scan ---- The Node server's classifier is a hook (none by default). A fake classifier decides by the
// uploaded file's text content, e.g. "VERDICT sexual_nudity 0.95" -> {"category":"sexual_nudity","confidence":0.95}.

let httpServer;
let io;
let base;
let app;
let owner;          // first account of this file's fresh database: the owner (staff, review_flags)
let alice;
let bob;
let dm;
let calls = [];

const DEFAULTS = {
  moderation_enabled: true, image_ai_scan: true, image_ai_autohide: true, image_ai_autohide_confidence: 0.85,
  image_ai_daily_limit: 300, image_ai_usage: { day: '', count: 0 }, hide_flagged: true,
  strike_threshold: 0, ban_threshold: 0,
};

function fakeScanner({ bytes, mime, model, messageId }) {
  calls.push({ mime, model, messageId, size: bytes.length });
  const text = bytes.toString('latin1');
  if (/GARBAGE/.test(text)) return Promise.resolve('I think this picture is probably fine, maybe?');
  if (/THROW/.test(text)) return Promise.reject(new Error('model exploded'));
  const m = /VERDICT (\w+) ([\d.]+)/.exec(text);
  const reply = m ? { category: m[1], confidence: Number(m[2]) } : { category: 'none', confidence: 0.99 };
  // Reply as a fenced JSON string, as chat models often do.
  return Promise.resolve('```json\n' + JSON.stringify(reply) + '\n```');
}

async function upload(user, content, { filename = 'photo.jpg', contentType = 'image/jpeg' } = {}) {
  const res = await user.agent.post('/api/uploads').attach('file', Buffer.from(content), { filename, contentType });
  expect(res.status).toBe(201);
  return res.body;
}
async function sendImage(user, content, opts = {}) {
  const att = await upload(user, content, opts);
  const res = await user.agent.post(`/api/conversations/${dm.id}/messages`)
    .send({ body: opts.body ?? '', attachment: { url: att.url, name: att.name, type: opts.declaredType ?? att.type } });
  expect(res.status).toBe(201);
  return res.body.message;
}
const flagsFor = (id) => db.prepare('SELECT * FROM moderation_flags WHERE message_id = ? ORDER BY id').all(id);
const hiddenOf = (id) => db.prepare('SELECT hidden_at AS h FROM messages WHERE id = ?').get(id)?.h != null;

beforeAll(async () => {
  httpServer = createServer();
  io = new Server(httpServer);
  app = createApp({ io });
  httpServer.on('request', app);
  attachSocket(io);
  setModerationIo(io);
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${httpServer.address().port}`;
  owner = await makeUser(app, { prefix: 'imgowner' });
  alice = await makeUser(app, { prefix: 'imgalice' });
  bob = await makeUser(app, { prefix: 'imgbob' });
  dm = await createDM(alice, bob);
});

afterAll(async () => {
  setImageScanner(null);
  io?.close();
  await new Promise((resolve) => httpServer.close(resolve));
});

beforeEach(() => {
  calls = [];
  resetFlood(); // many sends per test: keep the per-user flood bucket out of the way
  for (const [k, v] of Object.entries(DEFAULTS)) setSetting(k, v);
  setImageScanner(fakeScanner);
});

describe('image scan: pure helpers', () => {
  it('parses strict JSON verdicts robustly and rejects anything else', () => {
    expect(parseImageVerdict('{"category":"self_harm","confidence":0.9}')).toEqual({ category: 'self_harm', confidence: 0.9 });
    expect(parseImageVerdict('Sure! ```json\n{"category":"none","confidence":1}\n```')).toEqual({ category: 'none', confidence: 1 });
    expect(parseImageVerdict({ category: 'GRAPHIC_VIOLENCE', confidence: '87' })).toEqual({ category: 'graphic_violence', confidence: 0.87 });
    expect(parseImageVerdict('no json here')).toBeNull();
    expect(parseImageVerdict('{"category":"weird","confidence":0.9}')).toBeNull();
    expect(parseImageVerdict('{"category":"self_harm"}')).toBeNull();
    expect(parseImageVerdict('{"category":"self_harm","confidence":-1}')).toBeNull();
    expect(parseImageVerdict('{"category":"self_harm","confidence":500}')).toBeNull();
    expect(parseImageVerdict('[1,2]')).toBeNull();
  });

  it('only scans uploaded image/* files, never SVG or GIF-picker links', () => {
    expect(scannableKey({ url: `/uploads/${'a'.repeat(32)}.jpg`, type: 'image/jpeg' })).toBe(`${'a'.repeat(32)}.jpg`);
    expect(scannableKey({ url: `/uploads/${'a'.repeat(32)}.png`, type: 'image/png' })).not.toBeNull();
    expect(scannableKey({ url: `/uploads/${'a'.repeat(32)}`, type: 'image/svg+xml' })).toBeNull();
    expect(scannableKey({ url: 'https://static.klipy.com/x/y.gif', type: 'image/gif' })).toBeNull();
    expect(scannableKey({ url: `/uploads/${'a'.repeat(32)}.pdf`, type: 'application/pdf' })).toBeNull();
    expect(scannableKey(null)).toBeNull();
  });

  it('auto-hides only severe categories at or above the configured confidence', () => {
    const s = { image_ai_autohide: true, image_ai_autohide_confidence: 0.85 };
    expect(decideImageAction({ category: 'sexual_nudity', confidence: 0.9 }, s)).toMatchObject({ flag: true, hide: true, severity: 'high' });
    expect(decideImageAction({ category: 'sexual_nudity', confidence: 0.8 }, s)).toMatchObject({ flag: true, hide: false, severity: 'medium' });
    expect(decideImageAction({ category: 'hate_symbols', confidence: 0.99 }, s)).toMatchObject({ flag: true, hide: false, severity: 'medium' });
    expect(decideImageAction({ category: 'harassment_text', confidence: 0.6 }, s)).toMatchObject({ flag: true, hide: false, severity: 'low' });
    expect(decideImageAction({ category: 'graphic_violence', confidence: 0.4 }, s)).toEqual({ flag: false });
    expect(decideImageAction({ category: 'none', confidence: 0.99 }, s)).toEqual({ flag: false });
    expect(decideImageAction({ category: 'self_harm', confidence: 0.95 }, { ...s, image_ai_autohide: false })).toMatchObject({ flag: true, hide: false });
    expect(decideImageAction({ category: 'self_harm', confidence: 0.9 }, { ...s, image_ai_autohide_confidence: 0.95 })).toMatchObject({ hide: false });
  });
});

describe('image scan: send flow with an injected classifier', () => {
  it('does nothing without a scanner hook (the default)', async () => {
    setImageScanner(null);
    const m = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    expect(flagsFor(m.id)).toHaveLength(0);
    expect(hiddenOf(m.id)).toBe(false);
  });

  it('flags and auto-hides at high confidence on a severe category, and notifies staff', async () => {
    const staff = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${owner.token}` } });
    try {
      const flagged = waitForEvent(staff, 'moderation:flag', { timeout: 5000 });
      const m = await sendImage(alice, 'VERDICT sexual_nudity 0.95', { body: 'look at this' });
      expect(m.moderation?.hidden ?? false).toBe(false); // sending never waits for the scan
      await settleImageScans();

      const flags = flagsFor(m.id);
      expect(flags).toHaveLength(1);
      const f = flags[0];
      expect(f.source).toBe('ai');
      expect(f.model).toBe('image:workers_ai:@cf/google/gemma-4-26b-a4b-it');
      expect(JSON.parse(f.categories)).toEqual(['sexual_nudity']);
      expect(f.severity).toBe('high');
      expect(f.reason).toMatch(/^Image scan: .*confidence 0\.95/);
      expect(f.message_body).toBe('look at this'); // the message text, never the image
      expect(f.message_body).not.toContain('VERDICT');
      expect(f.reason).not.toContain('VERDICT');
      expect(hiddenOf(m.id)).toBe(true);
      expect(calls).toHaveLength(1);
      expect(calls[0].mime).toBe('image/jpeg');

      const event = await flagged;
      expect(event.messageId).toBe(m.id);
      expect(event.messageHidden).toBe(true);

      // The receiver sees the normal "hidden by moderation" state.
      const list = await bob.agent.get(`/api/conversations/${dm.id}/messages`);
      const seen = list.body.messages.find((x) => x.id === m.id);
      expect(seen.moderation.hidden).toBe(true);
      expect(seen.attachment).toBeNull();
    } finally {
      staff.close();
    }
  });

  it('flags without hiding below the auto-hide threshold or for non-severe categories', async () => {
    const a = await sendImage(alice, 'VERDICT graphic_violence 0.75');
    const b = await sendImage(alice, 'VERDICT hate_symbols 0.97');
    await settleImageScans();
    expect(flagsFor(a.id)).toHaveLength(1);
    expect(flagsFor(a.id)[0].severity).toBe('medium');
    expect(hiddenOf(a.id)).toBe(false);
    expect(flagsFor(b.id)).toHaveLength(1);
    expect(hiddenOf(b.id)).toBe(false);
  });

  it('does not hide when image_ai_autohide is off (still flags)', async () => {
    setSetting('image_ai_autohide', false);
    const m = await sendImage(alice, 'VERDICT self_harm 0.99');
    await settleImageScans();
    expect(flagsFor(m.id)).toHaveLength(1);
    expect(hiddenOf(m.id)).toBe(false);
  });

  it('takes no action when image scanning is disabled (or moderation is off)', async () => {
    setSetting('image_ai_scan', false);
    const a = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    setSetting('image_ai_scan', true);
    setSetting('moderation_enabled', false);
    const b = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    expect(calls).toHaveLength(0);
    expect(flagsFor(a.id)).toHaveLength(0);
    expect(flagsFor(b.id)).toHaveLength(0);
    expect(hiddenOf(a.id) || hiddenOf(b.id)).toBe(false);
  });

  it('does nothing on a clean verdict, an unparseable reply or a classifier error', async () => {
    const staff = await connectSocket(base, { extraHeaders: { cookie: `sc_token=${owner.token}` } });
    try {
      const quiet = expectNoEvent(staff, 'moderation:flag', 600);
      const a = await sendImage(alice, 'a nice photo of a cat');
      const b = await sendImage(alice, 'GARBAGE');
      const c = await sendImage(alice, 'THROW');
      await settleImageScans();
      await quiet;
      for (const m of [a, b, c]) {
        expect(flagsFor(m.id)).toHaveLength(0);
        expect(hiddenOf(m.id)).toBe(false);
      }
      expect(calls).toHaveLength(3);
    } finally {
      staff.close();
    }
  });

  it('respects the daily limit and counts scans for the admin counter', async () => {
    setSetting('image_ai_daily_limit', 2);
    const a = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    const b = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    const c = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    expect(calls).toHaveLength(2);
    expect(flagsFor(a.id)).toHaveLength(1);
    expect(flagsFor(b.id)).toHaveLength(1);
    expect(flagsFor(c.id)).toHaveLength(0);
    expect(hiddenOf(c.id)).toBe(false);
    expect(imagesScannedToday()).toBe(2);
    expect(getPublicSettings().image_ai_scanned_today).toBe(2);
    expect(getPublicSettings().image_ai_usage).toBeUndefined();

    // A new UTC day resets the counter.
    setSetting('image_ai_usage', { day: '2000-01-01', count: 999 });
    const d = await sendImage(alice, 'VERDICT sexual_nudity 0.99');
    await settleImageScans();
    expect(flagsFor(d.id)).toHaveLength(1);
    expect(imagesScannedToday()).toBe(1);
  });

  it('skips non-image attachments, SVGs and GIF-picker links', async () => {
    await sendImage(alice, 'VERDICT sexual_nudity 0.99', { filename: 'notes.txt', contentType: 'text/plain' });
    await sendImage(alice, '<svg>VERDICT sexual_nudity 0.99</svg>', { filename: 'x.svg', contentType: 'image/svg+xml' });
    const gif = await alice.agent.post(`/api/conversations/${dm.id}/messages`)
      .send({ body: '', attachment: { url: 'https://static.klipy.com/ii/abc/def.gif', name: 'gif', type: 'image/gif' } });
    expect([201, 400]).toContain(gif.status);
    await settleImageScans();
    expect(calls).toHaveLength(0);
  });

  it('settings are manage_ai settings: owner can change them; a plain user cannot', async () => {
    const ok = await owner.agent.patch('/api/admin/settings').send({ image_ai_daily_limit: 50, image_ai_autohide_confidence: 0.9 });
    expect(ok.status).toBe(200);
    expect(ok.body.image_ai_daily_limit).toBe(50);
    expect(ok.body.image_ai_autohide_confidence).toBe(0.9);
    expect(typeof ok.body.image_ai_scanned_today).toBe('number');
    const bad = await owner.agent.patch('/api/admin/settings').send({ image_ai_autohide_confidence: 0.2 });
    expect(bad.status).toBe(400);
    const denied = await alice.agent.patch('/api/admin/settings').send({ image_ai_scan: false });
    expect([401, 403]).toContain(denied.status);
  });
});
