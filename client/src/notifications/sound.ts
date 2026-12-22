/**
 * Notification sounds, synthesised with WebAudio (no audio files). Several tones to pick from in
 * Settings > Notifications. The default is a short soft "pop", deliberately not a rising two-note chime.
 */

export type SoundTone = 'pop' | 'marimba' | 'bell' | 'droplet' | 'tap' | 'glass' | PaidTone
/** Sold in the shop. */
export type PaidTone = 'duck' | 'boing' | 'laser' | 'arcade' | 'harp'
export const PAID_TONES: { id: PaidTone; label: string }[] = [
  { id: 'duck', label: 'Duck' }, { id: 'boing', label: 'Boing' }, { id: 'laser', label: 'Laser' }, { id: 'arcade', label: 'Arcade' }, { id: 'harp', label: 'Harp' },
]
export const SOUND_TONES: { id: SoundTone; label: string }[] = [
  { id: 'pop', label: 'Pop' },
  { id: 'marimba', label: 'Marimba' },
  { id: 'droplet', label: 'Droplet' },
  { id: 'bell', label: 'Soft bell' },
  { id: 'glass', label: 'Glass' },
  { id: 'tap', label: 'Tap' },
]
export const DEFAULT_TONE: SoundTone = 'pop'
export const isTone = (v: unknown): v is SoundTone => [...SOUND_TONES, ...PAID_TONES].some((t) => t.id === v)

let tone: SoundTone = DEFAULT_TONE
/** Set by notifications/settings.ts whenever the chosen tone changes. */
export function setSoundTone(t: SoundTone): void { tone = t }
/** Minimum gap between two chimes, so a burst of messages makes one sound. */
export const SOUND_MIN_INTERVAL_MS = 1500

let lastPlayedAt = Number.NEGATIVE_INFINITY
let audio: AudioContext | null = null

function audioContext(): AudioContext | null {
  if (audio) return audio
  if (typeof window === 'undefined') return null
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
  const Ctor = w.AudioContext ?? w.webkitAudioContext
  if (!Ctor) return null
  try {
    audio = new Ctor()
  } catch {
    return null
  }
  return audio
}


type Ctx = AudioContext

/** One enveloped oscillator: quick attack, exponential decay, optional pitch glide. */
function voice(ctx: Ctx, out: AudioNode, o: { type: OscillatorType; f0: number; f1?: number; at: number; dur: number; peak: number; glide?: number }) {
  const env = ctx.createGain()
  env.gain.setValueAtTime(0.0001, o.at)
  env.gain.exponentialRampToValueAtTime(Math.max(0.0002, o.peak), o.at + 0.006)
  env.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur)
  env.connect(out)
  const osc = ctx.createOscillator()
  osc.type = o.type
  osc.frequency.setValueAtTime(o.f0, o.at)
  if (o.f1) osc.frequency.exponentialRampToValueAtTime(o.f1, o.at + (o.glide ?? o.dur))
  osc.connect(env)
  osc.start(o.at)
  osc.stop(o.at + o.dur + 0.03)
}

function noiseTap(ctx: Ctx, out: AudioNode, at: number, peak: number) {
  const len = Math.floor(ctx.sampleRate * 0.03)
  const buf = ctx.createBuffer(1, len, ctx.sampleRate)
  const d = buf.getChannelData(0)
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3)
  const src = ctx.createBufferSource()
  src.buffer = buf
  const bp = ctx.createBiquadFilter()
  bp.type = 'bandpass'; bp.frequency.value = 1800; bp.Q.value = 3
  const g = ctx.createGain(); g.gain.value = peak * 2.2
  src.connect(bp); bp.connect(g); g.connect(out)
  src.start(at)
}

function scheduleChime(ctx: Ctx, level: number): void {
  const t = ctx.currentTime + 0.01
  // A gentle low-pass keeps every tone soft rather than piercing.
  const lp = ctx.createBiquadFilter()
  lp.type = 'lowpass'; lp.frequency.value = 4200
  lp.connect(ctx.destination)
  const p = 0.24 * level
  switch (tone) {
    case 'pop': // a soft bubble pop: one short note gliding down
      voice(ctx, lp, { type: 'sine', f0: 720, f1: 360, at: t, dur: 0.14, peak: p, glide: 0.08 })
      voice(ctx, lp, { type: 'triangle', f0: 1440, f1: 720, at: t, dur: 0.06, peak: p * 0.2, glide: 0.05 })
      break
    case 'marimba': // one warm wooden note with its 4x partial dying fast
      voice(ctx, lp, { type: 'sine', f0: 523.25, at: t, dur: 0.38, peak: p })
      voice(ctx, lp, { type: 'sine', f0: 2093, at: t, dur: 0.05, peak: p * 0.35 })
      break
    case 'droplet': // a quick upward water drop
      voice(ctx, lp, { type: 'sine', f0: 420, f1: 1250, at: t, dur: 0.16, peak: p, glide: 0.07 })
      break
    case 'bell': // one low, slow bell (inharmonic partials), no second note
      voice(ctx, lp, { type: 'sine', f0: 392, at: t, dur: 1.1, peak: p * 0.8 })
      voice(ctx, lp, { type: 'sine', f0: 392 * 2.76, at: t, dur: 0.5, peak: p * 0.22 })
      voice(ctx, lp, { type: 'sine', f0: 392 * 5.4, at: t, dur: 0.2, peak: p * 0.08 })
      break
    case 'glass': // a light clink
      voice(ctx, lp, { type: 'sine', f0: 1567.98, at: t, dur: 0.45, peak: p * 0.55 })
      voice(ctx, lp, { type: 'sine', f0: 1567.98 * 2.32, at: t, dur: 0.15, peak: p * 0.15 })
      break
    case 'duck': // two short quacks
      for (const at of [t, t + 0.15]) { voice(ctx, lp, { type: 'sawtooth', f0: 430, f1: 270, at, dur: 0.11, peak: p * 0.55 }); voice(ctx, lp, { type: 'square', f0: 860, f1: 560, at, dur: 0.07, peak: p * 0.14 }) }
      break
    case 'boing': // a spring that wobbles down
      voice(ctx, lp, { type: 'triangle', f0: 170, f1: 520, at: t, dur: 0.2, peak: p, glide: 0.12 })
      voice(ctx, lp, { type: 'triangle', f0: 430, f1: 210, at: t + 0.13, dur: 0.28, peak: p * 0.6, glide: 0.2 })
      break
    case 'laser':
      voice(ctx, lp, { type: 'square', f0: 1900, f1: 170, at: t, dur: 0.2, peak: p * 0.4, glide: 0.17 })
      break
    case 'arcade': // three fast blips
      ;[659.25, 987.77, 783.99].forEach((f0, i) => voice(ctx, lp, { type: 'square', f0, at: t + i * 0.07, dur: 0.09, peak: p * 0.35 }))
      break
    case 'harp': // four plucks falling
      ;[1046.5, 783.99, 659.25, 523.25].forEach((f0, i) => voice(ctx, lp, { type: 'triangle', f0, at: t + i * 0.06, dur: 0.5, peak: p * 0.55 }))
      break
    case 'tap': // a tiny wooden tick
      noiseTap(ctx, lp, t, p)
      voice(ctx, lp, { type: 'sine', f0: 880, f1: 660, at: t, dur: 0.05, peak: p * 0.4 })
      break
  }
}

/**
 * Plays the chime at `volume` (0..1). Returns false when silent, rate-limited or WebAudio is
 * unavailable. Autoplay policies can keep the context suspended until the user interacts with the
 * page; the chime then stays silent without an error.
 *
 * `force` bypasses the rate limit (used by the settings "test sound" button). `now` is injectable for tests.
 */
export function playNotificationSound(volume: number, opts: { force?: boolean; now?: number } = {}): boolean {
  const level = Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : 0
  if (level <= 0) return false
  const now = opts.now ?? Date.now()
  if (!opts.force && now - lastPlayedAt < SOUND_MIN_INTERVAL_MS) return false
  const ctx = audioContext()
  if (!ctx) return false
  lastPlayedAt = now
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {})
  try {
    scheduleChime(ctx, level)
  } catch {
    return false
  }
  return true
}

/** Plays one tone without choosing it (shop previews). */
export function playTone(t: SoundTone, volume: number): void {
  const before = tone
  tone = t
  playNotificationSound(volume, { force: true })
  tone = before
}
