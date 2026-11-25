import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react'
import { EMOJI_CATEGORY_IDS, EMOJI_CATEGORY_LABELS, EMOJI_DATA, type EmojiCategoryId } from './emojiData'
import { EmojiGlyph, useCustomEmoji } from '../../customEmoji'
import './composer.css'
import '../../emoji.css'

/** A picker cell. `name` is the shortcode without colons (e.g. "thumbs_up"). */
export interface EmojiEntry {
  char: string
  name: string
  keywords: string
  category: EmojiCategoryId
}

const COLS = 8
const MAX_RESULTS = 240
const RECENT_KEY = 'sc_emoji_recent'
const RECENT_MAX = 24

/** Parsed once, on first use: the dataset is about 30 KB of text. */
let parsed: { all: EmojiEntry[]; byCategory: Record<EmojiCategoryId, EmojiEntry[]>; byName: Map<string, EmojiEntry>; byChar: Map<string, EmojiEntry> } | null = null

function load() {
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

export function readRecentEmoji(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY)
    const value: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, RECENT_MAX) : []
  } catch {
    return []
  }
}

function pushRecentEmoji(char: string): void {
  try {
    const next = [char, ...readRecentEmoji().filter((c) => c !== char)].slice(0, RECENT_MAX)
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    // Storage unavailable: recents are simply not kept.
  }
}

// ---- emoji ---- 'custom' is the server's uploaded emoji; it is the first tab whenever any exist.
type Tab = 'custom' | 'recent' | EmojiCategoryId

const TAB_ICONS: Record<EmojiCategoryId, string> = {
  smileys: '😀',
  people: '👋',
  animals: '🐶',
  food: '🍎',
  activities: '⚽',
  travel: '🚗',
  objects: '💡',
  symbols: '❤️',
  flags: '🏁',
}

export interface EmojiPickerProps {
  onPick: (emoji: string) => void
  onClose: () => void
  /** Element or viewport point to open above. Omit to render in normal flow (for example inside a popover). */
  anchor?: HTMLElement | { x: number; y: number } | null
}

/**
 * Searchable emoji picker with category tabs and recents. Arrow keys move through the grid, Enter or Space
 * picks, Escape closes. Picking calls onPick and then onClose. Shared by the composer and message reactions.
 */
export function EmojiPicker({ onPick, onClose, anchor }: EmojiPickerProps) {
  const [query, setQuery] = useState('')
  const [recents, setRecents] = useState<string[]>(readRecentEmoji)
  const customs = useCustomEmoji()
  const [tab, setTab] = useState<Tab>(() => (customs.length > 0 ? 'custom' : recents.length > 0 ? 'recent' : 'smileys'))
  const [focusIdx, setFocusIdx] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const cellRefs = useRef<(HTMLButtonElement | null)[]>([])
  const anchorRef = useRef(anchor)
  const [placement, setPlacement] = useState<CSSProperties | null>(null)

  const list = useMemo<EmojiEntry[]>(() => {
    const customEntries: EmojiEntry[] = customs.map((c) => ({ char: `:${c.shortcode}:`, name: c.shortcode, keywords: '', category: 'smileys' as const }))
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      return [...customEntries.filter((c) => c.name.includes(q)), ...searchEmoji(query)]
    }
    if (tab === 'custom') return customEntries
    if (tab === 'recent') {
      const { byChar } = load()
      return recents.map((char) => byChar.get(char) ?? { char, name: '', keywords: '', category: 'smileys' as const })
    }
    return load().byCategory[tab]
  }, [query, tab, recents, customs])

  const idx = Math.min(focusIdx, Math.max(list.length - 1, 0))

  // Position above the anchor. Computed once on open; the picker is short-lived.
  useLayoutEffect(() => {
    const a = anchorRef.current
    if (!a) return
    const r = a instanceof HTMLElement ? a.getBoundingClientRect() : { left: a.x, top: a.y }
    const width = Math.min(344, window.innerWidth - 16)
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8))
    setPlacement({ position: 'fixed', left, width, bottom: window.innerHeight - r.top + 8 })
  }, [])

  useEffect(() => {
    searchRef.current?.focus()
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (rootRef.current?.contains(target)) return
      const a = anchorRef.current
      if (a instanceof HTMLElement && a.contains(target)) return // the opener toggles itself
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])

  const moveTo = (next: number) => {
    const clamped = Math.max(0, Math.min(next, list.length - 1))
    setFocusIdx(clamped)
    cellRefs.current[clamped]?.focus()
  }

  const pick = (char: string) => {
    pushRecentEmoji(char)
    setRecents((cur) => [char, ...cur.filter((c) => c !== char)].slice(0, RECENT_MAX))
    onPick(char)
    onClose()
  }

  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (list.length === 0) return
    switch (e.key) {
      case 'ArrowRight':
        e.preventDefault()
        moveTo(idx + 1)
        break
      case 'ArrowLeft':
        e.preventDefault()
        moveTo(idx - 1)
        break
      case 'ArrowDown':
        e.preventDefault()
        moveTo(idx + COLS)
        break
      case 'ArrowUp':
        e.preventDefault()
        if (idx < COLS) searchRef.current?.focus()
        else moveTo(idx - COLS)
        break
      case 'Home':
        e.preventDefault()
        moveTo(0)
        break
      case 'End':
        e.preventDefault()
        moveTo(list.length - 1)
        break
    }
  }

  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' && list.length > 0) {
      e.preventDefault()
      moveTo(0)
    } else if (e.key === 'Enter' && list.length > 0) {
      e.preventDefault()
      pick(list[idx].char)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  const tabs: Tab[] = [
    ...(customs.length > 0 ? (['custom'] as Tab[]) : []),
    ...(recents.length > 0 ? (['recent'] as Tab[]) : []),
    ...EMOJI_CATEGORY_IDS,
  ]
  const label = (t: Tab) => (t === 'recent' ? 'Recent' : t === 'custom' ? 'Custom' : EMOJI_CATEGORY_LABELS[t])

  return (
    <div
      ref={rootRef}
      className={`emoji-picker${placement ? ' floating' : ''}`}
      role="dialog"
      aria-label="Emoji picker"
      data-testid="emoji-picker"
      style={placement ?? undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        }
      }}
    >
      <input
        ref={searchRef}
        className="emoji-search"
        type="search"
        placeholder="Search emoji"
        aria-label="Search emoji"
        data-testid="emoji-search"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value)
          setFocusIdx(0)
        }}
        onKeyDown={onSearchKey}
      />
      {!query.trim() && (
        <div className="emoji-tabs" role="tablist" aria-label="Emoji categories">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              aria-label={label(t)}
              title={label(t)}
              className={`emoji-tab${tab === t ? ' active' : ''}`}
              onClick={() => {
                setTab(t)
                setFocusIdx(0)
              }}
            >
              {t === 'recent' ? '🕘' : t === 'custom' ? '★' : TAB_ICONS[t]}
            </button>
          ))}
        </div>
      )}
      <div className="emoji-grid" role="group" aria-label={query.trim() ? 'Search results' : label(tab)} onKeyDown={onGridKey}>
        {list.length === 0 && (
          <p className="emoji-empty">{query.trim() ? `No emoji match “${query.trim()}”` : 'No recent emoji yet'}</p>
        )}
        {list.map((e, i) => (
          <button
            key={`${e.char}-${i}`}
            ref={(el) => {
              cellRefs.current[i] = el
            }}
            type="button"
            className="emoji-cell"
            tabIndex={i === idx ? 0 : -1}
            aria-label={e.name ? e.name.replace(/_/g, ' ') : e.char}
            title={e.name ? `:${e.name}:` : e.char}
            data-emoji={e.char}
            data-shortcode={e.name}
            onFocus={() => setFocusIdx(i)}
            onClick={() => pick(e.char)}
          >
            <EmojiGlyph emoji={e.char} />
          </button>
        ))}
      </div>
    </div>
  )
}

/**
 * ":shortcode" autocomplete for a textarea. Once the typed name is complete (":smile:"), it is replaced
 * with the emoji straight away. Returns a popup to render above the input while suggestions are open.
 */
export function useEmojiShortcodes(
  taRef: RefObject<HTMLTextAreaElement | null>,
  setText: (text: string) => void,
  caretRef: { current: [number, number] | null },
) {
  const [token, setToken] = useState<{ start: number; query: string } | null>(null)
  const [index, setIndex] = useState(0)
  const items = token && token.query.length >= 2 ? searchEmoji(token.query, 8) : []
  const open = items.length > 0
  const activeIndex = Math.min(index, Math.max(items.length - 1, 0))

  const insertAt = (start: number, end: number, insert: string, value: string) => {
    const next = value.slice(0, start) + insert + value.slice(end)
    const pos = start + insert.length
    caretRef.current = [pos, pos]
    setText(next)
  }

  /** Called with the textarea after every edit. */
  const onTextChange = (el: HTMLTextAreaElement) => {
    const caret = el.selectionStart ?? el.value.length
    const before = el.value.slice(0, caret)
    const complete = /(^|\s):([a-z0-9_+\-]{2,40}):$/i.exec(before)
    if (complete) {
      const entry = emojiByShortcode(complete[2])
      if (entry) {
        const start = caret - complete[0].length + complete[1].length
        insertAt(start, caret, entry.char, el.value)
        setToken(null)
        return
      }
    }
    const partial = /(^|\s):([a-z0-9_+\-]{2,24})$/i.exec(before)
    setToken(partial ? { start: caret - partial[2].length - 1, query: partial[2] } : null)
    setIndex(0)
  }

  const pick = (e: EmojiEntry) => {
    const el = taRef.current
    if (!el || !token) return
    const caret = el.selectionStart ?? el.value.length
    insertAt(token.start, caret, e.char, el.value)
    setToken(null)
  }

  /** Returns true when the key was consumed by the popup. */
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setIndex((activeIndex + 1) % items.length)
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      setIndex((activeIndex - 1 + items.length) % items.length)
      return true
    }
    if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Tab') {
      e.preventDefault()
      pick(items[activeIndex])
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      setToken(null)
      return true
    }
    return false
  }

  const popup = open ? (
    <div className="shortcode-popup" role="listbox" aria-label="Emoji suggestions" data-testid="shortcode-popup">
      {items.map((e, i) => (
        <button
          key={e.char + e.name}
          id={`shortcode-option-${i}`}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          className={`shortcode-option${i === activeIndex ? ' active' : ''}`}
          onMouseDown={(ev) => {
            ev.preventDefault()
            pick(e)
          }}
          onMouseEnter={() => setIndex(i)}
        >
          <span className="shortcode-char" aria-hidden="true">{e.char}</span>
          <span className="shortcode-name">:{e.name}:</span>
        </button>
      ))}
    </div>
  ) : null

  return {
    onTextChange,
    onKeyDown,
    popup,
    activeDescendant: open ? `shortcode-option-${activeIndex}` : undefined,
  }
}
