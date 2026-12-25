import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, UserRow } from '../env';
import { all, first } from '../db';
import { query, requirePerm } from '../http';
import { canActOn, canDismissFlag } from '../permissions';
import { crCol } from '../custom-roles';
import { serializeFlags, type FlagRow } from '../moderation';
import { toPublicUser } from '../serialize';
import { getAllSettings } from '../settings';
import { spectateBlock } from '../spectate';

// ---- mod queue ---- Port of server/src/routes/admin-queue.js (keep the two identical). Mounted inside the /api/admin
// router (requireAuth + requireStaff already ran).
//   GET /queue?status=&type=&severity=&category=&sort=&group=&page=   review_flags
//   GET /queue/count                                        review_flags   {open}
// One list of everything needing staff attention (user reports, AI flags, word-filter flags, image flags, name holds),
// grouped by author (or one group per flag), newest or most severe first, 20 groups a page. `can` on each group says
// which one-click actions the viewer may use on that author, with the same permission and rank rules as the action
// endpoints. D1 budget: a fixed ~9 queries per request (no per-row queries), id lists bound once through json_each,
// reads bounded by the page (window function caps each group's ids at FLAG_IDS_MAX). Indexes: idx_flags_status,
// idx_flags_user, idx_flags_created.

const r = new Hono<AppEnv>();
const PAGE_SIZE = 20;
const FLAGS_PER_GROUP = 5;
const FLAG_IDS_MAX = 200;

// Type of a flag: a name flag first, then user reports, then image flags (worker/src/image-scan.ts: model
// 'image:<provider>:<model>', reason "Image scan: ..."), then the word filter (source 'admin'), else AI.
const TYPE_SQL = `CASE
  WHEN f.model LIKE 'name-check%' THEN 'name'
  WHEN f.source = 'report' THEN 'report'
  WHEN f.model LIKE 'image:%' OR f.reason LIKE 'Image scan:%' THEN 'image'
  WHEN f.source = 'admin' THEN 'filter'
  ELSE 'ai' END`;
const SEV_SQL = "CASE f.severity WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END";
const SEV_NAME: Record<number, string> = { 3: 'high', 2: 'medium', 1: 'low' };
const QUEUE_TYPES = ['report', 'ai', 'filter', 'image', 'name'] as const;

const queueQuery = z.object({
  status: z.enum(['open', 'upheld', 'dismissed', 'all']).default('open'),
  type: z.enum(['all', ...QUEUE_TYPES]).default('all'),
  severity: z.enum(['all', 'low', 'medium', 'high']).default('all'),
  category: z.string().trim().min(1).max(64).optional(),
  sort: z.enum(['newest', 'severity']).default('newest'),
  group: z.enum(['author', 'none']).default('author'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
});

type Person = UserRow & { id: number; role: string };

/** What the viewer may do from the queue to this author. Mirrors the checks of each action endpoint (admin.ts). */
function queueActions(actor: Person, author: Person | null, perms: string[], basePerms: string[]) {
  const can = (p: string) => perms.includes(p);
  const self = !!author && author.id === actor.id;
  const owner = actor.role === 'owner';
  // assertMessageReach (admin.ts): the author ranks below you, or it is your own message (never your own report)
  const reach = (p: string) => owner || !author || (self ? p !== 'review_flags' : canActOn(actor, author, p, basePerms));
  const reachUser = (p: string) => !!author && !self && can(p) && canActOn(actor, author, p, basePerms);
  return {
    review: can('review_flags') && reach('review_flags'),
    dismiss: can('review_flags') && (!author || canDismissFlag(actor, author, false, basePerms)), // not reports about yourself
    hide: can('hide_messages') && reach('hide_messages'),
    delete: can('delete_messages') && reach('delete_messages'),
    warn: reachUser('suspend_users'),
    suspend: reachUser('suspend_users'),
    ban: reachUser('ban_users'),
    resetName: !!author && can('review_flags') && (owner || (!self && canActOn(actor, author, 'review_flags', basePerms))),
  };
}

r.get('/queue/count', requirePerm('review_flags'), async (c) => {
  const row = await first<{ n: number }>(c.env.DB, "SELECT COUNT(*) AS n FROM moderation_flags WHERE status = 'open'");
  return c.json({ open: Number(row?.n ?? 0) });
});

r.get('/queue', requirePerm('review_flags'), async (c) => {
  const db = c.env.DB;
  const q = query(c, queueQuery);
  const actor = c.get('user') as Person;
  const perms = c.get('perms') ?? [];
  const basePerms = c.get('basePerms') ?? [];
  const where: string[] = [];
  const baseParams: unknown[] = [];
  if (q.status !== 'all') { where.push('f.status = ?'); baseParams.push(q.status); }
  if (q.severity !== 'all') { where.push('f.severity = ?'); baseParams.push(q.severity); }
  if (q.category) { where.push('EXISTS (SELECT 1 FROM json_each(f.categories) AS j WHERE j.value = ?)'); baseParams.push(q.category); }
  const baseSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const inner = `SELECT f.id, f.user_id, f.created_at, ${TYPE_SQL} AS qtype, ${SEV_SQL} AS sev FROM moderation_flags f ${baseSql}`;
  const typed = q.type === 'all' ? '' : 'WHERE qtype = ?';
  const params = q.type === 'all' ? baseParams : [...baseParams, q.type];
  const gkey = q.group === 'author' ? 'user_id' : 'id';
  const order = q.sort === 'severity' ? 'ms DESC, latest DESC, gk DESC' : 'latest DESC, gk DESC';

  const [countRows, tot, groups, settings] = await Promise.all([
    all<{ qtype: string; n: number }>(db, `SELECT qtype, COUNT(*) AS n FROM (${inner}) GROUP BY qtype`, ...baseParams),
    first<{ n: number }>(db, `SELECT COUNT(DISTINCT ${gkey}) AS n FROM (${inner}) ${typed}`, ...params),
    all<{ gk: number; user_id: number; n: number; ms: number; latest: number }>(db,
      `SELECT ${gkey} AS gk, MIN(user_id) AS user_id, COUNT(*) AS n, MAX(sev) AS ms, MAX(created_at) AS latest
       FROM (${inner}) ${typed} GROUP BY ${gkey} ORDER BY ${order} LIMIT ? OFFSET ?`, ...params, PAGE_SIZE, (q.page - 1) * PAGE_SIZE),
    getAllSettings(c.env),
  ]);
  const counts: Record<string, number> = Object.fromEntries(QUEUE_TYPES.map((t) => [t, 0]));
  for (const row of countRows) counts[row.qtype] = Number(row.n);
  counts.all = countRows.reduce((s, row) => s + Number(row.n), 0);
  const total = Number(tot?.n ?? 0);
  const canSpectate = spectateBlock(actor, perms, settings) === null;
  if (!groups.length) return c.json({ groups: [], total, counts, pageSize: PAGE_SIZE, canSpectate });

  const keys = JSON.stringify(groups.map((g) => g.gk));
  const flagOrder = q.sort === 'severity' ? 'sev DESC, created_at DESC, id DESC' : 'created_at DESC, id DESC';
  const [ranked, authorRows] = await Promise.all([
    all<{ id: number; gk: number; rn: number }>(db, `SELECT id, gk, rn FROM (
        SELECT id, ${gkey} AS gk, ROW_NUMBER() OVER (PARTITION BY ${gkey} ORDER BY ${flagOrder}) AS rn
        FROM (${inner}) ${typed ? `${typed} AND` : 'WHERE'} ${gkey} IN (SELECT value FROM json_each(?))
      ) WHERE rn <= ?`, ...params, keys, FLAG_IDS_MAX),
    all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`,
      JSON.stringify([...new Set(groups.map((g) => g.user_id))])),
  ]);
  const idsOf = new Map<number, { id: number; rn: number }[]>();
  for (const row of ranked) {
    if (!idsOf.has(row.gk)) idsOf.set(row.gk, []);
    idsOf.get(row.gk)!.push({ id: row.id, rn: row.rn });
  }
  const authors = new Map(authorRows.map((u) => [u.id as number, u]));

  const shownIds = ranked.filter((x) => x.rn <= FLAGS_PER_GROUP).map((x) => x.id);
  const rows = await all<FlagRow & { qtype: string; deleted_at: number | null; attachment_url: string | null; attachment_type: string | null;
    attachment_name: string | null; conv_id: number | null; conv_type: string | null; conv_name: string | null }>(db,
    `SELECT f.*, ${TYPE_SQL} AS qtype, m.deleted_at, m.attachment_url, m.attachment_type, m.attachment_name,
       c.id AS conv_id, c.type AS conv_type, c.name AS conv_name
     FROM moderation_flags f LEFT JOIN messages m ON m.id = f.message_id LEFT JOIN conversations c ON c.id = f.conversation_id
     WHERE f.id IN (SELECT value FROM json_each(?))`, JSON.stringify(shownIds));
  const serialized = await serializeFlags(c.env, rows);
  const byId = new Map(rows.map((row, i) => [row.id, { row, flag: serialized[i] }]));

  return c.json({
    groups: groups.map((g) => {
      const author = authors.get(g.user_id) ?? null;
      const list = (idsOf.get(g.gk) ?? []).sort((a, b) => a.rn - b.rn);
      return {
        key: `${q.group}:${g.gk}`,
        user: author ? {
          ...toPublicUser(author, undefined, { reveal: true }),
          bannedAt: author.banned_at ?? null,
          suspendedUntil: author.suspended_until ?? null,
          strikes: author.strikes ?? 0,
        } : null,
        count: Number(g.n),
        maxSeverity: SEV_NAME[Number(g.ms)] ?? 'low',
        latestAt: g.latest,
        flagIds: list.map((x) => x.id),
        flags: list.slice(0, FLAGS_PER_GROUP).map((x) => byId.get(x.id)).filter((e) => !!e).map(({ row, flag }) => ({
          ...flag,
          type: row.qtype,
          messageDeleted: row.deleted_at != null,
          attachment: row.attachment_url ? { url: row.attachment_url, type: row.attachment_type ?? '', name: row.attachment_name ?? '' } : null,
          conversation: row.conv_id != null ? { id: row.conv_id, type: row.conv_type, name: row.conv_name ?? null } : null,
        })),
        can: queueActions(actor, author, perms, basePerms),
      };
    }),
    total,
    counts,
    pageSize: PAGE_SIZE,
    canSpectate,
  });
});

export default r;
