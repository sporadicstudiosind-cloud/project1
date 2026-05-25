import { searchMessagesByToken } from './firestore.service';
import { messageMatchesKeyword } from '../utils/tokenizer';

/**
 * Search messages in a channel by keyword.
 *
 * Strategy:
 *  1. For single-word queries, use the Firestore `searchTokens` array-contains index.
 *  2. For multi-word queries, query the first token via Firestore then refine
 *     client-side so all words must appear in the message text.
 */
export async function searchMessages(channelId, rawKeyword) {
  if (!rawKeyword?.trim()) return [];

  const words = rawKeyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  if (!words.length) return [];

  // Fetch using the most selective token (longest word first)
  const anchor = [...words].sort((a, b) => b.length - a.length)[0];
  const results = await searchMessagesByToken(channelId, anchor);

  if (words.length === 1) return results;

  // Refine: every word must appear somewhere in the full text
  return results.filter((msg) =>
    words.every((w) => messageMatchesKeyword(msg, w)),
  );
}

/**
 * Client-side filter for an already-loaded messages array.
 * Used when the message list is small and already in memory.
 */
export function filterMessagesLocally(messages, keyword) {
  if (!keyword?.trim()) return messages;
  const kw = keyword.toLowerCase().trim();
  return messages.filter((m) => (m.text ?? '').toLowerCase().includes(kw));
}
