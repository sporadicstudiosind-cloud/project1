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

/**
 * The strip people drag to resize a panel. `edge` is the panel side it sits on. Arrow keys work too, and a double click
 * goes back to the default size. `measure` returns the panel's current width.
 */
export function ResizeEdge({ edge, label, measure, onWidth, className }: { edge: 'left' | 'right'; label: string; measure: () => number; onWidth: (w: number | null, save?: boolean) => void; className?: string }) {
  const dir = edge === 'left' ? -1 : 1
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const el = e.currentTarget
    const x0 = e.clientX
    const w0 = measure()
    let w = w0
    el.setPointerCapture(e.pointerId)
    document.documentElement.dataset.resizing = ''
    const move = (m: globalThis.PointerEvent) => { w = w0 + (m.clientX - x0) * dir; onWidth(w, false) }
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up)
      delete document.documentElement.dataset.resizing
      if (w !== w0) onWidth(w)
    }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  const key = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowLeft' ? -40 : e.key === 'ArrowRight' ? 40 : 0
    if (!step) return
    e.preventDefault()
    onWidth(measure() + step * dir)
  }
  return <div className={`ds-resize${className ? ` ${className}` : ''}`} data-edge={edge} role="separator" aria-orientation="vertical" aria-label={label} title="Drag to resize. Double-click to reset." tabIndex={0} data-testid="resize-edge" onPointerDown={down} onKeyDown={key} onDoubleClick={() => onWidth(null)} />
}
