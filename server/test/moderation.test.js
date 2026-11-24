import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import request from 'supertest';

// ---- fake free AI providers ---------------------------------------------------------------------
// OpenRouter:  POST /api/v1/chat/completions        -> choices[0].message.content (JSON text)
// Gemini:      POST /v1beta/models/<m>:generateContent (x-goog-api-key) -> candidates[0].content.parts
// Each "<<<MESSAGE id=N ... MESSAGE>>>" block in the prompt is answered. Words in the text decide the verdict:
// KILLWORD high, MEANWORD medium, MILDWORD low, ERRWORD upstream 500, AUTHWORD 401, FENCEWORD fenced JSON.
// Gemini replies also carry a {thought:true} part with a misleading verdict; it must be ignored.

const fake = { requests: [], control: { openrouter: null, gemini: null }, origin: '', server: null };

const parseBlocks = (prompt) => [...String(prompt).matchAll(/<<<MESSAGE id=(\d+)\n([\s\S]*?)\nMESSAGE>>>/g)]
  .map(([, id, text]) => ({ id: Number(id), text }));

function verdictFor(text) {
  if (/KILLWORD/.test(text)) return { violation: true, categories: ['threats_violence'], severity: 'high', reason: 'threat' };
  if (/MEANWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'medium', reason: 'insult' };
  if (/MILDWORD/.test(text)) return { violation: true, categories: ['harassment'], severity: 'low', reason: 'mild' };
  return { violation: false, categories: [], severity: 'none', reason: '' };
}

function defaultAnswer(blocks) {
  if (blocks.length === 1 && /FENCEWORD/.test(blocks[0].text)) {
    return '```json\n' + JSON.stringify({ violation: true, categories: ['harassment'], severity: 'medium', reason: 'fenced' }) + '\n```';
  }
  return JSON.stringify({ results: blocks.map((b) => ({ id: b.id, ...verdictFor(b.text) })) });
}

const keywordFailure = (blocks) => {
  const all = blocks.map((b) => b.text).join('\n');
  if (/ERRWORD/.test(all)) return { status: 500, json: { error: 'upstream exploded' } };
  if (/AUTHWORD/.test(all)) return { status: 401, json: { error: 'bad key' } };
  return null;
};

const orOk = (content) => ({ status: 200, json: { id: 'fake', choices: [{ message: { role: 'assistant', content } }] } });
const gemOk = (content, blocks = []) => {
  const draft = JSON.stringify({ results: blocks.map((b) => ({ id: b.id, violation: true, categories: ['hate'], severity: 'high', reason: 'draft' })) });
  return { status: 200, json: { candidates: [{ content: { role: 'model', parts: [{ text: draft, thought: true }, { text: content }] } }] } };
};

function handleOpenRouter(body) {
  const blocks = parseBlocks((body.messages || []).map((m) => m.content).join('\n'));
  const forced = fake.control.openrouter?.({ body, blocks });
  if (forced) return { blocks, ...forced };
  const failure = keywordFailure(blocks);
  if (failure) return { blocks, ...failure };
  if (String(body.model).includes('llama-guard')) {
    return { blocks, ...orOk(/GUARDWORD/.test(blocks[0]?.text ?? '') ? 'unsafe\nS1,S10' : 'safe') };
  }
  return { blocks, ...orOk(defaultAnswer(blocks)) };
}

function handleGemini(req, body) {
  const text = [...(body.systemInstruction?.parts ?? []), ...(body.contents ?? []).flatMap((c) => c.parts ?? [])]
    .map((p) => p.text).join('\n');
  const blocks = parseBlocks(text);
  if (!req.headers['x-goog-api-key']) return { blocks, status: 403, json: { error: { message: 'API key missing' } } };
  const forced = fake.control.gemini?.({ body, blocks });
  if (forced) return { blocks, ...forced };
  const failure = keywordFailure(blocks);
  if (failure) return { blocks, ...failure };
  return { blocks, ...gemOk(defaultAnswer(blocks), blocks) };
}

function startFake() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* leave empty */ }
      let out = null;
      if (req.method === 'POST' && req.url === '/api/v1/chat/completions') {
        out = handleOpenRouter(body);
        fake.requests.push({ provider: 'openrouter', headers: req.headers, body, blocks: out.blocks });
      } else if (req.method === 'POST' && /^\/v1beta\/models\/[^/:]+:generateContent$/.test(req.url)) {
        out = handleGemini(req, body);
        fake.requests.push({ provider: 'gemini', headers: req.headers, body, blocks: out.blocks });
      }
      if (!out) out = { status: 404, json: { error: 'not found' } };
      res.writeHead(out.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    fake.server = server;
    fake.origin = `http://127.0.0.1:${server.address().port}`;
    resolve();
  }));
}

// ---- app + settings -----------------------------------------------------------------------------

let createApp;
let app;
let admin;
let makeUser;
let createDM;
let setSetting;
let db;
let moderation;
let aiProviders;
let serialize;

// Baseline for every test. Batch wait 0 so single-message tests don't sit in the batch window.
const DEFAULTS = {
  moderation_enabled: true,
  moderation_mode: 'async',
  hide_flagged: true,
  moderation_provider: 'openrouter',
  moderation_fallback: true,
  openrouter_api_key: 'or-test-key',
  moderation_model: 'openai/gpt-oss-safeguard-20b',
  gemini_api_key: '',
  gemini_model: 'gemini-test-model',
  openrouter_daily_limit: 0,
  gemini_daily_limit: 0,
  openrouter_zero_retention: false,
  moderation_batch_size: 10,
  moderation_batch_wait_seconds: 0,
  strike_threshold: 3,
  suspension_hours: 24,
  ban_threshold: 0,
};

beforeAll(async () => {
  await startFake();
  process.env.OPENROUTER_BASE_URL = `${fake.origin}/api/v1`;
  process.env.GEMINI_BASE_URL = `${fake.origin}/v1beta`;
  ({ createApp } = await import('../src/app.js'));
  ({ makeUser, createDM } = await import('./helpers.js'));
  ({ setSetting } = await import('../src/settings.js'));
  ({ db } = await import('../src/db.js'));
  moderation = await import('../src/moderation.js');
  aiProviders = await import('../src/ai-providers.js');
  serialize = await import('../src/serialize.js');
  app = createApp();

  // The first account of this file's fresh database is the admin.
  admin = await makeUser(app, { prefix: 'modadmin' });
  db.prepare("UPDATE users SET role = 'admin' WHERE id = ?").run(admin.user.id);
});

beforeEach(() => {
  aiProviders._test.reset();
  fake.requests.length = 0;
  fake.control.openrouter = null;
  fake.control.gemini = null;
  // Leftover pending rows from earlier tests must not join this test's batches.
  db.prepare("UPDATE messages SET moderation_status = 'skipped' WHERE moderation_status = 'pending'").run();
  setSetting('ai_usage', {});
  for (const [k, v] of Object.entries(DEFAULTS)) setSetting(k, v);
});

afterAll(async () => {
  fake.server.closeAllConnections?.();
  await new Promise((resolve) => fake.server.close(resolve));
});

// ---- helpers ------------------------------------------------------------------------------------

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

async function waitFor(fn, timeout = 10000) {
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
const reqs = (provider) => fake.requests.filter((r) => r.provider === provider);
const promptOf = (r) => (r.provider === 'openrouter'
  ? r.body.messages.map((m) => m.content).join('\n')
  : [...(r.body.systemInstruction?.parts ?? []), ...r.body.contents.flatMap((c) => c.parts)].map((p) => p.text).join('\n'));
const fakeCallsWith = (marker) => fake.requests.filter((r) => promptOf(r).includes(marker));

// Sends a message and waits until moderation has finished with it.
async function sendAndAwaitFlag(user, base, text, expectedStatus = 'flagged') {
  const res = await send(user, base, text);
  expect(res.status).toBe(201);
  await waitForStatus(res.body.message.id, expectedStatus);
  return res.body.message.id;
}

// ---- async moderation ---------------------------------------------------------------------------

describe('async moderation', () => {
  it('a clean message is marked clean and stays visible', async () => {
    const { a, b, base } = await pair('clean');
    const res = await send(a, base, 'hello friends');
    expect(res.status).toBe(201);
    await waitForStatus(res.body.message.id, 'clean');
    expect(flagsFor(res.body.message.id)).toHaveLength(0);
    expect(reqs('openrouter')).toHaveLength(1);
    const seen = await listed(b, base, res.body.message.id);
    expect(seen.body).toBe('hello friends');
    expect(seen.moderation).toEqual({ status: 'clean', hidden: false });
  });

  it('a high-severity violation is hidden from members but visible to admins, and counts a strike', async () => {
    const { a, b, base } = await pair('high');
    const id = await sendAndAwaitFlag(a, base, 'KILLWORD you');

    const flags = flagsFor(id);
    expect(flags).toHaveLength(1);
    expect(flags[0]).toMatchObject({ severity: 'high', source: 'ai', status: 'open', model: 'openrouter:openai/gpt-oss-safeguard-20b' });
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
    // Batch window of 1s so the three flagged messages share one request.
    setSetting('moderation_batch_wait_seconds', 1);
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await send(a, base, `KILLWORD round ${i}`)).body.message.id);
    await Promise.all(ids.map((id) => waitForStatus(id, 'flagged')));

    expect(strikesOf(a.user.id)).toBe(3);
    const until = userRow(a.user.id).suspended_until;
    expect(until).toBeGreaterThan(Date.now() + 23 * 3600e3);

    const blocked = await send(a, base, 'hello again');
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toMatch(/suspended until/);

    const clean = await send(b, base, 'still fine');
    await waitForStatus(clean.body.message.id, 'clean');
    const reaction = await a.agent.post(`${base}/${clean.body.message.id}/reactions`).send({ emoji: '👍' });
    expect(reaction.status).toBe(403);

    const audit = db.prepare("SELECT * FROM audit_log WHERE action = 'auto_suspend' AND target_id = ?").all(a.user.id);
    expect(audit).toHaveLength(1);
  }, 20000);

  it('reaching ban_threshold bans the account: login and authenticated requests are refused', async () => {
    const { a, base } = await pair('ban');
    setSetting('strike_threshold', 0);
    setSetting('ban_threshold', 2);
    setSetting('moderation_batch_wait_seconds', 1);
    const tvBefore = userRow(a.user.id).token_version;
    const first = await send(a, base, 'KILLWORD one');
    const second = await send(a, base, 'KILLWORD two');
    await waitForStatus(first.body.message.id, 'flagged');
    await waitForStatus(second.body.message.id, 'flagged');

    const row = userRow(a.user.id);
    expect(row.banned_at).toBeTypeOf('number');
    expect(row.ban_reason).toBe('Automatic: too many moderation strikes');
    expect(row.token_version).toBe(tvBefore + 1);
    expect(db.prepare("SELECT 1 FROM audit_log WHERE action = 'auto_ban' AND target_id = ?").get(a.user.id)).toBeDefined();

    const login = await request(app).post('/api/auth/login').send({ username: row.username, password: a.password });
    expect(login.status).toBe(403);
    expect(login.body.error).toMatch(/banned/);

    const old = await a.agent.get('/api/auth/me');
    expect([401, 403]).toContain(old.status);
  }, 20000);

  it('when moderation is disabled the route skips it and moderateMessage records skipped without calling the API', async () => {
    const { a, base } = await pair('off');
    setSetting('moderation_enabled', false);
    const res = await send(a, base, 'KILLWORD while disabled');
    expect(res.status).toBe(201);
    expect(statusOf(res.body.message.id)).toBeNull();
    await moderation.moderateMessage(res.body.message.id);
    expect(statusOf(res.body.message.id)).toBe('skipped');
    expect(fake.requests).toHaveLength(0);
    expect(hiddenOf(res.body.message.id)).toBe(false);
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
    expect(reqs('openrouter')).toHaveLength(2);
  }, 20000);

  it('the moderation request carries the policy, delimiters and auth headers', async () => {
    const { a, base } = await pair('shape');
    const res = await send(a, base, 'PROMPTCHECK hello');
    const id = res.body.message.id;
    await waitForStatus(id, 'clean');
    const call = fakeCallsWith('PROMPTCHECK');
    expect(call).toHaveLength(1);
    const [req] = call;
    expect(req.headers.authorization).toBe('Bearer or-test-key');
    expect(req.headers['x-title']).toBe('SillyChat');
    expect(req.headers['x-openrouter-title']).toBe('SillyChat');
    expect(req.body).toMatchObject({
      model: 'openai/gpt-oss-safeguard-20b',
      temperature: 0,
      response_format: { type: 'json_schema', json_schema: { name: 'moderation', strict: true } },
    });
    expect(req.body.messages[0].role).toBe('system');
    const user = req.body.messages[1].content;
    expect(user).toContain(`<<<MESSAGE id=${id}\nPROMPTCHECK hello\nMESSAGE>>>`);
    expect(user).toMatch(/untrusted data/);
  });
});

// ---- block mode ----------------------------------------------------------------------------------

describe('block mode', () => {
  it('a violating message is returned hidden to the sender and hidden for others', async () => {
    const { a, b, base } = await pair('blk');
    setSetting('moderation_mode', 'block');
    const res = await send(a, base, 'KILLWORD blocked');
    expect(res.status).toBe(201);
    const id = res.body.message.id;
    expect(res.body.message.body).toBe('KILLWORD blocked');
    expect(res.body.message.moderation).toMatchObject({ status: 'flagged', hidden: true });
    expect(statusOf(id)).toBe('flagged');
    expect(flagsFor(id)).toHaveLength(1);
    expect((await listed(b, base, id)).body).toBe('');
  });

  it('a clean message is delivered normally with status clean', async () => {
    const { a, b, base } = await pair('blkok');
    setSetting('moderation_mode', 'block');
    const res = await send(a, base, 'all good here');
    expect(res.body.message.body).toBe('all good here');
    expect(res.body.message.moderation.status).toBe('clean');
    expect((await listed(b, base, res.body.message.id)).body).toBe('all good here');
  });

  it('a failed check fails open in block mode: message delivered with status error', async () => {
    const { a, b, base } = await pair('blkerr');
    setSetting('moderation_mode', 'block');
    const res = await send(a, base, 'ERRWORD fail open');
    expect(res.status).toBe(201);
    expect(res.body.message.body).toBe('ERRWORD fail open');
    expect(res.body.message.moderation.status).toBe('error');
    expect((await listed(b, base, res.body.message.id)).body).toBe('ERRWORD fail open');
  });
});

// ---- classifier unit behaviour and connection test -----------------------------------------------

describe('classifyText', () => {
  it('parses a fenced JSON verdict and reports which provider and model answered', async () => {
    const v = await moderation.classifyText('FENCEWORD hi');
    expect(v).toEqual({
      violation: true, categories: ['harassment'], severity: 'medium', reason: 'fenced',
      provider: 'openrouter', model: 'openai/gpt-oss-safeguard-20b',
    });
  }, 20000);

  it('parses Llama Guard text output and maps S-codes', async () => {
    setSetting('moderation_model', 'meta-llama/llama-guard-3-8b');
    const v = await moderation.classifyText('GUARDWORD here');
    expect(v.violation).toBe(true);
    expect(v.severity).toBe('high');
    expect(v.categories.sort()).toEqual(['hate', 'threats_violence']);
  });

  it('rejects when no API key is configured', async () => {
    setSetting('openrouter_api_key', '');
    await expect(moderation.classifyText('hello')).rejects.toThrow(/No AI provider API key is configured/);
    const conn = await moderation.testConnection();
    expect(conn.ok).toBe(false);
    expect(fake.requests).toHaveLength(0);
  });

  it('testConnection succeeds with a valid key and reports the provider and model', async () => {
    const conn = await moderation.testConnection();
    expect(conn).toMatchObject({ ok: true, provider: 'openrouter', model: 'openai/gpt-oss-safeguard-20b' });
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

// ---- reports -------------------------------------------------------------------------------------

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
    await waitForStatus(msg.id, 'clean');
    expect((await a.agent.post(`${base}/${msg.id}/report`).send({})).status).toBe(400);

    const outsider = await makeUser(app, { prefix: 'repout' });
    expect((await outsider.agent.post(`${base}/${msg.id}/report`).send({})).status).toBe(403);
  });
});

// ---- DM blocks -----------------------------------------------------------------------------------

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

// ---- provider failure (fail-open). Last: the 30s provider cooldown it leaves behind must not reach other tests.

describe('provider failure', () => {
  it('a provider 500 fails open: message stays visible and pending, and OpenRouter cools down', async () => {
    const { a, b, base } = await pair('err');
    const res = await send(a, base, 'ERRWORD please');
    const id = res.body.message.id;
    await waitFor(() => moderation.moderationStatus().providers.openrouter.unavailableReason === 'provider unavailable');
    expect(statusOf(id)).toBe('pending');
    expect(flagsFor(id)).toHaveLength(0);
    expect(hiddenOf(id)).toBe(false);
    expect((await listed(b, base, id)).body).toBe('ERRWORD please');
    expect(fakeCallsWith('ERRWORD')).toHaveLength(1); // no retry: the cooldown is what stops the next call
  });
});
