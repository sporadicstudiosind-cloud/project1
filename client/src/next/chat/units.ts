import { useLayoutEffect, type RefObject } from 'react'
import { dayLabel, isSameDay } from '../../format'
import type { Message } from '../../types'
import type { Position } from './MessageRow'

const GROUP_GAP_MS = 5 * 60 * 1000

export type Unit =
  | { key: string; kind: 'day'; label: string }
  | { key: string; kind: 'unread'; count: number }
  | { key: string; kind: 'system'; msg: Message }
  | { key: string; kind: 'cluster'; msgs: Message[] }

/** Messages in display order: day labels, the unread line, and runs of messages from one person. */
export function buildUnits(items: Message[], unreadId: number | null, unreadCount: number, breakAfter?: number): Unit[] {
  const units: Unit[] = []
  let cur: Extract<Unit, { kind: 'cluster' }> | null = null
  items.forEach((m, i) => {
    const prev = items[i - 1]
    const newDay = !prev || !isSameDay(prev.createdAt, m.createdAt)
    if (newDay) { units.push({ key: `d-${m.id}`, kind: 'day', label: dayLabel(m.createdAt) }); cur = null }
    if (m.id === unreadId) { units.push({ key: `u-${m.id}`, kind: 'unread', count: unreadCount }); cur = null }
    if (m.kind === 'system') { units.push({ key: `s-${m.id}`, kind: 'system', msg: m }); cur = null; return }
    const sameCluster = cur && prev && prev.id !== breakAfter && prev.userId === m.userId && (prev.kind ?? 'user') === 'user' && m.createdAt - prev.createdAt <= GROUP_GAP_MS
    if (sameCluster && cur) cur.msgs.push(m)
    else { cur = { key: `c-${m.id}`, kind: 'cluster', msgs: [m] }; units.push(cur) }
  })
  return units
}

export function positionOf(i: number, n: number): Position {
  if (n === 1) return 'single'
  return i === 0 ? 'first' : i === n - 1 ? 'last' : 'middle'
}

/** What to draw above a reply, the way iMessage does it: the original again, or just the line when the original (or
    another reply to it) is the message right above. */
export type Trail = 'quote' | 'line' | 'bend' // bend: that message is on the other side
export function trailOf(m: Message, prev: Message | undefined, meId: number): Trail | undefined {
  if (!m.replyTo) return undefined
  if (!prev || !isSameDay(prev.createdAt, m.createdAt) || (prev.id !== m.replyTo.id && prev.replyTo?.id !== m.replyTo.id)) return 'quote'
  return (prev.userId === meId) === (m.userId === meId) ? 'line' : 'bend'
}

/** Keeps the list's width in --nx-w, so a quoted message can sit on its own side of the chat, across from the reply. */
export function useRowWidth(ref: RefObject<HTMLElement | null>, key?: unknown) {
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const set = () => el.style.setProperty('--nx-w', `${el.clientWidth}px`)
    set()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(set)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, key])
}
