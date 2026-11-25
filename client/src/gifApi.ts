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
