/* ULTRA live scenes. One fixed, click-through host behind the app holds a static gradient (always) and, only while
   motion is Full/MAX and the OS has no reduced-motion preference, a canvas animation. The loop pauses while the tab
   is hidden. Scenes are calm and metallic: typing only brightens them slightly, and sending (Enter in a text field, or a
   `sillychat:send` window event the composer may dispatch). */

export type SceneKind = 'liquid' | 'aurora' | 'particles' | 'parallax'

type RGB = [number, number, number]
interface Ctx { c: CanvasRenderingContext2D; w: number; h: number; t: number; dt: number; energy: number; px: number; py: number; col: Cols; max: boolean }
interface Cols { bg: RGB; a: RGB; b: RGB; c: RGB; g1: RGB; g2: RGB; light: boolean }
interface Scene { frame(x: Ctx): void; type(x: Ctx): void; send(x: Ctx): void }

const HOST_ID = 'sc-scene-host'
let host: HTMLDivElement | null = null
let canvas: HTMLCanvasElement | null = null
let running: { kind: SceneKind; raf: number; scene: Scene } | null = null
let energy = 0, px = 0.5, py = 0.5, sx = 0.5, sy = 0.5, last = 0, wired = false
let pendingType = 0, pendingSend = 0
// Skip frames while anything is being scrolled: on phones the canvas otherwise competes with the scroll for the frame.
let scrollingUntil = 0
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const rnd = (a: number, b: number) => a + Math.random() * (b - a)
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v))

/* Colours: theme tokens can be any CSS colour (hex, short hex, rgb(), hsl(), color-mix()...). Building canvas colours
   by appending hex alpha to them ("#abc" + "88") produced invalid colours on some themes, which is where the odd
   flashes came from. Parse every token once into RGB and build rgba() strings from that. */
let probe: CanvasRenderingContext2D | null = null
function toRgb(css: string, fallback: RGB): RGB {
  probe ??= document.createElement('canvas').getContext('2d')
  if (!probe || !css) return fallback
  probe.fillStyle = '#000'; probe.fillStyle = css
  const v = String(probe.fillStyle)
  if (v.startsWith('#') && v.length === 7) return [parseInt(v.slice(1, 3), 16), parseInt(v.slice(3, 5), 16), parseInt(v.slice(5, 7), 16)]
  const m = v.match(/[\d.]+/g)
  return m && m.length >= 3 ? [Number(m[0]), Number(m[1]), Number(m[2])] : fallback
}
const rgba = (c: RGB, a: number) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${clamp(a).toFixed(3)})`
const mix = (x: RGB, y: RGB, k: number): RGB => [x[0] + (y[0] - x[0]) * k, x[1] + (y[1] - x[1]) * k, x[2] + (y[2] - x[2]) * k]
const lum = (c: RGB) => (0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]) / 255
const WHITE: RGB = [255, 255, 255], BLACK: RGB = [0, 0, 0]

let colCache: Cols | null = null
/** Theme colours change rarely; reading computed style every frame forces a style recalc (janky scroll on iOS). */
export function invalidateSceneColors(): void { colCache = null; texture = null }
function cols(): Cols {
  if (colCache) return colCache
  const s = getComputedStyle(document.documentElement)
  const g = (n: string, f: RGB) => toRgb(s.getPropertyValue(n).trim(), f)
  const bg = g('--ds-bg', [16, 16, 24]), a = g('--ds-accent', [140, 110, 255])
  colCache = { bg, a, b: g('--ds-accent-2', a), c: g('--ds-accent-3', a), g1: g('--ds-bg-glow-1', a), g2: g('--ds-bg-glow-2', a), light: lum(bg) > 0.5 }
  return colCache
}

/** The base every scene starts from: the theme background with a soft, deep vertical falloff. */
function base(c: CanvasRenderingContext2D, w: number, h: number, col: Cols) {
  const g = c.createLinearGradient(0, 0, 0, h)
  g.addColorStop(0, rgba(mix(col.bg, col.light ? WHITE : col.g1, 0.06), 1))
  g.addColorStop(1, rgba(mix(col.bg, col.light ? col.g2 : BLACK, col.light ? 0.08 : 0.28), 1))
  c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
  c.fillStyle = g; c.fillRect(0, 0, w, h)
}

/** A slow diagonal band of light: the "polished metal" sheen. pos runs 0..1 across the screen. */
function sheen(c: CanvasRenderingContext2D, w: number, h: number, pos: number, strength: number, col: Cols) {
  if (strength <= 0.002) return
  const x = (pos * 1.6 - 0.3) * w
  const g = c.createLinearGradient(x - w * 0.25, 0, x + w * 0.25, h * 0.35)
  const tint = mix(WHITE, col.c, 0.25)
  g.addColorStop(0, rgba(tint, 0)); g.addColorStop(0.5, rgba(tint, strength)); g.addColorStop(1, rgba(tint, 0))
  c.globalCompositeOperation = col.light ? 'source-over' : 'screen'
  c.fillStyle = g; c.fillRect(0, 0, w, h)
  c.globalCompositeOperation = 'source-over'
}

/** Shared "send" response: one sheen sweep that eases across the screen. Typing only nudges its brightness. */
function sweeper() {
  let at = -1
  return {
    start() { at = 0 },
    draw(c: CanvasRenderingContext2D, w: number, h: number, dt: number, col: Cols, energy: number) {
      if (at < 0) return
      at += dt / 1.6
      if (at >= 1) { at = -1; return }
      const e = at < 0.5 ? 2 * at * at : 1 - Math.pow(-2 * at + 2, 2) / 2
      sheen(c, w, h, e, (0.10 + energy * 0.04) * Math.sin(Math.PI * at), col)
    },
  }
}

/* ---------- Liquid Chrome: a few large, slow pools of theme colour under a soft polished sheen ---------- */
function liquid(): Scene {
  const pools = Array.from({ length: 4 }, (_, i) => ({ p: i * 1.9 + Math.random(), s: rnd(0.025, 0.045), r: rnd(0.45, 0.6), k: i % 3 }))
  const sw = sweeper()
  let drift = Math.random()
  return {
    frame({ c, w, h, dt, energy, col, max }) {
      base(c, w, h, col)
      const pal = [col.a, col.b, col.c]
      c.globalCompositeOperation = col.light ? 'multiply' : 'screen'
      for (const b of pools) {
        b.p += Math.min(dt, 0.1) * b.s * (1 + energy * 0.6)
        const x = (0.5 + Math.sin(b.p) * 0.35) * w, y = (0.5 + Math.cos(b.p * 0.7 + b.k) * 0.32) * h
        const r = b.r * Math.max(w, h)
        const g = c.createRadialGradient(x, y, 0, x, y, r)
        const a = (col.light ? 0.10 : 0.16) * (max ? 1.25 : 1)
        g.addColorStop(0, rgba(pal[b.k], a)); g.addColorStop(0.55, rgba(pal[b.k], a * 0.4)); g.addColorStop(1, rgba(pal[b.k], 0))
        c.fillStyle = g; c.fillRect(0, 0, w, h)
      }
      drift = (drift + dt * 0.012) % 1
      sheen(c, w, h, drift, (col.light ? 0.10 : 0.045) + energy * 0.03, col)
      sw.draw(c, w, h, dt, col, energy)
    },
    type() {},
    send() { sw.start() },
  }
}

/* ---------- Satin: wide silk folds in the theme's accents, moving like fabric ---------- */
function aurora(): Scene {
  const sw = sweeper()
  let ph = Math.random() * 10
  return {
    frame({ c, w, h, dt, energy, col, px }) {
      base(c, w, h, col)
      ph += Math.min(dt, 0.1) * (0.08 + energy * 0.05)
      const folds = [col.a, col.b, col.c]
      c.globalCompositeOperation = col.light ? 'multiply' : 'screen'
      for (let i = 0; i < folds.length; i++) {
        const y0 = h * (0.28 + i * 0.2), amp = h * 0.09, thick = h * 0.2
        const edge = (x: number) => y0 + Math.sin(x / w * 3.2 + ph * (1 + i * 0.3) + i * 2 + (px - 0.5) * 0.6) * amp + Math.sin(x / w * 7 - ph * 0.7 + i) * amp * 0.25
        // Feathered fold: stacked bands, each thinner and a little lighter, so there is no hard edge anywhere.
        const LAYERS = 7, a = (col.light ? 0.035 : 0.05)
        for (let L = 0; L < LAYERS; L++) {
          const k = 1 - L / LAYERS, half = thick * k
          c.fillStyle = rgba(mix(folds[i], WHITE, (1 - k) * 0.5), a)
          c.beginPath(); c.moveTo(-20, edge(-20) - half)
          for (let x = -20; x <= w + 20; x += 20) c.lineTo(x, edge(x) - half * (0.8 + 0.2 * Math.sin(x / w * 5 + i)))
          for (let x = w + 20; x >= -20; x -= 20) c.lineTo(x, edge(x) + half)
          c.closePath(); c.fill()
        }
      }
      sw.draw(c, w, h, dt, col, energy)
    },
    type() {},
    send() { sw.start() },
  }
}

/* ---------- Stardust: a fine, slow field of metallic motes with a gentle twinkle ---------- */
function particles(): Scene {
  type P = { x: number; y: number; z: number; tw: number; up?: number }
  const motes: P[] = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), z: rnd(0.3, 1), tw: Math.random() * 6.3 }))
  const sw = sweeper()
  return {
    frame({ c, w, h, t, dt, energy, col, px, py }) {
      base(c, w, h, col)
      const glow = c.createRadialGradient(w * 0.5, h * 1.05, 0, w * 0.5, h * 1.05, h)
      glow.addColorStop(0, rgba(col.g2, col.light ? 0.10 : 0.22)); glow.addColorStop(1, rgba(col.g2, 0))
      c.fillStyle = glow; c.fillRect(0, 0, w, h)
      const dot = col.light ? mix(col.a, BLACK, 0.2) : mix(WHITE, col.c, 0.35)
      for (let i = motes.length - 1; i >= 0; i--) {
        const s = motes[i]
        s.y -= dt * (0.006 + (s.up ?? 0)) * s.z
        if (s.up) s.up = Math.max(0, s.up - dt * 0.03)
        if (s.y < -0.02) { s.y = 1.02; s.x = Math.random() }
        const x = (s.x + (px - 0.5) * 0.02 * s.z) * w, y = (s.y + (py - 0.5) * 0.015 * s.z) * h
        const tw = 0.55 + 0.45 * Math.sin(t * (0.8 + s.z) + s.tw)
        c.fillStyle = rgba(dot, (0.18 + tw * 0.45) * s.z * (1 + energy * 0.3))
        c.beginPath(); c.arc(x, y, 0.5 + s.z * 1.1, 0, Math.PI * 2); c.fill()
      }
      sw.draw(c, w, h, dt, col, energy)
    },
    type() {},
    send() { sw.start(); for (const m of motes) if (Math.random() < 0.35) m.up = 0.05 },
  }
}

/* ---------- Brushed Metal: fine brushed grain tinted with the theme, with a soft highlight that follows the pointer ---------- */
let texture: { w: number; h: number; key: string; img: HTMLCanvasElement } | null = null
function brushed(w: number, h: number, col: Cols): HTMLCanvasElement {
  const key = `${col.bg}|${col.a}|${col.light}`
  if (texture && texture.w === w && texture.h === h && texture.key === key) return texture.img
  const img = document.createElement('canvas'); img.width = w; img.height = h
  const c = img.getContext('2d')!
  const g = c.createLinearGradient(0, 0, w, h)
  g.addColorStop(0, rgba(mix(col.bg, col.a, 0.10), 1)); g.addColorStop(0.5, rgba(mix(col.bg, col.light ? WHITE : col.b, 0.06), 1)); g.addColorStop(1, rgba(mix(col.bg, col.c, 0.10), 1))
  c.fillStyle = g; c.fillRect(0, 0, w, h)
  // Grain: thin horizontal streaks of slightly lighter and darker metal.
  for (let i = 0; i < h * 1.4; i++) {
    const y = Math.random() * h, len = rnd(w * 0.2, w * 0.9), x = rnd(-w * 0.2, w)
    c.fillStyle = Math.random() < 0.5 ? rgba(WHITE, rnd(0.015, 0.045)) : rgba(BLACK, rnd(0.02, 0.06))
    c.fillRect(x, y, len, 1)
  }
  texture = { w, h, key, img }
  return img
}
function parallax(): Scene {
  const sw = sweeper()
  return {
    frame({ c, w, h, dt, energy, col }) {
      c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1
      c.drawImage(brushed(w, h, col), 0, 0)
      // Pointer highlight: an anisotropic (wide, short) glint, like light on brushed steel.
      const hx = sx * w, hy = sy * h
      c.save(); c.translate(hx, hy); c.scale(2.6, 0.55)
      const r = Math.max(w, h) * 0.32
      const g = c.createRadialGradient(0, 0, 0, 0, 0, r)
      const tint = mix(WHITE, col.c, 0.3)
      g.addColorStop(0, rgba(tint, (col.light ? 0.22 : 0.10) + energy * 0.04)); g.addColorStop(1, rgba(tint, 0))
      c.globalCompositeOperation = col.light ? 'source-over' : 'screen'
      c.fillStyle = g; c.fillRect(-r, -r, r * 2, r * 2); c.restore()
      c.globalCompositeOperation = 'source-over'
      sw.draw(c, w, h, dt, col, energy)
    },
    type() {},
    send() { sw.start() },
  }
}

const MAKERS: Record<SceneKind, () => Scene> = { liquid, aurora, particles, parallax }

/* ---------- Host and loop ---------- */
function ensureHost(): HTMLDivElement {
  if (host?.isConnected) return host
  host = document.createElement('div')
  host.id = HOST_ID
  host.setAttribute('aria-hidden', 'true')
  document.body.prepend(host)
  return host
}

function removeHost() { host?.remove(); host = null; canvas = null }

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
function size(): { w: number; h: number; dpr: number } {
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
  // Phones: lower internal resolution (the scene is blurry by design) and size to the large viewport so the
  // iOS URL bar showing/hiding does not resize the canvas mid-scroll.
  const k = coarse() ? 0.4 : 0.6
  const h = Math.max(innerHeight, (window.screen?.height ?? 0))
  return { w: Math.ceil(innerWidth * dpr * k), h: Math.ceil((coarse() ? h : innerHeight) * dpr * k), dpr }
}

function tick(now: number) {
  if (!running || !canvas) return
  running.raf = requestAnimationFrame(tick)
  const dt = Math.min(0.05, (now - last) / 1000 || 0.016)
  if (now < scrollingUntil) return
  if (now - last < 1000 / (coarse() ? 30 : 40)) return // fps cap: scenes are soft, no need for more
  last = now
  const c = canvas.getContext('2d'); if (!c) return
  energy = Math.max(0, energy - dt * 0.5)
  sx += (px - sx) * 0.05; sy += (py - sy) * 0.05 // eased pointer, so highlights glide instead of jumping
  const x: Ctx = { c, w: canvas.width, h: canvas.height, t: now / 1000, dt, energy, px, py, col: cols(), max: document.documentElement.dataset.motion === 'max' }
  for (; pendingType > 0; pendingType--) running.scene.type(x)
  for (; pendingSend > 0; pendingSend--) running.scene.send(x)
  running.scene.frame(x)
}

function stopLoop() { if (running) cancelAnimationFrame(running.raf); running = null }

/** Brings the scene in line with <html data-ultra>, data-motion and the OS motion preference. Cheap to call often. */
export function syncScene(): void {
  const root = document.documentElement
  const kind = root.dataset.ultra as SceneKind | undefined
  if (!kind || !MAKERS[kind]) { stopLoop(); removeHost(); return }
  const h = ensureHost()
  const live = root.dataset.motion !== 'lite' && !reduced() && !document.hidden
  const wantsCanvas = root.dataset.motion !== 'lite' && !reduced()
  if (!wantsCanvas) { stopLoop(); canvas?.remove(); canvas = null; return }
  if (!canvas) {
    canvas = document.createElement('canvas'); h.appendChild(canvas)
    const s = size(); canvas.width = s.w; canvas.height = s.h
  }
  if (!live) { stopLoop(); return }
  if (running?.kind === kind) return
  stopLoop()
  running = { kind, raf: requestAnimationFrame(tick), scene: MAKERS[kind]() }
}

export function pulseTyping(): void { energy = Math.min(1, energy + 0.12); pendingType = Math.min(pendingType + 1, 6) }
export function pulseSend(): void { energy = 1; pendingSend++ }

/** Wire the global listeners once. Safe to call repeatedly. */
export function initScenes(): void {
  if (wired) return
  wired = true
  const isField = (t: EventTarget | null) => t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable)
  document.addEventListener('input', (e) => { if (running && isField(e.target)) pulseTyping() }, { passive: true, capture: true })
  document.addEventListener('keydown', (e) => { if (running && e.key === 'Enter' && !e.shiftKey && isField(e.target) && (e.target as HTMLElement).tagName === 'TEXTAREA') pulseSend() }, { capture: true })
  document.addEventListener('scroll', () => { scrollingUntil = performance.now() + 250 }, { passive: true, capture: true })
  window.addEventListener('sillychat:send', () => { if (running) pulseSend() })
  window.addEventListener('pointermove', (e) => { px = e.clientX / innerWidth; py = e.clientY / innerHeight }, { passive: true })
  document.addEventListener('visibilitychange', syncScene)
  window.addEventListener('sillychat:motion', syncScene)
  window.addEventListener('resize', () => {
    if (!canvas) return
    const s = size()
    // Ignore small height-only changes (mobile toolbars); reallocating the canvas clears it and stutters scrolling.
    if (s.w === canvas.width && Math.abs(s.h - canvas.height) < s.h * 0.25) return
    canvas.width = s.w; canvas.height = s.h
  }, { passive: true })
  if (typeof matchMedia === 'function') matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', syncScene)
}
