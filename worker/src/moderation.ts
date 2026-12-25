import { isTrivial } from './severe-filter';
import { crCol } from './custom-roles';
import type { Env, UserRow } from './env';
import { all, batch, first, inList, now, run, stmt } from './db';
import { audit, getAllSettings, type Settings } from './settings';
import { quizFor, serializeMessage, serializeMessages, toMe, toPublicUser, viewerReplyTo } from './serialize';
import { disconnectUser, emitToStaff, emitToConversation, emitToUser, emitToUsers, hub, onlineSet } from './hub';
import { isStaff } from './permissions';
import { permissionsFor } from './settings';
import { SPECTATOR_KEY, spectatorCopy } from './spectate'; // ---- spectate ----
import {
  ModerationError, CATEGORIES, anyProviderConfigured, classifyBatch, loadAi, providerStatus, saveAi,
  type AiCtx, type AiState, type Item, type Provider, type Verdict,
} from './ai-providers';

// Port of server/src/moderation.js. AI moderation on free providers, fail-open: a message stays visible while it waits
// as 'pending' in a backlog (the DB is the source of truth) that the ChatHub alarm drains via sweep().
// Free-plan budget: each alarm invocation does at most a few batches and stops early when its query/subrequest budget
// (approximate, see COST_*) runs out, returning a short delay so the next alarm continues.

export { ModerationError, CATEGORIES };
export type FlagSource = 'ai' | 'report' | 'admin';

const MAX_ATTEMPTS = 3;                       // a message the model keeps omitting from replies is marked 'error'
const BACKLOG_MAX_AGE_MS = 7 * 24 * 3600e3;   // older pending rows are 'skipped' so the queue cannot grow forever
const BATCHES_PER_INVOCATION = 3;
const COST_BUDGET = 45;                       // approx. D1 queries + hub calls per alarm (free plan: ~50 subrequests)
const COST_ROUND = 12;                        // a batch round: pending select, status updates, bulk emit, state save
const COST_FLAG = 12;                         // one flagMessage: insert/update, strikes, user, thresholds, emits
let sweeping = false;
let stuck = 0; // failed rounds in a row: the next ones are smaller and alternate ends of the queue, so one batch can't block the rest

const isActive = (env: Env, s: Settings) => !!s.moderation_enabled && anyProviderConfigured(env, s);
const batchSizeOf = (s: Settings) => Math.min(25, Math.max(1, Number(s.moderation_batch_size) || 10));
const waitMsOf = (s: Settings) => Math.max(0, Number(s.moderation_batch_wait_seconds) || 0) * 1000;

export async function isModerationActive(env: Env): Promise<boolean> {
  return isActive(env, await getAllSettings(env));
}

/** Backlog size. With `cap`, stops counting there: a long backlog was re-read in full for every message sent. */
async function countPending(env: Env, cap?: number): Promise<number> {
  if (cap) return (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM (SELECT 1 FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL LIMIT ?)", cap))?.n ?? 0;
  return (await first<{ n: number }>(env.DB, "SELECT COUNT(*) AS n FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL"))?.n ?? 0;
}

/** Classify one text now (block mode; admin test). Throws ModerationError. */
async function classifyText(env: Env, text: string, only?: Provider) {
  const ai = await loadAi(env);
  try {
    if (!anyProviderConfigured(env, ai.s)) throw new ModerationError('No AI provider API key is configured', 0, { retryable: false });
    const { verdicts, provider, model } = await classifyBatch(env, ai, [{ id: 1, text: String(text ?? '') }], only);
    const v = verdicts.get(1);
    if (!v) throw new ModerationError('Model reply did not include a verdict');
    return { ...v, provider: provider as Provider, model: model as string };
  } finally {
    await saveAi(env, ai);
  }
}

/**
 * Block mode: classify before delivery. Returns the verdict with the provider/model that answered, or null when no
 * provider could answer (fail-open: the caller delivers the message with moderation status 'error').
 */
export async function classifyNow(env: Env, text: string): Promise<(Verdict & { provider: Provider; model: string }) | null> {
  try {
    return await classifyText(env, text);
  } catch (err) {
    console.warn(`[moderation] block-mode check failed, delivering message: ${(err as Error)?.message ?? 'unknown error'}`);
    return null;
  }
}

// ---- flags --------------------------------------------------------------------------------------

export type FlagOpts = {
  messageId?: number | null; userId: number; conversationId?: number | null; body?: string;
  categories?: readonly string[]; severity?: 'low' | 'medium' | 'high'; reason?: string;
  source?: FlagSource; reporterId?: number | null; model?: string | null; silent?: boolean;
  hide?: boolean; // ---- image scan ---- explicit hide decision (default: hide unless low severity or hide_flagged is off)
};

export type FlagRow = {
  id: number; message_id: number | null; user_id: number; conversation_id: number | null; message_body: string;
  categories: string; severity: string; reason: string; source: string; reporter_id: number | null; model: string | null;
  status: string; reviewed_by: number | null; reviewed_at: number | null; created_at: number;
};

/** Batch-safe strike recount for many users in one statement (same rule as recomputeStrikes). */
export const strikesStmt = (db: D1Database, userIdsJson: string) => stmt(db, `UPDATE users SET strikes = (
    SELECT COUNT(*) FROM moderation_flags f WHERE f.user_id = users.id AND f.status != 'dismissed' AND f.severity != 'low'
      AND (f.source != 'report' OR f.status = 'upheld') AND (f.model IS NULL OR f.model NOT LIKE 'name-check%')
  ) WHERE id IN (SELECT value FROM json_each(?))`, userIdsJson);

/** Strikes = non-dismissed flags with severity above low. Open reports do not count until upheld. */
export async function recomputeStrikes(env: Env, userId: number): Promise<number> {
  const n = (await first<{ n: number }>(env.DB, `SELECT COUNT(*) AS n FROM moderation_flags
    WHERE user_id = ? AND status != 'dismissed' AND severity != 'low'
      AND (source != 'report' OR status = 'upheld') AND (model IS NULL OR model NOT LIKE 'name-check%')`, userId))?.n ?? 0;
  await run(env.DB, 'UPDATE users SET strikes = ? WHERE id = ?', n, userId);
  return n;
}

/** Bulk-serialize raw moderation_flags rows (admin lists). Order follows `rows`. Fixed number of queries. */
export async function serializeFlags(env: Env, rows: FlagRow[]) {
  if (!rows.length) return [];
  const userIds = [...new Set(rows.flatMap((r) => [r.user_id, r.reporter_id]).filter((x): x is number => x != null))];
  const msgIds = [...new Set(rows.map((r) => r.message_id).filter((x): x is number => x != null))];
  const [users, msgs] = await Promise.all([
    userIds.length ? all<any>(env.DB, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(userIds)) : Promise.resolve([]),
    msgIds.length ? all<any>(env.DB, `SELECT id, hidden_at FROM messages WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(msgIds)) : Promise.resolve([]),
  ]);
  const userMap = new Map(users.map((u) => [u.id, u]));
  const msgMap = new Map(msgs.map((m) => [m.id, m]));
  return rows.map((f) => {
    let categories: string[] = [];
    try { categories = JSON.parse(f.categories); } catch { /* keep [] */ }
    const msg = f.message_id != null ? msgMap.get(f.message_id) : null;
    return {
      id: f.id,
      messageId: f.message_id,
      conversationId: f.conversation_id,
      // Staff-only payload: name-held accounts show their real name here.
      user: toPublicUser(userMap.get(f.user_id), undefined, { reveal: true }),
      reporter: f.reporter_id != null ? toPublicUser(userMap.get(f.reporter_id), undefined, { reveal: true }) : null,
      body: f.message_body,
      categories,
      severity: f.severity,
      reason: f.reason,
      source: f.source,
      model: f.model,
      status: f.status,
      reviewedBy: f.reviewed_by,
      reviewedAt: f.reviewed_at,
      createdAt: f.created_at,
      messageHidden: msg?.hidden_at != null,
    };
  });
}

export async function serializeFlag(env: Env, flagId: number) {
  const row = await first<FlagRow>(env.DB, 'SELECT * FROM moderation_flags WHERE id = ?', flagId);
  return row ? (await serializeFlags(env, [row]))[0] ?? null : null;
}

async function emitMessageUpdated(env: Env, messageId: number) {
  const m: any = await serializeMessage(env, messageId, null);
  if (m) await emitToConversation(env, m.conversationId, 'message:updated', m);
}

/** Suspends at strike_threshold, bans at ban_threshold (0 disables each), audits, and pushes account:updated to the user. */
async function applyThresholds(env: Env, userId: number, strikes: number, s: Settings) {
  const user = await first<UserRow>(env.DB, 'SELECT * FROM users WHERE id = ?', userId);
  if (!user) return;
  const t = Date.now();
  const strikeThreshold = Number(s.strike_threshold) || 0;
  const banThreshold = Number(s.ban_threshold) || 0;
  const hours = Number(s.suspension_hours) || 24;
  const u = { ...user, strikes } as UserRow;

  if (strikeThreshold > 0 && strikes >= strikeThreshold) {
    const until = t + hours * 3600e3;
    const wasSuspended = (user.suspended_until ?? 0) > t;
    if (!((user.suspended_until ?? 0) > until)) {
      await run(env.DB, 'UPDATE users SET suspended_until = ? WHERE id = ?', until, userId);
      u.suspended_until = until;
      if (!wasSuspended) await audit(env, null, 'auto_suspend', 'user', userId, { strikes });
    }
  }
  if (banThreshold > 0 && strikes >= banThreshold && !user.banned_at) {
    await run(env.DB, `UPDATE users SET banned_at = ?, ban_reason = 'Automatic: too many moderation strikes',
      token_version = token_version + 1 WHERE id = ?`, t, userId);
    u.banned_at = t;
    u.ban_reason = 'Automatic: too many moderation strikes';
    u.token_version = (user.token_version ?? 0) + 1;
    await audit(env, null, 'auto_ban', 'user', userId, { strikes });
    await disconnectUser(env, userId);
  }
  await emitToUser(env, userId, 'account:updated', toMe(u, undefined, await permissionsFor(env, u)));
}

/**
 * Records a flag. source 'ai' or 'admin': hides the message (unless low severity or hide_flagged is off),
 * recounts strikes and applies thresholds. source 'report': records only (no hide, no threshold).
 * `silent` skips message:updated (the caller emits it, e.g. the sweep's bulk emit or message:new).
 */
export async function flagMessage(env: Env, opts: FlagOpts) {
  const {
    messageId = null, userId, conversationId = null, body = '', categories = [], severity = 'medium',
    reason = '', source = 'ai', reporterId = null, model = null, silent = false,
  } = opts;
  const isReport = source === 'report';
  // The review queue is open to mods, so nothing said in #court may be copied into it.
  if (conversationId != null && (await first<any>(env.DB, 'SELECT global_kind FROM conversations WHERE id = ?', conversationId))?.global_kind === 'court') return null;
  const s = await getAllSettings(env);
  const hide = !isReport && (opts.hide ?? (severity !== 'low' && !!s.hide_flagged));
  const t = now();

  const stmts = [stmt(env.DB, `INSERT INTO moderation_flags
      (message_id, user_id, conversation_id, message_body, categories, severity, reason, source, reporter_id, model, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    messageId, userId, conversationId, body, JSON.stringify([...categories]), severity,
    String(reason).slice(0, 500), source, reporterId, model, t)];
  if (messageId != null && !isReport) {
    stmts.push(stmt(env.DB, `UPDATE messages SET moderation_status = 'flagged',
      hidden_at = CASE WHEN ? = 1 AND hidden_at IS NULL THEN ? ELSE hidden_at END WHERE id = ?`,
      hide ? 1 : 0, t, messageId));
  }
  const [insert] = await batch(env.DB, stmts);
  const flagId = Number(insert.meta.last_row_id);

  const strikes = await recomputeStrikes(env, userId);
  if (!isReport) await applyThresholds(env, userId, strikes, s);
  if (messageId != null && !isReport && !silent) await emitMessageUpdated(env, messageId);
  const flag = await serializeFlag(env, flagId);
  await emitToStaff(env, 'moderation:flag', flag);
  return flag;
}

// ---- backlog ------------------------------------------------------------------------------------

/** Queue a stored message for (batched) moderation. Never throws. Marks it 'pending' or 'skipped'. */
export async function queueModeration(env: Env, messageId: number): Promise<void> {
  try {
    const s = await getAllSettings(env);
    const row = await first<{ body: string; deleted_at: number | null; ai_exempt: number | null }>(env.DB,
      'SELECT m.body, m.deleted_at, u.ai_exempt FROM messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.id = ?', messageId);
    if (!row) return;
    if (!isActive(env, s) || row.ai_exempt || row.deleted_at != null || !row.body.trim() || isTrivial(row.body)) {
      await run(env.DB, "UPDATE messages SET moderation_status = 'skipped' WHERE id = ?", messageId);
      return;
    }
    await run(env.DB, "UPDATE messages SET moderation_status = 'pending' WHERE id = ? AND moderation_status IS NOT 'pending'", messageId);
    const pending = await countPending(env, batchSizeOf(s));
    // A full batch is sent right away; otherwise wait a little for more messages to share the request.
    await hub(env).scheduleModeration(pending >= batchSizeOf(s) ? 0 : waitMsOf(s));
  } catch (err) {
    console.warn(`[moderation] could not queue message ${messageId}: ${(err as Error)?.message ?? 'unknown error'}`);
  }
}

/** Bump a message's failed-attempt count. Attempts only count against the same touched time (an edit resets them). */
function bumpAttempt(st: AiState, id: number, touched: number): number {
  const cur = st.attempts[String(id)];
  const n = (cur && cur.t === touched ? cur.n : 0) + 1;
  st.attempts[String(id)] = { n, t: touched };
  return n;
}

/** Message:updated for each id, serialized for non-admin viewers. One bulk read, one emit per message. Returns emits. */
/**
 * message:updated for each id, with each member's own view (starred, poll `mine`, hidden-body blanking, flagId for admins).
 * Same per-viewer derivation as serializeMessageForViewers (serialize.ts), but over the whole batch: one bulk
 * serialization, one members query, one votes query, then one emit per message via a perUser map.
 * Returns the number of emits.
 */
export async function emitMessages(env: Env, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const rows = await all<any>(env.DB, `SELECT * FROM messages WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
  if (!rows.length) return 0;
  const convIds = [...new Set(rows.map((r) => r.conversation_id as number))];
  const [members, votes, on] = await Promise.all([
    all<{ conversation_id: number; user_id: number; role: string }>(env.DB,
      `SELECT cm.conversation_id, cm.user_id, u.role FROM conversation_members cm JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id IN (SELECT value FROM json_each(?))`, JSON.stringify(convIds)),
    all<{ message_id: number; option_id: number; user_id: number }>(env.DB,
      `SELECT o.message_id, v.option_id, v.user_id FROM poll_votes v JOIN poll_options o ON o.id = v.option_id
        WHERE o.message_id IN (SELECT value FROM json_each(?))`, JSON.stringify(rows.map((r) => r.id))),
    onlineSet(env),
  ]);
  const quizRows = new Map((await all<any>(env.DB,
    'SELECT message_id, quiz_correct, quiz_explanation FROM polls WHERE message_id IN (SELECT value FROM json_each(?)) AND quiz_correct IS NOT NULL',
    JSON.stringify(rows.map((r) => r.id)))).map((p) => [p.message_id as number, p]));
  const full: any[] = await serializeMessages(env, rows, { id: -1, role: 'admin' }, on);
  const viewersBy = new Map<number, { id: number; role: string }[]>();
  for (const m of members) {
    if (!viewersBy.has(m.conversation_id)) viewersBy.set(m.conversation_id, []);
    viewersBy.get(m.conversation_id)!.push({ id: m.user_id, role: m.role });
  }
  let calls = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const viewers = viewersBy.get(row.conversation_id) ?? [];
    if (!viewers.length) continue;
    const f = full[i];
    const mv = votes.filter((x) => x.message_id === row.id);
    const perUser: Record<number, unknown> = {};
    for (const v of viewers) {
      const admin = isStaff(v.role);
      const blank = f.moderation.hidden && !f.deleted && !admin && v.id !== f.userId;
      const { flagId, ...modPublic } = f.moderation as any;
      perUser[v.id] = {
        ...f,
        replyTo: viewerReplyTo(f, v),
        body: blank ? '' : f.body,
        attachment: blank ? null : f.attachment,
        moderation: admin ? f.moderation : modPublic,
        poll: blank || !f.poll ? null : {
          ...f.poll,
          quiz: quizRows.has(row.id) ? quizFor(quizRows.get(row.id), f.poll.options, mv.some((x) => x.user_id === v.id)) : null,
          options: f.poll.options.map((o: any) => ({ ...o, mine: mv.some((x) => x.option_id === o.id && x.user_id === v.id) })),
        },
      };
    }
    perUser[SPECTATOR_KEY] = spectatorCopy(f); // ---- spectate ---- forwarded by ChatHub to live spectators
    await emitToUsers(env, viewers.map((v) => v.id), 'message:updated', null, perUser);
    calls++;
  }
  return calls;
}

async function setStatus(env: Env, status: 'clean' | 'error' | 'skipped', ids: number[]) {
  if (!ids.length) return;
  await run(env.DB, `UPDATE messages SET moderation_status = ? WHERE id IN (SELECT value FROM json_each(?))`, status, JSON.stringify(ids));
}

type PendingRow = { id: number; user_id: number; conversation_id: number; body: string; touched: number };

/**
 * Drains the backlog. Called by ChatHub.alarm(): returns ms until the next run (backlog left, a provider cooling down,
 * or a batch waiting to fill), or null when there is nothing left to do.
 */
let lastExpireAt = 0;
export async function sweep(env: Env): Promise<number | null> {
  if (sweeping) return 1000;
  sweeping = true;
  let ai: AiCtx | null = null;
  try {
    const s = await getAllSettings(env);
    if (!isActive(env, s)) return null;
    const size = batchSizeOf(s);
    const waitMs = waitMsOf(s);
    // Expire very old backlog entries so the queue can't grow forever.
    // At most hourly per isolate: it reads every pending row each time and the sweep runs every few seconds.
    if (Date.now() - lastExpireAt > 3600_000) {
      lastExpireAt = Date.now();
      await run(env.DB, "UPDATE messages SET moderation_status = 'skipped' WHERE moderation_status = 'pending' AND created_at < ?",
        Date.now() - BACKLOG_MAX_AGE_MS);
    }

    let budget = COST_BUDGET;
    for (let round = 0; round < BATCHES_PER_INVOCATION; round++) {
      const take = stuck ? Math.max(4, size >> Math.min(stuck, 3)) : size;
      const rows = await all<PendingRow>(env.DB, `SELECT id, user_id, conversation_id, body, COALESCE(edited_at, created_at) AS touched
        FROM messages WHERE moderation_status = 'pending' AND deleted_at IS NULL ORDER BY id ${stuck % 2 ? 'DESC' : 'ASC'} LIMIT ?`, take);
      if (!rows.length) return null;
      // Wait (briefly) for a fuller batch: fewer requests = more messages per free daily quota.
      const oldest = Math.min(...rows.map((r) => r.touched));
      const waitLeft = oldest + waitMs - Date.now();
      if (rows.length < take && waitLeft > 0) return waitLeft;
      ai ??= await loadAi(env);   // only when there is something to check: most ticks find an empty queue
      if (budget < COST_ROUND) return 1000;   // out of budget for this invocation: the next alarm continues
      budget -= COST_ROUND;

      const empty = rows.filter((r) => !r.body.trim()).map((r) => r.id);
      const batchRows = rows.filter((r) => r.body.trim());
      await setStatus(env, 'skipped', empty);
      let emits = await emitMessages(env, empty);
      if (!batchRows.length) { budget -= emits; continue; }

      let result;
      try {
        result = await classifyBatch(env, ai, batchRows.map((r): Item => ({ id: r.id, text: r.body })));
        stuck = 0;
      } catch (err) {
        if (err instanceof ModerationError && err.status === 503) {
          stuck++;
          // Every provider is rate-limited / out of quota / down: keep the rows pending and try when one frees up.
          console.warn(`[moderation] ${err.message}; backlog kept. Next try ${new Date(err.until ?? Date.now()).toISOString()}`);
          return Math.min(Math.max((err.until ?? Date.now() + 60e3) - Date.now(), 5e3), 10 * 60e3); // re-check at least every 10 minutes while a backlog waits
        }
        for (const r of batchRows) {
          if (bumpAttempt(ai.st, r.id, r.touched) >= MAX_ATTEMPTS) { delete ai.st.attempts[String(r.id)]; await setStatus(env, 'error', [r.id]); emits++; }
        }
        budget -= emits;
        continue;
      }

      // Re-read: a message edited or deleted while we were classifying is left for a later round (its new text is pending).
      const current = await all<{ id: number; body: string; deleted_at: number | null }>(env.DB,
        `SELECT id, body, deleted_at FROM messages WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(batchRows.map((r) => r.id)));
      const curById = new Map(current.map((c) => [c.id, c]));
      const clean: number[] = [];
      const errors: number[] = [];
      const flagged: number[] = [];
      for (const r of batchRows) {
        const cur = curById.get(r.id);
        if (!cur || cur.deleted_at != null || cur.body !== r.body) continue;
        const verdict = result.verdicts.get(r.id);
        if (!verdict) {
          if (bumpAttempt(ai.st, r.id, r.touched) >= MAX_ATTEMPTS) { delete ai.st.attempts[String(r.id)]; errors.push(r.id); }
          continue;
        }
        delete ai.st.attempts[String(r.id)];
        if (!verdict.violation || verdict.severity === 'low') { clean.push(r.id); continue; } // light stuff is fine
        await flagMessage(env, {
          messageId: r.id, userId: r.user_id, conversationId: r.conversation_id, body: r.body,
          categories: verdict.categories, severity: verdict.severity as 'low' | 'medium' | 'high', reason: verdict.reason,
          source: 'ai', model: `${result.provider}:${result.model}`, silent: true,
        });
        flagged.push(r.id);
        budget -= COST_FLAG;
      }
      await setStatus(env, 'clean', clean);
      await setStatus(env, 'error', errors);
      emits += await emitMessages(env, [...clean, ...errors, ...flagged]);
      budget -= emits;
    }
    return 1000;
  } catch (err) {
    console.warn(`[moderation] sweep failed: ${(err as Error)?.message ?? err}`);
    return 60e3;
  } finally {
    if (ai) await saveAi(env, ai);
    sweeping = false;
  }
}

/**
 * Admin: flag statistics for flags created in the last `days` days. Three GROUP BY queries, no per-day loops.
 * dismissRate = dismissed / (upheld + dismissed), 0 when nothing was decided.
 */
export async function moderationStats(env: Env, days: number) {
  const since = Date.now() - days * 86400e3;
  const db = env.DB;
  const [bySS, cats, totals] = await Promise.all([
    all<{ source: string; severity: string; n: number }>(db,
      'SELECT source, severity, COUNT(*) AS n FROM moderation_flags WHERE created_at >= ? GROUP BY source, severity', since),
    all<{ cat: string; n: number }>(db,
      `SELECT j.value AS cat, COUNT(*) AS n FROM moderation_flags f, json_each(f.categories) AS j
        WHERE f.created_at >= ? AND j.type = 'text' GROUP BY j.value`, since),
    first<{ upheld: number; dismissed: number; open: number }>(db,
      `SELECT COALESCE(SUM(status = 'upheld'), 0) AS upheld, COALESCE(SUM(status = 'dismissed'), 0) AS dismissed,
        COALESCE(SUM(status = 'open'), 0) AS open FROM moderation_flags WHERE created_at >= ?`, since),
  ]);
  const bySource: Record<'ai' | 'report' | 'admin', number> = { ai: 0, report: 0, admin: 0 };
  const bySeverity: Record<'low' | 'medium' | 'high', number> = { low: 0, medium: 0, high: 0 };
  for (const r of bySS) {
    if (r.source in bySource) bySource[r.source as keyof typeof bySource] += Number(r.n);
    if (r.severity in bySeverity) bySeverity[r.severity as keyof typeof bySeverity] += Number(r.n);
  }
  const byCategory: Record<string, number> = {};
  for (const c of cats) byCategory[c.cat] = Number(c.n);
  const upheld = Number(totals?.upheld ?? 0);
  const dismissed = Number(totals?.dismissed ?? 0);
  const decided = upheld + dismissed;
  return {
    byCategory, bySource, bySeverity, upheld, dismissed,
    open: Number(totals?.open ?? 0),
    dismissRate: decided ? Math.round((dismissed / decided) * 1000) / 1000 : 0,
  };
}

/** Admin: provider quotas/cooldowns and backlog size. */
export async function moderationStatus(env: Env) {
  const ai = await loadAi(env);
  const pending = await countPending(env);
  return {
    ...providerStatus(env, ai),
    active: isActive(env, ai.s),
    pending,
    batchSize: Number(ai.s.moderation_batch_size) || 10,
  };
}

/** Validates a provider's key and model with a sample classification (only `provider` when given). */
export async function testConnection(env: Env, provider?: Provider) {
  const started = Date.now();
  try {
    const v = await classifyText(env, 'hello, how are you?', provider);
    return { ok: true, provider: v.provider, model: v.model, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false, provider: provider ?? null, model: null,
      error: err instanceof ModerationError ? err.message : 'Unexpected error',
      latencyMs: Date.now() - started,
    };
  }
}
