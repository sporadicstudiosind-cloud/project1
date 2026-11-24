/**
 * Notification chime, synthesised with WebAudio (no audio files). Two sine notes (A5, then C#6)
 * with a soft octave overtone and an exponential decay.
 */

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

const NOTES = [
  { freq: 880, start: 0, dur: 0.42 },
  { freq: 1108.73, start: 0.11, dur: 0.5 },
] as const

function scheduleChime(ctx: AudioContext, level: number): void {
  const t0 = ctx.currentTime + 0.01
  const peak = 0.22 * level
  for (const note of NOTES) {
    const start = t0 + note.start
    const stop = start + note.dur + 0.02

    const env = ctx.createGain()
    env.gain.setValueAtTime(0.0001, start)
    env.gain.exponentialRampToValueAtTime(peak, start + 0.012)
    env.gain.exponentialRampToValueAtTime(0.0001, start + note.dur)
    env.connect(ctx.destination)

    const fundamental = ctx.createOscillator()
    fundamental.type = 'sine'
    fundamental.frequency.value = note.freq
    fundamental.connect(env)

    const overtone = ctx.createOscillator()
    overtone.type = 'sine'
    overtone.frequency.value = note.freq * 2
    const overtoneGain = ctx.createGain()
    overtoneGain.gain.value = 0.25
    overtone.connect(overtoneGain)
    overtoneGain.connect(env)

    fundamental.start(start)
    overtone.start(start)
    fundamental.stop(stop)
    overtone.stop(stop)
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
