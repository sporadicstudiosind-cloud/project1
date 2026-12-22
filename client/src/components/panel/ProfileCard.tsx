import { WealthTag } from '../WealthTag'
import { hasShop, openCredits, openGift } from '../../invite'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { VerifiedTick } from '../VerifiedTick'
import { createPortal } from 'react-dom'
import { actions } from '../../actions'
import { api, errorMessage, req } from '../../api'
import { promptDialog, toast } from '../../ui'
import { presenceLabel, initials } from '../../conv'
import { useAppState } from '../../hooks'
import type { CustomRoleStatKey, MutualConversation, UserProfile, UserProfileResponse } from '../../types'
import { CustomRoleBadges, nameColorProps } from '../roles/CustomRoleBadges'
import { Avatar, PresenceDot } from '../Avatar'
import { PROFILE_EVENT, type ProfileDetail } from './panelEvents'
import { setBlockedUser } from './panelActions'
import { useEscape } from '../../ui'
import { ProfileGroupSection, ProfileStaffSection } from './ProfileStaffSection'
import { bannerStyle } from './banner'
import './panel.css'

type Anchor = { x: number; y: number } | HTMLElement

interface ProfileCardProps {
  userId: number
  /** A screen point (for example the click position) or the element to anchor to. */
  anchor: Anchor
  onClose: () => void
}

function anchorPoint(anchor: Anchor): { x: number; y: number } {
  if (anchor instanceof HTMLElement) {
    const r = anchor.getBoundingClientRect()
    return { x: r.left, y: r.bottom + 6 }
  }
  return anchor
}

const STAT_LABEL: Record<CustomRoleStatKey, string> = {
  member_since: 'Member since',
  messages_sent: 'Messages sent',
  reactions_received: 'Reactions received',
  themes_unlocked: 'Themes unlocked',
  days_active: 'Days active',
}
function statValue(key: CustomRoleStatKey, value: number): string {
  if (key === 'member_since') return new Date(value).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })
  return value.toLocaleString()
}

/** Profile popover: avatar, status, bio, join date, shared groups, and a Message button. */
export function ProfileCard({ userId, anchor, onClose }: ProfileCardProps) {
  const state = useAppState()
  const me = state.me
  const [data, setData] = useState<{ user: UserProfile; mutualConversations: MutualConversation[]; badges?: string[]; customRoleStats?: UserProfileResponse['customRoleStats'] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)
  const point = anchorPoint(anchor)

  // Bumped after a staff action so the card shows the person as they are now (name, handle, roles).
  const [seq, setSeq] = useState(0)
  const refresh = useCallback(() => setSeq((n) => n + 1), [])

  useEffect(() => {
    let cancelled = false
    api
      .userProfile(userId)
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
    return () => {
      cancelled = true
    }
  }, [userId, seq])

  // Place the card next to the anchor, then keep it inside the viewport.
  useLayoutEffect(() => {
    const el = cardRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const margin = 8
    let left = point.x
    let top = point.y
    if (left + rect.width > window.innerWidth - margin) left = window.innerWidth - rect.width - margin
    if (left < margin) left = margin
    if (top + rect.height > window.innerHeight - margin) top = Math.max(margin, point.y - rect.height - 12)
    setPos({ left, top })
  }, [point.x, point.y, data, error])

  // Escape goes through the shared overlay stack, so a confirm opened from the card closes first and a dialog under the
  // card (search, discover) stays open. A press outside closes the card, except inside a dialog the card opened.
  useEscape(onClose)
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Element | null
      if (cardRef.current?.contains(t) || t?.closest?.('.ui-layer-top')) return
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [onClose])

  const user = data?.user
  const isMe = userId === me?.id
  const blocked = state.blockedIds.includes(userId)
  const custom = user?.customStatus ?? null
  const groups = (data?.mutualConversations ?? []).filter((c) => c.type === 'group')

  const message = async () => {
    setBusy(true)
    setError(null)
    try {
      const { conversation } = await api.createDm(userId)
      actions.upsertConversation(conversation)
      await actions.openConversation(conversation.id)
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  const gift = async () => {
    setBusy(true); setError(null)
    try { actions.upsertConversation((await api.createDm(userId)).conversation); onClose(); openGift(userId) } catch (err) { setError(errorMessage(err)); setBusy(false) }
  }

  const giveCredits = async () => {
    const v = await promptDialog({ title: `Give credits to ${user?.displayName}`, label: 'How many? (a minus takes some back)', placeholder: '500', confirmLabel: 'Give', maxLength: 16, testid: 'give-credits-input' })
    const n = Number((v ?? '').replace(/[,\s]/g, ''))
    if (v === null || !v.trim()) return
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 1e10) { toast.error('Type a whole number, up to 10 billion'); return }
    try {
      const { credits } = await req<{ credits: number }>('POST', `/admin/x/users/${userId}/credits`, { amount: n })
      toast.success(`${user?.displayName} now has ${credits.toLocaleString()} credits`)
    } catch (err) { toast.error(errorMessage(err)) }
  }

  const toggleBlock = async () => {
    setBusy(true)
    await setBlockedUser(userId, !blocked)
    setBusy(false)
  }

  const openGroup = (id: number) => {
    void actions.openConversation(id)
    onClose()
  }

  const name = user?.displayName ?? 'Profile'

  return createPortal(
    <div
      ref={cardRef}
      className="profile-card"
      role="dialog"
      aria-label={`Profile of ${name}`}
      data-ui-overlay=""
      data-testid="profile-card"
      style={{ left: pos?.left ?? point.x, top: pos?.top ?? point.y, visibility: pos ? 'visible' : 'hidden' }}
    >
      <div className="pc-banner" style={user?.bannerColor ? { ...bannerStyle(user.bannerColor), opacity: 1 } : { background: user?.avatarColor ?? 'var(--accent)' }} aria-hidden="true" />
      <div className="pc-body">
        <div className="pc-avatar">
          {user ? (
            <Avatar name={user.displayName} color={user.avatarColor} url={user.avatarUrl} size={64} />
          ) : (
            <div className="pc-avatar-placeholder" aria-hidden="true">
              {initials(name)}
            </div>
          )}
          {user && <PresenceDot user={user} />}
        </div>

        {!user && !error && <div className="pc-muted">Loading profile...</div>}
        {error && !user && <div className="form-error">{error}</div>}

        {user && (
          <>
            <div className={`pc-name${nameColorProps(user).className ? ' cr-name' : ''}`} style={nameColorProps(user).style}>{user.displayName}<VerifiedTick verified={user.verified} /></div>
            {user.wealth && <div><WealthTag wealth={user.wealth} /></div>}
            {user.title && <div className="pc-title" data-testid="profile-title">{user.title}</div>}
            <div className="pc-username">@{user.username}</div>
            <div className="pc-presence">{presenceLabel(user)}</div>
            {custom && (
              <div className="pc-custom" data-testid="profile-custom-status">
                {custom.emoji && <span aria-hidden="true">{custom.emoji} </span>}
                {custom.text}
              </div>
            )}
            {!!data?.badges?.length && (
              <div className="pc-badges" data-testid="profile-badges" aria-label="Achievement badges" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, fontSize: 18 }}>
                {data.badges.map((b, i) => <span key={i}>{b}</span>)}
              </div>
            )}
            {!!user.customRoles?.length && (
              <div className="pc-roles" data-testid="profile-custom-roles" aria-label="Roles">
                <CustomRoleBadges roles={user.customRoles} variant="chip" />
              </div>
            )}
            {!!data?.customRoleStats?.length && (
              <ul className="pc-stats" data-testid="profile-role-stats" aria-label="Stats">
                {data.customRoleStats.map((s) => (
                  <li key={s.key} className="pc-stat" data-testid={`profile-stat-${s.key}`}>
                    <span className="pc-stat-value">{statValue(s.key, s.value)}</span>
                    <span className="pc-stat-label">{STAT_LABEL[s.key] ?? s.key}</span>
                  </li>
                ))}
              </ul>
            )}
            {user.bio && <p className="pc-bio">{user.bio}</p>}
            <div className="pc-meta">
              Joined {new Date(user.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </div>

            {!isMe && (
              <div className="pc-section">
                <div className="pc-section-title">
                  {groups.length > 0 ? `${groups.length} group${groups.length === 1 ? '' : 's'} in common` : 'No groups in common'}
                </div>
                {groups.map((g) => (
                  <button key={g.id} type="button" className="pc-group" onClick={() => openGroup(g.id)}>
                    {g.name ?? 'Group'}
                  </button>
                ))}
              </div>
            )}

            {me && (
              <ProfileGroupSection
                conv={state.activeId != null ? state.conversations[state.activeId] : undefined}
                meId={me.id}
                userId={userId}
                onDone={onClose}
              />
            )}
            {me && !isMe && <ProfileStaffSection user={user} me={me} onChanged={refresh} onClose={onClose} />}

            {error && <div className="form-error">{error}</div>}

            <div className="pc-actions">
              {me?.role === 'owner' && <button type="button" className="btn ghost small" data-testid="profile-give-credits" onClick={() => void giveCredits()}>Give credits</button>}
              {hasShop() && (isMe || (user.pfpEffect && user.pfpEffect !== me?.pfpEffect)) && (
                <button type="button" className="btn ghost small" data-testid="profile-shop" onClick={() => { onClose(); openCredits('shop') }}>
                  {isMe ? 'Shop' : 'Get this effect'}
                </button>
              )}
              {hasShop() && !isMe && !blocked && <button type="button" className="btn ghost small" data-testid="profile-gift" disabled={busy} onClick={() => void gift()}>Send a gift</button>}
              {!isMe && (
                <button
                  type="button"
                  className="btn primary small"
                  data-testid="profile-message"
                  disabled={busy}
                  onClick={() => void message()}
                >
                  Message
                </button>
              )}
              {!isMe && (
                <button
                  type="button"
                  className="btn ghost small"
                  data-testid="profile-block"
                  disabled={busy}
                  onClick={() => void toggleBlock()}
                >
                  {blocked ? 'Unblock' : 'Block'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>,
    document.body,
  )
}

/** Mounted once in App. Listens for sillychat:profile (UserLink / openProfile) and shows the popover. */
export function ProfileLayer() {
  const [target, setTarget] = useState<ProfileDetail | null>(null)

  useEffect(() => {
    const onProfile = (e: CustomEvent<ProfileDetail>) => setTarget(e.detail)
    window.addEventListener(PROFILE_EVENT, onProfile)
    return () => window.removeEventListener(PROFILE_EVENT, onProfile)
  }, [])

  if (!target) return null
  return (
    <ProfileCard
      key={`${target.userId}-${target.x}-${target.y}`}
      userId={target.userId}
      anchor={{ x: target.x, y: target.y }}
      onClose={() => setTarget(null)}
    />
  )
}
