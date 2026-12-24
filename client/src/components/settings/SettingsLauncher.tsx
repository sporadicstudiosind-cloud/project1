import { useCallback, useEffect, useState } from 'react'
import { useAppState } from '../../hooks'
import { SettingsModal } from '../SettingsModal'
import { useSettingsEvents } from './openSettings'
import type { SettingsTab } from './tabs'

/**
 * Mount once (inside the signed-in shell). Renders the settings modal when a sillychat:open-settings event fires.
 * Renders nothing while signed out.
 */
export function SettingsLauncher() {
  const me = useAppState().me
  const [open, setOpen] = useState<{ tab: SettingsTab | undefined; seq: number } | null>(null)

  const onOpen = useCallback((tab: SettingsTab | undefined) => {
    // seq changes on every request, so an already-open modal remounts on the requested tab.
    setOpen((prev) => ({ tab, seq: (prev?.seq ?? 0) + 1 }))
  }, [])
  useSettingsEvents(onOpen)

  // Never leave a stale modal open across sign-out.
  useEffect(() => {
    if (!me) setOpen(null)
  }, [me])

  if (!me || !open) return null
  return (
    <SettingsModal
      key={open.seq}
      me={me}
      initialTab={open.tab ?? 'profile'}
      onClose={() => setOpen(null)}
    />
  )
}
