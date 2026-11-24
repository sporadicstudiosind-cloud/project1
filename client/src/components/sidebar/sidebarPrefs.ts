import { SIDEBAR_TABS, type SidebarTab } from '../../conv'

/** The selected folder tab is a per-viewer convenience, so localStorage is enough. */
const KEY = 'sc_sidebar_tab'

export function readStoredTab(): SidebarTab {
  try {
    const v = window.localStorage.getItem(KEY)
    if (v && (SIDEBAR_TABS as string[]).includes(v)) return v as SidebarTab
  } catch {
    // Storage blocked (private mode): fall back to All.
  }
  return 'all'
}

export function storeTab(tab: SidebarTab): void {
  try {
    window.localStorage.setItem(KEY, tab)
  } catch {
    // Not persisted; the choice still applies for this session.
  }
}
