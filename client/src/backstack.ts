import { useEffect, useRef, useState } from 'react'

/* Phones: the Back button and the edge swipe do what people expect. The chat list is depth 0; an open chat, sheet,
   dialog or menu is one history entry above whatever opened it, so Back always closes the top thing. Desktop is untouched. */

export const PHONE_QUERY = '(max-width: 767px)'
export const isPhone = () => typeof matchMedia === 'function' && matchMedia(PHONE_QUERY).matches

interface Entry { d?: number; layer?: number }
const entry = (): Entry => (history.state && typeof history.state === 'object' ? (history.state as Entry) : {})

/* history.go() lands later. Anything that writes history while one is on its way waits for it, or it would undo the write. */
let travelling = 0
let queue: (() => void)[] = []
const arrive = () => {
  window.clearTimeout(travelling)
  travelling = 0
  const run = queue
  queue = []
  run.forEach((f) => settled(f))
}
if (typeof window !== 'undefined') window.addEventListener('popstate', () => { if (travelling) arrive() })
function travel(n: number) { travelling = window.setTimeout(arrive, 600); history.go(n) }
function settled(f: () => void) { if (travelling) queue.push(f); else f() }

/** The entry of a layer that was just closed from the app; the next thing to open takes its place. */
let stale = 0
let seq = Date.now()
const freed = () => { const s = entry(); const free = !!s.layer && s.layer === stale; if (free) stale = 0; return free }

/** While `open`, Back closes this (a sheet, dialog, menu, lightbox) instead of leaving the page. */
export function useBackLayer(open: boolean, onClose: () => void) {
  const close = useRef(onClose)
  close.current = onClose
  const [again, setAgain] = useState(0)
  useEffect(() => {
    if (!open || !isPhone()) return
    const id = ++seq
    let alive = true
    let popped = false
    let retry = 0
    settled(() => {
      if (!alive) return
      const d = entry().d ?? 0
      if (freed()) history.replaceState({ d, layer: id }, '')
      else history.pushState({ d: d + 1, layer: id }, '')
    })
    const onPop = () => {
      if (popped || entry().layer === id || (entry().layer ?? 0) > id) return
      popped = true
      close.current()
      retry = window.setTimeout(() => setAgain((n) => n + 1), 200) // still open (unsaved changes): guard it again
    }
    window.addEventListener('popstate', onPop)
    return () => {
      alive = false
      window.clearTimeout(retry)
      window.removeEventListener('popstate', onPop)
      if (popped || entry().layer !== id) return
      stale = id
      window.setTimeout(() => { if (stale === id && !travelling && entry().layer === id) { stale = 0; travel(-1) } }, 0)
    }
  }, [open, again])
}

/** Phones: writes the open chat to the URL so that there is never more than one chat above the list. */
export function writePhoneRoute(active: () => number | null, shown: () => number | null, urlOf: (id: number | null) => string) {
  settled(() => {
    const id = active()
    if (id === shown()) return
    const s = entry()
    if (id === null) {
      if (s.d) { travel(-s.d); settled(() => { history.replaceState(null, '', urlOf(null)); writePhoneRoute(active, shown, urlOf) }) }
      else history.replaceState(null, '', urlOf(null))
    } else if (freed() || shown() !== null) history.replaceState({ d: s.d }, '', urlOf(id))
    else history.pushState({ d: (s.d ?? 0) + 1 }, '', urlOf(id))
  })
}

/** Phones: keep the app inside the part of the screen the keyboard leaves free (iOS slides the page up instead). */
export function usePhoneKeyboard(on: boolean) {
  useEffect(() => {
    const vv = window.visualViewport
    if (!on || !vv) return
    const root = document.documentElement
    let tallest = window.innerHeight
    let width = window.innerWidth
    const fit = () => {
      if (window.innerWidth !== width) { width = window.innerWidth; tallest = window.innerHeight }
      tallest = Math.max(tallest, window.innerHeight)
      const el = document.activeElement
      const typing = el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
      if (typing && vv.scale < 1.05 && tallest - vv.height > 120) {
        root.dataset.keyboard = ''
        root.style.setProperty('--vv-h', `${vv.height}px`)
        root.style.setProperty('--vv-top', `${vv.offsetTop}px`)
      } else clear()
    }
    const clear = () => { delete root.dataset.keyboard; root.style.removeProperty('--vv-h'); root.style.removeProperty('--vv-top') }
    vv.addEventListener('resize', fit)
    vv.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    return () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); window.removeEventListener('resize', fit); clear() }
  }, [on])
}
