/* ULTRA live scenes. One fixed, click-through host behind the app holds a static gradient (always) and, only while
   motion is Full/MAX and the OS has no reduced-motion preference, a canvas animation. The loop pauses while the tab
   is hidden. Scenes react to typing ('input' in a text field) and sending (Enter in a text field, or a
   `sillychat:send` window event the composer may dispatch). */

export type SceneKind = 'liquid' | 'aurora' | 'particles' | 'parallax'

interface Ctx { c: CanvasRenderingContext2D; w: number; h: number; t: number; dt: number; energy: number; px: number; py: number; col: Cols; max: boolean }
interface Cols { bg: string; a: string; b: string; c: string; g1: string; g2: string }
interface Scene { frame(x: Ctx): void; type(x: Ctx): void; send(x: Ctx): void }

const HOST_ID = 'sc-scene-host'
let host: HTMLDivElement | null = null
let canvas: HTMLCanvasElement | null = null
let running: { kind: SceneKind; raf: number; scene: Scene } | null = null
let energy = 0, px = 0.5, py = 0.5, last = 0, wired = false
let pendingType = 0, pendingSend = 0
// Skip frames while anything is being scrolled: on phones the canvas otherwise competes with the scroll for the frame.
let scrollingUntil = 0
const reduced = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
const rnd = (a: number, b: number) => a + Math.random() * (b - a)

let colCache: Cols | null = null
/** Theme colours change rarely; reading computed style every frame forces a style recalc (janky scroll on iOS). */
export function invalidateSceneColors(): void { colCache = null }
function cols(): Cols {
  if (colCache) return colCache
  colCache = readCols()
  return colCache
}
function readCols(): Cols {
  const s = getComputedStyle(document.documentElement)
  const g = (n: string) => s.getPropertyValue(n).trim() || '#888'
  return { bg: g('--ds-bg'), a: g('--ds-accent'), b: g('--ds-accent-2'), c: g('--ds-accent-3'), g1: g('--ds-bg-glow-1'), g2: g('--ds-bg-glow-2') }
}

/* ---------- Liquid glass: drifting gradient blobs plus ripples ---------- */
function liquid(): Scene {
  const blobs = Array.from({ length: 6 }, (_, i) => ({ x: Math.random(), y: Math.random(), r: rnd(0.22, 0.38), s: rnd(0.04, 0.09), p: i * 1.7, k: i % 3, ph: Math.random() * 100 }))
  const rings: { x: number; y: number; age: number }[] = []
  return {
    frame({ c, w, h, dt, energy, col, max }) {
      c.globalCompositeOperation = 'source-over'; c.fillStyle = col.bg; c.fillRect(0, 0, w, h)
      c.globalCompositeOperation = 'lighter'
      const palette = [col.a, col.b, col.c]
      for (const b of blobs) {
        // Typing speeds the blobs up by advancing their own phase faster. (Multiplying the page clock by the speed
        // instead made every keystroke teleport them, worse the longer the page had been open.)
        b.ph += Math.min(dt, 0.1) * b.s * (1 + energy * 2.2)
        const x = (0.5 + Math.sin(b.ph + b.p) * 0.42 + (b.x - 0.5) * 0.3) * w
        const y = (0.5 + Math.cos(b.ph * 0.8 + b.p * 1.3) * 0.38 + (b.y - 0.5) * 0.3) * h
        const r = b.r * Math.max(w, h) * (1 + energy * 0.25)
        const g = c.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, palette[b.k] + (max ? 'aa' : '88')); g.addColorStop(1, palette[b.k] + '00')
        c.fillStyle = g; c.fillRect(x - r, y - r, r * 2, r * 2)
      }
      for (let i = rings.length - 1; i >= 0; i--) {
        const r = rings[i]; r.age += dt
        const k = r.age / 1.4
        if (k >= 1) { rings.splice(i, 1); continue }
        c.strokeStyle = col.c; c.globalAlpha = (1 - k) * 0.5; c.lineWidth = 2 + (1 - k) * 6
        c.beginPath(); c.arc(r.x, r.y, 20 + k * Math.max(w, h) * 0.5, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1
      }
    },
    type({ w, h }) { if (rings.length < 4 && Math.random() < 0.18) rings.push({ x: rnd(0.3, 0.7) * w, y: h * 0.92, age: 0.7 }) },
    send({ w, h }) { rings.push({ x: w * 0.5, y: h * 0.92, age: 0 }, { x: w * 0.5, y: h * 0.92, age: -0.15 }) },
  }
}

/* ---------- Aurora: layered sine ribbons ---------- */
function aurora(): Scene {
  let surge = 0
  return {
    frame({ c, w, h, t, dt, energy, col, px }) {
      surge = Math.max(0, surge - dt * 0.8)
      c.globalCompositeOperation = 'source-over'
      const sky = c.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, col.bg); sky.addColorStop(1, col.g2 + '55')
      c.fillStyle = sky; c.fillRect(0, 0, w, h)
      c.globalCompositeOperation = 'lighter'
      const rib = [col.c, col.a, col.b, col.g1]
      const step = 3
      for (let i = 0; i < rib.length; i++) {
        const base = h * (0.22 + i * 0.1), amp = h * (0.07 + energy * 0.06 + surge * 0.05)
        for (let x = 0; x <= w; x += step) {
          const n = x / w
          const y = base + Math.sin(n * 5 + t * 0.35 + i * 1.9 + (px - 0.5) * 2) * amp + Math.sin(n * 11 - t * 0.22 + i) * amp * 0.35
          const len = h * (0.3 + 0.12 * Math.sin(n * 7 + t * 0.5 + i) + energy * 0.15 + surge * 0.1)
          const g = c.createLinearGradient(0, y, 0, y + len)
          g.addColorStop(0, rib[i] + '00'); g.addColorStop(0.25, rib[i] + (energy > 0.4 ? '70' : '48')); g.addColorStop(1, rib[i] + '00')
          c.fillStyle = g; c.fillRect(x, y, step + 1, len)
        }
      }
    },
    type() { surge = Math.min(1, surge + 0.12) },
    send() { surge = 1.6 },
  }
}

/* ---------- Particles: star field with sparks and bursts ---------- */
function particles(): Scene {
  type P = { x: number; y: number; z: number; vx: number; vy: number; life: number; hot: boolean }
  const stars: P[] = Array.from({ length: 110 }, () => ({ x: Math.random(), y: Math.random(), z: rnd(0.2, 1), vx: 0, vy: 0, life: 0, hot: false }))
  const sparks: P[] = []
  const emit = (w: number, h: number, n: number, speed: number) => {
    for (let i = 0; i < n && sparks.length < 160; i++) {
      const a = rnd(-Math.PI * 0.95, -Math.PI * 0.05), v = rnd(0.3, 1) * speed
      sparks.push({ x: 0.5 + rnd(-0.12, 0.12), y: 0.92, z: rnd(0.5, 1), vx: Math.cos(a) * v / w, vy: Math.sin(a) * v / h, life: 1, hot: Math.random() < 0.5 })
    }
  }
  return {
    frame({ c, w, h, t, dt, energy, col, px, py }) {
      c.globalCompositeOperation = 'source-over'
      const bg = c.createRadialGradient(w * 0.5, h * 1.1, 0, w * 0.5, h * 1.1, h * 1.3); bg.addColorStop(0, col.g2 + '88'); bg.addColorStop(1, col.bg)
      c.fillStyle = col.bg; c.fillRect(0, 0, w, h); c.fillStyle = bg; c.fillRect(0, 0, w, h)
      c.globalCompositeOperation = 'lighter'
      for (const s of stars) {
        s.y -= dt * 0.012 * s.z * (1 + energy * 4); if (s.y < -0.02) { s.y = 1.02; s.x = Math.random() }
        const x = (s.x + (px - 0.5) * 0.05 * s.z) * w, y = (s.y + (py - 0.5) * 0.03 * s.z) * h
        const tw = 0.5 + 0.5 * Math.sin(t * 2 + s.x * 40)
        c.globalAlpha = (0.25 + tw * 0.6) * s.z; c.fillStyle = s.z > 0.8 ? col.c : '#ffffff'
        c.beginPath(); c.arc(x, y, 0.6 + s.z * 1.6, 0, Math.PI * 2); c.fill()
      }
      for (let i = sparks.length - 1; i >= 0; i--) {
        const s = sparks[i]; s.life -= dt * 0.9; s.x += s.vx * dt; s.y += s.vy * dt; s.vy += dt * 0.25 / h * 60
        if (s.life <= 0) { sparks.splice(i, 1); continue }
        c.globalAlpha = s.life; c.fillStyle = s.hot ? col.c : col.a
        c.beginPath(); c.arc(s.x * w, s.y * h, 1 + s.z * 2.4 * s.life, 0, Math.PI * 2); c.fill()
      }
      c.globalAlpha = 1
    },
    type({ w, h }) { emit(w, h, 2, 260) },
    send({ w, h }) { emit(w, h, 60, 720) },
  }
}

/* ---------- Parallax: layered ridges under a glowing sun ---------- */
function parallax(): Scene {
  let pulse = 0, shake = 0
  return {
    frame({ c, w, h, t, dt, energy, col, px, py }) {
      pulse = Math.max(0, pulse - dt * 0.9); shake = Math.max(0, shake - dt * 2)
      c.globalCompositeOperation = 'source-over'
      const sky = c.createLinearGradient(0, 0, 0, h); sky.addColorStop(0, col.bg); sky.addColorStop(0.65, col.g2 + 'aa'); sky.addColorStop(1, col.g1 + 'cc')
      c.fillStyle = col.bg; c.fillRect(0, 0, w, h); c.fillStyle = sky; c.fillRect(0, 0, w, h)
      const sx = w * (0.62 - (px - 0.5) * 0.06), sy = h * (0.5 - (py - 0.5) * 0.04), sr = h * (0.16 + pulse * 0.08)
      const sun = c.createRadialGradient(sx, sy, 0, sx, sy, sr * 3); sun.addColorStop(0, col.c + 'ff'); sun.addColorStop(0.3, col.c + '66'); sun.addColorStop(1, col.c + '00')
      c.fillStyle = sun; c.fillRect(0, 0, w, h)
      const layers = [col.b, col.a, col.g2, col.bg]
      for (let i = 0; i < layers.length; i++) {
        const depth = (i + 1) / layers.length, base = h * (0.5 + depth * 0.2)
        const off = (px - 0.5) * 90 * depth + t * 4 * depth
        const amp = h * (0.05 + depth * 0.05) * (1 + energy * 0.6 + shake * 0.4)
        c.fillStyle = layers[i]; c.globalAlpha = i === layers.length - 1 ? 0.95 : 0.55 + depth * 0.2
        c.beginPath(); c.moveTo(0, h)
        for (let x = 0; x <= w + 12; x += 12) {
          const n = (x + off) / w
          c.lineTo(x, base - Math.sin(n * (4 + i * 1.3) + i * 2) * amp - Math.sin(n * (9 + i) + i) * amp * 0.45 + (py - 0.5) * 20 * depth)
        }
        c.lineTo(w, h); c.closePath(); c.fill()
      }
      c.globalAlpha = 1
    },
    type() { shake = Math.min(1, shake + 0.2) },
    send() { pulse = 1 },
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
