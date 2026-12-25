import { Router } from 'express';
import { z } from 'zod';
import { db } from '../db.js';
import { requirePerm, HttpError } from '../middleware.js';
import { can, canActOn, canDismissFlag, isOwner } from '../permissions.js';
import { toPublicUser } from '../serialize.js';
import { serializeFlag } from '../moderation.js';
import { spectateBlock } from '../spectate.js';

// ---- mod queue ---- Unified moderation queue for the admin console. Mounted inside the /api/admin router
// (requireAuth + requireStaff already ran). Mirrored in worker/src/routes/admin-queue.ts (keep the two identical).
//
//   GET /queue?status=&type=&severity=&category=&sort=&group=&page=   review_flags
//     Every flag (user reports, AI flags, word-filter flags, image flags, name holds) in one list, grouped by author
//     (group=author, the default) or one group per flag (group=none). Newest first, or most severe first.
//     Each group carries the author, its open flag ids (up to FLAG_IDS_MAX, for "act on all"), the first
//     FLAGS_PER_GROUP flags in full, and `can`: which one-click actions the viewer may use on that author, computed
//     with the same permission and rank rules the action endpoints enforce (so the client never shows a control the
//     server would refuse).
//   GET /queue/count                                        review_flags   {open} for the live badge
//
// The actions themselves reuse the existing endpoints (flags review/bulk-review, messages hide/delete, users PATCH,
// users notes for warnings, name-hold reset), so every guardrail (reason rule, action budget, owner notice) still applies.
// A fixed number of queries per request (no per-row queries); id lists go through json_each.

const router = Router();
const PAGE_SIZE = 20;
const FLAGS_PER_GROUP = 5;
const FLAG_IDS_MAX = 200;

// Type of a flag. Order matters: a name flag first, then user reports, then image flags, then the word filter.
// Image flags (the AI photo scan) are ordinary AI flags with model 'image:<provider>:<model>' and a reason starting
// "Image scan:" (worker/src/image-scan.ts).
const TYPE_SQL = `CASE
  WHEN f.model LIKE 'name-check%' THEN 'name'
  WHEN f.source = 'report' THEN 'report'
  WHEN f.model LIKE 'image:%' OR f.reason LIKE 'Image scan:%' THEN 'image'
  WHEN f.source = 'admin' THEN 'filter'
  ELSE 'ai' END`;
const SEV_SQL = "CASE f.severity WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END";
const SEV_NAME = { 3: 'high', 2: 'medium', 1: 'low' };
export const QUEUE_TYPES = ['report', 'ai', 'filter', 'image', 'name'];

const queueQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  type: z.enum(['all', ...QUEUE_TYPES]).default('all'),
  severity: z.enum(['all', 'low', 'medium', 'high']).default('all'),
  category: z.string().trim().min(1).max(64).optional(),
  sort: z.enum(['newest', 'severity']).default('newest'),
  group: z.enum(['author', 'none']).default('author'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

function parseQuery(query) {
  const cleaned = Object.fromEntries(Object.entries(query ?? {}).filter(([, v]) => v !== ''));
  const r = queueQuery.safeParse(cleaned);
  if (!r.success) {
    const i = r.error.issues[0];
    throw new HttpError(400, `${i.path.join('.') || 'query'}: ${i.message}`);
  }
  return r.data;
}

/** admin.js assertMessageReach: the author ranks below you, or it is your own message (never your own report). */
const messageReach = (actor, author, perm) =>
  isOwner(actor) || !author || (author.id === actor.id ? perm !== 'review_flags' : canActOn(actor, author, perm));

/** What the viewer may do from the queue to this author's items. Mirrors the checks of each action endpoint. */
export function queueActions(actor, author) {
  const self = !!author && author.id === actor.id;
  const reachUser = (perm) => !!author && !self && can(actor, perm) && canActOn(actor, author, perm);
  return {
    review: can(actor, 'review_flags') && messageReach(actor, author, 'review_flags'),
    dismiss: can(actor, 'review_flags') && (!author || canDismissFlag(actor, author, false)),
    hide: can(actor, 'hide_messages') && messageReach(actor, author, 'hide_messages'),
    delete: can(actor, 'delete_messages') && messageReach(actor, author, 'delete_messages'),
    warn: reachUser('suspend_users'),
    suspend: reachUser('suspend_users'),
    ban: reachUser('ban_users'),
    // name-hold reset (routes/name-holds.js target()): the owner may act on anyone, others need rank
    resetName: !!author && can(actor, 'review_flags') && (isOwner(actor) || (!self && canActOn(actor, author, 'review_flags'))),
  };
}

function whereFor(q) {
  const where = [];
  const params = [];
  if (q.status !== 'all') { where.push('f.status = ?'); params.push(q.status); }
  if (q.severity !== 'all') { where.push('f.severity = ?'); params.push(q.severity); }
  if (q.category) { where.push('EXISTS (SELECT 1 FROM json_each(f.categories) j WHERE j.value = ?)'); params.push(q.category); }
  return { where, params };
}

router.get('/queue/count', requirePerm('review_flags'), (_req, res) => {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM moderation_flags WHERE status = 'open'").get();
  res.json({ open: n });
});

router.get('/queue', requirePerm('review_flags'), (req, res) => {
  const q = parseQuery(req.query);
  const actor = req.user;
  const base = whereFor(q);
  const baseSql = base.where.length ? `WHERE ${base.where.join(' AND ')}` : '';
  // Inner set: the status/severity filter with each row's type and severity rank. The type filter applies on top.
  const inner = `SELECT f.id, f.user_id, f.created_at, ${TYPE_SQL} AS qtype, ${SEV_SQL} AS sev FROM moderation_flags f ${baseSql}`;
  const typed = q.type === 'all' ? '' : 'WHERE qtype = ?';
  const params = q.type === 'all' ? base.params : [...base.params, q.type];
  const gkey = q.group === 'author' ? 'user_id' : 'id';
  const order = q.sort === 'severity' ? 'ms DESC, latest DESC, gk DESC' : 'latest DESC, gk DESC';

  // 1. per-type counts (filter chips)  2. number of groups  3. this page of groups
  const countRows = db.prepare(`SELECT qtype, COUNT(*) AS n FROM (${inner}) GROUP BY qtype`).all(...base.params);
  const counts = Object.fromEntries(QUEUE_TYPES.map((t) => [t, 0]));
  for (const r of countRows) counts[r.qtype] = r.n;
  counts.all = countRows.reduce((s, r) => s + r.n, 0);
  const total = db.prepare(`SELECT COUNT(DISTINCT ${gkey}) AS n FROM (${inner}) ${typed}`).get(...params).n;
  const groups = db.prepare(`SELECT ${gkey} AS gk, MIN(user_id) AS user_id, COUNT(*) AS n, MAX(sev) AS ms, MAX(created_at) AS latest
    FROM (${inner}) ${typed} GROUP BY ${gkey} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, PAGE_SIZE, (q.page - 1) * PAGE_SIZE);

  if (!groups.length) return res.json({ groups: [], total, counts, pageSize: PAGE_SIZE, canSpectate: spectateBlock(actor) === null });

  // 4. the flags of these groups, ranked inside each group (newest or most severe first), capped per group
  const keys = JSON.stringify(groups.map((g) => g.gk));
  const flagOrder = q.sort === 'severity' ? 'sev DESC, created_at DESC, id DESC' : 'created_at DESC, id DESC';
  const ranked = db.prepare(`SELECT id, gk, rn FROM (
      SELECT id, ${gkey} AS gk, ROW_NUMBER() OVER (PARTITION BY ${gkey} ORDER BY ${flagOrder}) AS rn
      FROM (${inner}) ${typed ? `${typed} AND` : 'WHERE'} ${gkey} IN (SELECT value FROM json_each(?))
    ) WHERE rn <= ?`).all(...params, keys, FLAG_IDS_MAX);
  const idsOf = new Map();
  for (const r of ranked) {
    if (!idsOf.has(r.gk)) idsOf.set(r.gk, []);
    idsOf.get(r.gk).push({ id: r.id, rn: r.rn });
  }

  // 5. the authors  6. the shown flags' messages and conversations
  const authors = new Map(db.prepare('SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify([...new Set(groups.map((g) => g.user_id))])).map((u) => [u.id, u]));
  const shownIds = ranked.filter((r) => r.rn <= FLAGS_PER_GROUP).map((r) => r.id);
  const extra = new Map(db.prepare(`SELECT f.id, ${TYPE_SQL} AS qtype, m.deleted_at, m.attachment_url, m.attachment_type, m.attachment_name,
      c.id AS conv_id, c.type AS conv_type, c.name AS conv_name
    FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id LEFT JOIN conversations c ON c.id = f.conversation_id
    WHERE f.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(shownIds)).map((r) => [r.id, r]));

  res.json({
    groups: groups.map((g) => {
      const author = authors.get(g.user_id);
      const list = (idsOf.get(g.gk) ?? []).sort((a, b) => a.rn - b.rn);
      return {
        key: `${q.group}:${g.gk}`,
        user: author ? {
          ...toPublicUser(author, { reveal: true }),
          bannedAt: author.banned_at ?? null,
          suspendedUntil: author.suspended_until ?? null,
          strikes: author.strikes ?? 0,
        } : null,
        count: g.n,
        maxSeverity: SEV_NAME[g.ms] ?? 'low',
        latestAt: g.latest,
        flagIds: list.map((x) => x.id),
        flags: list.slice(0, FLAGS_PER_GROUP).map((x) => {
          const e = extra.get(x.id);
          return {
            ...serializeFlag(x.id),
            type: e?.qtype ?? 'ai',
            messageDeleted: e?.deleted_at != null,
            attachment: e?.attachment_url ? { url: e.attachment_url, type: e.attachment_type ?? '', name: e.attachment_name ?? '' } : null,
            conversation: e?.conv_id != null ? { id: e.conv_id, type: e.conv_type, name: e.conv_name ?? null } : null,
          };
        }),
        can: queueActions(actor, author),
      };
    }),
    total,
    counts,
    pageSize: PAGE_SIZE,
    canSpectate: spectateBlock(actor) === null,
  });
});

export default router;
