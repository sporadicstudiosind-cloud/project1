import { useState } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { activeCustomStatus, presenceState } from '../../conv'
import { useUnreadNotifs } from '../../notifcenter'
import { UserLink } from '../../components/UserLink'
import type { Me, UserStatus } from '../../types'
import { toast } from '../../ui'
import { Avatar, Badge, Icon, IconButton } from '../../ds'
import { FloatMenu, type MenuItemDef } from './FloatMenu'

const STATUS: { value: UserStatus; label: string }[] = [
  { value: 'online', label: 'Online' },
  { value: 'away', label: 'Away' },
  { value: 'dnd', label: 'Do not disturb' },
  { value: 'invisible', label: 'Invisible' },
]

interface Props { me: Me; onSettings: (tab?: 'profile') => void; onNotifs: () => void }

/** Your status choices; `onCustom` opens the profile settings, where the custom status lives. */
function statusItems(me: Me, onCustom: () => void): MenuItemDef[] {
  const setStatus = async (status: UserStatus) => {
    if (status === me.status) return
    try {
      const { user } = await api.updateMe({ status })
      actions.applyUser(user)
    } catch (e) { toast.error(errorMessage(e)) }
  }
  return [
    ...STATUS.map((s): MenuItemDef => ({ id: s.value, label: s.label, checked: me.status === s.value, testid: `status-${s.value}`, onSelect: () => void setStatus(s.value) })),
    { id: 's', label: '', separator: true },
    { id: 'custom', label: activeCustomStatus(me) ? 'Edit custom status' : 'Set custom status', icon: <Icon name="smile" size={16} />, testid: 'me-set-status', onSelect: onCustom },
  ]
}

/** Phones (You page): the current status as a button. */
export function StatusButton({ me, onCustom }: { me: Me; onCustom: () => void }) {
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  return (
    <>
      <button type="button" className="nx-you-act" aria-haspopup="menu" aria-expanded={menu !== null} data-testid="status-picker" onClick={(e) => setMenu(e.currentTarget)}>
        <i className="nx-you-dot" data-status={me.status} aria-hidden="true" />{STATUS.find((s) => s.value === me.status)?.label ?? 'Online'}<Icon name="chevron-down" size={14} />
      </button>
      {menu && <FloatMenu anchor={menu} onClose={() => setMenu(null)} label="Status" items={statusItems(me, onCustom)} />}
    </>
  )
}

/** Floating glass bar at the bottom of the sidebar: avatar + status picker, bell, settings gear. */
export function UserBar({ me, onSettings, onNotifs }: Props) {
  const unread = useUnreadNotifs()
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const cs = activeCustomStatus(me)
  const st = presenceState({ online: me.status !== 'invisible', status: me.status }) as 'online' | 'away' | 'dnd' | 'offline'

  const items = statusItems(me, () => onSettings('profile'))

  return (
    <div className="nx-userbar ds-glass" data-testid="me-card">
      <button type="button" className="nx-userbar-avatar" aria-label="Set your status" aria-haspopup="menu" aria-expanded={menu !== null} data-testid="status-picker" onClick={(e) => { const el = e.currentTarget; setMenu((m) => (m ? null : el)) }}>
        <Avatar name={me.displayName} src={me.avatarUrl ?? undefined} size="md" status={st} color={me.avatarColor} effect={(me as { pfpEffect?: string }).pfpEffect} />
      </button>
      <span className="nx-userbar-text">
        <UserLink userId={me.id} name={me.displayName} variant="name" as="span" testid="me-avatar-profile" className="nx-userbar-name">
          <span data-testid="me-displayname">{me.displayName}{cs?.emoji ? ` ${cs.emoji}` : ''}</span>
        </UserLink>
        <span className="nx-userbar-sub">{cs?.text || `@${me.username}`}</span>
      </span>
      <IconButton label={unread ? `Notifications, ${unread} unread` : 'Notifications'} size="sm" data-testid="notification-center-button" className="nx-bell" onClick={onNotifs}>
        <Icon name="bell" size={19} />
        {unread > 0 && <span className="nx-bell-badge" data-testid="notification-center-badge"><Badge kind="unread">{unread}</Badge></span>}
      </IconButton>
      <IconButton label="Settings" size="sm" data-testid="settings-button" onClick={() => onSettings()}>
        <Icon name="settings" size={19} />
      </IconButton>
      {menu && <FloatMenu anchor={menu} onClose={() => setMenu(null)} label="Status" items={items} />}
    </div>
  )
}
