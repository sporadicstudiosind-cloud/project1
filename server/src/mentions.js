import { db, tx } from './db.js';
import { emitToUser } from './socket.js';

// `@username` where the @ is not preceded by a word character (so emails like a@bob are ignored).
const MENTION_RE = /(^|[^\w])@([a-zA-Z0-9_]{3,24})\b/g;
const EVERYONE_WORDS = new Set(['everyone', 'all']);

const membersOf = db.prepare(`SELECT u.id AS id, u.username AS username FROM conversation_members cm
  JOIN users u ON u.id = cm.user_id WHERE cm.conversation_id = ?`);
const convType = db.prepare('SELECT type, is_global FROM conversations WHERE id = ?');
const messageAuthor = db.prepare('SELECT user_id FROM messages WHERE id = ?');
const deleteMentions = db.prepare('DELETE FROM message_mentions WHERE message_id = ?');
const insertMention = db.prepare('INSERT OR IGNORE INTO message_mentions (message_id, user_id) VALUES (?, ?)');

function positiveInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Parses @mentions in `body`, replaces the message_mentions rows for `messageId`, and returns the unique
 * mentioned user ids (the author is never included). `@everyone` / `@all` expand to all members, group only.
 * Never throws; returns [] on bad input.
 */
export function saveMentions(messageId, conversationId, body) {
  try {
    const mid = positiveInt(messageId);
    const cid = positiveInt(conversationId);
    if (!mid || !cid) return [];
    const text = typeof body === 'string' ? body : '';

    return tx(() => {
      const members = membersOf.all(cid);
      const byName = new Map(members.map((m) => [String(m.username).toLowerCase(), m.id]));
      const info = convType.get(cid);
      const isGroup = info?.type === 'group' && !info?.is_global; // no @everyone in the site-wide channels
      const author = messageAuthor.get(mid)?.user_id ?? null;

      const ids = new Set();
      for (const match of text.matchAll(MENTION_RE)) {
        const name = match[2].toLowerCase();
        if (isGroup && EVERYONE_WORDS.has(name)) {
          for (const m of members) ids.add(m.id);
          continue;
        }
        const uid = byName.get(name);
        if (uid !== undefined) ids.add(uid);
      }
      if (author != null) ids.delete(author);

      deleteMentions.run(mid);
      for (const uid of ids) insertMention.run(mid, uid);
      return [...ids];
    });
  } catch {
    return [];
  }
}

/** Notifies each mentioned user on their user room. Skips the author. Never throws. */
export function emitMentions(io, messageId, conversationId, authorId, ids) {
  try {
    if (!io || !Array.isArray(ids)) return;
    const author = positiveInt(authorId);
    const from = author ? db.prepare('SELECT id, display_name FROM users WHERE id = ?').get(author) : null;
    const payloadFrom = { id: from?.id ?? author ?? null, displayName: from?.display_name ?? '' };
    for (const uid of ids) {
      if (uid === author) continue;
      emitToUser(io, uid, 'mention', { conversationId: Number(conversationId), messageId: Number(messageId), from: payloadFrom });
    }
  } catch {
    // notifications are best-effort
  }
}
