// ---- emoji ---- Custom server emoji: a tiny shared store plus the inline renderer.
import { useEffect, useSyncExternalStore } from 'react'
import { req } from './api'

export interface CustomEmoji {
  shortcode: string
  url: string
}

/** `:shortcode:` for a custom emoji (the form stored in message bodies and reactions). */
export const CUSTOM_EMOJI_RE = /^:([a-z0-9_]{2,32}):$/

let list: CustomEmoji[] = []
let byCode = new Map<string, CustomEmoji>()
let loaded = false
let inflight: Promise<void> | null = null
let lastFetch = 0
const listeners = new Set<() => void>()

function set(next: CustomEmoji[]) {
  list = next
  byCode = new Map(next.map((e) => [e.shortcode, e]))
  listeners.forEach((l) => l())
}

/** Fetches the list (the server answers with an ETag, so repeat calls are cheap). Errors are swallowed. */
export function refreshCustomEmoji(): Promise<void> {
  if (inflight) return inflight
  lastFetch = Date.now()
  inflight = req<{ emoji: CustomEmoji[] }>('GET', '/emoji')
    .then((r) => {
      loaded = true
      if (JSON.stringify(r.emoji) !== JSON.stringify(list)) set(r.emoji)
    })
    .catch(() => {
      // Signed out or offline: keep what we have and try again on the next mount.
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

export const getCustomEmoji = () => list
export const customEmojiByCode = (shortcode: string) => byCode.get(shortcode.toLowerCase())

function subscribe(l: () => void) {
  listeners.add(l)
  return () => {
    listeners.delete(l)
  }
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && loaded && Date.now() - lastFetch > 60_000) void refreshCustomEmoji()
  })
}

/** Subscribes to the list and triggers the first load. */
export function useCustomEmoji(): CustomEmoji[] {
  useEffect(() => {
    if (!loaded && !inflight) void refreshCustomEmoji()
  }, [])
  return useSyncExternalStore(subscribe, getCustomEmoji, getCustomEmoji)
}

/** An inline custom emoji image (1.4em, styled by emoji.css). Unknown shortcodes stay as plain text. */
export function CustomEmojiImg({ shortcode, className }: { shortcode: string; className?: string }) {
  useCustomEmoji()
  const e = customEmojiByCode(shortcode)
  if (!e) return <>{`:${shortcode}:`}</>
  return <img className={`custom-emoji${className ? ` ${className}` : ''}`} src={e.url} alt={`:${e.shortcode}:`} title={`:${e.shortcode}:`} draggable={false} loading="lazy" />
}

/** A reaction or status glyph: custom `:shortcode:` becomes an image when known, anything else is text. */
export function EmojiGlyph({ emoji }: { emoji: string }) {
  const m = CUSTOM_EMOJI_RE.exec(emoji)
  return m ? <CustomEmojiImg shortcode={m[1]} /> : <>{emoji}</>
}
