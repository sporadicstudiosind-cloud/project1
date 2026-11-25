// ---- emoji ---- Admin card: upload and remove custom server emoji (POST/DELETE /api/admin/emoji).
import { useState, type FormEvent } from 'react'
import { errorMessage, req } from '../../api'
import { refreshCustomEmoji, useCustomEmoji, CustomEmojiImg } from '../../customEmoji'
import type { Me } from '../../types'
import { can } from './access'

const MAX_BYTES = 256 * 1024
const SHORTCODE_RE = /^[a-z0-9_]{2,32}$/

export function CustomEmojiAdmin({ me }: { me: Me }) {
  const emoji = useCustomEmoji()
  const [shortcode, setShortcode] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const allowed = can(me, 'manage_settings')

  const upload = async (e: FormEvent) => {
    e.preventDefault()
    const code = shortcode.trim().toLowerCase()
    setError(null)
    setNotice(null)
    if (!SHORTCODE_RE.test(code)) return setError('Shortcode: 2 to 32 lowercase letters, digits or underscores')
    if (!file) return setError('Choose a PNG, GIF or WebP image')
    if (file.size > MAX_BYTES) return setError('Image is too large (max 256 KB)')
    const fd = new FormData()
    fd.append('file', file)
    fd.append('shortcode', code)
    setBusy(true)
    try {
      await req('POST', '/admin/emoji', fd)
      setShortcode('')
      setFile(null)
      setNotice(`Added :${code}:`)
      await refreshCustomEmoji()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (code: string) => {
    setError(null)
    try {
      await req('DELETE', `/admin/emoji/${encodeURIComponent(code)}`)
      await refreshCustomEmoji()
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <section id="settings-emoji" className="admin-panel settings-section custom-emoji-admin" aria-labelledby="settings-emoji-title" data-testid="admin-custom-emoji">
      <h3 id="settings-emoji-title">Custom emoji</h3>
      {allowed && (
        <form className="ce-form" onSubmit={upload}>
          <label>
            Shortcode
            <input
              type="text"
              value={shortcode}
              placeholder="party_parrot"
              data-testid="custom-emoji-shortcode"
              onChange={(e) => setShortcode(e.target.value)}
            />
          </label>
          <label>
            Image
            <input
              type="file"
              accept="image/png,image/gif,image/webp"
              data-testid="custom-emoji-file"
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </label>
          <button type="submit" className="btn primary" data-testid="custom-emoji-upload" disabled={busy}>
            {busy ? 'Uploading...' : 'Upload'}
          </button>
        </form>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {notice && <p className="muted-text" role="status">{notice}</p>}
      {emoji.length === 0 ? (
        <p className="muted-text">No custom emoji yet.</p>
      ) : (
        <div className="ce-grid" data-testid="custom-emoji-grid">
          {emoji.map((e) => (
            <div key={e.shortcode} className="ce-item" data-testid="custom-emoji-item">
              <CustomEmojiImg shortcode={e.shortcode} />
              <span className="ce-name">:{e.shortcode}:</span>
              {allowed && (
                <button type="button" className="btn small ghost danger" onClick={() => void remove(e.shortcode)}>
                  Delete
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
