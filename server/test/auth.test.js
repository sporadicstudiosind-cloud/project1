import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { createApp, uniq, PASSWORD } from './helpers.js';

const app = createApp();

function setCookieFor(res, name = 'sc_token') {
  return (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));
}

describe('POST /api/auth/register', () => {
  it('returns 201 with the user, sets an httpOnly auth cookie', async () => {
    const username = uniq('reg');
    const res = await request(app)
      .post('/api/auth/register')
      .send({ username, password: PASSWORD, displayName: 'Reg Tester' });
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ username, displayName: 'Reg Tester' });
    expect(res.body.user.id).toBeTypeOf('number');
    expect(res.body.user.password_hash).toBeUndefined();
    expect(res.body.user.passwordHash).toBeUndefined();

    const cookie = setCookieFor(res);
    expect(cookie).toBeDefined();
    expect(cookie.split(';')[0].length).toBeGreaterThan('sc_token='.length);
    expect(cookie.toLowerCase()).toContain('httponly');
  });

  it('defaults displayName when omitted', async () => {
    const username = uniq('nodn');
    const res = await request(app).post('/api/auth/register').send({ username, password: PASSWORD });
    expect(res.status).toBe(201);
    expect(res.body.user.displayName).toBeTruthy();
  });

  it('returns 409 for a duplicate username, case-insensitively', async () => {
    const username = uniq('dup');
    const first = await request(app).post('/api/auth/register').send({ username: username.toLowerCase(), password: PASSWORD });
    expect(first.status).toBe(201);
    const second = await request(app).post('/api/auth/register').send({ username: username.toUpperCase(), password: PASSWORD });
    expect(second.status).toBe(409);
    expect(second.body.error).toBeTypeOf('string');
  });

  it('returns 400 for a too-short password', async () => {
    const res = await request(app).post('/api/auth/register').send({ username: uniq('shortpw'), password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTypeOf('string');
  });

  it('returns 400 for a too-short username', async () => {
    const res = await request(app).post('/api/auth/register').send({ username: 'ab', password: PASSWORD });
    expect(res.status).toBe(400);
  });

  it('returns 400 for a username with disallowed characters', async () => {
    const res = await request(app).post('/api/auth/register').send({ username: 'bad name!', password: PASSWORD });
    expect(res.status).toBe(400);
  });

  it('returns 400 when password is missing', async () => {
    const res = await request(app).post('/api/auth/register').send({ username: uniq('nopw') });
    expect(res.status).toBe(400);
  });
});

describe('POST /api/auth/login', () => {
  const username = uniq('login');

  it('setup: registers a user', async () => {
    const res = await request(app).post('/api/auth/register').send({ username, password: PASSWORD });
    expect(res.status).toBe(201);
  });

  it('returns 200 with the user and a cookie on valid credentials', async () => {
    const res = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe(username);
    expect(setCookieFor(res)).toBeDefined();
  });

  it('returns 401 for a wrong password', async () => {
    const res = await request(app).post('/api/auth/login').send({ username, password: 'wrong-password' });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid username or password');
  });

  it('returns 401 for an unknown user with the same message', async () => {
    const res = await request(app).post('/api/auth/login').send({ username: uniq('ghost'), password: PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Invalid username or password');
  });
});

describe('GET /api/auth/me', () => {
  it('returns 200 with the current user when cookie is present', async () => {
    const agent = request.agent(app);
    const username = uniq('me');
    await agent.post('/api/auth/register').send({ username, password: PASSWORD });
    const res = await agent.get('/api/auth/me');
    expect(res.status).toBe(200);
    expect(res.body.user.username).toBe(username);
    expect(res.body.user.createdAt).toBeTypeOf('number');
  });

  it('returns 401 without credentials', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
    expect(res.body.error).toBeTypeOf('string');
  });
});

describe('POST /api/auth/logout', () => {
  it('returns 204, clears the cookie, and subsequent /me is 401', async () => {
    const agent = request.agent(app);
    await agent.post('/api/auth/register').send({ username: uniq('out'), password: PASSWORD });
    expect((await agent.get('/api/auth/me')).status).toBe(200);

    const res = await agent.post('/api/auth/logout');
    expect(res.status).toBe(204);
    const cleared = setCookieFor(res);
    expect(cleared).toBeDefined();
    expect(cleared.startsWith('sc_token=;') || /Max-Age=0|1970/i.test(cleared)).toBe(true);

    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });
});

describe('bearer token authentication', () => {
  it('accepts Authorization: Bearer <jwt> taken from the register Set-Cookie', async () => {
    const username = uniq('bearer');
    const reg = await request(app).post('/api/auth/register').send({ username, password: PASSWORD });
    const token = setCookieFor(reg).split(';')[0].slice('sc_token='.length);
    expect(token.split('.')).toHaveLength(3);

    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(reg.body.user.id);
  });

  it('rejects a malformed bearer token with 401', async () => {
    const res = await request(app).get('/api/auth/me').set('Authorization', 'Bearer not.a.jwt');
    expect(res.status).toBe(401);
  });
});

describe('POST /api/auth/change-password', () => {
  it('rejects wrong current password with 401, accepts correct and then login uses new password', async () => {
    const agent = request.agent(app);
    const username = uniq('chpw');
    await agent.post('/api/auth/register').send({ username, password: PASSWORD });

    const bad = await agent.post('/api/auth/change-password').send({ currentPassword: 'nope-nope', newPassword: 'brandnew123' });
    expect(bad.status).toBe(401);

    const ok = await agent.post('/api/auth/change-password').send({ currentPassword: PASSWORD, newPassword: 'brandnew123' });
    expect(ok.status).toBe(204);

    const oldLogin = await request(app).post('/api/auth/login').send({ username, password: PASSWORD });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app).post('/api/auth/login').send({ username, password: 'brandnew123' });
    expect(newLogin.status).toBe(200);
  });
});

describe('DELETE /api/auth/account', () => {
  it('returns 204, after which /me is 401 and login fails', async () => {
    const agent = request.agent(app);
    const username = uniq('del');
    await agent.post('/api/auth/register').send({ username, password: PASSWORD });

    const res = await agent.delete('/api/auth/account').send({ password: PASSWORD });
    expect(res.status).toBe(204);

    expect((await agent.get('/api/auth/me')).status).toBe(401);
    expect((await request(app).post('/api/auth/login').send({ username, password: PASSWORD })).status).toBe(401);
  });
});
