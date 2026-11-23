import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, PASSWORD } from './helpers.js';

const app = createApp();

describe('security hardening', () => {
  it('changing password revokes other sessions but keeps the current one', async () => {
    const { agent, token } = await makeUser(app);
    const res = await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: 'brand-new-pass' });
    expect(res.status).toBe(204);
    // old token (another device) is now rejected
    await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`).expect(401);
    // this browser got a fresh cookie and stays logged in
    await agent.get('/api/auth/me').expect(200);
  });

  it('serves uploads sandboxed, and forces download for non-media types', async () => {
    const { agent } = await makeUser(app);
    const up = await agent.post('/api/uploads').attach('file', Buffer.from('<script>alert(1)</script>'), 'evil.xht');
    expect(up.status).toBe(201);
    const got = await request(app).get(up.body.url);
    expect(got.headers['content-security-policy']).toContain('sandbox');
    expect(got.headers['content-disposition']).toBe('attachment');
    expect(got.headers['content-type'] || '').not.toMatch(/html|xml/);

    const img = await agent.post('/api/uploads').attach('file', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'pic.png');
    const gotImg = await request(app).get(img.body.url);
    expect(gotImg.headers['content-disposition']).toBeUndefined();
    expect(gotImg.headers['content-security-policy']).toContain('sandbox');
  });

  it('rejects protocol-relative avatar URLs', async () => {
    const { agent } = await makeUser(app);
    await agent.patch('/api/users/me').send({ avatarUrl: '/\\evil.example' }).expect(400);
    await agent.patch('/api/users/me').send({ avatarUrl: '//evil.example' }).expect(400);
    await agent.patch('/api/users/me').send({ avatarUrl: 'javascript:alert(1)' }).expect(400);
    await agent.patch('/api/users/me').send({ avatarUrl: 'https://example.com/a.png' }).expect(200);
  });

  it('hides lastSeen for invisible users', async () => {
    const a = await makeUser(app);
    const b = await makeUser(app);
    await b.agent.patch('/api/users/me').send({ status: 'invisible' }).expect(200);
    const res = await a.agent.get(`/api/users/${b.user.id}`).expect(200);
    expect(res.body.user.lastSeen).toBeNull();
    expect(res.body.user.online).toBe(false);
  });
});
