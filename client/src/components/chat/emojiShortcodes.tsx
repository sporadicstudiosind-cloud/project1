import { useState, type KeyboardEvent, type RefObject } from 'react'
import type { EmojiEntry } from './emojiSearch'

/** The emoji list is about 30 KB, so it is fetched when someone first types a colon (or opens the picker). */
let lib: typeof import('./emojiSearch') | null = null
const loadEmoji = () => import('./emojiSearch').then((m) => { lib = m })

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
  const [, loaded] = useState(0)
  const items = lib && token && token.query.length >= 2 ? lib.searchEmoji(token.query, 8) : []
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
    if (!lib) {
      if (/(^|\s):[a-z0-9_+\-]{1,}$/i.test(before)) void loadEmoji().then(() => { loaded(1); if (taRef.current) onTextChange(taRef.current) }, () => undefined)
      return
    }
    const complete = /(^|\s):([a-z0-9_+\-]{2,40}):$/i.exec(before)
    if (complete) {
      const entry = lib.emojiByShortcode(complete[2])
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
