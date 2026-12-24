import { compressImageForUpload } from '../../media/compressImage' // ---- media ----
import { VerifiedTick } from '../VerifiedTick'
import { CustomRoleBadges, nameColorProps } from '../roles/CustomRoleBadges'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { convAvatar, memberName, otherMember, presenceLabel, presenceState } from '../../conv'
import { useAppState, useUserSearch } from '../../hooks'
import type { Conversation, Member, MutualConversation, NotifyLevel, UserProfile } from '../../types'
import { confirmDialog, Menu, toast, type MenuItem } from '../../ui'
import { Avatar, PresenceDot } from '../Avatar'
import { UserResults } from '../UserResults'
import { UserLink } from '../UserLink'
import { IconButton } from '../Icon'
import { FIcon } from '../featureIcons'
import { dispatchProfile } from './panelEvents'
import { bannerStyle } from './banner' // ---- prefs ----
import './banner.css'
import {
  changeNotifyLevel,
  changeReadOnly,
  changeSlowMode,
  leaveGroup,
  notifyLevelOf,
  canRemoveMember,
  promptNickname,
  removeGroupMember,
  runGroupChange,
  setArchivedChat,
  setBlockedUser,
  setMutedChat,
  setPinnedChat,
  slowModeOf,
} from './panelActions'
import { closePanel } from './panelState'
import { ChatThemePicker } from './ChatThemePicker'
// ---- v4:CLIENT-ADMIN imports ----
import { RoleBadge } from '../RoleBadge'
// ---- end v4:CLIENT-ADMIN imports ----

const SLOW_OPTIONS = [0, 10, 30, 60, 300]

function slowLabel(seconds: number): string {
  if (seconds === 0) return 'Off'
  if (seconds < 60) return `${seconds} seconds`
  if (seconds % 60 === 0) return `${seconds / 60} ${seconds / 60 === 1 ? 'minute' : 'minutes'}`
  return `${seconds} seconds`
}

function canManageOf(conv: Conversation): boolean {
  if (conv.isGlobal) return false // the suggestion box is moderated by site staff, not conversation roles
  return conv.myRole === 'owner' || conv.myRole === 'admin'
}

/** `children`: the 1.7 sheet's own controls, shown under the header; the older copies of those controls are then left out. */
interface InfoProps { conv: Conversation; meId: number; children?: ReactNode }

/** Info tab body: a DM shows the other person's profile; a group shows details and members. */
export function InfoTab(p: InfoProps) {
  if (p.conv.type === 'dm') return <DmInfo {...p} />
  return <GroupInfo {...p} />
}

// ---------- shared: notification, slow mode, pin/archive/mute ----------

function ChatSettings({ conv, slim }: { conv: Conversation; slim?: boolean }) {
  const level = notifyLevelOf(conv)
  const slow = slowModeOf(conv)
  const role = useAppState().me?.role
  const canManage = canManageOf(conv) || role === 'owner' || role === 'admin' // site staff too, #general and the Suggestion box included
  const slowOptions = SLOW_OPTIONS.includes(slow) ? SLOW_OPTIONS : [...SLOW_OPTIONS, slow].sort((a, b) => a - b)

  if (slim && role !== 'owner' && (conv.type !== 'group' || (!canManage && slow === 0))) return null
  return (
    <section className="sp-section" aria-label="Chat settings">
      <div className="sp-section-title">Chat settings</div>
      {!slim && <label className="sp-field">
        <span className="label">Notifications</span>
        <select
          className="input"
          data-testid="notify-level"
          value={level}
          onChange={(e) => void changeNotifyLevel(conv, e.target.value as NotifyLevel)}
        >
          <option value="all">All messages</option>
          <option value="mentions">Mentions only</option>
          <option value="none">Nothing</option>
        </select>
      </label>}

      {conv.type === 'group' &&
        (canManage ? (
          <label className="sp-field">
            <span className="label">Slow mode</span>
            <select
              className="input"
              data-testid="slow-mode-select"
              value={slow}
              onChange={(e) => void changeSlowMode(conv, Number(e.target.value))}
            >
              {slowOptions.map((s) => (
                <option key={s} value={s}>
                  {s === 0 ? 'Off' : slowLabel(s)}
                </option>
              ))}
            </select>
            <span className="muted-text sp-hint">Members can post one message per interval. Owners and admins are not limited.</span>
          </label>
        ) : (
          slow > 0 && <div className="muted-text">Slow mode: one message every {slowLabel(slow)}.</div>
        ))}

      {role === 'owner' && (
        <label className="sp-field sp-check">
          <input type="checkbox" checked={!!conv.readOnly} data-testid="read-only-toggle" onChange={(e) => void changeReadOnly(conv, e.target.checked)} />
          <span><span className="label">Read-only</span> <span className="muted-text">Only you and admins can write here.</span></span>
        </label>
      )}

      {!slim && <div className="sp-toggles">
        {conv.globalKind !== 'general' && (
        <button
          type="button"
          className="btn ghost small"
          aria-pressed={conv.pinned}
          data-testid="panel-pin"
          onClick={() => void setPinnedChat(conv, !conv.pinned)}
        >
          {conv.pinned ? 'Unpin chat' : 'Pin chat'}
        </button>
        )}
        <button
          type="button"
          className="btn ghost small"
          aria-pressed={conv.archived}
          data-testid="panel-archive"
          onClick={() => void setArchivedChat(conv, !conv.archived)}
        >
          {conv.globalKind === 'general' ? (conv.archived ? 'Show #general' : 'Hide #general') : conv.archived ? 'Unarchive' : 'Archive'}
        </button>
        <button
          type="button"
          className="btn ghost small"
          aria-pressed={conv.muted}
          data-testid="panel-mute"
          onClick={() => void setMutedChat(conv, !conv.muted)}
        >
          {conv.muted ? 'Unmute' : 'Mute'}
        </button>
      </div>}
    </section>
  )
}

// ---------- DM ----------

function DmInfo({ conv, meId, children }: InfoProps) {
  const state = useAppState()
  const other = otherMember(conv, meId)
  const [profile, setProfile] = useState<{ user: UserProfile; mutualConversations: MutualConversation[] } | null>(null)
  const [busy, setBusy] = useState(false)

  const otherId = other?.id
  useEffect(() => {
    if (otherId === undefined) return
    let cancelled = false
    setProfile(null)
    api
      .userProfile(otherId)
      .then((res) => {
        if (!cancelled) setProfile(res)
      })
      .catch(() => {
        // The header still shows what the member list knows.
      })
    return () => {
      cancelled = true
    }
  }, [otherId])

  if (!other) return <div className="muted-text">This conversation has no other member.</div>

  const blocked = state.blockedIds.includes(other.id)
  const custom = other.customStatus ?? null
  const groups = (profile?.mutualConversations ?? []).filter((c) => c.type === 'group')

  const toggleBlock = async () => {
    if (!blocked) {
      const ok = await confirmDialog({
        title: `Block ${other.displayName}?`,
        body: 'They will not be able to message you.',
        confirmLabel: 'Block',
        danger: true,
      })
      if (!ok) return
    }
    setBusy(true)
    await setBlockedUser(other.id, !blocked)
    setBusy(false)
  }

  return (
    <div className="info-tab">
      <section className="sp-hero">
        {(profile?.user.bannerColor ?? other.bannerColor) && (
          <div className="sp-hero-banner" data-testid="panel-banner" style={bannerStyle(profile?.user.bannerColor ?? other.bannerColor)} aria-hidden="true" />
        )}
        <div className="avatar-wrap sp-hero-avatar">
          <Avatar name={other.displayName} color={other.avatarColor} url={other.avatarUrl} size={84} />
          <PresenceDot user={other} />
        </div>
        <div className="sp-hero-name" data-testid="panel-profile-name">{memberName(other)}</div>
        {other.nickname && <div className="muted-text">{other.displayName}</div>}
        <div className="muted-text">@{other.username}</div>
        <div className="sp-presence">{presenceLabel(other)}</div>
        {custom && (
          <div className="sp-custom" data-testid="panel-custom-status">
            {custom.emoji && <span aria-hidden="true">{custom.emoji} </span>}
            {custom.text}
          </div>
        )}
        {other.bio && <p className="sp-bio">{other.bio}</p>}
        {profile && (
          <div className="muted-text">
            Joined {new Date(profile.user.createdAt).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </div>
        )}
      </section>
      {children}

      <section className="sp-section" aria-label="In common">
        <div className="sp-section-title">{profile ? `${groups.length} group${groups.length === 1 ? '' : 's'} in common` : 'In common'}</div>
        {profile && groups.length === 0 && <div className="muted-text">No groups in common.</div>}
        {groups.map((g) => (
          <button key={g.id} type="button" className="pc-group" onClick={() => void actions.openConversation(g.id)}>
            {g.name ?? 'Group'}
          </button>
        ))}
      </section>

      <section className="sp-section" aria-label="Nickname">
        <button
          type="button"
          className="btn ghost small"
          data-testid="set-nickname"
          onClick={() => void promptNickname(conv, other, meId)}
        >
          Set nickname
        </button>
      </section>

      <section className="sp-section" aria-label="Privacy">
        <button
          type="button"
          className={blocked ? 'btn ghost small' : 'btn danger small'}
          data-testid="panel-block"
          disabled={busy}
          onClick={() => void toggleBlock()}
        >
          {blocked ? 'Unblock user' : 'Block user'}
        </button>
      </section>

      {!children && <ChatThemePicker conv={conv} />}

      <ChatSettings conv={conv} slim={!!children} />
    </div>
  )
}

// ---------- group ----------

/** Upload or remove a group's photo (group owner/admin; site staff for the suggestion box). */
function GroupPhotoControls({ conv }: { conv: Conversation }) {
  const [busy, setBusy] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const set = async (avatarUrl: string | null) => {
    setBusy(true)
    try {
      const { conversation } = await api.updateConversation(conv.id, { avatarUrl })
      actions.upsertConversation(conversation)
      toast.success(avatarUrl ? 'Group photo updated' : 'Group photo removed')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const pick = async (file: File | undefined) => {
    if (!file) return
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { toast.error('Choose a PNG, JPG, WebP or GIF image'); return }
    if (file.size > 2 * 1024 * 1024) { toast.error('Images can be up to 2 MB'); return }
    setBusy(true)
    try {
      const up = await api.upload(await compressImageForUpload(file, { maxSide: 512 })) // ---- media ---- strips metadata
      await set(up.url)
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
    }
  }
  return (
    <div className="group-photo-actions">
      <input ref={inputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden
        data-testid="group-photo-input" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = '' }} />
      <button type="button" className="btn small" data-testid="group-photo-change" disabled={busy} onClick={() => inputRef.current?.click()}>
        {busy ? 'Saving…' : conv.avatarUrl ? 'Change photo' : 'Add photo'}
      </button>
      {conv.avatarUrl && (
        <button type="button" className="btn small" data-testid="group-photo-remove" disabled={busy} onClick={() => void set(null)}>Remove</button>
      )}
    </div>
  )
}

function GroupInfo({ conv, meId, children }: InfoProps) {
  const myRole = useAppState().me?.role
  const isSiteStaff = myRole === 'owner' || myRole === 'admin'
  const canManage = canManageOf(conv)
  const avatar = convAvatar(conv, meId)
  const [leaving, setLeaving] = useState(false)

  const leave = async () => {
    const ok = await confirmDialog({
      title: 'Leave this group?',
      body: 'You will stop receiving its messages. An admin can add you back.',
      confirmLabel: 'Leave',
      danger: true,
    })
    if (!ok) return
    setLeaving(true)
    await leaveGroup(conv.id, meId, () => closePanel())
    setLeaving(false)
  }

  return (
    <div className="info-tab">
      <section className="sp-hero">
        <Avatar name={avatar.name} color={avatar.color} url={avatar.url} size={72} />
        {!conv.isGlobal && <GroupPhotoControls conv={conv} />}
        <div className="sp-hero-name" data-testid="panel-group-name">{conv.name ?? 'Group'}</div>
        {conv.members.length > 0 && <div className="muted-text">{conv.members.length} members</div>}
        {conv.topic && <p className="sp-bio">{conv.topic}</p>}
      </section>
      {children}

      <GroupDetails key={`${conv.id}-${conv.name}-${conv.topic}`} conv={conv} canManage={!conv.isGlobal} />

      {(!conv.isGlobal || conv.members.length > 0) && <MembersList conv={conv} meId={meId} canManage={canManage} />}

      <ChatSettings conv={conv} slim={!!children} />
      {!children && (!conv.isGlobal || isSiteStaff) && <ChatThemePicker conv={conv} />}


      {!conv.isGlobal && (
        <section className="sp-section">
          <button type="button" className="btn danger small" data-testid="group-leave" disabled={leaving} onClick={() => void leave()}>
            Leave group
          </button>
        </section>
      )}
    </div>
  )
}

/** Name and topic. Editable by owners and admins; read-only otherwise. */
export function GroupDetails({ conv, canManage }: { conv: Conversation; canManage: boolean }) {
  const [name, setName] = useState(conv.name ?? '')
  const [topic, setTopic] = useState(conv.topic ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!canManage) {
    return (
      <section className="sp-section" aria-label="Details">
        <div className="sp-section-title">Details</div>
        <div className="stack-tight">
          <div className="label">Name</div>
          <div>{conv.name}</div>
          {conv.topic && <div className="muted-text">{conv.topic}</div>}
        </div>
      </section>
    )
  }

  const saveName = async () => {
    const value = name.trim()
    if (!value || value === conv.name) return
    setBusy(true)
    setError(null)
    const ok = await runGroupChange(conv.id, () => api.updateConversation(conv.id, { name: value }))
    setBusy(false)
    if (!ok) setError('Could not rename the group.')
  }

  const saveTopic = async () => {
    if (topic.trim() === (conv.topic ?? '')) return
    setBusy(true)
    setError(null)
    const ok = await runGroupChange(conv.id, () => api.updateConversation(conv.id, { topic: topic.trim() }))
    setBusy(false)
    if (!ok) setError('Could not update the topic.')
  }

  return (
    <section className="sp-section" aria-label="Details">
      <div className="sp-section-title">Details</div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="field">
        <span className="label">Name</span>
        <div className="inline-form">
          <input
            className="input"
            data-testid="group-settings-name"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            className="btn"
            type="button"
            data-testid="group-settings-save-name"
            disabled={busy || !name.trim() || name.trim() === conv.name}
            onClick={() => void saveName()}
          >
            Save
          </button>
        </div>
      </div>
      <div className="field">
        <span className="label">Topic</span>
        <div className="inline-form">
          <textarea
            className="input"
            data-testid="group-settings-topic"
            rows={2}
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
          />
          <button
            className="btn"
            type="button"
            data-testid="group-settings-save-topic"
            disabled={busy || topic.trim() === (conv.topic ?? '')}
            onClick={() => void saveTopic()}
          >
            Save
          </button>
        </div>
      </div>
    </section>
  )
}

function presenceRank(m: Member): number {
  const s = presenceState(m)
  return s === 'online' ? 0 : s === 'away' || s === 'dnd' ? 1 : 2
}

function roleRank(m: Member): number {
  return m.role === 'owner' ? 0 : m.role === 'admin' ? 1 : 2
}

/** Members with roles and presence, a filter, add-people (anyone), and a per-row menu. */
export function MembersList({ conv, meId, canManage }: { conv: Conversation; meId: number; canManage: boolean }) {
  const [query, setQuery] = useState('')
  const [adding, setAdding] = useState(false)
  const [menu, setMenu] = useState<{ anchor: HTMLElement; member: Member } | null>(null)
  const search = useUserSearch()
  const memberIds = useMemo(() => conv.members.map((m) => m.id), [conv.members])

  const members = useMemo(() => {
    const q = query.trim().toLowerCase()
    return [...conv.members]
      .filter((m) => !q || m.displayName.toLowerCase().includes(q) || m.username.toLowerCase().includes(q) || (m.nickname ?? '').toLowerCase().includes(q))
      .sort((a, b) => roleRank(a) - roleRank(b) || presenceRank(a) - presenceRank(b) || memberName(a).localeCompare(memberName(b)))
  }, [conv.members, query])

  const addMember = async (userId: number) => {
    const ok = await runGroupChange(conv.id, () => api.addMembers(conv.id, [userId]))
    if (ok) search.setQuery('')
  }

  const removeMember = (m: Member) => removeGroupMember(conv, m)

  const menuItems = (m: Member, anchor: HTMLElement) => {
    const list: MenuItem[] = [
      {
        label: 'View profile',
        icon: 'users',
        testid: 'member-profile',
        onSelect: () => {
          const r = anchor.getBoundingClientRect()
          dispatchProfile({ userId: m.id, x: r.left, y: r.bottom + 6 })
        },
      },
      { label: m.nickname ? 'Change nickname' : 'Set nickname', icon: 'edit', testid: 'set-nickname', onSelect: () => void promptNickname(conv, m, meId) },
    ]
    if (canManage && canRemoveMember(conv, meId, m)) {
      list.push({ separator: true }, { label: 'Remove from group', icon: 'logout', danger: true, testid: 'member-remove', onSelect: () => void removeMember(m) })
    }
    return list
  }

  return (
    <section className="sp-section" aria-label="Members">
      <div className="sp-section-head">
        <div className="sp-section-title">Members · {conv.members.length}</div>
        <button
          type="button"
          className="btn ghost small"
          data-testid="panel-add-members"
          aria-expanded={adding}
          onClick={() => setAdding((v) => !v)}
        >
          {adding ? 'Done' : 'Add members'}
        </button>
      </div>

      {adding && (
        <div className="sp-add" data-testid="panel-add-section">
          <input
            className="input"
            data-testid="user-search-input"
            placeholder="Search people to add"
            aria-label="Search people to add"
            value={search.query}
            onChange={(e) => search.setQuery(e.target.value)}
          />
          <UserResults
            query={search.query}
            results={search.results}
            loading={search.loading}
            excludeIds={memberIds}
            onPick={(u) => void addMember(u.id)}
          />
        </div>
      )}

      <input
        className="input sp-filter"
        data-testid="panel-member-search"
        placeholder="Filter members"
        aria-label="Filter members"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />

      <ul className="member-list" data-testid="panel-member-list">
        {members.map((m) => (
          <li key={m.id} className="member-row" data-testid="panel-member" data-user-id={m.id}>
            <div className="avatar-wrap">
              <UserLink userId={m.id} name={m.displayName} variant="avatar" testid="panel-member-avatar">
                <Avatar name={m.displayName} color={m.avatarColor} url={m.avatarUrl} size={34} />
              </UserLink>
              <PresenceDot user={m} />
            </div>
            <div className="result-text">
              <div className={`result-name${nameColorProps(m).className ? ' cr-name' : ''}`} style={nameColorProps(m).style}>
                <UserLink userId={m.id} name={m.displayName} testid="panel-member-name">
                  {m.nickname ? (
                    <>
                      {m.nickname} <span className="member-nick-real">({m.displayName})</span>
                    </>
                  ) : (
                    m.displayName
                  )}
                </UserLink>
                {m.id === meId && <span className="muted-text"> (you)</span>}
                {/* ---- v4:CLIENT-ADMIN ---- */}
                <VerifiedTick verified={m.verified} />
                <RoleBadge role={m.userRole} />
                {/* ---- end v4:CLIENT-ADMIN ---- */}
                <CustomRoleBadges roles={m.customRoles} max={3} />
              </div>
              <div className="muted-text">@{m.username}</div>
            </div>
            {m.role !== 'member' && <span className="badge-role">{m.role}</span>}
            <IconButton
              label={`Options for ${m.displayName}`}
              testid="panel-member-menu"
              aria-haspopup="menu"
              aria-expanded={menu?.member.id === m.id}
              onClick={(e) => {
                const anchor = e.currentTarget
                setMenu((cur) => (cur?.member.id === m.id ? null : { anchor, member: m }))
              }}
            >
              <FIcon name="more" size={16} />
            </IconButton>
          </li>
        ))}
        {members.length === 0 && <li className="muted-text">No members match "{query.trim()}".</li>}
      </ul>

      {menu && <Menu anchor={menu.anchor} items={menuItems(menu.member, menu.anchor)} onClose={() => setMenu(null)} />}
    </section>
  )
}
