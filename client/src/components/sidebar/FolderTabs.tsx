import { SIDEBAR_TABS, type SidebarTab } from '../../conv'

const LABEL: Record<SidebarTab, string> = { all: 'All', unread: 'Unread', dms: 'DMs', groups: 'Groups' }

interface FolderTabsProps {
  tab: SidebarTab
  counts: Record<SidebarTab, number>
  onChange: (tab: SidebarTab) => void
}

/** Built-in folders above the list. Plain toggle buttons (aria-pressed) keep Tab order predictable. */
export function FolderTabs({ tab, counts, onChange }: FolderTabsProps) {
  return (
    <div className="folder-tabs" role="group" aria-label="Show conversations">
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
