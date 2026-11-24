import { unreadBadgeCount, type BadgeState } from './rules'
import { getNotifSettings, subscribeNotifSettings } from './settings'

/**
 * Favicon unread badge. Draws the page's own icon onto a canvas with a count bubble and points the
 * <link rel="icon"> at the result. Count 0 restores the original icon.
 */

const SIZE = 64
const FALLBACK_ICON = '/favicon.svg'

interface OriginalIcon {
  href: string
  type: string | null
}

let original: OriginalIcon | null = null
let image: HTMLImageElement | null = null
let imageReady = false
let imageFailed = false
let canvas: HTMLCanvasElement | null = null
/** The count the page wants. */
let wanted = 0
/** The count currently drawn into the icon (0 = original icon). */
let drawn = 0

function iconLink(): HTMLLinkElement | null {
  if (typeof document === 'undefined') return null
  let link = document.querySelector<HTMLLinkElement>('link[rel~="icon"]')
  if (!link) {
    link = document.createElement('link')
    link.rel = 'icon'
    document.head.appendChild(link)
  }
  return link
}

function captureOriginal(link: HTMLLinkElement): OriginalIcon {
  if (!original) {
    original = { href: link.getAttribute('href') || FALLBACK_ICON, type: link.getAttribute('type') }
  }
  return original
}

function loadImage(href: string): void {
  if (image) return
  const img = new Image()
  img.onload = () => {
    imageReady = true
    refresh()
  }
  img.onerror = () => {
    imageFailed = true
  }
  img.src = href
  image = img
}

function draw(link: HTMLLinkElement, n: number): void {
  if (!image) return
  if (!canvas) canvas = document.createElement('canvas')
  canvas.width = SIZE
  canvas.height = SIZE
  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.clearRect(0, 0, SIZE, SIZE)
  const w = image.naturalWidth || SIZE
  const h = image.naturalHeight || SIZE
  const scale = SIZE / Math.max(w, h)
  ctx.drawImage(image, (SIZE - w * scale) / 2, (SIZE - h * scale) / 2, w * scale, h * scale)

  const r = 20
  const cx = SIZE - r
  const cy = r
  ctx.beginPath()
  ctx.arc(cx, cy, r, 0, Math.PI * 2)
  ctx.fillStyle = '#e5484d'
  ctx.fill()
  ctx.lineWidth = 4
  ctx.strokeStyle = '#ffffff'
  ctx.stroke()

  ctx.fillStyle = '#ffffff'
  ctx.font = `bold ${n > 9 ? 22 : 28}px system-ui, -apple-system, sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(n > 99 ? '99+' : String(n), cx, cy + 1)

  link.setAttribute('type', 'image/png')
  link.setAttribute('href', canvas.toDataURL('image/png'))
  drawn = n
}

function refresh(): void {
  if (imageFailed) return
  const link = iconLink()
  if (!link) return
  const orig = captureOriginal(link)

  if (wanted === 0) {
    if (drawn === 0) return
    link.setAttribute('href', orig.href)
    if (orig.type) link.setAttribute('type', orig.type)
    else link.removeAttribute('type')
    drawn = 0
    return
  }
  if (!imageReady) {
    loadImage(orig.href)
    return
  }
  if (drawn !== wanted) draw(link, wanted)
}

/** Shows `count` on the favicon. 0 or less restores the original icon. Safe to call often. */
export function setFaviconBadge(count: number): void {
  wanted = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0
  refresh()
}

export interface BadgeStore {
  getState(): BadgeState
  subscribe(listener: () => void): () => void
}

/**
 * Keeps the favicon badge in step with the store (unread counts per conversation level). Returns a
 * cleanup that restores the original icon.
 */
export function startUnreadBadge(store: BadgeStore): () => void {
  let last = -1
  const update = () => {
    const n = unreadBadgeCount(store.getState(), getNotifSettings().mentionsOnlyGlobal)
    if (n === last) return
    last = n
    setFaviconBadge(n)
  }
  const offStore = store.subscribe(update)
  const offSettings = subscribeNotifSettings(update)
  update()
  return () => {
    offStore()
    offSettings()
    last = -1
    setFaviconBadge(0)
  }
}
