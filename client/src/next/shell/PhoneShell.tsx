import { useEffect, type ReactNode } from 'react'
import { actions } from '../../actions'
import { useAnnounceUnread } from '../../announce'
import { SETTINGS_TABS, type SettingsTab } from '../../components/settings/tabs'
import { openProfile } from '../../components/UserLink'
import { activeCustomStatus, presenceState } from '../../conv'
import { Avatar, Button, Icon, type IconName } from '../../ds'
import { useAppState } from '../../hooks'
import { hasReferrals, loadReferrals, openCredits, useReferrals } from '../../invite'
import { clearNotifs, markAllRead, useNotifs, useUnreadNotifs } from '../../notifcenter'
import { usePwaInstall } from '../../pwa'
import type { Dialog, Me } from '../../types'
import { BookmarkGlyph, LinkGlyph, MegaphoneGlyph } from './icons'
import { NotifList } from './Sheets'
import { StatusButton } from './UserBar'

export type PhoneTab = 'chats' | 'home' | 'alerts' | 'you'
const TABS: { id: PhoneTab; label: string; icon: IconName }[] = [
  { id: 'chats', label: 'Chats', icon: 'chat' },
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'alerts', label: 'Alerts', icon: 'bell' },
  { id: 'you', label: 'You', icon: 'user' },
]
const SCROLLER: Record<PhoneTab, string> = { chats: '.nx-convs', home: '.nx-home', alerts: '.nx-page', you: '.nx-page' }

/** Phones: the four places in the app, always one tap away. Hidden inside a chat, where the composer needs the room. */
export function PhoneTabs({ me, tab, onTab }: { me: Me; tab: PhoneTab; onTab: (t: PhoneTab) => void }) {
  const { conversations } = useAppState()
  const chats = Object.values(conversations).filter((c) => c.unreadCount > 0 && !c.muted && !c.archived).length
  const alerts = useUnreadNotifs()
  const news = useAnnounceUnread(me.id)
  const count: Partial<Record<PhoneTab, number>> = { chats, alerts }
  return (
    <nav className="nx-tabs" aria-label="Main">
      {TABS.map((t) => {
        const n = count[t.id] ?? 0
        return (
          <button key={t.id} type="button" className={`nx-tab${tab === t.id ? ' is-on' : ''}`} aria-current={tab === t.id ? 'page' : undefined} data-testid={`tab-${t.id}`}
            aria-label={n > 0 ? `${t.label}, ${n} unread` : t.id === 'you' && news ? 'You, new announcement' : t.label}
            onClick={() => (tab === t.id ? document.querySelector(SCROLLER[t.id])?.scrollTo({ top: 0, behavior: 'smooth' }) : onTab(t.id))}>
            <span className="nx-tab-icon">
              <Icon name={t.icon} size={23} />
              {n > 0 && <span key={n} className="nx-tab-n" aria-hidden="true">{n > 99 ? '99+' : n}</span>}
              {t.id === 'you' && news && <span className="nx-tab-n is-dot" aria-hidden="true" />}
            </span>
            <span className="nx-tab-label">{t.label}</span>
          </button>
        )
      })}
    </nav>
  )
}

export function AlertsPage() {
  const items = useNotifs()
  const unread = useUnreadNotifs()
  return (
    <section className="nx-page" data-testid="notification-center" aria-labelledby="nx-alerts-h">
      <header className="nx-page-head">
        <h1 id="nx-alerts-h">Alerts</h1>
        {unread > 0 && <Button variant="ghost" size="sm" onClick={markAllRead}>Mark all read</Button>}
        {items.length > 0 && unread === 0 && <Button variant="ghost" size="sm" onClick={clearNotifs}>Clear</Button>}
      </header>
      {items.length > 0 ? <NotifList /> : (
        <div className="nx-page-empty">
          <Icon name="bell" size={30} />
          <strong>You're all caught up</strong>
          <p>New messages, mentions and announcements show up here.</p>
        </div>
      )}
    </section>
  )
}

const TAB_ICON: Record<SettingsTab, IconName> = { profile: 'user', appearance: 'palette', notifications: 'bell', privacy: 'shield', account: 'settings' }

/** Phones: you, your credits, and every setting as a plain list. */
export function YouPage({ me, onSettings, onDialog }: { me: Me; onSettings: (t: SettingsTab) => void; onDialog: (d: Dialog) => void }) {
  const credits = useReferrals()
  const news = useAnnounceUnread(me.id)
  const install = usePwaInstall()
  const cs = activeCustomStatus(me)
  useEffect(() => { if (!hasReferrals()) void loadReferrals().catch(() => undefined) }, [])
  const st = presenceState({ online: me.status !== 'invisible', status: me.status }) as 'online' | 'away' | 'dnd' | 'offline'
  const row = (testid: string, icon: ReactNode, label: string, onClick: () => void, sub?: string, end?: ReactNode) => (
    <button key={testid} type="button" className="nx-you-row" data-testid={testid} onClick={onClick}>
      <span className="nx-you-icon" aria-hidden="true">{icon}</span>
      <span className="nx-you-text"><span>{label}</span>{sub && <small>{sub}</small>}</span>
      {end}
      <Icon name="chevron-right" size={16} className="nx-you-go" />
    </button>
  )
  return (
    <section className="nx-page" data-testid="you-page" aria-label="You">
      <header className="nx-you-top" data-testid="me-card">
        <button type="button" className="nx-you-pic" aria-label="View your profile" data-testid="me-avatar-profile" onClick={(e) => openProfile(me.id, e.currentTarget)}>
          <Avatar name={me.displayName} src={me.avatarUrl ?? undefined} size="xl" status={st} color={me.avatarColor} effect={(me as { pfpEffect?: string }).pfpEffect} />
        </button>
        <h1 data-testid="me-displayname">{me.displayName}{cs?.emoji ? ` ${cs.emoji}` : ''}</h1>
        <p>{cs?.text || `@${me.username}`}</p>
        <div className="nx-you-acts">
          <StatusButton me={me} onCustom={() => onSettings('profile')} />
          <button type="button" className="nx-you-act" data-testid="you-edit" onClick={() => onSettings('profile')}><Icon name="edit" size={16} />Edit profile</button>
        </div>
      </header>
      <div className="nx-you-group">
        {credits && row('you-shop', <Icon name="crown" size={20} />, 'Credits and shop', () => openCredits('shop'), undefined, <span className="nx-you-value">{credits.credits.toLocaleString()}</span>)}
        {row('you-invite', <LinkGlyph size={20} />, 'Invite friends', () => onDialog({ kind: 'invite' }), 'Earn credits when they join')}
      </div>
      <h2 className="nx-you-h">Settings</h2>
      <div className="nx-you-group">
        {SETTINGS_TABS.filter((t) => t.id !== 'profile').map((t) => row(`you-${t.id}`, <Icon name={TAB_ICON[t.id]} size={20} />, t.label, () => onSettings(t.id), t.hint))}
      </div>
      <h2 className="nx-you-h">More</h2>
      <div className="nx-you-group">
        {row('saved-button', <BookmarkGlyph size={20} />, 'Saved messages', () => onDialog({ kind: 'saved' }))}
        {row('discover-button', <Icon name="users" size={20} />, 'Find people', () => onDialog({ kind: 'discover' }))}
        {row('announcements-button', <MegaphoneGlyph size={20} />, 'Announcements', () => onDialog({ kind: 'announcements' }), undefined, news ? <span className="nx-you-new">New</span> : undefined)}
        {install.canInstall && row('install-app', <Icon name="plus" size={20} />, 'Install the app', () => void install.promptInstall(), 'Full screen, with notifications')}
      </div>
    </section>
  )
}

/** Back from a chat to whichever tab it was opened from. */
export const leaveChat = () => void actions.openConversation(null)
