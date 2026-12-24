import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { EMOJI_CATEGORY_IDS, EMOJI_CATEGORY_LABELS, type EmojiCategoryId } from './emojiData'
import { load, searchEmoji, type EmojiEntry } from './emojiSearch'
import { EmojiGlyph, useCustomEmoji } from '../../customEmoji'
import { frecentEmoji, recordEmojiUse } from '../../lib/frecency' // ---- algo ----
import './composer.css'
import '../../emoji.css'

const COLS = 8
const RECENT_MAX = 24

/** Used emoji, best first by frecency (see lib/frecency.ts). Replaces the old most-recent-first list. */
export function readRecentEmoji(): string[] {
  return frecentEmoji(RECENT_MAX)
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
    recordEmojiUse(char)
    setRecents(readRecentEmoji())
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
  const label = (t: Tab) => (t === 'recent' ? 'Frequently used' : t === 'custom' ? 'Custom' : EMOJI_CATEGORY_LABELS[t])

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
          <p className="emoji-empty">{query.trim() ? `No emoji match “${query.trim()}”` : 'No frequently used emoji yet'}</p>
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
