// Built-in pre-AI filter for the most severe slurs and abusive phrases. Runs on every send before AI moderation,
// costs nothing, and sees through common evasions (leetspeak, spacing, dots, stretched letters, lookalike letters).
// Generated from server/src/severe-filter.js (keep the lists identical).
//
// Everything it finds is blocked: the message is not sent. Lists: slurs, self-harm encouragement, explicit sexual
// terms. Some listed words also have innocent uses ("chink in the armour", "coon hound"); the owner chose strict.
// Words match whole tokens only, and each letter of a term must appear (repeats allowed), so "Niger" never matches
// the slur that needs two g's, and "spice", "Scunthorpe", "assassin" or "Dyke March" stay untouched.

const BLOCK = [
  'nigger', 'nigga', 'niggah', 'niggur', 'sandnigger', 'spic', 'kike', 'kyke', 'wetback', 'raghead', 'towelhead',
  'beaner', 'jigaboo', 'porchmonkey', 'junglebunny', 'zipperhead', 'pajeet', 'faggot', 'fagot', 'gyppo',
];
const FLAG = ['chink', 'coon', 'retard', 'retarded', 'tranny', 'trannie', 'fag', 'dyke', 'shemale'];
// Explicit sexual terms.
const SEXUAL = [
  'porn', 'porno', 'pornhub', 'xvideos', 'xhamster', 'onlyfans', 'hentai', 'milf', 'nudes', 'noods', 'sext', 'sexting',
  'blowjob', 'handjob', 'rimjob', 'footjob', 'cum', 'cumshot', 'cumming', 'creampie', 'gangbang', 'bukkake', 'dildo',
  'deepthroat', 'orgasm', 'masturbate', 'masturbating', 'masturbation', 'jerkoff', 'jackoff', 'horny', 'boner',
  'pussy', 'titties', 'boobies', 'clit', 'erection', 'anal', 'buttplug', 'fleshlight', 'threesome', 'stripper',
];
const ENDINGS = ['', 's', 'z', 'es', 'ers', 'ed', 'y', 'ies', 'os'];
// Self-harm encouragement aimed at someone (matched on the joined words). 'kys' must be its own word.
const PHRASES = ['killyourself', 'killyoself', 'hangyourself', 'drinkbleach', 'neckyourself', 'sendnudes', 'sendnoods',
  'suckmydick', 'suckmycock', 'sitonmyface', 'wannafuck', 'letsfuck', 'fuckme', 'sexwithme', 'haveSexwith'.toLowerCase()];
const SHORT_PHRASES = ['kys', 'kysnow'];

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '5': 's', '$': 's', '7': 't', '8': 'b', '9': 'g', '6': 'g', '+': 't' };
const HOMO: Record<string, string> = { 'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j', 'к': 'k', 'ı': 'i', 'ɡ': 'g' };

/** Normalised words. Runs of single letters ("n i g g e r", "n.i.g.g.e.r") are joined into one word. */
function words(text: unknown): string[] {
  let t = String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
  t = Array.from(t, (ch) => HOMO[ch] ?? LEET[ch] ?? ch).join('');
  const raw = t.split(/[^a-z*]+/).filter(Boolean);
  const out: string[] = [];
  let run = '';
  for (const w of raw) {
    if (w.length === 1) { run += w; continue; }
    if (run) { out.push(run); run = ''; }
    out.push(w.replace(/\*/g, ''));
  }
  if (run) out.push(run);
  return out.filter(Boolean);
}

// "nigger" -> /^n+i+g+g+e+r+(?:s|z|...)?$/ : stretched letters match, missing letters don't.
const toRe = (list: string[]) => new RegExp(`^(?:${list.map((w) => w.split('').map((c) => `${c}+`).join('')).join('|')})(?:${ENDINGS.filter(Boolean).join('|')})?$`);
const BLOCK_RE = toRe([...BLOCK, ...FLAG, ...SEXUAL]);

/** {tier:'block'|'flag', term} for the most severe match, or null. */
export type SevereHit = { tier: 'block' | 'flag'; term: string };
export function findSevere(text: unknown): SevereHit | null {
  if (!text) return null;
  const ws = words(text);
  for (const w of ws) if (BLOCK_RE.test(w)) return { tier: 'block', term: w };
  const joined = ws.join('').replace(/(.)\1+/g, '$1');
  const p = PHRASES.find((x) => joined.includes(x.replace(/(.)\1+/g, '$1'))) ?? SHORT_PHRASES.find((x) => ws.includes(x));
  return p ? { tier: 'block', term: p } : null;
}

export const SEVERE_BLOCKED_MESSAGE = "That message wasn't sent: it contains a slur, a threat or sexual content.";

/**
 * Messages the AI never needs to read: no letters at all (emoji, numbers, punctuation) or a tiny reply like "ok"
 * or "lol" with nothing the filters caught. Skipping them saves the free daily AI quota for real text.
 */
const TRIVIAL = new Set(['ok', 'okay', 'k', 'kk', 'lol', 'lmao', 'lmfao', 'rofl', 'ya', 'ye', 'yea', 'yeah', 'yes', 'yep', 'yup', 'no', 'nope', 'nah', 'hi', 'hey', 'hello', 'yo', 'sup', 'bye', 'ty', 'thx', 'thanks', 'np', 'omg', 'wow', 'nice', 'cool', 'haha', 'hahaha', 'xd', 'brb', 'gn', 'gm', 'idk', 'same', 'true', 'fr', 'bet', 'w', 'l']);
export function isTrivial(text: string): boolean {
  if (!/\p{L}/u.test(text)) return true;
  const ws = String(text).toLowerCase().replace(/[^\p{L}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  return ws.length <= 3 && ws.every((w) => TRIVIAL.has(w.replace(/(.)\1{2,}/g, '$1$1')));
}
