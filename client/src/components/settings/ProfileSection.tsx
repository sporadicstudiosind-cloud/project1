import { hasShop, openCredits } from '../../invite'
import { useEffect, useState, type FormEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import { adminApi } from '../../adminApi'
import type { Me, UserStatus } from '../../types'
import { presenceState } from '../../conv'
import { AvatarUploader } from '../AvatarUploader'
import { CustomStatusEditor } from './CustomStatusEditor'
import { BannerColorPicker } from './BannerColorPicker' // ---- prefs ----

/** Bio limit: 500 words (and a 4000-character safety cap, matching the server). */
export const BIO_MAX_WORDS = 500
export const BIO_MAX_CHARS = 4000
export const countWords = (s: string) => s.trim().split(/\s+/).filter(Boolean).length
export const DISPLAY_NAME_MAX = 40
// ---- v4:CLIENT-ADMIN ----
export const HANDLE_PATTERN = /^[a-zA-Z0-9_]{3,24}$/
// ---- end v4:CLIENT-ADMIN ----

const PRESENCE: { value: UserStatus; label: string; hint: string }[] = [
  { value: 'online', label: 'Online', hint: 'Others see a green dot.' },
  { value: 'away', label: 'Away', hint: 'Others see that you are away.' },
  { value: 'dnd', label: 'Do not disturb', hint: 'Others see that you prefer not to be interrupted.' },
  { value: 'invisible', label: 'Invisible', hint: 'Others see you as offline. You can still use SillyChat.' },
]

interface Notice {
  ok: boolean
  text: string
}

export function ProfileSection({ me }: { me: Me }) {
  const [displayName, setDisplayName] = useState(me.displayName)
  const [bio, setBio] = useState(me.bio)
  const [avatarColor, setAvatarColor] = useState(me.avatarColor)
  const [status, setStatus] = useState<UserStatus>(me.status)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [saving, setSaving] = useState(false)

  const name = displayName.trim()
  const dirty =
    name !== me.displayName || bio !== me.bio || avatarColor !== me.avatarColor || status !== me.status
  const canSave = dirty && !!name && !saving

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    if (countWords(bio) > BIO_MAX_WORDS) {
      setNotice({ ok: false, text: `Your bio can be at most ${BIO_MAX_WORDS} words.` })
      return
    }
    setSaving(true)
    setNotice(null)
    try {
      const { user } = await api.updateMe({ displayName: name, bio, avatarColor, status })
      setDisplayName(name)
      actions.applyUser(user)
      setNotice({ ok: true, text: 'Profile saved' })
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="settings-section-body">
      <h3 className="settings-h">Profile</h3>
      <AvatarUploader me={me} />
      {hasShop() && <button type="button" className="btn ghost small" data-testid="settings-effects" style={{ justifySelf: 'start' }} onClick={() => openCredits('shop')}>Add a picture effect</button>}
      <form className="stack" onSubmit={save} data-testid="settings-profile-form">
        <label className="field">
          <span className="label">Display name</span>
          <input
            className="input"
            data-testid="settings-displayname"
            maxLength={DISPLAY_NAME_MAX}
            value={displayName}
            readOnly={!!me.nameLocked}
            aria-describedby={me.nameLocked ? 'settings-name-locked' : undefined}
            onChange={(e) => {
              setDisplayName(e.target.value)
              setNotice(null)
            }}
          />
          {me.nameLocked && (
            <span id="settings-name-locked" className="field-hint" data-testid="settings-name-locked">
              Your name has been locked by staff.
            </span>
          )}
        </label>

        <label className="field">
          <span className="label">Bio</span>
          <textarea
            className="input"
            rows={4}
            maxLength={BIO_MAX_CHARS}
            value={bio}
            aria-describedby="settings-bio-count"
            onChange={(e) => {
              setBio(e.target.value)
              setNotice(null)
            }}
          />
          <span id="settings-bio-count" className="field-hint" data-testid="settings-bio-count">
            {countWords(bio)}/{BIO_MAX_WORDS} words
          </span>
        </label>

        <div className="settings-row">
          <label className="field">
            <span className="label">Avatar color</span>
            <input
              className="color-input"
              type="color"
              data-testid="settings-avatar-color"
              value={avatarColor}
              onChange={(e) => setAvatarColor(e.target.value)}
            />
          </label>
        </div>

        <fieldset className="settings-fieldset">
          <legend className="label">Presence</legend>
          <div className="presence-options" role="radiogroup" aria-label="Presence">
            {PRESENCE.map((p) => {
              const selected = status === p.value
              const state = presenceState({ online: p.value !== 'invisible', status: p.value })
              return (
                <label key={p.value} className={`presence-option${selected ? ' selected' : ''}`}>
                  <input
                    type="radio"
                    name="presence"
                    value={p.value}
                    checked={selected}
                    data-testid={`settings-status-${p.value}`}
                    onChange={() => setStatus(p.value)}
                  />
                  <span className={`presence-dot ${state}`} aria-hidden="true" />
                  <span className="presence-text">
                    <span>{p.label}</span>
                    <span className="field-hint">{p.hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        {notice && <div className={notice.ok ? 'notice-ok' : 'form-error'}>{notice.text}</div>}
        <div className="modal-foot">
          <button className="btn primary" type="submit" data-testid="settings-save" disabled={!canSave}>
            {saving ? 'Saving...' : 'Save profile'}
          </button>
        </div>
      </form>

      <div className="settings-block">
        <HandleForm me={me} />
      </div>

      <div className="settings-block">
        <BannerColorPicker me={me} />
      </div>

      <h4 className="settings-h2">Custom status</h4>
      <p className="muted-text">A short message and emoji shown next to your name. It clears itself when it expires.</p>
      <CustomStatusEditor me={me} />
    </div>
  )
}

// ---- v4:CLIENT-ADMIN ----
/** Changes the signed-in user's @handle (PATCH /api/users/me {username}). Off when the owner disabled handle changes. */
export function HandleForm({ me }: { me: Me }) {
  const [handle, setHandle] = useState(me.username)
  const [allowed, setAllowed] = useState(true)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    adminApi
      .meta()
      .then((m) => {
        if (!cancelled) setAllowed(m.allowUsernameChange !== false)
      })
      .catch(() => {
        // Keep the default; the server refuses a change it does not allow.
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => setHandle(me.username), [me.username])

  const value = handle.trim()
  const format = !HANDLE_PATTERN.test(value) ? 'Use 3–24 letters, numbers or underscores.' : null
  const dirty = value !== me.username
  const locked = !!me.nameLocked // ---- name holds ---- staff locked the name
  const canSave = allowed && !locked && dirty && !format && !saving

  const save = async (e: FormEvent) => {
    e.preventDefault()
    if (!canSave) return
    setSaving(true)
    setNotice(null)
    try {
      const { user } = await api.updateMe({ username: value })
      actions.applyUser(user)
      setNotice({ ok: true, text: `Your handle is now @${user.username}` })
    } catch (err) {
      const conflict = (err as { status?: number }).status === 409
      setNotice({ ok: false, text: conflict ? 'That @handle is already taken. Pick another.' : errorMessage(err) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className="stack" onSubmit={save} data-testid="settings-username-form">
      <h4 className="settings-h2">Handle</h4>
      <label className="field">
        <span className="label">@handle</span>
        <input
          className="input"
          data-testid="settings-username"
          maxLength={24}
          autoComplete="off"
          spellCheck={false}
          value={handle}
          disabled={!allowed}
          readOnly={locked}
          aria-describedby="settings-username-hint"
          aria-invalid={(!!format && dirty) || undefined}
          onChange={(e) => {
            setHandle(e.target.value)
            setNotice(null)
          }}
        />
        <span id="settings-username-hint" className="field-hint">
          {locked
            ? 'Your name has been locked by staff.'
            : allowed
            ? 'How others find and mention you. 3–24 letters, numbers or underscores. Unique, ignoring case.'
            : 'The owner has turned off @handle changes for members.'}
        </span>
        {dirty && format && <span className="form-error">{format}</span>}
      </label>
      {notice && <div className={notice.ok ? 'notice-ok' : 'form-error'} role={notice.ok ? 'status' : 'alert'}>{notice.text}</div>}
      <div className="modal-foot">
        <button className="btn" type="submit" data-testid="settings-username-save" disabled={!canSave}>
          {saving ? 'Saving...' : 'Change handle'}
        </button>
      </div>
    </form>
  )
}

// ---- end v4:CLIENT-ADMIN ----
