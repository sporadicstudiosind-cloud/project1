export type GlassLevel = 'full' | 'reduced' | 'off'

type NavExtra = Navigator & {
  deviceMemory?: number
  connection?: { saveData?: boolean }
}

/** Cheap one-shot heuristic: how much backdrop blur can this device afford? */
export function detectGlassLevel(): GlassLevel {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'reduced'
  const mq = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches
  const supportsBlur =
    typeof CSS !== 'undefined' &&
    (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'))
  if (!supportsBlur) return 'off'
  // The user asked for less transparency (OS setting) -> no glass at all.
  if (mq('(prefers-reduced-transparency: reduce)')) return 'off'
  const nav = navigator as NavExtra
  // Battery saver / data saver / reduced data: tone it down.
  if (nav.connection?.saveData || mq('(prefers-reduced-data: reduce)') || mq('(update: slow)')) return 'reduced'
  const cores = nav.hardwareConcurrency ?? 4
  const mem = nav.deviceMemory ?? 4
  if (cores <= 2 || mem <= 2) return 'off'
  if (cores <= 4 || mem <= 4) return 'reduced'
  return 'full'
}

export function applyGlassLevel(level: GlassLevel = detectGlassLevel(), root: HTMLElement = document.documentElement) {
  root.dataset.glass = level
}
