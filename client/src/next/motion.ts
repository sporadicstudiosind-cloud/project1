/* Leaving animations and gliding highlights for the whole app, in one place.
   React drops a closed menu, sheet, dialog, toast or page from the document at once. This watches for that and, before the next
   paint, puts the real node back for a moment (inert, hidden from screen readers) while it animates away. Components need nothing. */
import { effectiveReduceMotion } from '../components/settings/appearance'

type Frames = Keyframe[] | PropertyIndexedKeyframes
const OUT = 'cubic-bezier(.4, 0, .9, .6)'
const GLIDE = 'cubic-bezier(.3, 1.25, .4, 1)'

const still = () => {
  const root = document.documentElement
  if (root.dataset.motion === 'lite' || effectiveReduceMotion() || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return true
  // Browser tests look for closed things right away. The motion test switches this back on.
  return navigator.webdriver === true && sessionStorage.getItem('sc-test-motion') !== '1'
}

const play = (el: Element | null | undefined, frames: Frames, duration: number, easing = OUT) => el?.animate(frames, { duration, easing, fill: 'forwards' })
const scrimOut = (el: Element, ms: number) => play(el, { backgroundColor: 'transparent' }, ms, 'ease-out')
const shrink: Frames = { opacity: 0, transform: 'scale(.96)' }

/** What leaves, and how. The first match wins. Each returns the animation that ends last. */
const EXITS: [string, (el: HTMLElement) => Animation | undefined][] = [
  ['.ds-overlay--sheet', (el) => {
    const side = el.querySelector(':scope > .ds-sheet')
    const to = side?.classList.contains('ds-sheet--bottom') ? 'translateY(102%)' : side?.classList.contains('ds-sheet--left') ? 'translateX(-102%)' : 'translateX(102%)'
    scrimOut(el, 220)
    return play(side, { transform: to }, 220)
  }],
  ['.ds-overlay', (el) => { scrimOut(el, 170); return play(el.firstElementChild, shrink, 150) }],
  ['.nx-thread', (el) => { play(el.querySelector('.nx-thread-inner'), { transform: 'translateY(14px) scale(.985)' }, 180); return play(el, { opacity: 0 }, 180) }],
  ['.nx-menu-scrim', (el) => { scrimOut(el, 200); return play(el.firstElementChild, { transform: 'translateY(108%)' }, 200) }],
  ['.modal-backdrop', (el) => { scrimOut(el, 170); return play(el.querySelector('.modal'), shrink, 150) }],
  ['.lightbox-backdrop', (el) => { play(el.querySelector('.lightbox'), { transform: 'scale(.94)' }, 170); return play(el, { opacity: 0 }, 170) }],
  ['.adm-root', (el) => play(el, { opacity: 0, transform: 'translateY(-14px) scale(.985)' }, 180)],
  ['.ds-toast, .ui-toast', (el) => play(el, [{}, { opacity: 0, transform: 'scale(.96)', offset: 0.55 }, { opacity: 0, transform: 'scale(.96)', marginBottom: `${-el.offsetHeight - 8}px` }], 260, 'ease-out')],
  ['.nx-ring', (el) => play(el, { opacity: 0, transform: 'translateX(-50%) translateY(-24px) scale(.96)' }, 190)],
  ['.nx-call', (el) => play(el, { opacity: 0, transform: 'translateY(-8px) scale(.97)' }, 160)],
  ['.nx-shell[data-view="chats"] > .nx-main', (el) => { el.style.zIndex = '9'; return play(el, { transform: 'translateX(100%)' }, 260, 'cubic-bezier(.3, 0, .6, 1)') }],
  ['.ds-popover, .ui-menu, .profile-card, .emoji-picker, .gif-picker, .reaction-popover, .mention-popup, .shortcode-popup', (el) => play(el, shrink, 120)],
]
const ALL = EXITS.map(([s]) => s).join(', ')

/* A node loses its scroll position when it leaves the document, so remember it for things that can leave. */
const scrolled = new WeakMap<Element, number>()

function leave(el: HTMLElement, parent: Node, before: Node | null) {
  parent.insertBefore(el, before?.parentNode === parent ? before : null)
  const exit = EXITS.find(([s]) => el.matches(s))
  if (!exit) { el.remove(); return }
  el.dataset.leaving = ''
  el.inert = true
  el.setAttribute('aria-hidden', 'true')
  for (const s of el.querySelectorAll('*')) { const top = scrolled.get(s); if (top) s.scrollTop = top }
  const anim = exit[1](el)
  if (!anim) { el.remove(); return }
  anim.onfinish = anim.oncancel = () => el.remove()
}

/* Toggles whose chosen item has its highlight on ::before (motion.css): it slides over from the old choice. */
const GROUPS = '.ds-tablist, .nx-folders, .nx-tabs, .segmented, .sp-segmented'
const ON = ':scope > :is([aria-selected="true"], .is-on, .selected, .on)'
function glide(e: Event) {
  const group = (e.target as Element | null)?.closest?.(GROUPS)
  const old = group?.querySelector(ON)
  if (!group || !old || still()) return
  const from = old.getBoundingClientRect()
  requestAnimationFrame(() => {
    const now = group.querySelector(ON)
    if (!now || now === old || !group.isConnected) return
    const to = now.getBoundingClientRect()
    if (!to.width || !to.height) return
    now.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`, transformOrigin: '0 0' }, { transform: 'none', transformOrigin: '0 0' }],
      { duration: 340, easing: GLIDE, pseudoElement: '::before' })
  })
}

/** Runs while the new shell is on screen. Returns the way to stop it. */
export function startMotion(): () => void {
  const seen = new MutationObserver((records) => {
    let off: boolean | undefined
    for (const r of records) for (const n of r.removedNodes) {
      if (!(n instanceof HTMLElement) || n.isConnected || !r.target.isConnected || n.dataset.leaving !== undefined) continue
      // `.nx-main` is only known by its place, so it is checked by class first.
      if (!n.matches(ALL) && !(n.classList.contains('nx-main') && (r.target as Element).matches('.nx-shell[data-view="chats"]'))) continue
      off ??= still()
      if (off) return
      leave(n, r.target, r.nextSibling)
    }
  })
  seen.observe(document.body, { childList: true, subtree: true })
  const onScroll = (e: Event) => { const t = e.target; if (t instanceof Element && t.closest('.ds-overlay, .nx-main, .adm-root, .modal, .ds-popover')) scrolled.set(t, t.scrollTop) }
  document.addEventListener('scroll', onScroll, { capture: true, passive: true })
  document.addEventListener('click', glide, true)
  document.addEventListener('keydown', glide, true)
  return () => {
    seen.disconnect()
    document.removeEventListener('scroll', onScroll, true)
    document.removeEventListener('click', glide, true)
    document.removeEventListener('keydown', glide, true)
  }
}
