import { useEffect } from 'react'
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
