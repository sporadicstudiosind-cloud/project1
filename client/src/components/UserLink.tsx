import { useCallback, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { store } from '../store'
import { dispatchProfile } from './panel/panelEvents'
import './userlink.css'

/**
 * The one way to open someone's profile card from anywhere: message authors, member lists, receipts, mentions, the DM
 * header, search and discover results, the sidebar. The card itself is ProfileLayer (mounted once in App), which
 * listens for the sillychat:profile event this dispatches.
 */

type Anchor = HTMLElement | { x: number; y: number }

/** Opens the profile card for `userId`, placed under `anchor` (an element, or a screen point). */
export function openProfile(userId: number, anchor: Anchor): void {
  if (anchor instanceof HTMLElement) {
    const r = anchor.getBoundingClientRect()
    dispatchProfile({ userId, x: r.left, y: r.bottom + 6 })
  } else {
    dispatchProfile({ userId, x: anchor.x, y: anchor.y })
  }
}

/** Hook form of openProfile (stable identity), for places that build their own clickable element. */
export function useOpenProfile(): (userId: number, anchor: Anchor) => void {
  return useCallback((userId: number, anchor: Anchor) => openProfile(userId, anchor), [])
}

/** Resolves an @username to a user id from the people in your chats (the given conversation first). */
export function userIdByUsername(username: string, conversationId?: number): number | undefined {
  const lower = username.toLowerCase()
  const state = store.getState()
  const convs = Object.values(state.conversations)
  const first = conversationId != null ? state.conversations[conversationId] : undefined
  const ordered = first ? [first, ...convs] : convs
  for (const c of ordered) {
    const m = c.members.find((x) => x.username.toLowerCase() === lower)
    if (m) return m.id
  }
  if (state.me && state.me.username.toLowerCase() === lower) return state.me.id
  return undefined
}

interface UserLinkProps {
  userId: number
  /** The person's display name, for the accessible label ("Open Sam Rivera's profile"). */
  name: string
  children: ReactNode
  /** 'avatar' wraps a picture (block box, round focus ring); 'name' wraps inline text (underline on hover). */
  variant?: 'avatar' | 'name'
  /**
   * 'button' (default) renders a real <button>. Use 'span' only inside another button or link, where a nested button
   * is invalid HTML: it renders role="button" with Enter/Space handling.
   */
  as?: 'button' | 'span'
  className?: string
  testid?: string
  title?: string
  style?: CSSProperties
}

/**
 * Wraps an avatar or a name so a click (or Enter/Space) opens that person's profile card. The click never reaches the
 * row around it (a sidebar chat row, a message row, a result that starts a chat), so nested clickables do not
 * double-fire. Layout is unchanged: the wrapper has no padding, border or background of its own.
 */
export function UserLink({ userId, name, children, variant = 'name', as = 'button', className, testid, title, style }: UserLinkProps) {
  const open = (el: HTMLElement) => openProfile(userId, el)
  const onClick = (e: MouseEvent<HTMLElement>) => {
    e.stopPropagation()
    e.preventDefault()
    open(e.currentTarget)
  }
  const cls = `user-link user-link-${variant}${className ? ` ${className}` : ''}`
  const label = `Open ${name}'s profile`
  if (as === 'span') {
    const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
      if (e.key !== 'Enter' && e.key !== ' ') return
      e.preventDefault()
      e.stopPropagation()
      open(e.currentTarget)
    }
    return (
      <span role="button" tabIndex={0} className={cls} style={style} aria-label={label} title={title} data-testid={testid} data-user-link={userId} onClick={onClick} onKeyDown={onKeyDown}>
        {children}
      </span>
    )
  }
  return (
    <button type="button" className={cls} style={style} aria-label={label} title={title} data-testid={testid} data-user-link={userId} onClick={onClick}>
      {children}
    </button>
  )
}
