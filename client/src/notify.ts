import type { Message } from './types'

/** Asks for desktop notification permission once. Must be called from a user gesture to be shown. */
export async function requestNotificationPermission(): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return
  try {
    await Notification.requestPermission()
  } catch {
    // Some browsers reject the request; notifications simply stay off.
  }
}

export function notifyMessage(message: Message, title: string, onClick: () => void): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  try {
    const body = message.deleted
      ? 'Message deleted'
      : message.body || (message.attachment ? `Sent ${message.attachment.name}` : '')
    const n = new Notification(title, { body: body.slice(0, 140), tag: `sillychat-${message.conversationId}` })
    n.onclick = () => {
      window.focus()
      onClick()
      n.close()
    }
  } catch {
    // Notification constructor can throw in some embedded contexts.
  }
}

/** Desktop notification with arbitrary text (used for @mentions, which arrive without the message body). */
export function notifyText(title: string, body: string, tag: string, onClick: () => void): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  try {
    const n = new Notification(title, { body: body.slice(0, 140), tag })
    n.onclick = () => {
      window.focus()
      onClick()
      n.close()
    }
  } catch {
    // Notification constructor can throw in some embedded contexts.
  }
}
