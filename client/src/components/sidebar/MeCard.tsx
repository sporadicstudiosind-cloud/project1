import { activeCustomStatus } from '../../conv'
import { VerifiedTick } from '../VerifiedTick'
import type { Me } from '../../types'
import { Avatar, PresenceDot } from '../Avatar'
import { UserLink } from '../UserLink'
// ---- v4:CLIENT-ADMIN imports ----
import { RoleBadge } from '../RoleBadge'
// ---- end v4:CLIENT-ADMIN imports ----

const STATUS_LABEL: Record<string, string> = { online: 'Online', away: 'Away', dnd: 'Do not disturb', invisible: 'Invisible' }

interface MeCardProps {
  me: Me
  onOpenSettings: () => void
}

/**
 * Footer card for the signed-in user. The card itself opens settings; "Set status" is a sibling button
 * (not nested inside the card) and asks the profile tab to open.
 */
export function MeCard({ me, onOpenSettings }: MeCardProps) {
  const cs = activeCustomStatus(me)
  const openStatus = () => {
    onOpenSettings()
    // Let the settings modal mount before the profile tab listener runs.
    window.setTimeout(() => {
      window.dispatchEvent(new CustomEvent('sillychat:open-settings', { detail: { tab: 'profile' } }))
    }, 0)
  }
  return (
    <div className="me-card-wrap">
      <button type="button" className="me-card" data-testid="me-card" onClick={onOpenSettings} title="Profile & settings">
        <span className="me-avatar">
          {/* The avatar opens your own profile card; the rest of the card opens settings. */}
          <UserLink userId={me.id} name={me.displayName} variant="avatar" as="span" testid="me-avatar-profile">
            <Avatar name={me.displayName} color={me.avatarColor} url={me.avatarUrl} size={34} />
          </UserLink>
          <PresenceDot user={{ online: me.status !== 'invisible', status: me.status, lastSeen: null }} />
        </span>
        <span className="me-text">
          <span className="me-name" data-testid="me-displayname">
            {me.displayName}
            {/* ---- v4:CLIENT-ADMIN ---- */}
            <VerifiedTick verified={me.verified} />
            <RoleBadge role={me.role} className="me-role-badge" />
            {/* ---- end v4:CLIENT-ADMIN ---- */}
            {cs?.emoji && (
              <span className="cs-emoji" title={cs.text || 'Status'} aria-label={cs.text ? `Status: ${cs.text}` : 'Status set'}>
                {' '}
                {cs.emoji}
              </span>
            )}
          </span>
          <span className="me-status">{cs?.text ? cs.text : `@${me.username} · ${STATUS_LABEL[me.status] ?? me.status}`}</span>
        </span>
      </button>
      <button type="button" className="me-set-status" data-testid="me-set-status" onClick={openStatus}>
        {cs ? 'Edit status' : 'Set status'}
      </button>
    </div>
  )
}
