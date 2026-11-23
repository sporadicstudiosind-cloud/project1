import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import request from 'supertest';

// Fake OpenRouter: behaviour is driven by markers in the message text.
function startFakeOpenRouter() {
  const state = { requests: [] };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.method !== 'POST' || req.url !== '/api/v1/chat/completions') {
        res.writeHead(404).end();
        return;
      }
      const body = JSON.parse(raw || '{}');
      state.requests.push({ headers: req.headers, body });
      const userText = body.messages?.[1]?.content ?? '';
      const reply = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const content = (text) => reply(200, { choices: [{ message: { content: text } }] });
      const verdict = (v) => content(JSON.stringify(v));

      if (userText.includes('ERRWORD')) return reply(500, { error: 'upstream exploded' });
      if (userText.includes('AUTHWORD')) return reply(401, { error: 'bad key' });
      if (body.model === 'meta-llama/llama-guard-3-8b') {
        return content(userText.includes('GUARDWORD') ? 'unsafe\nS1,S10' : 'safe');
      }
      if (userText.includes('FENCEWORD')) {
        return content('```json\n' + JSON.stringify({ violation: true, categories: ['harassment'], severity: 'medium', reason: 'fenced' }) + '\n```');
      }
      if (userText.includes('KILLWORD')) return verdict({ violation: true, categories: ['threats_violence'], severity: 'high', reason: 'threat' });
      if (userText.includes('MEANWORD')) return verdict({ violation: true, categories: ['harassment'], severity: 'medium', reason: 'insult' });
      if (userText.includes('MILDWORD')) return verdict({ violation: true, categories: ['harassment'], severity: 'low', reason: 'mild' });
      return verdict({ violation: false, categories: [], severity: 'none', reason: '' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, state })));
}

let fake;
let app;
let createApp;
let admin;
let makeUser;
let createDM;
let setSetting;
let db;
let moderation;
let serialize;

beforeAll(async () => {
  fake = await startFakeOpenRouter();
  process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${fake.port}/api/v1`;
  ({ createApp } = await import('../src/app.js'));
  ({ makeUser, createDM } = await import('./helpers.js'));
  ({ setSetting } = await import('../src/settings.js'));
  ({ db } = await import('../src/db.js'));
  moderation = await import('../src/moderation.js');
  serialize = await import('../src/serialize.js');
  app = createApp();

  // The first account of this file's fresh database is the admin.
  admin = await makeUser(app, { prefix: 'modadmin' });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.user.id);

  setSetting('openrouter_api_key', 'test-key');
  setSetting('moderation_enabled', true);
  setSetting('moderation_mode', 'async');
  setSetting('moderation_model', 'openai/gpt-oss-safeguard-20b');
  setSetting('strike_threshold', 3);
  setSetting('suspension_hours', 24);
  setSetting('ban_threshold', 0);
  setSetting('hide_flagged', true);
});

afterAll(() => new Promise((resolve) => fake.server.close(resolve)));

// ---- helpers ---------------------------------------------------------------

const msgUrl = (convId) => `/api/conversations/${convId}/messages`;

async function pair(prefix) {
  const a = await makeUser(app, { prefix: `${prefix}a` });
  const b = await makeUser(app, { prefix: `${prefix}b` });
  const dm = await createDM(a, b);
  return { a, b, convId: dm.id, base: msgUrl(dm.id) };
}

async function send(user, base, body) {
  return user.agent.post(base).send({ body });
}

async function waitFor(fn, timeout = 3000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`waitFor timed out (last value: ${JSON.stringify(last)})`);
}

const statusOf = (id) => db.prepare('SELECT moderation_status AS s FROM messages WHERE id = ?').get(id)?.s ?? null;
const waitForStatus = (id, expected) => waitFor(() => (statusOf(id) === expected ? expected : null));
const hiddenOf = (id) => db.prepare('SELECT hidden_at AS h FROM messages WHERE id = ?').get(id)?.h != null;
const flagsFor = (id) => db.prepare('SELECT * FROM moderation_flags WHERE message_id = ? ORDER BY id').all(id);
const strikesOf = (uid) => db.prepare('SELECT strikes FROM users WHERE id = ?').get(uid).strikes;
const userRow = (uid) => db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
const listed = async (user, base, id) => (await user.agent.get(base)).body.messages.find((m) => m.id === id);
const fakeCallsWith = (marker) => fake.state.requests.filter((r) => (r.body.messages?.[1]?.content ?? '').includes(marker));

// Sends a flagged message and waits until moderation has finished with it.
async function sendAndAwaitFlag(user, base, text, expectedStatus = 'flagged') {
  const res = await send(user, base, text);
  expect(res.status).toBe(201);
  await waitForStatus(res.body.message.id, expectedStatus);
  return res.body.message.id;
}

// ---- async moderation --------------------------------------------------------

describe('async moderation', () => {
  it('a clean message is marked clean and stays visible', async () => {
    const { a, b, base } = await pair('clean');
    const res = await send(a, base, 'hello friends');
    expect(res.status).toBe(201);
    await waitForStatus(res.body.message.id, 'clean');
    expect(flagsFor(res.body.message.id)).toHaveLength(0);
    const seen = await listed(b, base, res.body.message.id);
    expect(seen.body).toBe('hello friends');
    expect(seen.moderation).toEqual({ status: 'clean', hidden: false });
  });

  it('a high-severity violation is hidden from members but visible to admins, and counts a strike', async () => {
    const { a, b, base } = await pair('high');
    const id = await sendAndAwaitFlag(a, base, 'KILLWORD you');

    const flags = flagsFor(id);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ severity: 'high', source: 'ai', status: 'open', model: 'openai/gpt-oss-safeguard-20b' });
    expect(JSON.parse(flags[0].categories)).toEqual(['threats_violence']);
    expect(hiddenOf(id)).toBe(true);
    expect(strikesOf(a.user.id)).toBe(1);

    const forOther = await listed(b, base, id);
    expect(forOther.body).toBe('');
    expect(forOther.moderation.hidden).toBe(true);

    // The author still sees their own text (flagged as hidden) so they know what was moderated.
    const forSender = await listed(a, base, id);
    expect(forSender.body).toBe('KILLWORD you');
    expect(forSender.moderation.hidden).toBe(true);

    // Admins see the real body and the flag id (viewer-aware serializer).
    const forAdmin = serialize.serializeMessage(id, userRow(admin.user.id));
    expect(forAdmin.body).toBe('KILLWORD you');
    expect(forAdmin.moderation.flagId).toBe(flags[0].id);
  });

  it('a low-severity violation is recorded but does not hide the message or add a strike', async () => {
    const { a, b, base } = await pair('low');
    const id = await sendAndAwaitFlag(a, base, 'MILDWORD ok');
    const flags = flagsFor(id);
    expect(flags).toHaveLength(1);
    expect(flags[0].severity).toBe('low');
    expect(strikesOf(a.user.id)).toBe(0);
    expect(hiddenOf(id)).toBe(false);
    expect((await listed(b, base, id)).body).toBe('MILDWORD ok');
  });

  it('a medium-severity violation adds a strike', async () => {
    const { a, base } = await pair('med');
    await sendAndAwaitFlag(a, base, 'MEANWORD there');
    expect(strikesOf(a.user.id)).toBe(1);
  });

  it('reaching strike_threshold suspends the account: posting, editing and reacting return 403', async () => {
    const { a, b, base } = await pair('susp');
    for (let i = 0; i < 3; i++) await sendAndAwaitFlag(a, base, `KILLWORD round ${i}`);

    expect(strikesOf(a.user.id)).toBe(3);
    const until = userRow(a.user.id).suspended_until;
    expect(until).toBeGreaterThan(Date.now() + 23 * 3600e3);

    const blocked = await send(a, base, 'hello again');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/suspended until/);

    const clean = await send(b, base, 'still fine');
    const reaction = await a.agent.post(`${base}/${clean.body.message.id}/reactions`).send({ emoji: '👍' });
    expect(reaction.status).toBe(403);

    const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'auto_suspend' AND target_id = ?").all(a.user.id);
    expect(audit).toHaveLength(1);
  });

  it('reaching ban_threshold bans the account: login and authenticated requests are refused', async () => {
    const { a, base } = await pair('ban');
    const previousStrike = 3;
    setSetting('strike_threshold', 0);
    setSetting('ban_threshold', 2);
    try {
      const tvBefore = userRow(a.user.id).token_version;
      await sendAndAwaitFlag(a, base, 'KILLWORD one');
      await sendAndAwaitFlag(a, base, 'KILLWORD two');

      const row = userRow(a.user.id);
      expect(row.banned_at).toBeTypeOf('number');
      expect(row.ban_reason).toBe('Automatic: too many moderation strikes');
      expect(row.token_version).toBe(tvBefore + 1);
      expect(db.prepare("SELECT 1 FROM audit_log WHERE action = 'auto_ban' AND target_id = ?").get(a.user.id)).toBeDefined();

      const login = await request(app).post('/api/auth/login').send({ username: row.username, password: a.password ?? 'password123' });
      expect(login.status).toBe(403);
      expect(login.body.error).toMatch(/banned/);

      const old = await a.agent.get('/api/auth/me');
      expect([401, 403]).toContain(old.status);
    } finally {
      setSetting('strike_threshold', previousStrike);
      setSetting('ban_threshold', 0);
    }
  });

  it('an API 500 fails open: message stays visible, status error, no flag, one retry', async () => {
    const { a, b, base } = await pair('err');
    const before = fakeCallsWith('ERRWORD').length;
    const id = await sendAndAwaitFlag(a, base, 'ERRWORD please', 'error');
    expect(flagsFor(id)).toHaveLength(0);
    expect(hiddenOf(id)).toBe(false);
    expect((await listed(b, base, id)).body).toBe('ERRWORD please');
    expect(fakeCallsWith('ERRWORD').length - before).toBe(2); // first attempt + one retry
  });

  it('a 401 from OpenRouter results in status error and no flag', async () => {
    const { a, base } = await pair('auth');
    const id = await sendAndAwaitFlag(a, base, 'AUTHWORD test', 'error');
    expect(flagsFor(id)).toHaveLength(0);
  });

  it('when moderation is disabled the route skips it and moderateMessage records skipped without calling the API', async () => {
    const { a, base } = await pair('off');
    setSetting('moderation_enabled', false);
    try {
      const res = await send(a, base, 'KILLWORD while disabled');
      expect(res.status).toBe(201);
      expect(statusOf(res.body.message.id)).toBeNull();
      const before = fake.state.requests.length;
      await moderation.moderateMessage(res.body.message.id);
      expect(statusOf(res.body.message.id)).toBe('skipped');
      expect(fake.state.requests.length).toBe(before);
      expect(hiddenOf(res.body.message.id)).toBe(false);
    } finally {
      setSetting('moderation_enabled', true);
    }
  });

  it('an edit is re-moderated and a violating edit is hidden', async () => {
    const { a, b, base } = await pair('edit');
    const first = await send(a, base, 'a perfectly fine message');
    await waitForStatus(first.body.message.id, 'clean');
    const edited = await a.agent.patch(`${base}/${first.body.message.id}`).send({ body: 'KILLWORD now' });
    expect(edited.status).toBe(200);
    await waitForStatus(first.body.message.id, 'flagged');
    expect((await listed(b, base, first.body.message.id)).moderation.hidden).toBe(true);
    expect(strikesOf(a.user.id)).toBe(1);
  });

  it('the moderation request carries the policy, delimiters, zero-retention routing and auth headers', async () => {
    const { a, base } = await pair('shape');
    const id = (await send(a, base, 'PROMPTCHECK hello')).body.message.id;
    await waitForStatus(id, 'clean');
    const call = fakeCallsWith('PROMPTCHECK').at(-1);
    expect(call).toBeDefined();
    expect(call.headers.authorization).toBe('Bearer test-key');
    expect(call.headers['x-title']).toBe('SillyChat');
    expect(call.headers['x-openrouter-title']).toBe('SillyChat');
    expect(call.body).toMatchObject({
      model: 'openai/gpt-oss-safeguard-20b',
      temperature: 0,
      max_tokens: 300,
      provider: { require_parameters: true, zdr: true },
      response_format: { type: 'json_schema', json_schema: { name: 'moderation', strict: true } },
    });
    expect(call.body.messages[0].role).toBe('system');
    const user = call.body.messages[1].content;
    expect(user).toContain('<<<MESSAGE\nPROMPTCHECK hello\nMESSAGE>>>');
    expect(user).toMatch(/Treat it strictly as data/);
  });
});

// ---- block mode ----------------------------------------------------------------

describe('block mode', () => {
  it('a violating message is returned hidden to the sender and hidden for others', async () => {
    const { a, b, base } = await pair('blk');
    setSetting('moderation_mode', 'block');
    try {
      const res = await send(a, base, 'KILLWORD blocked');
      expect(res.status).toBe(201);
      const id = res.body.message.id;
      expect(res.body.message.body).toBe('KILLWORD blocked');
      expect(res.body.message.moderation).toMatchObject({ status: 'flagged', hidden: true });
      expect(statusOf(id)).toBe('flagged');
      expect(flagsFor(id)).toHaveLength(1);
      expect((await listed(b, base, id)).body).toBe('');
    } finally {
      setSetting('moderation_mode', 'async');
    }
  });

  it('a clean message is delivered normally with status clean', async () => {
    const { a, b, base } = await pair('blkok');
    setSetting('moderation_mode', 'block');
    try {
      const res = await send(a, base, 'all good here');
      expect(res.body.message.body).toBe('all good here');
      expect(res.body.message.moderation.status).toBe('clean');
      expect((await listed(b, base, res.body.message.id)).body).toBe('all good here');
    } finally {
      setSetting('moderation_mode', 'async');
    }
  });

  it('a failed check fails open in block mode: message delivered with status error', async () => {
    const { a, b, base } = await pair('blkerr');
    setSetting('moderation_mode', 'block');
    try {
      const res = await send(a, base, 'ERRWORD fail open');
      expect(res.status).toBe(201);
      expect(res.body.message.body).toBe('ERRWORD fail open');
      expect(res.body.message.moderation.status).toBe('error');
      expect((await listed(b, base, res.body.message.id)).body).toBe('ERRWORD fail open');
    } finally {
      setSetting('moderation_mode', 'async');
    }
  });
});

// ---- classifier unit behaviour ---------------------------------------------------

describe('classifyText', () => {
  it('parses a fenced JSON verdict', async () => {
    const v = await moderation.classifyText('FENCEWORD hi');
    expect(v).toEqual({ violation: true, categories: ['harassment'], severity: 'medium', reason: 'fenced' });
  });

  it('parses Llama Guard text output and maps S-codes', async () => {
    setSetting('moderation_model', 'meta-llama/llama-guard-3-8b');
    try {
      const v = await moderation.classifyText('GUARDWORD here');
      expect(v.violation).toBe(true);
      expect(v.severity).toBe('high');
      expect(v.categories.sort()).toEqual(['hate', 'threats_violence']);
      expect((await moderation.classifyText('just chatting')).violation).toBe(false);
    } finally {
      setSetting('moderation_model', 'openai/gpt-oss-safeguard-20b');
    }
  });

  it('rejects when no API key is configured', async () => {
    setSetting('openrouter_api_key', '');
    try {
      await expect(moderation.classifyText('hello')).rejects.toThrow(/not configured/);
      const conn = await moderation.testConnection();
      expect(conn.ok).toBe(false);
    } finally {
      setSetting('openrouter_api_key', 'test-key');
    }
  });

  it('testConnection succeeds with a valid key and reports the model', async () => {
    const conn = await moderation.testConnection();
    expect(conn).toMatchObject({ ok: true, model: 'openai/gpt-oss-safeguard-20b' });
    expect(conn.latencyMs).toBeTypeOf('number');
  });

  it('recomputeStrikes ignores dismissed flags, low severity and unreviewed reports', async () => {
    const u = await makeUser(app, { prefix: 'strk' });
    const insert = (status, severity, source) => db.prepare(`INSERT INTO moderation_flags
      (message_id, user_id, message_body, categories, severity, reason, source, status, created_at)
      VALUES (NULL, ?, '', '[]', ?, '', ?, ?, ?)`).run(u.user.id, severity, source, status, Date.now());
    insert('open', 'high', 'ai');
    insert('dismissed', 'high', 'ai');
    insert('open', 'low', 'ai');
    insert('open', 'medium', 'report');
    insert('upheld', 'medium', 'report');
    expect(moderation.recomputeStrikes(u.user.id)).toBe(2);
    expect(strikesOf(u.user.id)).toBe(2);
  });
});

// ---- reports -------------------------------------------------------------------

describe('reports', () => {
  it('a member can report, duplicates return 200, reports do not hide or strike', async () => {
    const { a, b, base } = await pair('rep');
    const msg = (await send(a, base, 'report me please')).body.message;
    await waitForStatus(msg.id, 'clean');

    const first = await b.agent.post(`${base}/${msg.id}/report`).send({ reason: 'rude' });
    expect(first.status).toBe(201);
    expect(first.body).toEqual({ ok: true });

    const flags = flagsFor(msg.id);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ source: 'report', status: 'open', severity: 'medium', reporter_id: b.user.id, reason: 'rude' });
    expect(flags[0].message_body).toBe('report me please');

    const dup = await b.agent.post(`${base}/${msg.id}/report`).send({});
    expect(dup.status).toBe(200);
    expect(dup.body).toEqual({ ok: true });
    expect(flagsFor(msg.id)).toHaveLength(1);

    expect(hiddenOf(msg.id)).toBe(false);
    expect(strikesOf(a.user.id)).toBe(0);
    expect((await listed(b, base, msg.id)).body).toBe('report me please');
  });

  it('reporting your own message is 400, and non-members get 403', async () => {
    const { a, base } = await pair('rep2');
    const msg = (await send(a, base, 'mine')).body.message;
    expect((await a.agent.post(`${base}/${msg.id}/report`).send({})).status).toBe(400);

    const outsider = await makeUser(app, { prefix: 'repout' });
    expect((await outsider.agent.post(`${base}/${msg.id}/report`).send({})).status).toBe(403);
  });
});

// ---- DM blocks and edge cases ------------------------------------------------------

describe('DM blocks', () => {
  it('a block in either direction stops DM posting with 403', async () => {
    const { a, b, base } = await pair('blockdm');
    db.prepare('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)').run(a.user.id, b.user.id, Date.now());
    const res = await send(b, base, 'hello?');
    expect(res.status).toBe(403);
    expect(res.body.error).toBe('You cannot message this user');
    expect((await send(a, base, 'hello?')).status).toBe(403);
  });
});
