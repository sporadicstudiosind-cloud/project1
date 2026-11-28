// ---- algo ---- Emoji frecency: recently-and-frequently used emoji first. Replaces the old most-recent-first list
// (localStorage 'sc_emoji_recent', migrated on first read).
//   score(e) = Σ over the last 50 uses of e: 0.5 ^ (age / 3 days)
// so a use loses half its weight every three days, and the store never holds more than 50 timestamps in total.

export const FRECENCY_KEY = 'sc_emoji_frecency'
const LEGACY_KEY = 'sc_emoji_recent'
export const FRECENCY_MAX_USES = 50
export const FRECENCY_HALF_LIFE_MS = 3 * 24 * 60 * 60 * 1000
/** The quick-reaction bar's defaults (and fallback when fewer than 6 emoji have been used). */
export const DEFAULT_QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'] as const

export type EmojiUse = { e: string; t: number }

/** Pure scoring (exported for tests): emoji sorted by decayed use count, best first; ties go to the most recent use. */
export function rankByFrecency(uses: readonly EmojiUse[], now: number): { emoji: string; score: number }[] {
  const recent = uses.slice(-FRECENCY_MAX_USES)
  const score = new Map<string, number>()
  const last = new Map<string, number>()
  for (const u of recent) {
    const age = Math.max(0, now - u.t)
    score.set(u.e, (score.get(u.e) ?? 0) + Math.pow(0.5, age / FRECENCY_HALF_LIFE_MS))
    last.set(u.e, Math.max(last.get(u.e) ?? 0, u.t))
  }
  return [...score].map(([emoji, s]) => ({ emoji, score: s }))
    .sort((a, b) => b.score - a.score || (last.get(b.emoji) ?? 0) - (last.get(a.emoji) ?? 0))
}

function readUses(): EmojiUse[] {
  try {
    const raw = window.localStorage.getItem(FRECENCY_KEY)
    if (raw) {
      const v: unknown = JSON.parse(raw)
      if (Array.isArray(v)) {
        return v.filter((x): x is EmojiUse => !!x && typeof x.e === 'string' && typeof x.t === 'number').slice(-FRECENCY_MAX_USES)
      }
    }
    // One-time migration from the old recents list (newest first): one use each, spaced a second apart.
    const legacy = window.localStorage.getItem(LEGACY_KEY)
    const list: unknown = legacy ? JSON.parse(legacy) : []
    if (Array.isArray(list) && list.length) {
      const t = Date.now()
      const uses = list.filter((x): x is string => typeof x === 'string').slice(0, FRECENCY_MAX_USES).reverse()
        .map((e, i, arr) => ({ e, t: t - (arr.length - i) * 1000 }))
      window.localStorage.setItem(FRECENCY_KEY, JSON.stringify(uses))
      window.localStorage.removeItem(LEGACY_KEY)
      return uses
    }
  } catch {
    // Storage unavailable or corrupt: no history.
  }
  return []
}

/** Records one use of an emoji (picker pick, quick reaction). Never throws. */
export function recordEmojiUse(emoji: string, now = Date.now()): void {
  try {
    const uses = [...readUses(), { e: emoji, t: now }].slice(-FRECENCY_MAX_USES)
    window.localStorage.setItem(FRECENCY_KEY, JSON.stringify(uses))
  } catch {
    // Storage unavailable: frecency is simply not kept.
  }
}

/** Used emoji, best first (the picker's "Frequently used" tab). */
export function frecentEmoji(limit = 24, now = Date.now()): string[] {
  return rankByFrecency(readUses(), now).slice(0, limit).map((x) => x.emoji)
}

/** The quick-reaction bar: the top 6 by frecency, topped up with the defaults. */
export function quickReactions(count = 6, now = Date.now()): string[] {
  // Custom `:shortcode:` emoji stay in the picker; the bar shows unicode emoji only.
  const out = rankByFrecency(readUses(), now).map((x) => x.emoji).filter((e) => !/^:[a-z0-9_]+:$/.test(e)).slice(0, count)
  for (const d of DEFAULT_QUICK_REACTIONS) {
    if (out.length >= count) break
    if (!out.includes(d)) out.push(d)
  }
  return out.slice(0, count)
}
