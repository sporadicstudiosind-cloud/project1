import { useState, type FormEvent } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { applyTheme, currentTheme, type Theme } from '../theme'
import type { Me, UserStatus } from '../types'
import { Icon } from './Icon'
import { Modal } from './Modal'
import { ReadReceiptsSetting } from './ReadReceiptsSetting'
import { AvatarUploader } from './AvatarUploader'
import { BlockedUsers } from './BlockedUsers'

const STATUSES: { value: UserStatus; label: string }[] = [
  { value: 'online', label: 'Online' },
  { value: 'away', label: 'Away' },
  { value: 'dnd', label: 'Do not disturb' },
  { value: 'invisible', label: 'Invisible' },
]

interface Notice {
  ok: boolean
  text: string
}

export function SettingsModal({ me, onClose }: { me: Me; onClose: () => void }) {
  const [displayName, setDisplayName] = useState(me.displayName)
  const [bio, setBio] = useState(me.bio)
  const [avatarColor, setAvatarColor] = useState(me.avatarColor)
  const [status, setStatus] = useState<UserStatus>(me.status)
  const [profileNotice, setProfileNotice] = useState<Notice | null>(null)
  const [savingProfile, setSavingProfile] = useState(false)

  const [theme, setTheme] = useState<Theme>(currentTheme)

  const [currentPw, setCurrentPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [pwNotice, setPwNotice] = useState<Notice | null>(null)

  const [deletePw, setDeletePw] = useState('')
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const saveProfile = async (e: FormEvent) => {
    e.preventDefault()
    const name = displayName.trim()
    if (!name) return
    setSavingProfile(true)
    setProfileNotice(null)
    try {
      const { user } = await api.updateMe({ displayName: name, bio, avatarColor, status })
      actions.applyUser(user)
      setProfileNotice({ ok: true, text: 'Profile saved' })
    } catch (err) {
      setProfileNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setSavingProfile(false)
    }
  }

  const changePassword = async (e: FormEvent) => {
    e.preventDefault()
    setPwNotice(null)
    try {
      await api.changePassword(currentPw, newPw)
      setCurrentPw('')
      setNewPw('')
      setPwNotice({ ok: true, text: 'Password changed' })
    } catch (err) {
      setPwNotice({ ok: false, text: errorMessage(err) })
    }
  }

  const deleteAccount = async () => {
    if (!deletePw) return
    if (!window.confirm('Delete your account and everything tied to it? This cannot be undone.')) return
    setDeleteError(null)
    try {
      await api.deleteAccount(deletePw)
      actions.clearSession()
      onClose()
    } catch (err) {
      setDeleteError(errorMessage(err))
    }
  }

  const logout = async () => {
    await actions.logout()
    onClose()
  }

  const toggleTheme = () => {
    const next: Theme = theme === 'dark' ? 'light' : 'dark'
    applyTheme(next)
    setTheme(next)
  }

  return (
    <Modal title="Settings" onClose={onClose}>
      <form className="stack" onSubmit={saveProfile}>
        <div className="section-title">Profile</div>
        <AvatarUploader me={me} />
        <label className="field">
          <span className="label">Display name</span>
          <input
            className="input"
            data-testid="settings-displayname"
            maxLength={40}
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="label">Bio</span>
          <textarea className="input" rows={2} maxLength={280} value={bio} onChange={(e) => setBio(e.target.value)} />
        </label>
        <div className="row-2">
          <label className="field">
            <span className="label">Avatar color</span>
            <input
              className="color-input"
              type="color"
              value={avatarColor}
              onChange={(e) => setAvatarColor(e.target.value)}
            />
          </label>
          <label className="field grow">
            <span className="label">Status</span>
            <select className="input" value={status} onChange={(e) => setStatus(e.target.value as UserStatus)}>
              {STATUSES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
        </div>
        {profileNotice && <div className={profileNotice.ok ? 'notice-ok' : 'form-error'}>{profileNotice.text}</div>}
        <div className="modal-foot">
          <button className="btn primary" type="submit" data-testid="settings-save" disabled={savingProfile || !displayName.trim()}>
            Save profile
          </button>
        </div>
      </form>

      <div className="section-title">Appearance</div>
      <div className="row-between">
        <span>{theme === 'dark' ? 'Dark theme' : 'Light theme'}</span>
        <button className="btn" type="button" data-testid="theme-toggle" onClick={toggleTheme}>
          <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={16} />
          Switch to {theme === 'dark' ? 'light' : 'dark'}
        </button>
      </div>

      <div className="section-title">Password</div>
      <form className="stack" onSubmit={changePassword}>
        <label className="field">
          <span className="label">Current password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={currentPw}
            onChange={(e) => setCurrentPw(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="label">New password</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
          />
        </label>
        {pwNotice && <div className={pwNotice.ok ? 'notice-ok' : 'form-error'}>{pwNotice.text}</div>}
        <div className="modal-foot">
          <button className="btn" type="submit" disabled={!currentPw || newPw.length < 8}>
            Change password
          </button>
        </div>
      </form>

      <div className="section-title">Privacy</div>
      <ReadReceiptsSetting me={me} />

      <BlockedUsers />

      <div className="section-title">Danger zone</div>
      <div className="stack-tight">
        <label className="field">
          <span className="label">Confirm with your password to delete your account</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={deletePw}
            onChange={(e) => setDeletePw(e.target.value)}
          />
        </label>
        {deleteError && <div className="form-error">{deleteError}</div>}
        <div className="row-between">
          <button className="btn danger" type="button" disabled={!deletePw} onClick={() => void deleteAccount()}>
            Delete account
          </button>
          <button className="btn" type="button" data-testid="logout-button" onClick={() => void logout()}>
            <Icon name="logout" size={16} />
            Log out
          </button>
        </div>
      </div>
    </Modal>
  )
}
