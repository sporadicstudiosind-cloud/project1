import { useRef, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import type { Me } from '../types'
import { Avatar } from './Avatar'
import './features.css'

const MAX_BYTES = 2 * 1024 * 1024
const SIDE_PX = 256

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

/** Center-crops the image to a square and downscales it to SIDE_PX, as webp (png if webp is unsupported). */
export async function downscaleAvatar(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }) // canvas re-encode below drops all EXIF/GPS
  try {
    const side = Math.min(bitmap.width, bitmap.height)
    const sx = (bitmap.width - side) / 2
    const sy = (bitmap.height - side) / 2
    const canvas = document.createElement('canvas')
    canvas.width = SIDE_PX
    canvas.height = SIDE_PX
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Could not process the image')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, SIDE_PX, SIDE_PX)
    const webp = await toBlob(canvas, 'image/webp', 0.9)
    if (webp && webp.type === 'image/webp') return webp
    const png = await toBlob(canvas, 'image/png')
    if (!png) throw new Error('Could not process the image')
    return png
  } finally {
    bitmap.close()
  }
}

/** Settings control for the profile photo: upload (downscaled client-side) or remove. */
export function AvatarUploader({ me }: { me: Me }) {
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (!file.type.startsWith('image/')) {
      setNotice({ ok: false, text: 'Choose an image file' })
      return
    }
    if (file.size > MAX_BYTES) {
      setNotice({ ok: false, text: 'Images must be 2 MB or smaller' })
      return
    }
    setBusy(true)
    setNotice(null)
    try {
      const blob = await downscaleAvatar(file)
      const ext = blob.type === 'image/webp' ? 'webp' : 'png'
      const uploaded = await api.upload(new File([blob], `avatar.${ext}`, { type: blob.type }))
      const { user } = await api.updateMe({ avatarUrl: uploaded.url })
      actions.applyUser(user)
      setNotice({ ok: true, text: 'Photo updated' })
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const removePhoto = async () => {
    setBusy(true)
    setNotice(null)
    try {
      const { user } = await api.updateMe({ avatarUrl: null })
      actions.applyUser(user)
      setNotice({ ok: true, text: 'Photo removed' })
    } catch (err) {
      setNotice({ ok: false, text: errorMessage(err) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="avatar-upload-row">
      <Avatar name={me.displayName} color={me.avatarColor} url={me.avatarUrl} size={64} />
      <div className="avatar-upload-actions">
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          data-testid="avatar-upload"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
        <div className="avatar-upload-buttons">
          <button type="button" className="btn small" disabled={busy} onClick={() => fileRef.current?.click()}>
            Upload photo
          </button>
          {me.avatarUrl && (
            <button type="button" className="btn small ghost" data-testid="avatar-remove" disabled={busy} onClick={() => void removePhoto()}>
              Remove photo
            </button>
          )}
        </div>
        <span className="muted-text">JPG, PNG, WebP or GIF, up to 2 MB.</span>
        {notice && <span className={notice.ok ? 'notice-ok' : 'form-error'}>{notice.text}</span>}
      </div>
    </div>
  )
}
