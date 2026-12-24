import { afterEach, describe, expect, it, vi } from 'vitest';
import { workerApp } from './worker-app.js';

// The live queue once stood still for a day: Google answered every request with a server error, and the same oldest
// batch was sent again each time. These run the real Worker code against a fake Google.
const setting = (db, k, v) => db.prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));

async function setup(answer) {
  vi.resetModules();
  const w = await workerApp();
  const db = w.db;
  setting(db, 'moderation_provider', 'gemini'); setting(db, 'moderation_fallback', false); setting(db, 'moderation_enabled', true);
  setting(db, 'gemini_api_key', 'test'); setting(db, 'gemini_model', 'gemma-4-26b-a4b-it'); setting(db, 'moderation_batch_size', 20);
  const u = w.user('user', 'sender');
  const conv = Number(db.prepare("INSERT INTO conversations (type, name, created_at, updated_at) VALUES ('group', 'g', 1, 1)").run().lastInsertRowid);
  for (let i = 0; i < 30; i++) db.prepare("INSERT INTO messages (conversation_id, user_id, body, created_at, kind, moderation_status) VALUES (?, ?, ?, 1, 'user', 'pending')").run(conv, u, `hello number ${i}`);
  db.prepare('UPDATE messages SET created_at = ?').run(Date.now() - 3600e3);
  const calls = [];
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const body = JSON.parse(init.body);
    const ids = [...body.contents[0].parts[0].text.matchAll(/MESSAGE id=(\d+)/g)].map((m) => Number(m[1]));
    const call = { model: String(url).match(/models\/([^:]+)/)[1], schema: !!body.generationConfig.responseJsonSchema, ids, thinking: body.generationConfig.thinkingConfig?.thinkingLevel };
    calls.push(call);
    if (!answer(call)) return new Response('{"error":{"status":"INTERNAL"}}', { status: 500 });
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify({ results: ids.map((id) => ({ id, violation: false, categories: [], severity: 'none', reason: '' })) }) }] } }] });
  }));
  const mod = await import('../../worker/src/moderation.ts');
  const sweep = () => mod.sweep(w.env);
  const pending = () => db.prepare("SELECT COUNT(*) AS n FROM messages WHERE moderation_status = 'pending'").get().n;
  const cooled = () => { const st = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'ai_state'").get().value); const c = st.cool; for (const k in c) c[k].until = 0; db.prepare("UPDATE settings SET value = ? WHERE key = 'ai_state'").run(JSON.stringify(st)); return c; };
  return { w, calls, sweep, pending, cooled };
}

describe('moderation queue when a provider keeps failing', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('asks without the schema, then the other free Gemma model, before giving up', async () => {
    const t = await setup((c) => c.model === 'gemma-4-31b-it');
    await t.sweep();
    expect(t.calls.slice(0, 3).map((c) => [c.model, c.schema])).toEqual([['gemma-4-26b-a4b-it', true], ['gemma-4-26b-a4b-it', false], ['gemma-4-31b-it', false]]);
    expect(t.pending()).toBeLessThan(30);
    expect(t.calls.every((c) => c.thinking === 'minimal')).toBe(true); // Gemma 4 otherwise thinks past the time limit
  }, 20_000);

  it('does not let one bad message hold up the rest', async () => {
    let bad = 0;
    const t = await setup((c) => { bad ||= Math.min(...c.ids); return !c.ids.includes(bad); });
    await t.sweep();
    expect(t.pending()).toBe(30);
    t.cooled(); await t.sweep(); // smaller, from the newest end
    expect(t.pending()).toBeLessThan(30);
  }, 30_000);

  it('waits longer after each failure', async () => {
    const t = await setup(() => false);
    const first = await t.sweep(); t.cooled();
    const second = await t.sweep();
    expect(second).toBeGreaterThan(first + 20_000);
  }, 40_000);
});
