/**
 * Window events the chat UI uses to talk to the side panel. Any workstream can dispatch them:
 *   sillychat:jump         {conversationId, messageId}  scroll the chat to a message (ChatView listens)
 *   sillychat:open-thread  {conversationId, messageId}  open the panel's Thread view for a message
 *   sillychat:profile      {userId, x, y}               open the profile popover at a screen point
 */
export const JUMP_EVENT = 'sillychat:jump'
export const OPEN_THREAD_EVENT = 'sillychat:open-thread'
export const PROFILE_EVENT = 'sillychat:profile'

export interface JumpDetail {
  conversationId: number
  messageId: number
}

export interface OpenThreadDetail {
  conversationId: number
  messageId: number
}

export interface ProfileDetail {
  userId: number
  x: number
  y: number
}

declare global {
  interface WindowEventMap {
    'sillychat:jump': CustomEvent<JumpDetail>
    'sillychat:open-thread': CustomEvent<OpenThreadDetail>
    'sillychat:profile': CustomEvent<ProfileDetail>
  }
}

export function dispatchJump(detail: JumpDetail): void {
  window.dispatchEvent(new CustomEvent<JumpDetail>(JUMP_EVENT, { detail }))
}

export function dispatchOpenThread(detail: OpenThreadDetail): void {
  window.dispatchEvent(new CustomEvent<OpenThreadDetail>(OPEN_THREAD_EVENT, { detail }))
}

export function dispatchProfile(detail: ProfileDetail): void {
  window.dispatchEvent(new CustomEvent<ProfileDetail>(PROFILE_EVENT, { detail }))
}
