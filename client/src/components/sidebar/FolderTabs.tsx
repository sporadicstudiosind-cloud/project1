import { useLayoutEffect, useRef } from 'react'
import { SIDEBAR_TABS, type SidebarTab } from '../../conv'

const LABEL: Record<SidebarTab, string> = { all: 'All', unread: 'Unread', dms: 'DMs', groups: 'Groups' }

interface FolderTabsProps {
  tab: SidebarTab
  counts: Record<SidebarTab, number>
  onChange: (tab: SidebarTab) => void
}

/** Built-in folders above the list. Plain toggle buttons (aria-pressed) keep Tab order predictable. */
export function FolderTabs({ tab, counts, onChange }: FolderTabsProps) {
  const wrapRef = useRef<HTMLDivElement>(null)

  // Position the sliding underline under the active tab (CSS transitions it; see .folder-indicator).
  useLayoutEffect(() => {
    const wrap = wrapRef.current
    const active = wrap?.querySelector<HTMLElement>('.folder-tab.active')
    if (!wrap || !active) return
    wrap.style.setProperty('--ft-x', `${active.offsetLeft}px`)
    wrap.style.setProperty('--ft-w', `${active.offsetWidth}px`)
    wrap.dataset.ready = ''
  })

  return (
    <div className="folder-tabs" ref={wrapRef} role="group" aria-label="Show conversations">
      <span className="folder-indicator" aria-hidden="true" />
      {SIDEBAR_TABS.map((t) => (
        <button
          key={t}
          type="button"
          className={`folder-tab${tab === t ? ' active' : ''}`}
          aria-pressed={tab === t}
          data-testid={`folder-tab-${t}`}
          onClick={() => onChange(t)}
        >
          <span>{LABEL[t]}</span>
          <span className={`folder-count${t === 'unread' && counts.unread > 0 ? ' hot' : ''}`} data-testid={`folder-count-${t}`}>
            {counts[t]}
          </span>
        </button>
      ))}
    </div>
  )
}
