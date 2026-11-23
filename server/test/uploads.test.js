import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp, makeUser } from './helpers.js';

const app = createApp();

describe('POST /api/uploads', () => {
  it('uploads a file (201), returns /uploads/ url, and the url serves the content', async () => {
    const u = await makeUser(app, { prefix: 'up' });
    const content = 'hello from sillychat upload test';
    const res = await u.agent
      .post('/api/uploads')
      .attach('file', Buffer.from(content), { filename: 'hello.txt', contentType: 'text/plain' });
    expect(res.status).toBe(201);
    expect(res.body.url).toMatch(/^\/uploads\//);
    expect(res.body.name).toBe('hello.txt');
    expect(res.body.type).toContain('text/plain');

    const served = await request(app).get(res.body.url);
    expect(served.status).toBe(200);
    expect(served.text).toBe(content);
  });

  it('returns 400 when no file is attached', async () => {
    const u = await makeUser(app, { prefix: 'upnf' });
    const res = await u.agent.post('/api/uploads').field('note', 'no file here');
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTypeOf('string');
  });

  it('returns 401 when unauthenticated', async () => {
    const res = await request(app)
      .post('/api/uploads')
      .attach('file', Buffer.from('anon'), { filename: 'anon.txt', contentType: 'text/plain' });
    expect(res.status).toBe(401);
  });
});
