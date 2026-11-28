// Polish layer runtime: effects level, menu transform-origins, and the iMessage-style send animation.
//
// Effects level ("full" or "lite") is written to <html data-effects>. polish.css reads it: full gets frosted
// glass and spring motion, lite gets solid, slightly translucent surfaces and short, overshoot-free fades.
// The viewer picks Auto / Full / Lite in Settings > Appearance (stored per device). Auto goes lite when any of:
//   prefers-reduced-motion, prefers-reduced-transparency, prefers-contrast: more, Save-Data,
//   the in-app Reduce motion setting, hardwareConcurrency <= 4 or deviceMemory <= 4,
//   or a frame-time probe on load (median of ~60 rAF frames above 24ms).
//
// Nothing here touches React state. The send animation watches the DOM for a new own message row (the optimistic
// pending copy) and plays a FLIP from where the text sat in the composer. It never delays or blocks sending: the
// message is already in the DOM at its final place; only a transform plays on top, and it is cancelled on any
// doubt. The confirmed server copy that replaces the pending one is marked data-settled so it does not animate again.

export type EffectsPref = 'auto' | 'full' | 'lite'
export type EffectsLevel = 'full' | 'lite'

const KEY_PREF = 'sillychat-effects'
const KEY_PROBE = 'sillychat-effects-probe'
const PROBE_FRAMES = 60
const PROBE_SLOW_MS = 24

// ---------- easing tokens (mirrors polish.css; WAAPI needs the strings) ----------

/** Calm spring, about 2% overshoot, settles in ~500ms. */
export const SPRING_CALM =
  'linear(0, 0.0577, 0.1891, 0.3476, 0.5045, 0.6441, 0.7593, 0.8488, 0.9146, 0.9602, 0.9898, 1.0074, 1.0164, 1.0197, 1.0195, 1.0173, 1.0142, 1.0111, 1.0081, 1.0056, 1.0036, 1.0022, 1.0011, 1.0004, 1)'
/** Snappy spring, about 1% overshoot, settles in ~340ms. */
export const SPRING_SNAPPY =
  'linear(0, 0.0766, 0.24, 0.423, 0.5906, 0.7277, 0.8314, 0.9047, 0.9532, 0.9831, 0.9999, 1.008, 1.0109, 1.0108, 1.0093, 1.0072, 1.0053, 1.0036, 1.0023, 1.0014, 1)'
export const EASE_OUT = 'cubic-bezier(0.2, 0, 0, 1)'

function supportsLinear(): boolean {
  try {
    return typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)')
  } catch {
    return false
  }
}

// ---------- storage (per device, never throws) ----------

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Storage blocked: the choice still applies for this page load.
  }
}

// ---------- detection ----------

function mq(query: string): boolean {
  try {
    return typeof window.matchMedia === 'function' && window.matchMedia(query).matches
  } catch {
    return false
  }
}

interface NavigatorHints {
  hardwareConcurrency?: number
  deviceMemory?: number
  connection?: { saveData?: boolean }
  webdriver?: boolean
}

/** Static reasons to go lite (no probe). Returns the first reason found, or null. */
export function staticLiteReason(): string | null {
  const nav = (typeof navigator !== 'undefined' ? navigator : {}) as NavigatorHints
  if (mq('(prefers-reduced-motion: reduce)')) return 'reduced motion'
  if (document.documentElement.dataset.reduceMotion === 'true') return 'reduced motion'
  if (mq('(prefers-reduced-transparency: reduce)')) return 'reduced transparency'
  if (mq('(prefers-contrast: more)')) return 'higher contrast'
  if (nav.connection?.saveData) return 'data saver'
  if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 4) return 'device'
  if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 && nav.deviceMemory <= 4) return 'device'
  return null
}

let probeSlow: boolean | null = read(KEY_PROBE) === 'slow' ? true : read(KEY_PROBE) === 'ok' ? false : null
let probing = false

function runProbe(): void {
  if (probing || typeof requestAnimationFrame !== 'function') return
  probing = true
  const start = () => {
    const deltas: number[] = []
    let last = 0
    const tick = (t: number) => {
      if (document.hidden) {
        // Background tabs throttle rAF; try again when the page is visible.
        probing = false
        document.addEventListener('visibilitychange', () => runProbe(), { once: true })
        return
      }
      if (last) deltas.push(t - last)
      last = t
      if (deltas.length < PROBE_FRAMES) {
        requestAnimationFrame(tick)
        return
      }
      deltas.sort((a, b) => a - b)
      const median = deltas[Math.floor(deltas.length / 2)]
      probeSlow = median > PROBE_SLOW_MS
      write(KEY_PROBE, probeSlow ? 'slow' : 'ok')
      probing = false
      apply()
    }
    requestAnimationFrame(tick)
  }
  // Let the first render settle so the probe measures steady state, not startup work.
  if (document.readyState === 'complete') window.setTimeout(start, 600)
  else window.addEventListener('load', () => window.setTimeout(start, 600), { once: true })
}

export function getEffectsPref(): EffectsPref {
  const v = read(KEY_PREF)
  return v === 'full' || v === 'lite' ? v : 'auto'
}

/** What Auto resolves to right now, and why. */
export function autoEffects(): { level: EffectsLevel; reason: string | null } {
  const reason = staticLiteReason()
  if (reason) return { level: 'lite', reason }
  if (probeSlow) return { level: 'lite', reason: 'slow frames' }
  return { level: 'full', reason: null }
}

export function effectsLevel(): EffectsLevel {
  const pref = getEffectsPref()
  return pref === 'auto' ? autoEffects().level : pref
}

const listeners = new Set<() => void>()

/** Subscribe to effects changes (pref or auto verdict). Returns an unsubscribe. */
export function onEffectsChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function apply(): void {
  const root = document.documentElement
  const level = effectsLevel()
  if (root.dataset.effects !== level) root.dataset.effects = level
  root.dataset.effectsPref = getEffectsPref()
  for (const fn of listeners) fn()
}

export function setEffectsPref(pref: EffectsPref): void {
  write(KEY_PREF, pref === 'auto' ? null : pref)
  apply()
}

/** True when motion should be minimal: lite, reduced motion, or an automated browser (tests). */
function quietMotion(): boolean {
  const root = document.documentElement
  return root.dataset.effects !== 'full' || root.dataset.reduceMotion === 'true' || mq('(prefers-reduced-motion: reduce)')
}

function isWebdriver(): boolean {
  return typeof navigator !== 'undefined' && (navigator as NavigatorHints).webdriver === true
}

// ---------- menu transform-origin at the trigger ----------

let lastTrigger: { rect: DOMRect; at: number } | null = null

function rememberTrigger(el: Element | null): void {
  const t = el?.closest('button, [role="button"], a, [role="menuitem"], .avatar, .user-link')
  if (t) lastTrigger = { rect: t.getBoundingClientRect(), at: performance.now() }
}

const POPOVER_SELECTOR =
  '.ui-menu, .conv-menu-pop, .chat-menu-pop, .reaction-popover, .emoji-picker, .gif-picker, .profile-card, .mention-popup, .shortcode-popup'

function placeOrigin(pop: HTMLElement): void {
  if (!lastTrigger || performance.now() - lastTrigger.at > 1500) return
  const trig = lastTrigger.rect
  requestAnimationFrame(() => {
    const box = pop.getBoundingClientRect()
    if (!box.width || !box.height) return
    const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max)
    const x = clamp(trig.left + trig.width / 2 - box.left, box.width)
    const y = clamp(trig.top + trig.height / 2 - box.top, box.height)
    pop.style.transformOrigin = `${Math.round(x)}px ${Math.round(y)}px`
  })
}

// ---------- send animation (FLIP) ----------

interface SendIntent {
  /** Where the first character of the text sat, in viewport coordinates. */
  x: number
  bottom: number
  at: number
}

let intent: SendIntent | null = null
/** Bubble text of recently flown pending messages, so the confirmed copy that replaces it does not animate again. */
const recentlyFlown = new Map<string, number>()

function composerSource(): SendIntent | null {
  const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="message-input"]')
  if (!ta) return null
  const r = ta.getBoundingClientRect()
  if (!r.width) return null
  let padL = 8
  let padB = 6
  try {
    const cs = getComputedStyle(ta)
    padL = parseFloat(cs.paddingLeft) || padL
    padB = parseFloat(cs.paddingBottom) || padB
  } catch {
    // keep defaults
  }
  return { x: r.left + padL, bottom: r.bottom - padB + 6, at: performance.now() }
}

function recordIntent(): void {
  const ta = document.querySelector<HTMLTextAreaElement>('[data-testid="message-input"]')
  const src = composerSource()
  if (!src) return
  intent = src
  // The composer clears in the same React commit; fade the empty box back in so the clear reads as a hand-off.
  if (ta && !quietMotion() && !isWebdriver()) {
    requestAnimationFrame(() => {
      if (ta.value !== '' || typeof ta.animate !== 'function') return
      ta.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 220, easing: EASE_OUT })
    })
  }
}

function signature(row: Element): string {
  const body = row.querySelector('.bubble')
  const text = (body?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
  const media = body?.querySelector('img, video') ? 'm' : ''
  return `${media}|${text}`
}

function pruneFlown(now: number): void {
  for (const [k, t] of recentlyFlown) if (now - t > 20_000) recentlyFlown.delete(k)
}

interface Flight {
  sig: string
  keyframes: Keyframe[]
  options: KeyframeAnimationOptions & { duration: number }
  start: number
}
/** The send animation in progress, so it can continue on the confirmed copy if that replaces the pending row mid-flight. */
let flight: Flight | null = null

function settle(row: HTMLElement): void {
  row.setAttribute('data-settled', '')
  const f = flight
  if (!f) return
  const elapsed = performance.now() - f.start
  if (elapsed >= f.options.duration || (f.sig !== signature(row) && !row.querySelector('img, video'))) return
  // Same row position, same keyframes: pick the flight up where the pending bubble left it.
  const bubble = row.querySelector<HTMLElement>('.bubble')
  if (!bubble || typeof bubble.animate !== 'function') return
  row.setAttribute('data-flip', '')
  const a = bubble.animate(f.keyframes, f.options)
  a.currentTime = elapsed
  a.onfinish = a.oncancel = () => row.removeAttribute('data-flip')
}

function fly(row: HTMLElement): void {
  const now = performance.now()
  pruneFlown(now)
  recentlyFlown.set(signature(row), now)
  if (isWebdriver()) return // Tests: final state only, no motion.
  const bubble = row.querySelector<HTMLElement>('.bubble') ?? row
  if (typeof bubble.animate !== 'function') return
  row.setAttribute('data-flip', '') // polish.css turns off the CSS entrance while the FLIP plays
  const done = () => row.removeAttribute('data-flip')

  if (quietMotion()) {
    const a = bubble.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' })
    a.onfinish = a.oncancel = done
    return
  }

  const src = intent && now - intent.at < 1500 ? intent : composerSource()
  intent = null
  const last = bubble.getBoundingClientRect()
  const viewH = window.innerHeight || document.documentElement.clientHeight
  if (!src || !last.height || last.bottom < 0 || last.top > viewH) {
    done()
    return
  }
  // Text starts at the same x in both places; bottoms line up, so a long message rises from the composer as one block.
  const dx = Math.max(-600, Math.min(600, src.x - (last.left + 14)))
  const dy = Math.max(-40, Math.min(viewH, src.bottom - last.bottom))
  const keyframes: Keyframe[] = [
    { transform: `translate(${dx}px, ${dy}px) scale(0.98)`, opacity: 0.85 },
    { transform: 'none', opacity: 1 },
  ]
  const options = { duration: 480, easing: supportsLinear() ? SPRING_CALM : EASE_OUT }
  flight = { sig: signature(row), keyframes, options, start: now }
  const a = bubble.animate(keyframes, options)
  a.onfinish = a.oncancel = done
  // The row's meta (time, ticks, name) fades in behind the bubble.
  for (const meta of row.querySelectorAll<HTMLElement>('.msg-head, .msg-meta, .msg-foot')) {
    meta.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 260, delay: 120, easing: EASE_OUT, fill: 'backwards' })
  }
}

function messageId(row: Element): number {
  return Number(row.getAttribute('data-message-id') ?? NaN)
}

function onMutations(records: MutationRecord[]): void {
  let removedPending = false
  const addedMine: HTMLElement[] = []
  for (const rec of records) {
    for (const n of rec.removedNodes) {
      if (n instanceof HTMLElement && n.classList.contains('message') && n.classList.contains('mine') && messageId(n) < 0) {
        removedPending = true
      }
    }
    for (const n of rec.addedNodes) {
      if (!(n instanceof HTMLElement)) continue
      if (n.classList.contains('message')) {
        if (n.classList.contains('mine')) addedMine.push(n)
      } else if (n.matches(POPOVER_SELECTOR)) {
        placeOrigin(n)
      } else {
        const pop = n.querySelector<HTMLElement>(POPOVER_SELECTOR)
        if (pop && n.childElementCount < 6) placeOrigin(pop)
      }
    }
  }
  if (addedMine.length === 0) return
  const now = performance.now()
  for (const row of addedMine) {
    const id = messageId(row)
    if (id < 0) {
      // A fresh optimistic send. Fly every new pending row (a batch of images flies together).
      if (row.hasAttribute('data-new')) fly(row)
      continue
    }
    // The confirmed copy replacing a pending one: keep it still.
    const seen = recentlyFlown.get(signature(row))
    if (removedPending || (seen !== undefined && now - seen < 20_000)) settle(row)
  }
}

// ---------- init ----------

let started = false

export function initMotion(): void {
  if (started || typeof document === 'undefined') return
  started = true
  const root = document.documentElement
  if (isWebdriver()) root.dataset.webdriver = ''
  root.dataset.linearEasing = supportsLinear() ? 'yes' : 'no'
  apply()

  // Re-resolve Auto when any input changes.
  for (const q of [
    '(prefers-reduced-motion: reduce)',
    '(prefers-reduced-transparency: reduce)',
    '(prefers-contrast: more)',
  ]) {
    try {
      window.matchMedia(q).addEventListener('change', apply)
    } catch {
      // Older browsers: picked up on next load.
    }
  }
  try {
    new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ['data-reduce-motion'] })
  } catch {
    // ignore
  }

  // Probe frame times unless a static reason already decides Auto (no point measuring then).
  if (!staticLiteReason()) runProbe()

  // Send intent: Enter in the composer or a press on Send. Captured before React clears the text.
  document.addEventListener(
    'keydown',
    (e) => {
      const t = e.target as HTMLElement | null
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && t?.getAttribute?.('data-testid') === 'message-input') recordIntent()
      else if ((e.key === 'Enter' || e.key === ' ') && t) rememberTrigger(t)
    },
    { capture: true },
  )
  document.addEventListener(
    'pointerdown',
    (e) => {
      const t = e.target as Element | null
      rememberTrigger(t)
      if (t?.closest?.('[data-testid="message-send"]')) recordIntent()
    },
    { capture: true, passive: true },
  )

  try {
    new MutationObserver(onMutations).observe(document.body, { childList: true, subtree: true })
  } catch {
    // No MutationObserver: messages simply use the CSS entrance.
  }
}
