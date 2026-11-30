import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import http from 'node:http';

// Groq / Cerebras / Mistral (OpenAI-compatible) provider tests against a fake server.
// Paths: /groq/chat/completions, /cerebras/chat/completions, /mistral/chat/completions, /or/chat/completions.

const NAMES = ['groq', 'cerebras', 'mistral'];
const fake = { requests: [], control: {}, origin: '', server: null };

const parseBlocks = (prompt) => [...String(prompt).matchAll(/<<<MESSAGE id=(\d+)\n([\s\S]*?)\nMESSAGE>>>/g)]
  .map(([, id, text]) => ({ id: Number(id), text }));
const answer = (blocks) => JSON.stringify({
  results: blocks.map((b) => (/MEANWORD/.test(b.text)
    ? { id: b.id, violation: true, categories: ['harassment'], severity: 'medium', reason: 'insult' }
    : { id: b.id, violation: false, categories: [], severity: 'none', reason: '' })),
});

function startFake() {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const m = req.url.match(/^\/(groq|cerebras|mistral|or)\/chat\/completions$/);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
      const out = { status: 404, json: {}, headers: {} };
      if (m && req.method === 'POST') {
        const provider = m[1];
        const blocks = parseBlocks((body.messages || []).map((x) => x.content).join('\n'));
        fake.requests.push({ provider, headers: req.headers, body });
        const forced = fake.control[provider]?.({ body, blocks, req });
        Object.assign(out, forced || (/^Bearer \S+/.test(req.headers.authorization || '')
          ? { status: 200, json: { choices: [{ message: { role: 'assistant', content: answer(blocks) } }] } }
          : { status: 401, json: { error: 'no key' } }));
      }
      res.writeHead(out.status, { 'content-type': 'application/json', ...out.headers });
      res.end(JSON.stringify(out.json));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    fake.server = server;
    fake.origin = `http://127.0.0.1:${server.address().port}`;
    resolve();
  }));
}

let ai, setSetting, getSetting, makeUser, admin, app;
const reqs = (p) => fake.requests.filter((r) => r.provider === p);
const items = [{ id: 1, text: 'hello there' }, { id: 2, text: 'MEANWORD you' }];

const BASE = {
  moderation_provider: 'groq', moderation_fallback: true,
  openrouter_api_key: '', gemini_api_key: '', groq_api_key: '', cerebras_api_key: '', mistral_api_key: '',
  groq_model: 'groq-test', cerebras_model: 'cerebras-test', mistral_model: 'mistral-test', moderation_model: 'or-test',
  groq_daily_limit: 900, cerebras_daily_limit: 0, mistral_daily_limit: 0, openrouter_daily_limit: 50,
};

beforeAll(async () => {
  await startFake();
  process.env.GROQ_BASE_URL = `${fake.origin}/groq`;
  process.env.CEREBRAS_BASE_URL = `${fake.origin}/cerebras`;
  process.env.MISTRAL_BASE_URL = `${fake.origin}/mistral`;
  process.env.OPENROUTER_BASE_URL = `${fake.origin}/or`;
  const { createApp } = await import('../src/app.js');
  ({ makeUser } = await import('./helpers.js'));
  ({ setSetting, getSetting } = await import('../src/settings.js'));
  ai = await import('../src/ai-providers.js');
  app = createApp();
  admin = await makeUser(app, { prefix: 'freeadmin' });
});
beforeEach(() => {
  ai._test.reset();
  setSetting('name_ai_check', false); // these tests count AI requests; account-name checks are covered in name-holds.test.js
  fake.requests.length = 0;
  fake.control = {};
  setSetting('ai_usage', {});
  for (const [k, v] of Object.entries(BASE)) setSetting(k, v);
});
afterAll(async () => {
  fake.server.closeAllConnections?.();
  await new Promise((r) => fake.server.close(r));
});

describe.each(NAMES)('%s provider', (name) => {
  const key = `${name}-secret-key-1234`;
  beforeEach(() => { setSetting('moderation_provider', name); setSetting(`${name}_api_key`, key); });

  it('parses a batch, sends Bearer auth, JSON mode, temperature 0, and counts the request', async () => {
    const r = await ai.classifyBatch(items);
    expect(r.provider).toBe(name);
    expect(r.model).toBe(`${name}-test`);
    expect(r.verdicts.get(1).violation).toBe(false);
    expect(r.verdicts.get(2)).toMatchObject({ violation: true, severity: 'medium', categories: ['harassment'] });
    const [req] = reqs(name);
    expect(req.headers.authorization).toBe(`Bearer ${key}`);
    expect(req.body).toMatchObject({ model: `${name}-test`, temperature: 0, response_format: { type: 'json_object' } });
    expect(ai.usedToday(name)).toBe(1);
  });

  it('retries without response_format when the provider rejects it', async () => {
    let n = 0;
    fake.control[name] = ({ blocks }) => (n++ === 0 ? { status: 400, json: { error: { message: 'response_format is not supported' } } } : null);
    const r = await ai.classifyBatch(items);
    expect(r.verdicts.size).toBe(2);
    expect(reqs(name)).toHaveLength(2);
    expect(reqs(name)[1].body).not.toHaveProperty('response_format');
  });

  it('429 with Retry-After cools the provider down for that long', async () => {
    fake.control[name] = () => ({ status: 429, headers: { 'retry-after': '120' }, json: { error: 'slow down' } });
    await expect(ai.classifyBatch(items)).rejects.toMatchObject({ status: 503 });
    const st = ai.providerStatus().providers[name];
    expect(st).toMatchObject({ available: false, unavailableReason: 'rate limited' });
    expect(st.availableAt).toBeGreaterThan(Date.now() + 100e3);
    expect(st.availableAt).toBeLessThan(Date.now() + 130e3);
    await expect(ai.classifyBatch(items)).rejects.toMatchObject({ status: 503 });
    expect(reqs(name)).toHaveLength(1); // cooled down: not called again
  });

  it('401 is a hard stop with "API key rejected" for ~10 minutes', async () => {
    fake.control[name] = () => ({ status: 401, json: { error: 'bad key' } });
    await expect(ai.classifyBatch(items)).rejects.toMatchObject({ status: 503 });
    const st = ai.providerStatus().providers[name];
    expect(st).toMatchObject({ available: false, unavailableReason: 'API key rejected' });
    expect(st.availableAt).toBeGreaterThan(Date.now() + 9 * 60e3);
  });

  it('falls back to the next keyed provider on failure', async () => {
    fake.control[name] = () => ({ status: 500, json: {} });
    setSetting('openrouter_api_key', 'or-key');
    const r = await ai.classifyBatch(items);
    expect(r.provider).toBe('openrouter');
  });

  it('GET and PATCH settings never return the key, only key_set and a hint', async () => {
    const NEW = `${name}-NEWKEY-abcdefgh9876`;
    const patched = await admin.agent.patch('/api/admin/settings').send({ [`${name}_api_key`]: NEW });
    expect(patched.status).toBe(200);
    for (const body of [patched.body, (await admin.agent.get('/api/admin/settings')).body]) {
      expect(JSON.stringify(body)).not.toContain(NEW);
      expect(body).not.toHaveProperty(`${name}_api_key`);
      expect(body[`${name}_key_set`]).toBe(true);
      expect(body[`${name}_key_hint`]).toBe(`${NEW.slice(0, 6)}…9876`);
    }
    expect(getSetting(`${name}_api_key`)).toBe(NEW);
  });

  it('admin test endpoint classifies through this provider', async () => {
    const r = await admin.agent.post('/api/admin/settings/test').send({ provider: name });
    expect(r.body).toMatchObject({ ok: true, provider: name, model: `${name}-test` });
  });
});

describe('order and defaults', () => {
  it('primary first, then gemini, groq, cerebras, mistral, openrouter; keyless providers are skipped silently', async () => {
    setSetting('moderation_provider', 'mistral');
    expect(ai.providerOrder()).toEqual(['mistral', 'gemini', 'groq', 'cerebras', 'openrouter']);
    setSetting('moderation_provider', 'openrouter');
    expect(ai.providerOrder()).toEqual(['openrouter', 'gemini', 'groq', 'cerebras', 'mistral']);
    setSetting('moderation_fallback', false);
    expect(ai.providerOrder()).toEqual(['openrouter']);
  });

  it('with only cerebras and openrouter keyed, a groq-primary batch goes to cerebras and never calls groq', async () => {
    setSetting('cerebras_api_key', 'c-key');
    setSetting('openrouter_api_key', 'or-key');
    const r = await ai.classifyBatch(items);
    expect(r.provider).toBe('cerebras');
    expect(reqs('groq')).toHaveLength(0);
    expect(reqs('openrouter')).toHaveLength(0);
  });

  it('chain: groq 429 -> cerebras 500 -> mistral ok', async () => {
    for (const n of NAMES) setSetting(`${n}_api_key`, `${n}-key`);
    fake.control.groq = () => ({ status: 429, json: {} });
    fake.control.cerebras = () => ({ status: 500, json: {} });
    expect((await ai.classifyBatch(items)).provider).toBe('mistral');
  });

  it('defaults: groq 900/day with llama-3.3-70b-versatile; cerebras llama3.1-8b and mistral-small-latest unlimited', async () => {
    const { SETTING_DEFAULTS: d } = await import('../src/settings.js');
    expect(d).toMatchObject({
      groq_model: 'llama-3.3-70b-versatile', groq_daily_limit: 900,
      cerebras_model: 'llama3.1-8b', cerebras_daily_limit: 0,
      mistral_model: 'mistral-small-latest', mistral_daily_limit: 0,
    });
  });

  it('/api/meta lists configured provider names and no keys', async () => {
    setSetting('moderation_enabled', true);
    setSetting('groq_api_key', 'g-secret-key-xyz');
    const meta = await (await import('supertest')).default(app).get('/api/meta');
    expect(meta.body.aiProviders).toContain('Groq');
    expect(JSON.stringify(meta.body)).not.toContain('g-secret-key-xyz');
    setSetting('moderation_enabled', false);
    expect((await (await import('supertest')).default(app).get('/api/meta')).body.aiProviders).toEqual([]);
    setSetting('moderation_enabled', true);
  });
});
