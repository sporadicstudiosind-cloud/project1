import { useCallback, useState, type KeyboardEvent, type PointerEvent } from 'react'
import './resize.css'

const read = (key: string): number | null => { try { return Number(localStorage.getItem(key)) || null } catch { return null } }
const write = (key: string, w: number | null) => { try { if (w) localStorage.setItem(key, String(Math.round(w))); else localStorage.removeItem(key) } catch { /* blocked: lasts until reload */ } }

/** A width people can drag, remembered on this device. `null` = the default size. */
export function useWidth(key: string, min: number, max: () => number) {
  const [width, setWidth] = useState<number | null>(() => read(key))
  const set = useCallback((w: number | null, save = true) => {
    const v = w === null ? null : Math.max(min, Math.min(max(), w))
    setWidth(v)
    if (save) write(key, v)
  }, [key, min]) // eslint-disable-line react-hooks/exhaustive-deps
  return [width, set] as const
}

/** Whether a panel is tucked away, remembered on this device. */
export function useTucked(key: string) {
  const [on, set] = useState(() => { try { return localStorage.getItem(key) === '1' } catch { return false } })
  const toggle = useCallback(() => set((v) => { try { localStorage.setItem(key, v ? '0' : '1') } catch { /* lasts until reload */ } return !v }), [key])
  return [on, toggle] as const
}

/**
 * The strip on the edge of a panel. Drag it to resize; click it (or press Enter) to hide the panel, and again to bring it
 * back at the size it had. Dragging a panel almost shut hides it too. `edge` is the panel side it sits on, `measure`
 * returns the panel's current width, `tucked` is true while the panel is hidden and only the strip is left.
 */
export function ResizeEdge({ edge, label, measure, onWidth, onToggle, tucked = false, className }: { edge: 'left' | 'right'; label: string; measure: () => number; onWidth: (w: number | null, save?: boolean) => void; onToggle: () => void; tucked?: boolean; className?: string }) {
  const dir = edge === 'left' ? -1 : 1
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const x0 = e.clientX
    const w0 = measure()
    let w = w0
    let moved = false
    el.setPointerCapture(e.pointerId)
    const move = (m: globalThis.PointerEvent) => {
      if (!moved && Math.abs(m.clientX - x0) < 5) return // a click with a shaky hand is still a click
      if (!moved) { moved = true; if (!tucked) document.documentElement.dataset.resizing = '' }
      w = w0 + (m.clientX - x0) * dir
      if (!tucked) onWidth(w, false)
    }
    const up = (u: globalThis.PointerEvent) => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      delete document.documentElement.dataset.resizing
      if (tucked) { if (u.type === 'pointerup') onToggle(); return }
      if (!moved) { if (u.type === 'pointerup') onToggle(); return }
      if (w < 150) { onWidth(w0); onToggle() } else onWidth(w)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); return }
    const step = e.key === 'ArrowLeft' ? -40 : e.key === 'ArrowRight' ? 40 : 0
    if (!step || tucked) return
    e.preventDefault()
    onWidth(measure() + step * dir)
  }
  return <div className={`ds-resize${className ? ` ${className}` : ''}`} data-edge={edge} data-tucked={tucked ? '' : undefined} role="separator" aria-orientation="vertical" aria-label={tucked ? `Show ${label}` : `Hide or resize ${label}`} title={tucked ? 'Click to open' : 'Click to hide, drag to resize'} tabIndex={0} data-testid="resize-edge" onPointerDown={down} onKeyDown={key}><i aria-hidden="true" /></div>
}
