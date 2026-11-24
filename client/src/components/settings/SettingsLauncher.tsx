import { useCallback, useEffect, useState } from 'react'
import { useAppState } from '../../hooks'
import { SettingsModal } from '../SettingsModal'
import { isSettingsTab, type SettingsTab } from './tabs'

export const OPEN_SETTINGS_EVENT = 'sillychat:open-settings'

/** Opens the settings modal from anywhere: window.dispatchEvent(new CustomEvent('sillychat:open-settings', {detail: {tab}})). */
export function openSettings(tab?: SettingsTab): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { tab } }))
}

/** Calls onOpen with the requested tab (or undefined) each time an open-settings event fires. */
export function useSettingsEvents(onOpen: (tab: SettingsTab | undefined) => void): void {
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<{ tab?: unknown } | undefined>).detail
      onOpen(detail && isSettingsTab(detail.tab) ? detail.tab : undefined)
    }
    window.addEventListener(OPEN_SETTINGS_EVENT, handler)
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, handler)
  }, [onOpen])
}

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
