import { useEffect } from 'react'
import type { Me } from '../types'
import { openPanel } from './panel/panelState'

interface GroupSettingsProps {
  conversationId: number
  me: Me
  onClose: () => void
}

/**
 * Group settings now live in the chat side panel (Info tab: name, topic, members, notifications, slow mode, leave).
 * The header's "Group settings" button still mounts this component through App's dialog state, so it opens the
 * panel on Info and closes itself. The panel shows the active conversation, which is the one this button belongs to.
 */
export function GroupSettings({ onClose }: GroupSettingsProps) {
  useEffect(() => {
    openPanel('info')
    onClose()
    // Runs once when the header button mounts this component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  return null
}
