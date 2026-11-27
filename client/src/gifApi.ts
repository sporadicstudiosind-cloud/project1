import { useEffect, useState } from 'react'
import { req } from './api'

// KLIPY GIF search via our server (docs/SPEC-gifs.md). Results only carry static.klipy.com media URLs.

export interface GifMedia {
  url: string
  width: number
  height: number
}

export interface Gif {
  id: string
  title: string
  preview: GifMedia
  full: GifMedia
  mp4?: string
}

export interface GifPage {
  items: Gif[]
  hasNext: boolean
}

function localeParam(): string {
  const lang = (typeof navigator !== 'undefined' ? navigator.language : '') || ''
  const two = lang.slice(0, 2).toLowerCase()
  return /^[a-z]{2}$/.test(two) ? `&locale=${two}` : ''
}

export const gifApi = {
  search: (q: string, page: number) =>
    req<GifPage>('GET', `/gifs/search?q=${encodeURIComponent(q)}&page=${page}${localeParam()}`),
  trending: (page: number) => req<GifPage>('GET', `/gifs/trending?page=${page}${localeParam()}`),
}

/** The message attachment for a picked GIF. Nothing is downloaded or stored by us. */
export function gifAttachment(gif: Gif) {
  const type = gif.full.url.endsWith('.webp') ? 'image/webp' : 'image/gif'
  const w = gif.full.width, h = gif.full.height
  return { url: gif.full.url, name: w && h ? `GIF ${w}x${h}` : 'GIF', type }
}

// /api/meta is read once per page load; `gifsEnabled` is true only when the feature is on and a key is set.
let gifsPromise: Promise<boolean> | null = null
export function gifsEnabled(): Promise<boolean> {
  if (!gifsPromise) {
    gifsPromise = fetch('/api/meta', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((m) => m?.gifsEnabled === true)
      .catch(() => false)
  }
  return gifsPromise
}

export function useGifsEnabled(): boolean {
  const [on, setOn] = useState(false)
  useEffect(() => {
    let alive = true
    void gifsEnabled().then((v) => alive && setOn(v))
    return () => {
      alive = false
    }
  }, [])
  return on
}

// ---- Loading GIF images when a network filter blocks static.klipy.com (common on school Chromebooks) ----
const PROXY_KEY = 'sillychat-gif-proxy'
let proxyFirst = (() => { try { return localStorage.getItem(PROXY_KEY) === '1' } catch { return false } })()
const isKlipy = (url: string) => url.startsWith('https://static.klipy.com/')
const proxied = (url: string) => `/api/gifs/media?u=${encodeURIComponent(url)}`

/** The src to try first: our same-origin proxy once this device has seen KLIPY blocked, else KLIPY directly. */
export function gifSrc(url: string): string {
  return proxyFirst && isKlipy(url) ? proxied(url) : url
}

/**
 * onError helper for a KLIPY <img>: retries once through the other route (direct ↔ proxy).
 * Returns false when both routes failed, so the caller can show its own fallback.
 */
export function retryGif(img: HTMLImageElement, url: string): boolean {
  if (!isKlipy(url) || img.dataset.gifRetried === '1') return false
  img.dataset.gifRetried = '1'
  const viaProxy = !img.src.includes('/api/gifs/media')
  if (viaProxy) {
    img.addEventListener('load', () => {
      // The proxy worked where KLIPY didn't: go proxy-first on this device from now on.
      proxyFirst = true
      try { localStorage.setItem(PROXY_KEY, '1') } catch { /* storage blocked */ }
    }, { once: true })
  }
  img.src = viaProxy ? proxied(url) : url
  return true
}
