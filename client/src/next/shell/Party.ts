import { store } from '../../store'
import { toast } from '../../ui'
import { loadReferrals } from '../../invite'

// The owner's treats: a few seconds of confetti, hearts, snow, fireworks or falling credits over the whole screen. Drawn
// on one canvas that removes itself, and skipped (the message still shows) when the person asked for less motion.
const COLORS = ['#ff4d6d', '#ffb703', '#22c55e', '#0ea5e9', '#a855f7', '#f97316']
const calm = () => document.documentElement.dataset.motion === 'lite' || matchMedia('(prefers-reduced-motion: reduce)').matches

export function party({ kind, amount }: { kind: string; amount?: number }) {
  if (kind === 'rain' && amount) {
    const me = store.getState().me
    if (me?.role !== 'owner') { toast.success(`+${amount.toLocaleString()} credits from the owner`, { title: 'It is raining credits' }); void loadReferrals().catch(() => {}) }
    else toast.success(`Everyone online got ${amount.toLocaleString()} credits`)
  }
  if (calm() || document.hidden || document.querySelector('.nx-party')) return
  const cv = document.createElement('canvas')
  cv.className = 'nx-party'
  cv.setAttribute('aria-hidden', 'true')
  Object.assign(cv.style, { position: 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '99999' })
  const g = cv.getContext('2d')
  if (!g) return
  const dpr = Math.min(2, devicePixelRatio || 1); const W = innerWidth; const H = innerHeight
  cv.width = W * dpr; cv.height = H * dpr; g.scale(dpr, dpr)
  document.body.appendChild(cv)
  const rnd = (a: number, b: number) => a + Math.random() * (b - a)
  const burst = kind === 'fireworks'
  const n = Math.min(170, Math.round(W / (kind === 'snow' ? 9 : 8)))
  const bits = Array.from({ length: n }, (_, i) => {
    const hub = i % 5; const a = rnd(0, Math.PI * 2); const v = rnd(60, 320)
    return {
      x: burst ? W * (0.15 + 0.175 * hub) : rnd(0, W), y: burst ? H * (0.22 + 0.1 * ((hub * 2) % 4)) : rnd(-H * 0.9, -20),
      vx: burst ? Math.cos(a) * v : rnd(-18, 18), vy: burst ? Math.sin(a) * v : kind === 'snow' ? rnd(60, 130) : rnd(190, 380),
      at: burst ? hub * 0.35 : 0, s: kind === 'snow' ? rnd(2, 5) : rnd(7, 13), r: rnd(0, 6), w: rnd(-5, 5), sway: rnd(0, 6), c: COLORS[burst ? hub % COLORS.length : i % COLORS.length],
    }
  })
  const LIFE = kind === 'snow' ? 7 : burst ? 3.2 : 4.6
  const t0 = performance.now(); let last = t0
  const frame = (now: number) => {
    const t = (now - t0) / 1000; const dt = Math.min(0.05, (now - last) / 1000); last = now
    if (t > LIFE) { cv.remove(); return }
    g.clearRect(0, 0, W, H)
    const fade = Math.min(1, (LIFE - t) / 0.8)
    for (const b of bits) {
      if (t < b.at) continue
      if (burst) { b.vy += 150 * dt; b.vx *= 0.985 }
      b.x += (b.vx + (burst ? 0 : Math.sin(t * 2 + b.sway) * 24)) * dt; b.y += b.vy * dt; b.r += b.w * dt
      if (b.y < -20 || b.y > H + 20) continue
      g.globalAlpha = burst ? fade * Math.max(0, 1 - (t - b.at) / 2.2) : fade
      g.save(); g.translate(b.x, b.y)
      if (kind === 'rain') {
        g.scale(Math.abs(Math.cos(b.r)) * 0.8 + 0.2, 1)
        g.fillStyle = '#f59e0b'; g.beginPath(); g.arc(0, 0, b.s, 0, 7); g.fill()
        g.fillStyle = '#fde68a'; g.beginPath(); g.arc(0, 0, b.s * 0.68, 0, 7); g.fill()
      } else if (kind === 'hearts') {
        g.rotate(Math.sin(b.r) * 0.4); g.fillStyle = b.c; const s = b.s * 0.9
        g.beginPath(); g.moveTo(0, s); g.bezierCurveTo(-s * 1.7, -s * 0.2, -s * 0.8, -s * 1.3, 0, -s * 0.4); g.bezierCurveTo(s * 0.8, -s * 1.3, s * 1.7, -s * 0.2, 0, s); g.fill()
      } else if (kind === 'snow' || burst) {
        g.fillStyle = kind === 'snow' ? '#fff' : b.c; if (kind === 'snow') { g.shadowColor = 'rgba(80,110,160,.55)'; g.shadowBlur = 3 }
        g.beginPath(); g.arc(0, 0, burst ? 3 : b.s, 0, 7); g.fill()
      } else { g.rotate(b.r); g.scale(1, Math.cos(b.r * 1.7)); g.fillStyle = b.c; g.fillRect(-b.s / 2, -b.s / 3, b.s, b.s * 0.62) }
      g.restore()
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}
