import type { Env } from './env';
import { all, first, stmt, batch } from './db';
import { emitToUsers } from './hub';

// Port of server/src/mentions.js. `@username` where the @ is not preceded by a word character
// (so emails like a@bob are ignored). `@everyone` / `@all` expand to all members, group conversations only.
const MENTION_RE = /(^|[^\w])@([a-zA-Z0-9_]{3,24})\b/g;
const EVERYONE_WORDS = new Set(['everyone', 'all']);
const ONLINE_WORDS = new Set(['online', 'here']);

const positiveInt = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

/**
 * Parses @mentions in `body`, replaces the message_mentions rows for `messageId` (one atomic batch), and returns the
 * unique mentioned user ids (the author is never included). Never throws; returns [] on bad input.
 */
export interface BroadcastOpts {
  /** Who is online right now (for @online / @here). */
  online?: Set<number>;
  /** Staff may broadcast in site-wide channels (#general); everyone else only in ordinary groups. */
  staff?: boolean;
}

export async function saveMentions(env: Env, messageId: number, conversationId: number, body: unknown, opts: BroadcastOpts = {}): Promise<number[]> {
  try {
    const mid = positiveInt(messageId);
    const cid = positiveInt(conversationId);
    if (!mid || !cid) return [];
    const text = typeof body === 'string' ? body : '';

    const [conv, msg] = await Promise.all([
      first<{ type: string; is_global: number }>(env.DB, 'SELECT type, is_global FROM conversations WHERE id = ?', cid),
      first<{ user_id: number | null }>(env.DB, 'SELECT user_id FROM messages WHERE id = ?', mid),
    ]);
    const global = !!conv?.is_global;
    // @everyone / @all / @online / @here: any group chat; in the site-wide channels (#general) staff only, since there
    // they would ping every account on the site. People who hid #general are left out of its broadcasts.
    const canBroadcast = conv?.type === 'group' && (!global || !!opts.staff);
    const isGroup = canBroadcast;
    const names = [...new Set([...text.matchAll(MENTION_RE)].map((m) => m[2].toLowerCase()))];
    const wantsAll = canBroadcast && names.some((n) => EVERYONE_WORDS.has(n));
    const wantsOnline = canBroadcast && !wantsAll && names.some((n) => ONLINE_WORDS.has(n));
    // Only load the members that are actually named (the suggestion box has every user in it).
    const members = !names.length ? [] : (wantsAll || wantsOnline)
      ? (await all<{ id: number; username: string }>(env.DB, `SELECT u.id AS id, u.username AS username FROM conversation_members cm
          JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?${global ? ' AND cm.archived = 0' : ''}`, cid))
      : await all<{ id: number; username: string }>(env.DB, `SELECT u.id AS id, u.username AS username FROM conversation_members cm
          JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ? AND lower(u.username) IN (SELECT value FROM json_each(?))`, cid, JSON.stringify(names));
    const byName = new Map(members.map((m) => [String(m.username).toLowerCase(), m.id]));
    const author = msg?.user_id ?? null;

    const ids = new Set<number>();
    for (const match of text.matchAll(MENTION_RE)) {
      const name = match[2].toLowerCase();
      if (isGroup && EVERYONE_WORDS.has(name)) {
        for (const m of members) ids.add(m.id);
        continue;
      }
      if (isGroup && ONLINE_WORDS.has(name)) {
        for (const m of members) if (opts.online?.has(m.id)) ids.add(m.id);
        continue;
      }
      const uid = byName.get(name);
      if (uid !== undefined) ids.add(uid);
    }
    if (author != null) ids.delete(author);

    await batch(env.DB, [
      stmt(env.DB, 'DELETE FROM message_mentions WHERE message_id = ?', mid),
      ...[...ids].map((uid) => stmt(env.DB, 'INSERT OR IGNORE INTO message_mentions (message_id, user_id) VALUES (?, ?)', mid, uid)),
    ]);
    return [...ids];
  } catch {
    return [];
  }
}

/** Notifies each mentioned user (one hub call). Skips the author. Never throws: notifications are best-effort. */
export async function emitMentions(
  env: Env,
  messageId: number,
  conversationId: number,
  author: { id: number | null; display_name: string },
  ids: number[],
): Promise<void> {
  try {
    if (!Array.isArray(ids) || !ids.length) return;
    const authorId = positiveInt(author.id);
    const targets = ids.filter((uid) => uid !== authorId);
    if (!targets.length) return;
    await emitToUsers(env, targets, 'mention', {
      conversationId: Number(conversationId),
      messageId: Number(messageId),
      from: { id: authorId ?? author.id ?? null, displayName: author.display_name ?? '' },
    });
  } catch {
    // best-effort
  }
}
