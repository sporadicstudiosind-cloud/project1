import { useEffect, useState } from 'react'
import { announceApi, type AnnouncementItem, type PublicNotice } from '../../announce'
import { errorMessage } from '../../api'
import { confirmDialog, toast } from '../../ui'
import { AnnounceCard } from './AnnounceCard'

const TITLE_MAX = 120
const BODY_MAX = 4000
const PROMPT_MAX = 200
const NOTICE_MAX = 300

/**
 * Admin Announcements page for staff with `broadcast`: post a new announcement (title, body, optional reply box),
 * the login-page notice switch, and the recent posts with their replies and delete.
 */
export function AnnouncementsAdmin() {
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [askReply, setAskReply] = useState(false)
  const [replyPrompt, setReplyPrompt] = useState('')
  const [posting, setPosting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [recent, setRecent] = useState<AnnouncementItem[]>([])

  const [notice, setNotice] = useState<PublicNotice>({ text: '', on: false })
  const [noticeBusy, setNoticeBusy] = useState(false)
  const [noticeError, setNoticeError] = useState<string | null>(null)

  useEffect(() => {
    announceApi.list().then((p) => setRecent(p.items)).catch(() => setRecent([]))
    announceApi.publicNotice().then(setNotice).catch(() => {
      // Keep the defaults (off) when the notice cannot be read.
    })
  }, [])

  const post = async () => {
    if (!title.trim() || posting) return
    setPosting(true)
    setError(null)
    try {
      const res = await announceApi.post({
        title: title.trim(),
        body: body.trim(),
        askReply,
        replyPrompt: askReply ? replyPrompt.trim() || undefined : undefined,
      })
      setRecent((prev) => [res.announcement, ...prev])
      setTitle('')
      setBody('')
      setAskReply(false)
      setReplyPrompt('')
      toast.success('Announcement posted. It is live for everyone online.', { duration: 4000 })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPosting(false)
    }
  }

  const remove = async (id: number) => {
    const ok = await confirmDialog({ title: 'Delete this announcement?', body: 'People will no longer see it in the feed.', confirmLabel: 'Delete', danger: true })
    if (!ok) return
    try {
      await announceApi.remove(id)
      setRecent((prev) => prev.filter((x) => x.id !== id))
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const saveNotice = async () => {
    if (noticeBusy) return
    setNoticeBusy(true)
    setNoticeError(null)
    try {
      setNotice(await announceApi.setPublicNotice({ text: notice.text.trim(), on: notice.on }))
    } catch (err) {
      setNoticeError(errorMessage(err))
    } finally {
      setNoticeBusy(false)
    }
  }

  return (
    <>
      <section className="admin-panel settings-section announce-admin" data-testid="announcements-admin">
        <h3>New announcement</h3>
        <p className="muted-text">Posting also shows the title in the top banner. Line breaks and links are kept.</p>
        <label className="field">
          <span className="label">Title</span>
          <input className="input" maxLength={TITLE_MAX} value={title} data-testid="announce-title" onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">Body</span>
          <textarea className="input" rows={4} maxLength={BODY_MAX} value={body} data-testid="announce-body" onChange={(e) => setBody(e.target.value)} />
        </label>
        <label className="field-row">
          <input type="checkbox" className="switch" checked={askReply} data-testid="announce-ask" onChange={(e) => setAskReply(e.target.checked)} />
          <span>Ask people to reply</span>
        </label>
        {askReply && (
          <label className="field">
            <span className="label">Reply prompt</span>
            <input
              className="input"
              maxLength={PROMPT_MAX}
              placeholder="Who are you? Reply with your name and grade"
              value={replyPrompt}
              data-testid="announce-prompt"
              onChange={(e) => setReplyPrompt(e.target.value)}
            />
          </label>
        )}
        {error && <div className="form-error" role="alert">{error}</div>}
        <button type="button" className="btn primary" data-testid="announce-post" disabled={posting || !title.trim()} onClick={post}>
          {posting ? 'Posting...' : 'Post announcement'}
        </button>
      </section>

      <section className="admin-panel settings-section" data-testid="public-notice-admin">
        <h3>Show on the login page</h3>
        <p className="muted-text">
          A short note above the sign-in form. It is stored apart from the database, so it still shows while the database is down.
        </p>
        <label className="field-row">
          <input
            type="checkbox"
            className="switch"
            checked={notice.on}
            data-testid="public-notice-on"
            onChange={(e) => setNotice({ ...notice, on: e.target.checked })}
          />
          <span>{notice.on ? 'On' : 'Off'}</span>
        </label>
        <label className="field">
          <span className="label">Text</span>
          <input
            className="input"
            maxLength={NOTICE_MAX}
            value={notice.text}
            data-testid="public-notice-text"
            onChange={(e) => setNotice({ ...notice, text: e.target.value })}
          />
        </label>
        {noticeError && <div className="form-error" role="alert">{noticeError}</div>}
        <button type="button" className="btn" data-testid="public-notice-save" disabled={noticeBusy} onClick={saveNotice}>
          {noticeBusy ? 'Saving...' : 'Save login notice'}
        </button>
      </section>

      <section className="admin-panel settings-section" data-testid="announcements-recent">
        <h3>Recent announcements</h3>
        {recent.length === 0 && <p className="muted-text">Nothing posted yet.</p>}
        <div className="stack">
          {recent.map((item) => (
            <AnnounceCard
              key={item.id}
              item={item}
              canBroadcast
              showReplyBox={false}
              onChange={(next) => setRecent((prev) => prev.map((x) => (x.id === next.id ? next : x)))}
              onDelete={remove}
            />
          ))}
        </div>
      </section>
    </>
  )
}
