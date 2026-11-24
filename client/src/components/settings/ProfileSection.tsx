import { useState, type FormEvent } from 'react'
import { actions } from '../../actions'
import { api, errorMessage } from '../../api'
import type { Me, UserStatus } from '../../types'
import { presenceState } from '../../conv'
import { AvatarUploader } from '../AvatarUploader'
import { CustomStatusEditor } from './CustomStatusEditor'

export const BIO_MAX = 280
export const DISPLAY_NAME_MAX = 40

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

      <form className="stack" onSubmit={save} data-testid="settings-profile-form">
        <label className="field">
          <span className="label">Display name</span>
          <input
            className="input"
            data-testid="settings-displayname"
            maxLength={DISPLAY_NAME_MAX}
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value)
              setNotice(null)
            }}
          />
        </label>

        <label className="field">
          <span className="label">Bio</span>
          <textarea
            className="input"
            rows={2}
            maxLength={BIO_MAX}
            value={bio}
            aria-describedby="settings-bio-count"
            onChange={(e) => {
              setBio(e.target.value)
              setNotice(null)
            }}
          />
          <span id="settings-bio-count" className="field-hint" data-testid="settings-bio-count">
            {bio.length}/{BIO_MAX}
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

      <h4 className="settings-h2">Custom status</h4>
      <p className="muted-text">A short message and emoji shown next to your name. It clears itself when it expires.</p>
      <CustomStatusEditor me={me} />
    </div>
  )
}
