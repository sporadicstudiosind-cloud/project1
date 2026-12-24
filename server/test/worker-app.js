// Runs the real Cloudflare Worker app (worker/src/index.ts) inside vitest: D1 is a node:sqlite database built from the
// real migrations, and the ChatHub object is the real class with an in-memory context and no sockets. Everything the hub
// is asked to send is recorded in `sent`.
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({ DurableObject: class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } } }));

const migrations = fileURLToPath(new URL('../../worker/migrations/', import.meta.url));

function d1(db) {
  const run = (sql, p) => {
    // D1 accepts ?1-style and plain ? parameters; node:sqlite takes both positionally.
    const s = db.prepare(sql);
    const args = p.map((x) => (x === undefined ? null : typeof x === 'boolean' ? Number(x) : x));
    if (s.columns().length) { const results = s.all(...args).map((r) => ({ ...r })); return { results, success: true, meta: { changes: Number(db.prepare('SELECT changes() AS n').get().n), last_row_id: 0 } }; }
    const r = s.run(...args);
    return { results: [], success: true, meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
  };
  let queries = 0;
  const stmt = (sql, p = []) => ({
    sql, p,
    bind: (...a) => stmt(sql, a),
    all: async () => { queries++; return run(sql, p); },
    run: async () => { queries++; return run(sql, p); },
    raw: async () => { queries++; return run(sql, p).results.map(Object.values); },
    first: async (col) => { queries++; const r = run(sql, p).results[0] ?? null; return col && r ? r[col] : r; },
  });
  return {
    prepare: (sql) => stmt(sql),
    batch: async (list) => {
      queries++;
      db.exec('BEGIN');
      try { const out = list.map((s) => run(s.sql, s.p)); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    /** Queries since the last call (a batch counts once, as on D1). */
    takeCount: () => { const n = queries; queries = 0; return n; },
  };
}

export async function workerApp() {
  const db = new DatabaseSync(':memory:');
  for (const f of readdirSync(migrations).filter((x) => x.endsWith('.sql')).sort()) db.exec(readFileSync(migrations + f, 'utf8'));
  const { default: app, ChatHub } = await import('../../worker/src/index.ts');
  const { signToken } = await import('../../worker/src/security.ts');
  const { invalidateSettings } = await import('../../worker/src/settings.ts');
  invalidateSettings();
  const store = new Map(); const sent = [];
  const onlineIds = new Set();
  const env = { DB: d1(db), JWT_SECRET: 'test-secret-long-enough' };
  const hubObj = new ChatHub({
    getWebSockets: () => [], blockConcurrencyWhile: (f) => f(), waitUntil: () => {},
    storage: {
      get: async (k) => store.get(k), put: async (k, v) => { store.set(k, v); }, delete: async (k) => store.delete(k), list: async () => new Map(),
      getAlarm: async () => null, setAlarm: async () => {}, deleteAlarm: async () => {},
    },
  }, env);
  hubObj.online = async () => [...onlineIds];
  const send = hubObj.send.bind(hubObj);
  hubObj.send = async (to, event, data, perUser, conv) => { sent.push({ to, event, data: data ?? perUser }); return send(to, event, data, perUser, conv); };
  hubObj.broadcast = async (event, data) => { sent.push({ to: 'all', event, data }); };
  const staffFlags = {};
  hubObj.setStaff = async (f) => { Object.assign(staffFlags, f); };
  env.HUB = { idFromName: () => 'hub', get: () => hubObj, getByName: () => hubObj };

  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p), passThroughOnException() {} };
  /** Signs `as` in (a user id) and sends one request; resolves after its background work is done. */
  const call = async (as, method, path, body, headers = {}) => {
    const u = as ? db.prepare('SELECT token_version FROM users WHERE id = ?').get(as) : null;
    env.DB.takeCount();
    const res = await app.fetch(new Request(`https://chat.test${path}`, {
      method, headers: { 'content-type': 'application/json', ...(as ? { authorization: `Bearer ${await signToken(env, as, u?.token_version ?? 0)}` } : {}), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env, ctx);
    const text = await res.text();
    while (pending.length) await Promise.allSettled(pending.splice(0));
    return { status: res.status, body: text ? JSON.parse(text) : null, queries: env.DB.takeCount() };
  };
  let n = 0;
  const user = (role = 'user', name) => {
    const username = name ?? `u${++n}`;
    const id = Number(db.prepare("INSERT INTO users (username, display_name, password_hash, role, avatar_color, created_at) VALUES (?, ?, 'x', ?, '#888888', ?)").run(username, username, role, Date.now()).lastInsertRowid);
    return id;
  };
  return { app, db, env, call, user, sent, onlineIds, staffFlags };
}
