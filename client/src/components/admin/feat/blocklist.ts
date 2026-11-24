import type { BlocklistAction, BlocklistEntry, BlocklistSeverity } from '../../../adminApi'

export const BLOCKLIST_MAX_ENTRIES = 200
export const BLOCKLIST_MAX_PATTERN = 200

export interface EntryInput {
  pattern: string
  isRegex: boolean
  action: BlocklistAction
  severity: BlocklistSeverity
}

const LETTER = '\\p{L}\\p{N}_'

export function escapeRegExp(s: string): string {
  return s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
}

// Same rule as the server (routes/admin.js): nested quantifiers can make matching very slow.
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]/

/** Returns an error message, or null when the regular expression compiles and is usable. */
export function checkRegex(pattern: string): string | null {
  if (NESTED_QUANTIFIER.test(pattern)) return 'Nested quantifiers are not allowed in regular expressions.'
  let re: RegExp
  try {
    re = new RegExp(pattern, 'i')
  } catch (err) {
    return `Not a valid regular expression: ${err instanceof Error ? err.message : 'syntax error'}`
  }
  // An expression that matches the empty string matches every message.
  if (re.test('')) return 'This expression matches empty text, so it would match every message.'
  return null
}

/** Validation for one entry. `others` are the other entries of the list (the entry being edited is excluded). */
export function validateEntry(input: EntryInput, others: BlocklistEntry[]): string | null {
  const pattern = input.pattern.trim()
  if (!pattern) return 'Enter a word, a phrase or a regular expression.'
  if (pattern.length > BLOCKLIST_MAX_PATTERN) return `Patterns can be at most ${BLOCKLIST_MAX_PATTERN} characters.`
  if (input.isRegex) {
    const err = checkRegex(pattern)
    if (err) return err
  }
  const key = `${input.isRegex ? 'r' : 'w'}:${pattern.toLowerCase()}`
  if (others.some((e) => `${e.isRegex ? 'r' : 'w'}:${e.pattern.trim().toLowerCase()}` === key)) {
    return 'This entry is already on the list.'
  }
  return null
}

export function makeEntryId(): string {
  const rand = Math.random().toString(36).slice(2, 10)
  return `bl_${Date.now().toString(36)}_${rand}`
}

/**
 * Format used by import and export, one entry per line:
 *   action,severity,pattern        e.g.  block,high,slur
 * A pattern wrapped in slashes is a regular expression: block,low,/colou?r/
 * Lines starting with # are comments. A bare line (no action and severity) uses the import defaults.
 */
export function exportLines(entries: BlocklistEntry[]): string {
  const header = '# action,severity,pattern   (flag or block; low, medium or high; wrap regular expressions in /slashes/)'
  const lines = entries.map((e) => `${e.action},${e.severity},${e.isRegex ? `/${e.pattern}/` : e.pattern}`)
  return [header, ...lines].join('\n')
}

export interface ImportResult {
  entries: BlocklistEntry[]
  errors: string[]
  skipped: number
}

export function parseImport(
  text: string,
  existing: BlocklistEntry[],
  defaults: { action: BlocklistAction; severity: BlocklistSeverity },
): ImportResult {
  const entries: BlocklistEntry[] = []
  const errors: string[] = []
  let skipped = 0
  const all = [...existing]
  const lines = text.split(/\r?\n/)
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    let action: BlocklistAction = defaults.action
    let severity: BlocklistSeverity = defaults.severity
    let body = line
    const m = /^(flag|block),(low|medium|high),(.*)$/i.exec(line)
    if (m) {
      action = m[1].toLowerCase() as BlocklistAction
      severity = m[2].toLowerCase() as BlocklistSeverity
      body = m[3]
    }
    let isRegex = false
    const rx = /^\/(.+)\/$/.exec(body)
    if (rx) {
      isRegex = true
      body = rx[1]
    }
    const input: EntryInput = { pattern: body, isRegex, action, severity }
    if (all.length >= BLOCKLIST_MAX_ENTRIES) {
      errors.push(`Line ${index + 1}: the list is full (${BLOCKLIST_MAX_ENTRIES} entries).`)
      return
    }
    const err = validateEntry(input, all)
    if (err) {
      if (err === 'This entry is already on the list.') skipped++
      else errors.push(`Line ${index + 1}: ${err}`)
      return
    }
    const entry: BlocklistEntry = { id: makeEntryId(), pattern: body.trim(), isRegex, action, severity }
    entries.push(entry)
    all.push(entry)
  })
  return { entries, errors, skipped }
}

/** Builds the global matcher that the test box uses to highlight one entry. Plain entries match whole words or phrases. */
export function matcherFor(entry: Pick<BlocklistEntry, 'pattern' | 'isRegex'>): RegExp | null {
  try {
    if (entry.isRegex) return new RegExp(entry.pattern, 'gi')
    // Whitespace in a phrase matches any run of whitespace, as on the server.
    const body = entry.pattern.trim().split(/\s+/).map(escapeRegExp).join('\\s+')
    return new RegExp(`(?<![${LETTER}])${body}(?![${LETTER}])`, 'giu')
  } catch {
    return null
  }
}

export interface TextSegment {
  text: string
  /** Set on highlighted segments: the matching entry's action. */
  hit: BlocklistAction | null
  entryId: string | null
}

/**
 * Splits text into plain and highlighted segments. Rendered with React text nodes only, so
 * user-supplied text is never interpreted as HTML.
 */
export function highlightSegments(text: string, entries: Pick<BlocklistEntry, 'id' | 'pattern' | 'isRegex' | 'action'>[]): TextSegment[] {
  const spans: { start: number; end: number; action: BlocklistAction; entryId: string }[] = []
  for (const entry of entries) {
    const re = matcherFor(entry)
    if (!re) continue
    for (const m of text.matchAll(re)) {
      if (!m[0]) continue
      spans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, action: entry.action, entryId: entry.id })
    }
  }
  spans.sort((a, b) => a.start - b.start || b.end - a.end)
  const segments: TextSegment[] = []
  let cursor = 0
  for (const span of spans) {
    if (span.end <= cursor) continue
    const start = Math.max(span.start, cursor)
    if (start > cursor) segments.push({ text: text.slice(cursor, start), hit: null, entryId: null })
    // Overlapping matches: the earlier (then longer) span wins.
    segments.push({ text: text.slice(start, span.end), hit: span.action, entryId: span.entryId })
    cursor = span.end
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), hit: null, entryId: null })
  return segments
}
