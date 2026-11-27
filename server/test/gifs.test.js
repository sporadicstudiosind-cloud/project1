import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import request from 'supertest';
import { createApp, makeUser, createDM } from './helpers.js';
import { setSetting, getPublicSettings } from '../src/settings.js';

// A fake KLIPY upstream. The key is a made-up value; it only has to match the path the server builds.
const FAKE_KEY = 'test-klipy-key-0000';
let fake;
let upstreamHits = [];
let failNext = false;

const item = (id) => ({
  id,
  title: `gif ${id}`,
  file: {
    sm: {
      webp: { url: `https://static.klipy.com/a/${id}-sm.webp`, width: 100, height: 80 },
      gif: { url: `https://static.klipy.com/a/${id}-sm.gif`, width: 100, height: 80 },
    },
    md: {
      gif: { url: `https://static.klipy.com/a/${id}-md.gif`, width: 200, height: 160 },
      mp4: { url: `https://static.klipy.com/a/${id}-md.mp4`, width: 200, height: 160 },
    },
  },
});

beforeAll(async () => {
  fake = http.createServer((req, res) => {
    upstreamHits.push(req.url);
    if (failNext) {
      failNext = false;
      res.writeHead(500, { 'content-type': 'application/json' });
      return res.end('{"result":false}');
    }
    const match = req.url.match(/^\/api\/v1\/([^/]+)\/gifs\/(search|trending)\?/);
    if (!match || decodeURIComponent(match[1]) !== FAKE_KEY) {
      res.writeHead(401, { 'content-type': 'application/json' });
      return res.end('{"result":false}');
    }
    const url = new URL(req.url, 'http://x');
    if (url.searchParams.get('q') === 'boom') {
      res.writeHead(500);
      return res.end();
    }
    const list = [
      item(`${match[2]}-1`),
      item(`${match[2]}-2`),
      // Not on static.klipy.com (and one not https): must be dropped.
      { id: 'evil', title: 'x', file: { md: { gif: { url: 'https://evil.example.com/x.gif', width: 1, height: 1 } } } },
      { id: 'plain', title: 'x', file: { md: { gif: { url: 'http://static.klipy.com/x.gif', width: 1, height: 1 } } } },
    ];
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({
      result: true,
      data: { data: list, current_page: 1, per_page: 24, has_next: true },
      // Echoed back, so the test can check nothing secret is passed through.
      debug: 'ok',
    }));
  });
  await new Promise((resolve) => fake.listen(0, '127.0.0.1', resolve));
  process.env.KLIPY_BASE_URL = `http://127.0.0.1:${fake.address().port}`;
});

afterAll(async () => {
  delete process.env.KLIPY_BASE_URL;
  await new Promise((resolve) => fake.close(resolve));
});

beforeEach(() => {
  setSetting('klipy_api_key', FAKE_KEY);
  setSetting('gifs_enabled', true);
  setSetting('blocklist', []);
  upstreamHits = [];
});

const app = createApp();
const search = (agent, q, extra = '') => agent.get(`/api/gifs/search?q=${encodeURIComponent(q)}${extra}`);

describe('GIF search (KLIPY proxy)', () => {
  it('proxies results, drops non-KLIPY media and sends content_filter=high', async () => {
    const u = await makeUser(app, { prefix: 'gs' });
    const res = await search(u.agent, 'cats');
    expect(res.status).toBe(200);
    expect(res.body.hasNext).toBe(true);
    expect(res.body.items.map((g) => g.id)).toEqual(['search-1', 'search-2']);
    const g = res.body.items[0];
    expect(g.preview.url).toBe('https://static.klipy.com/a/search-1-sm.webp');
    expect(g.full.url).toBe('https://static.klipy.com/a/search-1-md.gif');
    expect(g.mp4).toBe('https://static.klipy.com/a/search-1-md.mp4');

    const sent = new URL(upstreamHits[0], 'http://x');
    expect(sent.pathname).toBe(`/api/v1/${FAKE_KEY}/gifs/search`);
    expect(sent.searchParams.get('q')).toBe('cats');
    expect(sent.searchParams.get('content_filter')).toBe('high');
    expect(sent.searchParams.get('per_page')).toBe('24');
    expect(sent.searchParams.get('format_filter')).toContain('gif');
    expect(sent.searchParams.get('customer_id')).toMatch(/^[a-f0-9]{32}$/);
    expect(sent.searchParams.get('customer_id')).not.toBe(String(u.user.id));
  });

  it('forces content_filter=high even when the client asks for something else', async () => {
    const u = await makeUser(app, { prefix: 'gf' });
    await search(u.agent, 'filter-probe', '&content_filter=off');
    expect(new URL(upstreamHits[0], 'http://x').searchParams.get('content_filter')).toBe('high');
  });

  it('never returns the API key in a response', async () => {
    const u = await makeUser(app, { prefix: 'gk' });
    const res = await search(u.agent, 'key-probe');
    expect(JSON.stringify(res.body)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(res.body)).not.toContain('debug');
    const pub = JSON.stringify(getPublicSettings());
    expect(pub).not.toContain(FAKE_KEY);
    const settings = getPublicSettings();
    expect(settings.klipy_key_set).toBe(true);
    expect(settings.klipy_key_hint).toBe(`…${FAKE_KEY.slice(-4)}`);
    expect(settings.klipy_api_key).toBeUndefined();
  });

  it('an empty query returns trending', async () => {
    const u = await makeUser(app, { prefix: 'gt' });
    const res = await u.agent.get('/api/gifs/search?q=');
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBe(2);
    expect(new URL(upstreamHits[0], 'http://x').pathname).toBe(`/api/v1/${FAKE_KEY}/gifs/trending`);
  });

  it('GET /api/gifs/trending returns the same shape', async () => {
    const u = await makeUser(app, { prefix: 'gtr' });
    const res = await u.agent.get('/api/gifs/trending?page=2');
    expect(res.status).toBe(200);
    expect(res.body.items.map((g) => g.id)).toEqual(['trending-1', 'trending-2']);
    expect(new URL(upstreamHits[0], 'http://x').searchParams.get('page')).toBe('2');
  });

  it('a blocklisted query returns no results and never reaches KLIPY', async () => {
    setSetting('blocklist', [{ id: 'b1', pattern: 'forbiddenword', isRegex: false, action: 'flag', severity: 'high' }]);
    const u = await makeUser(app, { prefix: 'gb' });
    const res = await search(u.agent, 'some forbiddenword here');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], hasNext: false });
    expect(upstreamHits.length).toBe(0);
  });

  it('identical requests are served from the cache for a minute', async () => {
    const u = await makeUser(app, { prefix: 'gc' });
    await search(u.agent, 'cache-probe');
    const again = await search(u.agent, 'cache-probe');
    expect(again.status).toBe(200);
    expect(upstreamHits.filter((p) => p.includes('q=cache-probe')).length).toBe(1);
  });

  it('a query over 50 characters is rejected', async () => {
    const u = await makeUser(app, { prefix: 'gl' });
    const res = await search(u.agent, 'x'.repeat(51));
    expect(res.status).toBe(400);
    expect(upstreamHits.length).toBe(0);
  });

  it('upstream failure is a 502 with the safe message', async () => {
    const u = await makeUser(app, { prefix: 'gu' });
    const res = await search(u.agent, 'boom');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'GIF search is unavailable right now' });
  });

  it('requires sign-in', async () => {
    const res = await request(app).get('/api/gifs/search?q=cats');
    expect(res.status).toBe(401);
  });

  it('is off without a key, and when the admin disables it', async () => {
    const u = await makeUser(app, { prefix: 'go' });
    setSetting('klipy_api_key', '');
    const off = await search(u.agent, 'nokey');
    expect(off.status).toBe(404);
    expect(upstreamHits.length).toBe(0);

    setSetting('klipy_api_key', FAKE_KEY);
    setSetting('gifs_enabled', false);
    const disabled = await search(u.agent, 'disabled');
    expect(disabled.status).toBe(404);
  });

  it('is rate limited to 30 requests a minute per user', async () => {
    const u = await makeUser(app, { prefix: 'grl' });
    for (let i = 0; i < 30; i += 1) {
      const ok = await u.agent.get('/api/gifs/trending?page=1');
      expect(ok.status).toBe(200);
    }
    const limited = await u.agent.get('/api/gifs/trending?page=1');
    expect(limited.status).toBe(429);
  });
});

describe('GIF in /api/meta', () => {
  it('gifsEnabled is true only when enabled and a key is set', async () => {
    setSetting('klipy_api_key', '');
    expect((await request(app).get('/api/meta')).body.gifsEnabled).toBe(false);
    setSetting('klipy_api_key', FAKE_KEY);
    expect((await request(app).get('/api/meta')).body.gifsEnabled).toBe(true);
    setSetting('gifs_enabled', false);
    expect((await request(app).get('/api/meta')).body.gifsEnabled).toBe(false);
  });
});

describe('GIF attachments on messages', () => {
  async function setup() {
    const a = await makeUser(app, { prefix: 'ga' });
    const b = await makeUser(app, { prefix: 'gbb' });
    const dm = await createDM(a, b);
    return { a, base: `/api/conversations/${dm.id}/messages` };
  }
  const gifAttachment = (url) => ({ url, name: 'GIF', type: 'image/gif' });

  it('accepts a KLIPY GIF as a GIF-only message', async () => {
    const { a, base } = await setup();
    const res = await a.agent.post(base).send({ body: '', attachment: gifAttachment('https://static.klipy.com/a/b/c-md.gif') });
    expect(res.status).toBe(201);
    expect(res.body.message.attachment.url).toBe('https://static.klipy.com/a/b/c-md.gif');
  });

  it('rejects other URLs as attachments', async () => {
    const { a, base } = await setup();
    const bad = [
      'https://evil.example.com/x.gif',
      'http://static.klipy.com/x.gif',
      'https://static.klipy.com.evil.example.com/x.gif',
      'https://static.klipy.com/x.png',
      'https://static.klipy.com/x.gif?track=1',
    ];
    for (const url of bad) {
      const res = await a.agent.post(base).send({ body: 'hi', attachment: gifAttachment(url) });
      expect(res.status, url).toBe(400);
    }
  });

  it('still accepts uploaded files', async () => {
    const { a, base } = await setup();
    const res = await a.agent.post(base).send({
      body: 'pic',
      attachment: { url: `/uploads/${'a'.repeat(32)}.png`, name: 'pic.png', type: 'image/png' },
    });
    expect(res.status).toBe(201);
  });
});

describe('GIF url hardening', () => {
  it('rejects path traversal and lookalike hosts', async () => {
    const { GIF_URL_RE } = await import('../src/gifs.js');
    expect(GIF_URL_RE.test('https://static.klipy.com/a/b-md.gif')).toBe(true);
    for (const u of ['https://static.klipy.com/../x.gif', 'https://static.klipy.com/a/../../x.gif',
      'https://static.klipy.com.evil.com/x.gif', 'http://static.klipy.com/x.gif', 'https://static.klipy.com@evil.com/x.gif']) {
      expect(GIF_URL_RE.test(u)).toBe(false);
    }
  });
});

describe('GIF media fallback proxy', () => {
  it('requires sign-in', async () => {
    const res = await request(app).get('/api/gifs/media').query({ u: 'https://static.klipy.com/a/b-md.gif' });
    expect(res.status).toBe(401);
  });

  it('only fetches KLIPY-hosted GIF/WebP URLs', async () => {
    const a = await makeUser(app, { prefix: 'gm' });
    for (const u of ['https://evil.example/x.gif', 'https://static.klipy.com/../x.gif', 'https://static.klipy.com/a/b.mp4', 'http://static.klipy.com/a.gif', '']) {
      const res = await a.agent.get('/api/gifs/media').query({ u });
      expect(res.status, u).toBe(400);
    }
  });
});
