import { useState, type KeyboardEvent, type RefObject } from 'react'
import '../../chatfx.css'

// ---- chatfx ---- Autocomplete for the fun slash commands (/roll /flip /8ball /shrug). The results are made on the server.
export interface SlashCommand {
  name: string
  usage: string
  description: string
}

export const SLASH_COMMANDS: SlashCommand[] = [
  { name: 'roll', usage: '/roll [NdM]', description: 'Roll dice, default 1d6 (up to 10d1000)' },
  { name: 'flip', usage: '/flip', description: 'Flip a coin' },
  { name: '8ball', usage: '/8ball <question>', description: 'Ask the magic 8-ball' },
  { name: 'shrug', usage: '/shrug [text]', description: 'Add a shrug ¯\\_(ツ)_/¯' },
]

/** A "/partial" at the very start of the text (no space yet) is a command being typed. */
export function commandToken(text: string): string | null {
  const m = /^\/([a-z0-9]{0,8})$/i.exec(text)
  return m ? m[1].toLowerCase() : null
}

export function CommandPopup({ items, activeIndex, onPick, onHover }: {
  items: SlashCommand[]
  activeIndex: number
  onPick: (c: SlashCommand) => void
  onHover: (i: number) => void
}) {
  return (
    <div className="command-popup" role="listbox" aria-label="Commands" data-testid="command-popup">
      {items.map((c, i) => (
        <button
          key={c.name}
          id={`command-option-${i}`}
          type="button"
          role="option"
          aria-selected={i === activeIndex}
          data-testid="command-option"
          data-command={c.name}
          className={`command-option${i === activeIndex ? ' active' : ''}`}
          onMouseDown={(e) => {
            e.preventDefault()
            onPick(c)
          }}
          onMouseEnter={() => onHover(i)}
        >
          <span className="command-usage">{c.usage}</span>
          <span className="command-desc">{c.description}</span>
        </button>
      ))}
    </div>
  )
}

export function useCommandAutocomplete(
  text: string,
  enabled: boolean,
  taRef: RefObject<HTMLTextAreaElement | null>,
  setText: (text: string) => void,
  caretRef: { current: [number, number] | null },
) {
  const [index, setIndex] = useState(0)
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const token = enabled ? commandToken(text) : null
  const items = token === null || dismissedFor === text ? [] : SLASH_COMMANDS.filter((c) => c.name.startsWith(token))
  const open = items.length > 0
  const activeIndex = Math.min(index, Math.max(items.length - 1, 0))

  const pick = (c: SlashCommand) => {
    const next = `/${c.name} `
    caretRef.current = [next.length, next.length]
    setText(next)
    setIndex(0)
    taRef.current?.focus()
  }

  /** True when the key was used by the popup. Enter on an already complete command falls through to send. */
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
    if (e.key === 'Escape') {
      e.preventDefault()
      setDismissedFor(text)
      return true
    }
    const picked = items[activeIndex]
    if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && text.toLowerCase() !== `/${picked.name}`) || e.key === 'Tab') {
      e.preventDefault()
      pick(picked)
      return true
    }
    return false
  }

  const popup = open ? <CommandPopup items={items} activeIndex={activeIndex} onPick={pick} onHover={setIndex} /> : null
  return { onKeyDown, popup, activeDescendant: open ? `command-option-${activeIndex}` : undefined }
}
// ---- /chatfx ----
