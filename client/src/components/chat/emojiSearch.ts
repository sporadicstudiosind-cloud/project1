import { EMOJI_CATEGORY_IDS, EMOJI_DATA, type EmojiCategoryId } from './emojiData'

/** A picker cell. `name` is the shortcode without colons (e.g. "thumbs_up"). */
export interface EmojiEntry {
  char: string
  name: string
  keywords: string
  category: EmojiCategoryId
}

const MAX_RESULTS = 240

/** Parsed once, on first use: the dataset is about 30 KB of text. */
let parsed: { all: EmojiEntry[]; byCategory: Record<EmojiCategoryId, EmojiEntry[]>; byName: Map<string, EmojiEntry>; byChar: Map<string, EmojiEntry> } | null = null

export function load() {
  if (parsed) return parsed
  const byCategory = {} as Record<EmojiCategoryId, EmojiEntry[]>
  const all: EmojiEntry[] = []
  const byName = new Map<string, EmojiEntry>()
  const byChar = new Map<string, EmojiEntry>()
  for (const cat of EMOJI_CATEGORY_IDS) {
    const list = EMOJI_DATA[cat].split(' ').map((tok) => {
      const [char, name, kw = ''] = tok.split('|')
      return { char, name, keywords: kw.split(',').join(' '), category: cat }
    })
    byCategory[cat] = list
    for (const e of list) {
      all.push(e)
      if (!byName.has(e.name)) byName.set(e.name, e)
      byChar.set(e.char, e)
    }
  }
  parsed = { all, byCategory, byName, byChar }
  return parsed
}

/** Matching score for a query (lower is better), or -1 when the entry does not match. */
function score(e: EmojiEntry, q: string): number {
  const name = e.name.toLowerCase()
  if (name === q) return 0
  if (name.startsWith(q)) return 1
  if (name.split(/[_\-]/).some((w) => w.startsWith(q))) return 2
  if (e.keywords.split(' ').some((w) => w.startsWith(q))) return 3
  if (name.includes(q)) return 4
  return -1
}

/** Shortcode and keyword search over every category, best matches first. */
export function searchEmoji(query: string, limit = MAX_RESULTS): EmojiEntry[] {
  const q = query.trim().toLowerCase().replace(/^:+|:+$/g, '')
  if (!q) return []
  const scored: { e: EmojiEntry; s: number }[] = []
  for (const e of load().all) {
    const s = score(e, q)
    if (s >= 0) scored.push({ e, s })
  }
  scored.sort((a, b) => a.s - b.s)
  return scored.slice(0, limit).map((x) => x.e)
}

/** Looks up a shortcode (no colons) for `:name:` replacement. */
export function emojiByShortcode(name: string): EmojiEntry | undefined {
  return load().byName.get(name.toLowerCase())
}
