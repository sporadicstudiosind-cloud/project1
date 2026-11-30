import { useId, useState } from 'react'
import { confirmDialog } from '../../../ui'
import { askReason, Guard, Notice, useNotice } from '../shared'
import { useSafety } from '../access'
import { convApi, lacksPermission, type ConvActions, type ConvOverview } from './api'

const SLOW_PRESETS = [0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]
const slowLabel = (s: number) => (s === 0 ? 'Off' : s < 60 ? `${s} seconds` : s === 60 ? '1 minute' : s < 3600 ? `${s / 60} minutes` : '1 hour')

/**
 * Staff settings for one conversation. Rename, slow mode and clearing the group photo need manage_settings; deleting
 * also needs delete_messages from the base role and the typed phrase. Every change is audited server-side.
 */
export function SettingsPane({
  conversation,
  actions,
  deletePhrase,
  onChanged,
  onDeleted,
}: {
  conversation: ConvOverview['conversation']
  actions: ConvActions
  deletePhrase: string | null
  onChanged: (c: Partial<ConvOverview['conversation']>, actions: ConvActions) => void
  onDeleted: () => void
}) {
  const ids = useId()
  const policy = useSafety()
  const [name, setName] = useState(conversation.name ?? '')
  const [slow, setSlow] = useState(conversation.slowModeSeconds)
  const [typed, setTyped] = useState('')
  const [delReason, setDelReason] = useState('')
  const [busy, setBusy] = useState(false)
  const { notice, ok, fail, setNotice } = useNotice()

  const save = async (patch: { name?: string; slowModeSeconds?: number; clearPhoto?: true }, done: string) => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await convApi.update(conversation.id, patch)
      onChanged({ name: res.conversation.name, slowModeSeconds: res.conversation.slowModeSeconds, avatarUrl: res.conversation.avatarUrl }, res.actions)
      ok(res.changes.length ? done : 'Nothing changed')
    } catch (err) {
      fail(err)
    } finally {
      setBusy(false)
    }
  }

  const clearPhoto = async () => {
    const yes = await confirmDialog({ title: 'Clear the group photo?', body: 'Members see the group initials instead. The file itself stays in storage.', confirmLabel: 'Clear photo', danger: true })
    if (yes) await save({ clearPhoto: true }, 'Group photo cleared')
  }

  const remove = async () => {
    if (!deletePhrase || typed.trim() !== deletePhrase) return
    let reason = delReason.trim()
    if (policy.requireReason && reason.length < 3) {
      const entered = await askReason({ title: 'Why are you deleting this conversation?', confirmLabel: 'Delete conversation', required: true })
      if (entered === null) return
      reason = entered
    }
    const yes = await confirmDialog({
      title: 'Delete this conversation for everyone?',
      body: 'Every message and the member list are removed for good. Files stay in storage until cleaned up. This cannot be undone.',
      confirmLabel: 'Delete conversation',
      danger: true,
    })
    if (!yes) return
    setBusy(true)
    setNotice(null)
    try {
      await convApi.remove(conversation.id, typed.trim(), reason || undefined)
      onDeleted()
    } catch (err) {
      fail(err)
      setBusy(false)
    }
  }

  const nameChanged = name.trim() !== (conversation.name ?? '') && name.trim().length > 0
  return (
    <div className="an-view cv-settings" data-testid="admin-conversation-settings">
      <p className="an-note">
        Changes here apply for every member straight away and are recorded in the audit log.
      </p>
      <Notice notice={notice} />

      <section className="admin-panel" aria-labelledby={`${ids}-name-h`}>
        <h3 id={`${ids}-name-h`}>Name</h3>
        <form
          className="cv-form-row"
          onSubmit={(e) => {
            e.preventDefault()
            if (nameChanged) void save({ name: name.trim() }, 'Group renamed')
          }}
        >
          <label htmlFor={`${ids}-name`} className="sr-only">Group name</label>
          <input id={`${ids}-name`} className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} disabled={!!actions.rename} data-testid="admin-conversation-rename-input" />
          <Guard allowed={!actions.rename} reason={actions.rename}>
            <button type="submit" className="btn small primary" disabled={busy || !nameChanged} data-testid="admin-conversation-rename">Rename</button>
          </Guard>
        </form>
        {actions.rename && <p className="muted-text cv-why">{actions.rename}</p>}
      </section>

      <section className="admin-panel" aria-labelledby={`${ids}-slow-h`}>
        <h3 id={`${ids}-slow-h`}>Slow mode</h3>
        <form
          className="cv-form-row"
          onSubmit={(e) => {
            e.preventDefault()
            void save({ slowModeSeconds: slow }, slow ? `Slow mode set to ${slowLabel(slow)}` : 'Slow mode turned off')
          }}
        >
          <label htmlFor={`${ids}-slow`} className="sr-only">Time between messages</label>
          <select id={`${ids}-slow`} className="input" value={slow} onChange={(e) => setSlow(Number(e.target.value))} disabled={!!actions.slowMode}>
            {[...new Set([...SLOW_PRESETS, conversation.slowModeSeconds])].sort((a, b) => a - b).map((s) => <option key={s} value={s}>{slowLabel(s)}</option>)}
          </select>
          <Guard allowed={!actions.slowMode} reason={actions.slowMode}>
            <button type="submit" className="btn small primary" disabled={busy || slow === conversation.slowModeSeconds} data-testid="admin-conversation-slow-save">Save</button>
          </Guard>
        </form>
        <p className="muted-text cv-why">{actions.slowMode ?? 'Members wait this long between messages. Staff are not slowed down.'}</p>
      </section>

      <section className="admin-panel" aria-labelledby={`${ids}-photo-h`}>
        <h3 id={`${ids}-photo-h`}>Group photo</h3>
        <div className="cv-form-row">
          {conversation.avatarUrl ? <img className="cv-photo" src={conversation.avatarUrl} alt="Current group photo" /> : <span className="muted-text">No photo set.</span>}
          <Guard allowed={!actions.clearPhoto} reason={actions.clearPhoto}>
            <button type="button" className="btn small" disabled={busy} onClick={() => void clearPhoto()}>Clear photo</button>
          </Guard>
        </div>
      </section>

      {/* Deleting also needs delete_messages from the base role: without it the section is not rendered. */}
      {!lacksPermission(actions.delete) && (
      <section className="admin-panel cv-danger" aria-labelledby={`${ids}-del-h`}>
        <h3 id={`${ids}-del-h`}>Delete conversation</h3>
        {actions.delete ? (
          <p className="muted-text cv-why" data-testid="admin-conversation-delete-blocked">{actions.delete}</p>
        ) : (
          <form
            className="cv-delete-form"
            onSubmit={(e) => {
              e.preventDefault()
              void remove()
            }}
          >
            <p className="an-note">Deletes every message for everyone. To confirm, type <strong className="cv-phrase">{deletePhrase}</strong> below.</p>
            <label className="an-field" htmlFor={`${ids}-confirm`}>Confirmation
              <input id={`${ids}-confirm`} className="input" autoComplete="off" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} data-testid="admin-conversation-delete-confirm" />
            </label>
            <label className="an-field" htmlFor={`${ids}-reason`}>Reason{policy.requireReason ? ' (required, at least 3 characters)' : ' (optional)'}
              <input id={`${ids}-reason`} className="input" maxLength={300} value={delReason} onChange={(e) => setDelReason(e.target.value)} />
            </label>
            <div>
              <button type="submit" className="btn small danger" disabled={busy || typed.trim() !== deletePhrase} data-testid="admin-conversation-delete">
                Delete conversation
              </button>
            </div>
          </form>
        )}
      </section>
      )}
    </div>
  )
}
