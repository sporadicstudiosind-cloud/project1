import { actions } from '../../actions'
import { useFlagBadge } from '../../modstate'
import type { SidebarTab } from '../../conv'
import { storeTab } from '../../components/sidebar/sidebarPrefs'
import { Icon, Tooltip } from '../../ds'
import { CompassGlyph } from './icons'

interface RailProps {
  tab: SidebarTab
  activeChat: boolean
  onTab: (t: SidebarTab) => void
  onDiscover: () => void
  showAdmin: boolean
  adminBadge: boolean
  onAdmin: () => void
  onPick: () => void
}

/** The narrow icon rail: home, DMs, groups, discover, and (staff) admin. The first three are shortcuts to the list folders. */
export function Rail({ tab, activeChat, onTab, onDiscover, showAdmin, adminBadge, onAdmin, onPick }: RailProps) {
  const flags = useFlagBadge()
  const count = adminBadge ? flags : 0
  const pick = (t: SidebarTab) => { onTab(t); storeTab(t); onPick() }
  const btn = (id: string, label: string, icon: React.ReactNode, on: boolean, click: () => void, extra?: React.ReactNode) => (
    <Tooltip text={label} key={id}>
      <button type="button" className={`nx-rail-btn${on ? ' is-on' : ''}`} aria-label={label} aria-pressed={on} data-testid={`rail-${id}`} onClick={click}>
        {icon}
        {extra}
      </button>
    </Tooltip>
  )
  return (
    <nav className="nx-rail" aria-label="Sections">
      <div className="nx-rail-logo" aria-hidden="true">S</div>
      {btn('home', 'Home', <Icon name="home" size={22} />, tab === 'all' && !activeChat, () => { pick('all'); void actions.openConversation(null) })}
      {btn('dms', 'Direct messages', <Icon name="chat" size={22} />, tab === 'dms', () => pick('dms'))}
      {btn('groups', 'Groups', <Icon name="users" size={22} />, tab === 'groups', () => pick('groups'))}
      <Tooltip text="Discover people">
        <button type="button" className="nx-rail-btn" aria-label="Discover people" data-testid="rail-discover" onClick={onDiscover}>
          <CompassGlyph size={22} />
        </button>
      </Tooltip>
      <div className="nx-rail-spacer" />
      {showAdmin && (
        <Tooltip text="Admin console">
          <button type="button" className="nx-rail-btn" aria-label={count > 0 ? `Admin console, ${count} new flags` : 'Admin console'} data-testid="admin-button" onClick={onAdmin}>
            <Icon name="shield" size={22} />
            {count > 0 && <span className="nx-rail-badge" data-testid="admin-badge">{count > 99 ? '99+' : count}</span>}
          </button>
        </Tooltip>
      )}
    </nav>
  )
}
