import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp, makeUser, uniq } from './helpers.js';

const app = createApp();

let alice;
let bob;
let carol;
let dnToken;

beforeAll(async () => {
  dnToken = uniq('dn');
  alice = await makeUser(app, { prefix: 'alice', displayName: 'Alice Wonder' });
  bob = await makeUser(app, { prefix: 'bob', displayName: `Bob ${dnToken}` });
  carol = await makeUser(app, { prefix: 'carol', displayName: 'Carol 100%' });
});

describe('GET /api/users/search', () => {
  it('finds users by username and excludes the searcher', async () => {
    const res = await alice.agent.get('/api/users/search').query({ q: bob.user.username });
    expect(res.status).toBe(200);
    const ids = res.body.users.map((u) => u.id);
    expect(ids).toContain(bob.user.id);
    expect(ids).not.toContain(alice.user.id);
  });

  it('finds users by display name', async () => {
    const res = await alice.agent.get('/api/users/search').query({ q: dnToken });
    expect(res.status).toBe(200);
    expect(res.body.users.map((u) => u.id)).toEqual([bob.user.id]);
  });

  it('treats % as a literal character, not a LIKE wildcard', async () => {
    const res = await alice.agent.get('/api/users/search').query({ q: '%' });
    expect(res.status).toBe(200);
    const ids = res.body.users.map((u) => u.id);
    expect(ids).not.toContain(bob.user.id);
    expect(ids).not.toContain(alice.user.id);
    // Every returned user must literally contain '%' in username or display name.
    for (const u of res.body.users) {
      expect(`${u.username}${u.displayName}`).toContain('%');
    }
  });

  it('returns an empty list for a query matching nothing', async () => {
    const res = await alice.agent.get('/api/users/search').query({ q: uniq('nomatch') });
    expect(res.status).toBe(200);
    expect(res.body.users).toEqual([]);
  });

  it('requires authentication', async () => {
    const res = await request(app).get('/api/users/search').query({ q: 'x' });
    expect(res.status).toBe(401);
  });
});

describe('GET /api/users/:id', () => {
  it('returns the public user without secrets', async () => {
    const res = await alice.agent.get(`/api/users/${bob.user.id}`);
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(bob.user.id);
    expect(res.body.user.username).toBe(bob.user.username);
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.password_hash).toBeUndefined();
    expect(res.body.user.online).toBeTypeOf('boolean');
  });

  it('returns 404 for a missing user', async () => {
    const res = await alice.agent.get('/api/users/999999999');
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/users/me', () => {
  it('updates displayName, bio, avatarColor and status', async () => {
    const res = await carol.agent.patch('/api/users/me').send({
      displayName: 'Carol Updated',
      bio: 'hello bio',
      avatarColor: '#ff8800',
      status: 'away',
    });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({
      displayName: 'Carol Updated',
      bio: 'hello bio',
      avatarColor: '#ff8800',
      status: 'away',
    });

    const me = await carol.agent.get('/api/auth/me');
    expect(me.body.user).toMatchObject({ displayName: 'Carol Updated', bio: 'hello bio', avatarColor: '#ff8800' });
  });

  it('rejects an invalid avatar color', async () => {
    const res = await carol.agent.patch('/api/users/me').send({ avatarColor: 'red' });
    expect(res.status).toBe(400);
    const short = await carol.agent.patch('/api/users/me').send({ avatarColor: '#fff' });
    expect(short.status).toBe(400);
  });

  it('rejects a bio over 500 words and accepts exactly 500', async () => {
    const tooLong = await carol.agent.patch('/api/users/me').send({ bio: Array(501).fill('word').join(' ') });
    expect(tooLong.status).toBe(400);
    const ok = await carol.agent.patch('/api/users/me').send({ bio: Array(500).fill('word').join(' ') });
    expect(ok.status).toBe(200);
    const huge = await carol.agent.patch('/api/users/me').send({ bio: 'x'.repeat(4001) });
    expect(huge.status).toBe(400);
  });


  it('requires authentication', async () => {
    const res = await request(app).patch('/api/users/me').send({ bio: 'nope' });
    expect(res.status).toBe(401);
  });
});
