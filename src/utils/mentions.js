const MENTION_REGEX = /@(\w+)/g;

/**
 * Extract every @username from a message string.
 */
export function parseMentions(text) {
  if (!text) return [];
  const matches = [];
  let m;
  MENTION_REGEX.lastIndex = 0;
  while ((m = MENTION_REGEX.exec(text)) !== null) {
    matches.push(m[1].toLowerCase());
  }
  return [...new Set(matches)];
}

/**
 * Replace @username tokens in a string with styled <span> elements.
 * Returns an array of string/React-element segments suitable for rendering.
 */
export function renderMentions(text, currentUsername, onMentionClick) {
  if (!text) return [text];
  const parts = [];
  let last = 0;
  MENTION_REGEX.lastIndex = 0;
  let m;
  while ((m = MENTION_REGEX.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    const username = m[1];
    const isSelf   = username.toLowerCase() === currentUsername?.toLowerCase();
    parts.push({
      type:     'mention',
      username,
      isSelf,
      raw:      m[0],
    });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/**
 * Simple URL detector — returns segments of type 'text' | 'url'.
 */
const URL_REGEX = /(https?:\/\/[^\s<>"]+)/g;

export function renderTextWithLinks(text) {
  if (!text) return [];
  const parts = [];
  let last = 0;
  URL_REGEX.lastIndex = 0;
  let m;
  while ((m = URL_REGEX.exec(text)) !== null) {
    if (m.index > last) parts.push({ type: 'text', value: text.slice(last, m.index) });
    parts.push({ type: 'url', value: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

export function extractFirstUrl(text) {
  if (!text) return null;
  URL_REGEX.lastIndex = 0;
  const m = URL_REGEX.exec(text);
  return m ? m[0] : null;
}
