import type { Env, UserRow } from './env';
import { all, first, inList, isStaffChannel } from './db';
import { isStaff, effectivePermissions, basePermissionsOf, isFrozen, loansOf } from './permissions';
import { parsePrefs } from './prefs'; // ---- prefs ----
import { publicCosmetics } from './cosmetics';
import { crCol, publicCustomRoles, messageMaxFor, uploadMaxFor } from './custom-roles';
import { SPECTATOR_KEY, spectatorCopy } from './spectate'; // ---- spectate ----

// Port of server/src/serialize.js. D1 allows ~50 queries per Worker invocation on the free plan, so everything is
// BULK: serializing 1 or 50 messages costs the same fixed handful of queries.
// `online` is a presence snapshot from the ChatHub (see http.ts `online(c)`).

export type Viewer = Pick<UserRow, 'id' | 'role'> & Partial<Pick<UserRow, 'read_receipts'>>;
/** Staff (owner, admin, mod) see hidden message bodies and moderation flag ids. */
export const isStaffViewer = (v?: Viewer | null) => isStaff(v?.role);

/** Custom status (v3). Expired statuses read as null; a status with neither text nor emoji is null. */
export function customStatusOf(u: any) {
  if (!u || (!u.status_text && !u.status_emoji)) return null;
  if (u.status_expires_at != null && u.status_expires_at <= Date.now()) return null;
  return { text: u.status_text ?? '', emoji: u.status_emoji ?? '', expiresAt: u.status_expires_at ?? null };
}

/** Shown to everyone else for a name-held account (see name-holds.ts): no name, handle, bio, avatar or presence. */
export const HIDDEN_USER_NAME = 'Hidden user';
export const DELETED_USER_NAME = 'Deleted account';
/** Hidden from everyone but staff: the name is held, or the account is deleted and waiting to be erased. */
export const isNameHeld = (u: any) => u?.name_held_at != null || u?.deleted_at != null;
export const hiddenName = (u: any) => (u?.deleted_at != null ? DELETED_USER_NAME : HIDDEN_USER_NAME);
function hiddenUser(u: any) {
  return {
    id: u.id, username: '', displayName: hiddenName(u), bio: '', avatarColor: '#64748b', avatarUrl: null as string | null,
    status: 'offline', lastSeen: null as number | null, online: false, role: u.role ?? 'user', customStatus: null as ReturnType<typeof customStatusOf>,
    bannerColor: null as string | null, customRoles: [] as ReturnType<typeof publicCustomRoles>['customRoles'], nameColor: null as string | null, nameHidden: true,
  };
}

/** `reveal`: the account itself and staff views (admin panel) see the real name of a name-held account. */
// ---- account purge ---- Author of a reply placeholder (account-purge.ts), as on the Node server.
export const deletedAuthor = () => ({
  id: 0, username: '', displayName: 'Deleted account', bio: '', avatarColor: '#64748b', avatarUrl: null,
  status: 'offline', lastSeen: null, online: false, role: 'user', customStatus: null, bannerColor: null,
  customRoles: [], nameColor: null,
});
export function toPublicUser(u: any, online: Set<number> = new Set(), { reveal = false }: { reveal?: boolean } = {}) {
  if (!u) return null;
  if (isNameHeld(u) && !reveal) return hiddenUser(u);
  return {
    id: u.id, username: u.username, displayName: u.display_name, bio: u.bio, avatarColor: u.avatar_color,
    avatarUrl: u.avatar_url ?? null, status: u.status === 'invisible' ? 'offline' : u.status,
    lastSeen: u.status === 'invisible' ? null : (u.last_seen ?? null), online: u.status !== 'invisible' && online.has(u.id),
    role: u.role ?? 'user', customStatus: customStatusOf(u),
    bannerColor: u.banner_color ?? null, // ---- prefs ----
    // customRoles (badges, highest first) + nameColor, from the row's custom_roles_json column (crCol): rows selected
    // without it read as holding no custom roles.
    ...publicCustomRoles(u),
    verified: u.verified_at != null, // owner-set tick; cleared on rename
    nextAccess: !!u.next_access, // 1.5 early-access flag (owner-set)
    ...publicCosmetics(u), // title, bubbleColor, sendFx (shop)
    pfpEffect: u.pfp_effect ?? null, // 1.5 owner-granted avatar effect
  };
}
/**
 * The signed-in user's own account. `permissions` is the effective list (see permissions.ts); callers that know the
 * stored role_permissions pass it, with permissionsFor(env, role). Without it, the role's defaults are used.
 */
export const toMe = (u: UserRow, online: Set<number> = new Set(), permissions: string[] = effectivePermissions(u.role, undefined, u)) => ({
  ...toPublicUser(u, online, { reveal: true })!, status: u.status, createdAt: u.created_at,
  // Name holds/locks: nameHeld = hidden until renamed (see name-holds.ts); nameLocked = staff locked the name.
  nameHeld: isNameHeld(u), nameLocked: !!u.name_locked,
  suspendedUntil: u.suspended_until && u.suspended_until > Date.now() ? u.suspended_until : null,
  strikes: u.strikes ?? 0, readReceipts: u.read_receipts !== 0, discoverable: u.discoverable !== 0, theme: u.theme ?? null,
  permissions,
  basePermissions: basePermissionsOf(permissions, u.role), // base role only (no custom roles): e.g. file deletes need it
  powersFrozen: isFrozen(u) || (u.role === 'user' && u.powers_frozen_at != null), loans: loansOf(u), // ---- owner powers ----
  prefs: parsePrefs(u.prefs), // ---- prefs ----
  limits: { messageMax: messageMaxFor(u), uploadMax: uploadMaxFor(u) }, // raised by custom-role perks
});

const group = <T, K>(rows: T[], key: (r: T) => K) => {
  const m = new Map<K, T[]>();
  for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k)!.push(r); }
  return m;
};

/** Serialize message rows for a viewer (null = generic broadcast, treated as non-admin). Order is preserved. */
// ---- emoji ---- quiz info for one viewer: the answer is only revealed once they have voted.
export function quizFor(p: any, opts: any[], answered: boolean) {
  if (p.quiz_correct == null) return null;
  if (!answered) return { answered: false };
  return {
    answered: true, correctOptionIndex: p.quiz_correct, correctOptionId: opts[p.quiz_correct]?.id ?? null,
    ...(p.quiz_explanation ? { explanation: p.quiz_explanation } : {}),
  };
}

/**
 * Marks a replyTo with whether its target is hidden (non-enumerable, so it never reaches JSON). Per-viewer copies built
 * from one full-visibility serialization use viewerReplyTo to blank the quoted text of a hidden target again.
 */
function withReplyHidden<T extends object>(rt: T, hidden: boolean): T {
  Object.defineProperty(rt, 'hiddenTarget', { value: hidden, enumerable: false });
  return rt;
}
/** replyTo as one viewer may see it, derived from a copy serialized with full (staff) visibility. */
export function viewerReplyTo(full: any, viewer: { id: number; role: string }) {
  const rt = full.replyTo;
  if (!rt || !rt.hiddenTarget || rt.deleted || isStaffViewer(viewer) || viewer.id === rt.author.id) return rt;
  return { ...rt, body: '' };
}

// The suggestion box conversation never changes id; remember it per isolate (one tiny read, then none).
let suggestionsConvId: number | null | undefined;
async function inSuggestionBox(db: D1Database, rows: any[]): Promise<boolean> {
  if (!rows.some((m) => m.conversation_id != null)) return true; // unknown: keep the old behaviour
  if (suggestionsConvId === undefined) {
    try { suggestionsConvId = (await db.prepare("SELECT id FROM conversations WHERE global_kind = 'suggestions' LIMIT 1").first<{ id: number }>())?.id ?? null }
    catch { return true }
  }
  return suggestionsConvId != null && rows.some((m) => m.conversation_id === suggestionsConvId);
}

export async function serializeMessages(env: Env, rows: any[], viewer: Viewer | null, online: Set<number> = new Set()) {
  if (!rows.length) return [];
  const db = env.DB;
  const ids = rows.map((m) => m.id);
  const replyIds = [...new Set(rows.map((m) => m.reply_to_id).filter(Boolean))];
  const replies = replyIds.length ? await all<any>(db, `SELECT id, body, user_id, deleted_at, hidden_at, attachment_url FROM messages WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(replyIds)) : [];
  const userIds = [...new Set([...rows.map((m) => m.user_id), ...replies.map((r) => r.user_id)].filter((x) => x != null))];
  // Poll options/votes only when the page actually has polls (most pages have none): saves two lookups per page.
  // has_poll (migration 0043) lets pages with no polls skip all three lookups; rows without the column fall back to checking every id.
  const pollIds = rows.every((m) => m.has_poll !== undefined) ? rows.filter((m) => Number(m.has_poll) === 1).map((m) => m.id) : ids;
  const pollChain = (pollIds.length ? all<any>(db, `SELECT * FROM polls WHERE message_id IN (SELECT value FROM json_each(?))`, JSON.stringify(pollIds)) : Promise.resolve([] as any[])).then(async (p) => {
    if (!p.length) return [p, [], []] as any[][];
    const pid = JSON.stringify(p.map((x) => x.message_id));
    const [o, v] = await Promise.all([
      all<any>(db, `SELECT * FROM poll_options WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY position`, pid),
      all<any>(db, `SELECT o.message_id, v.option_id, v.user_id FROM poll_votes v JOIN poll_options o ON o.id = v.option_id WHERE o.message_id IN (SELECT value FROM json_each(?))`, pid),
    ]);
    return [p, o, v];
  });
  const [users, reactions, mentions, [polls, options, votes], flags, starRows, replyCounts, suggestionVotes, bookmarkRows] = await Promise.all([
    userIds.length ? all<any>(db, `SELECT u.*, ${crCol('u')} FROM users u WHERE u.id IN (SELECT value FROM json_each(?))`, JSON.stringify(userIds)) : Promise.resolve([]),
    all<any>(db, `SELECT message_id, emoji, user_id FROM reactions WHERE message_id IN (SELECT value FROM json_each(?)) ORDER BY created_at`, JSON.stringify(ids)),
    all<any>(db, `SELECT message_id, user_id FROM message_mentions WHERE message_id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids)),
    pollChain,
    isStaffViewer(viewer) ? all<any>(db, `SELECT message_id, MAX(id) AS id FROM moderation_flags WHERE message_id IN (SELECT value FROM json_each(?)) GROUP BY message_id`, JSON.stringify(ids)) : Promise.resolve([]),
    viewer ? all<any>(db, `SELECT message_id FROM stars WHERE user_id = ? AND message_id IN (SELECT value FROM json_each(?))`, viewer.id, JSON.stringify(ids)) : Promise.resolve([]),
    // Deleted replies do not count (the replies sheet hides them too).
    all<any>(db, `SELECT reply_to_id AS id, COUNT(*) AS n FROM messages WHERE reply_to_id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL GROUP BY reply_to_id`, JSON.stringify(ids)),
    // ---- algo ---- Suggestion box votes: aggregate counts plus the viewer's own vote, one query for the whole page.
    // Votes exist only in the suggestion box: other chats skip this lookup.
    (await inSuggestionBox(db, rows)) ? all<any>(db, `SELECT message_id, SUM(value = 1) AS up, SUM(value = -1) AS down, MAX(CASE WHEN user_id = ? THEN value END) AS mine
      FROM suggestion_votes WHERE message_id IN (SELECT value FROM json_each(?)) GROUP BY message_id`, viewer?.id ?? 0, JSON.stringify(ids)) : Promise.resolve([]),
    // Bookmarks ("Saved") are private: only the viewer's own.
    viewer ? all<any>(db, `SELECT message_id FROM bookmarks WHERE user_id = ? AND message_id IN (SELECT value FROM json_each(?))`, viewer.id, JSON.stringify(ids)) : Promise.resolve([]),
  ]);
  const bookmarked = new Set(bookmarkRows.map((x) => x.message_id));
  const voteTally = new Map(suggestionVotes.map((x) => [x.message_id, { up: Number(x.up) || 0, down: Number(x.down) || 0, mine: Number(x.mine ?? 0) }]));
  const starred = new Set(starRows.map((x) => x.message_id));
  const replyCountMap = new Map(replyCounts.map((x) => [x.id, x.n]));
  const userMap = new Map(users.map((u) => [u.id, u]));
  const replyMap = new Map(replies.map((r) => [r.id, r]));
  const rxBy = group(reactions, (r) => r.message_id);
  const mentionBy = group(mentions, (r) => r.message_id);
  const pollMap = new Map(polls.map((p) => [p.message_id, p]));
  const optBy = group(options, (o) => o.message_id);
  const voteBy = group(votes, (v) => v.message_id);
  const flagMap = new Map(flags.map((f) => [f.message_id, f.id]));
  const admin = isStaffViewer(viewer);

  return rows.map((m) => {
    const hidden = m.hidden_at != null;
    const deleted = m.deleted_at != null;
    const blank = deleted || (hidden && !admin && viewer?.id !== m.user_id);
    const r = m.reply_to_id ? replyMap.get(m.reply_to_id) : null;
    const ra = r ? userMap.get(r.user_id) : null;
    const rx = new Map<string, number[]>();
    for (const x of rxBy.get(m.id) ?? []) { if (!rx.has(x.emoji)) rx.set(x.emoji, []); rx.get(x.emoji)!.push(x.user_id); }
    const p = pollMap.get(m.id);
    let poll: Record<string, unknown> | null = null;
    if (p && !blank) {
      const vs = voteBy.get(m.id) ?? [];
      const opts = optBy.get(m.id) ?? [];
      poll = {
        quiz: quizFor(p, opts, vs.some((v) => v.user_id === (viewer?.id ?? 0))), // ---- emoji ----
        question: p.question, multiple: !!p.multiple, anonymous: !!p.anonymous, closed: p.closed_at != null,
        totalVoters: new Set(vs.map((v) => v.user_id)).size,
        options: (optBy.get(m.id) ?? []).map((o) => {
          const voters = vs.filter((v) => v.option_id === o.id).map((v) => v.user_id);
          return { id: o.id, text: o.text, votes: voters.length, voterIds: p.anonymous ? [] : voters, mine: voters.includes(viewer?.id ?? 0) };
        }),
      };
    }
    return {
      id: m.id, conversationId: m.conversation_id, userId: m.user_id, author: toPublicUser(userMap.get(m.user_id), online) ?? (m.user_id == null && m.kind !== 'system' ? deletedAuthor() : null), // ---- account purge ----
      body: blank ? '' : m.body,
      replyTo: r ? withReplyHidden({ id: r.id, body: r.deleted_at || (r.hidden_at != null && !admin && viewer?.id !== r.user_id) ? '' : r.body, deleted: r.deleted_at != null, hasAttachment: !!r.attachment_url && r.deleted_at == null, author: { id: ra?.id ?? 0, displayName: ra ? (isNameHeld(ra) ? hiddenName(ra) : ra.display_name) : 'Deleted user' } }, r.hidden_at != null) : null,
      attachment: !blank && m.attachment_url ? { url: m.attachment_url, name: m.attachment_name, type: m.attachment_type } : null,
      createdAt: m.created_at, editedAt: m.edited_at ?? null, deleted,
      reactions: [...rx].map(([emoji, userIds]) => ({ emoji, count: userIds.length, userIds })),
      kind: m.kind ?? 'user',
      command: m.command ?? null, // ---- chatfx ----
      moderation: { status: m.moderation_status ?? null, hidden, ...(admin ? { flagId: flagMap.get(m.id) ?? null } : {}) },
      mentions: (mentionBy.get(m.id) ?? []).map((x) => x.user_id),
      poll,
      pinned: m.pinned_at != null ? { at: m.pinned_at, by: m.pinned_by } : null,
      forwarded: m.forwarded_from_id != null,
      clientId: m.client_id ?? null,
    fx: m.fx ?? null,
      starred: starred.has(m.id),
      bookmarked: bookmarked.has(m.id),
      replyCount: replyCountMap.get(m.id) ?? 0,
      votes: deleted ? undefined : voteTally.get(m.id), // ---- algo ---- {up, down, mine} when the message has votes
    };
  });
}
export async function serializeMessageRow(env: Env, row: any, viewer: Viewer | null, online?: Set<number>) {
  return (await serializeMessages(env, [row], viewer, online))[0];
}
export async function serializeMessage(env: Env, id: number, viewer: Viewer | null, online?: Set<number>) {
  const m = await first<any>(env.DB, 'SELECT * FROM messages WHERE id = ?', id);
  return m ? serializeMessageRow(env, m, viewer, online) : null;
}

/** Unread messages for the member row `cm`. Stops at 100 (the app shows "99+"): someone who never opens a busy chat used
 *  to cost thousands of rows on every load. */
const UNREAD_SQL = `(SELECT COUNT(*) FROM (SELECT 1 FROM messages m WHERE m.conversation_id = cm.conversation_id AND m.id > cm.last_read_message_id
  AND m.user_id != cm.user_id AND m.deleted_at IS NULL AND m.kind = 'user' LIMIT 100))`;

/** Serialize several conversations for one viewer in a fixed number of queries. Order follows `convIds`. */
export async function serializeConversations(env: Env, convIds: number[], viewerId: number, online: Set<number> = new Set()) {
  if (!convIds.length) return [];
  const db = env.DB;
  const L = '(SELECT value FROM json_each(?))';
  const J = JSON.stringify(convIds);
  const [convs, members, lasts, unread, pinnedRows, viewerRow] = await Promise.all([
    all<any>(db, `SELECT * FROM conversations WHERE id IN ${L}`, J),
    all<any>(db, `SELECT u.*, ${crCol('u')}, u.role AS user_role, cm.conversation_id, cm.role AS member_role, cm.last_read_message_id, cm.last_delivered_message_id,
        cm.muted, cm.notify, cm.pinned AS conv_pinned, cm.archived, cm.nickname, cm.folder_id
      FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id IN ${L}
        AND (cm.user_id = ? OR cm.conversation_id NOT IN (SELECT id FROM conversations WHERE global_kind IN ('suggestions', 'general'))) ORDER BY cm.joined_at`, J, viewerId),
    // One index seek per conversation (the GROUP BY form read every message of every conversation).
    all<any>(db, `SELECT m.* FROM json_each(?) j JOIN messages m ON m.id = (SELECT MAX(id) FROM messages WHERE conversation_id = j.value)`, J),
    all<any>(db, `SELECT cm.conversation_id, ${UNREAD_SQL} AS n FROM conversation_members cm WHERE cm.user_id = ? AND cm.conversation_id IN ${L}`, viewerId, J),
    all<any>(db, `SELECT * FROM messages WHERE conversation_id IN ${L} AND pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC`, J),
    first<any>(db, 'SELECT id, role, read_receipts FROM users WHERE id = ?', viewerId),
  ]);
  const viewer: Viewer | null = viewerRow;
  const showReads = viewerRow?.read_receipts !== 0;
  const pinnedBy = group(pinnedRows, (m) => m.conversation_id);
  const pinnedTrimmed = [...pinnedBy.values()].flatMap((list) => list.slice(0, 3));
  const msgs = await serializeMessages(env, [...lasts, ...pinnedTrimmed], viewer, online);
  const msgMap = new Map(msgs.map((m) => [m.id, m]));
  const convMap = new Map(convs.map((c) => [c.id, c]));
  const membersBy = group(members, (m) => m.conversation_id);
  const lastBy = new Map(lasts.map((m) => [m.conversation_id, m.id]));
  const unreadBy = new Map(unread.map((u) => [u.conversation_id, u.n]));

  return convIds.filter((id) => convMap.has(id)).map((id) => {
    const c = convMap.get(id);
    const ms = membersBy.get(id) ?? [];
    const me = ms.find((m) => m.id === viewerId);
    return {
      id: c.id, type: c.type, name: c.name, topic: c.topic, avatarUrl: c.avatar_url ?? null, createdBy: c.created_by, createdAt: c.created_at, updatedAt: c.updated_at,
      isGlobal: !!c.is_global, globalKind: c.global_kind ?? null, theme: c.theme ?? null,
      // Channels with every user in them carry no member list; #court and #mods do.
      members: (c.is_global && !isStaffChannel(c) ? [] : c.type === 'dm' ? ms : ms.filter((m) => m.deleted_at == null)).map((m) => ({
        ...toPublicUser(m, online)!, role: m.member_role, userRole: m.user_role, nickname: isNameHeld(m) ? null : (m.nickname ?? null),
        lastReadMessageId: m.id === viewerId || (showReads && m.read_receipts !== 0) ? m.last_read_message_id : 0,
        lastDeliveredMessageId: Math.max(m.last_delivered_message_id ?? 0, m.last_read_message_id ?? 0),
      })),
      lastMessage: lastBy.has(id) ? msgMap.get(lastBy.get(id)!) ?? null : null,
      unreadCount: me ? unreadBy.get(id) ?? 0 : 0,
      notify: me?.notify ?? 'all', muted: (me?.notify ?? 'all') === 'none', slowModeSeconds: c.slow_mode_seconds ?? 0, readOnly: !!c.read_only,
      myRole: me?.member_role ?? null,
      pinned: !!me?.conv_pinned, archived: !!me?.archived, folderId: me?.folder_id ?? null,
      pinnedMessages: (pinnedBy.get(id) ?? []).slice(0, 3).map((pm) => msgMap.get(pm.id)).filter(Boolean),
    };
  });
}
export async function serializeConversation(env: Env, convId: number, viewerId: number, online?: Set<number>) {
  return (await serializeConversations(env, [convId], viewerId, online))[0] ?? null;
}
/** Emit a conversation event to every member with their own view (unreadCount etc. differ per viewer). */
// Serializes ONCE and patches the per-viewer fields from one extra query, to stay within D1's per-request query budget.
export async function perMemberConversations(env: Env, convId: number, memberIds: number[], online?: Set<number>) {
  const out: Record<number, any> = {};
  if (!memberIds.length) return out;
  const base = await serializeConversation(env, convId, memberIds[0], online);
  if (!base) return out;
  const prefs = await all<any>(env.DB, `SELECT cm.user_id, cm.role, cm.muted, cm.notify, cm.pinned, cm.archived, cm.folder_id, u.read_receipts, u.role AS user_role,
      ${UNREAD_SQL} AS unread
    FROM conversation_members cm JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`, convId);
  const readsRaw = new Map((await all<any>(env.DB, 'SELECT user_id, last_read_message_id, (SELECT read_receipts FROM users WHERE id = user_id) AS rr FROM conversation_members WHERE conversation_id = ?', convId))
    .map((r) => [r.user_id, r]));
  for (const p of prefs) {
    if (!memberIds.includes(p.user_id)) continue;
    const showReads = p.read_receipts !== 0;
    out[p.user_id] = {
      ...base,
      unreadCount: p.unread, notify: p.notify ?? 'all', muted: (p.notify ?? 'all') === 'none', pinned: !!p.pinned, archived: !!p.archived, folderId: p.folder_id ?? null, myRole: p.role,
      members: base.members.map((m: any) => {
        const raw = readsRaw.get(m.id);
        const visible = m.id === p.user_id || (showReads && raw?.rr !== 0);
        return { ...m, lastReadMessageId: visible ? raw?.last_read_message_id ?? 0 : 0 };
      }),
      // Hidden-message bodies in lastMessage/pinned were serialized for members[0]; blank them for everyone else
      // except their authors (admins refetch via REST and see full bodies there).
      lastMessage: blankFor(base.lastMessage, p.user_id),
      pinnedMessages: base.pinnedMessages.map((m: any) => blankFor(m, p.user_id)),
    };
  }
  return out;
}
function blankFor(m: any, viewerId: number) {
  if (!m || !m.moderation?.hidden || m.userId === viewerId) return m;
  return { ...m, body: '', attachment: null, poll: null };
}

/**
 * One message, many viewers, fixed query count (serialize once with full visibility, then derive each viewer's copy).
 * Per-viewer differences: hidden-message blanking (authors/admins see the body), admin-only flagId, poll option `mine`.
 */
export async function serializeMessageForViewers(env: Env, row: any, viewers: Viewer[], online: Set<number> = new Set()) {
  const full = await serializeMessageRow(env, row, { id: -1, role: 'admin' }, online);
  const votes = full.poll
    ? await all<{ option_id: number; user_id: number }>(env.DB,
      'SELECT v.option_id, v.user_id FROM poll_votes v JOIN poll_options o ON o.id = v.option_id WHERE o.message_id = ?', row.id)
    : [];
  const quizRow = full.poll ? await first<any>(env.DB, 'SELECT quiz_correct, quiz_explanation FROM polls WHERE message_id = ?', row.id) : null;
  // Stars and bookmarks ("Saved") in one query: both are per-viewer flags on this message.
  const marks = await all<{ user_id: number; k: string }>(env.DB,
    "SELECT user_id, 's' AS k FROM stars WHERE message_id = ?1 UNION ALL SELECT user_id, 'b' AS k FROM bookmarks WHERE message_id = ?1", row.id);
  const starrers = new Set(marks.filter((x) => x.k === 's').map((x) => x.user_id));
  const savers = new Set(marks.filter((x) => x.k === 'b').map((x) => x.user_id));
  // ---- algo ---- each viewer's own suggestion vote (only when the message has votes at all)
  const voteRows = full.votes ? await all<{ user_id: number; value: number }>(env.DB, 'SELECT user_id, value FROM suggestion_votes WHERE message_id = ?', row.id) : [];
  const voteOf = new Map(voteRows.map((x) => [x.user_id, x.value]));
  const out: Record<number, any> = {};
  for (const v of viewers) {
    const admin = isStaffViewer(v);
    const blank = full.moderation.hidden && !full.deleted && !admin && v.id !== full.userId;
    const { flagId, ...modPublic } = full.moderation as any;
    out[v.id] = {
      ...full,
      starred: starrers.has(v.id),
      bookmarked: savers.has(v.id),
      votes: full.votes ? { ...full.votes, mine: voteOf.get(v.id) ?? 0 } : undefined,
      replyTo: viewerReplyTo(full, v),
      body: blank ? '' : full.body,
      attachment: blank ? null : full.attachment,
      moderation: admin ? full.moderation : modPublic,
      poll: blank || !full.poll ? null : {
        ...(full.poll as any),
        quiz: quizRow ? quizFor(quizRow, (full.poll as any).options, votes.some((x) => x.user_id === v.id)) : null,
        options: (full.poll as any).options.map((o: any) => ({ ...o, mine: votes.some((x) => x.option_id === o.id && x.user_id === v.id) })),
      },
    };
  }
  out[SPECTATOR_KEY] = spectatorCopy(full); // ---- spectate ---- the copy ChatHub forwards to live spectators
  return out;
}
