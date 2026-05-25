const STOP_WORDS = new Set([
  'a','an','the','and','or','but','in','on','at','to','for',
  'of','with','by','from','is','are','was','were','be','been',
  'it','its','this','that','these','those','i','you','he','she',
  'we','they','do','does','did','have','has','had','will','would',
  'can','could','should','may','might','not','no','so','if','as',
]);

/**
 * Generate lowercase search tokens from a message string.
 * Called on every message write so Firestore array-contains queries work.
 */
export function tokenizeText(text) {
  if (!text || typeof text !== 'string') return [];

  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s@#]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
      .slice(0, 80), // cap tokens per message to control index size
  )];
}

/**
 * Client-side filter for messages already loaded into memory.
 * Returns true if the message text includes the raw keyword (case-insensitive).
 */
export function messageMatchesKeyword(message, keyword) {
  if (!keyword) return true;
  const kw = keyword.toLowerCase().trim();
  return (message.text ?? '').toLowerCase().includes(kw);
}
