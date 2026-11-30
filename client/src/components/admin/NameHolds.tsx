import { useEffect, useState } from 'react'
import { errorMessage, req } from '../../api'
import { confirmDialog, toast } from '../../ui'
import type { AdminUser, Flag, Me } from '../../types'
import { can, canActOn } from './access'

// ---- name holds ---- (server name-holds.js) Admin pieces for name holds and name locks:
//   NameHoldSection  user drawer: approve / reset a held name (review_flags), lock / unlock the name (lock_names)
//   NameScanButton   Users toolbar, owner only: "Scan existing names" in batches of 25 (one request per batch)
//   NameFlagExtras   moderation queue: a name flag's note and its Reset name button
// Real names of held accounts are shown here only (staff views).

type HeldUser = AdminUser & { nameHeldAt?: number | null; nameHeldReason?: string | null; nameLocked?: boolean }

export const isNameFlag = (f: Pick<Flag, 'categories' | 'model'>) => f.categories.includes('name') && (f.model ?? '').startsWith('name-check')

async function approveName(userId: number) {
  await req('POST', `/admin/users/${userId}/name-hold/approve`)
  toast.success('Name approved. The account is visible again.')
}
async function resetName(userId: number, label: string) {
  const ok = await confirmDialog({
    title: 'Reset this name?',
    body: `${label} gets a neutral display name and @handle (User <id>, @user<id>). They can pick a new one afterwards unless their name is locked.`,
    confirmLabel: 'Reset name',
  })
  if (!ok) return false
  await req('POST', `/admin/users/${userId}/name-hold/reset`)
  toast.success('Name reset. The account is visible again.')
  return true
}

/** User drawer section. Renders nothing for staff who can use none of it. */
export function NameHoldSection({ me, user, onChanged }: { me: Me; user: HeldUser; onChanged: () => void }) {
  const [busy, setBusy] = useState(false)
  const reach = me.role === 'owner' || canActOn(me, user)
  const canReview = can(me, 'review_flags') && reach
  const canLock = can(me, 'lock_names') && reach
  const held = user.nameHeldAt != null
  if (!held && !canLock && !user.nameLocked) return null

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await fn()
      onChanged()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const setLock = (locked: boolean) => run(async () => {
    await req('POST', `/admin/users/${user.id}/name-lock`, { locked })
    toast.success(locked ? 'Name locked' : 'Name unlocked')
  })

  return (
    <section className="drawer-section" aria-label="Name" data-testid="admin-name-hold">
      <h4>Name</h4>
      {held && (
        <p className="muted-text" data-testid="admin-name-held">
          <span className="status-chip suspended">Hidden name</span> Hidden from everyone since {new Date(user.nameHeldAt!).toLocaleString()}
          {user.nameHeldReason ? ` (${user.nameHeldReason})` : ''}. They can only rename themselves until the name passes.
          {user.nameLocked ? ' Their name is locked, so staff must reset it.' : ''}
        </p>
      )}
      {user.nameLocked && <p className="muted-text" data-testid="admin-name-locked">Name locked: they cannot change their display name or @handle.</p>}
      <div className="btn-row">
        {held && canReview && (
          <>
            <button type="button" className="btn small" data-testid="admin-name-approve" disabled={busy} onClick={() => void run(() => approveName(user.id))}>
              Approve name
            </button>
            <button type="button" className="btn small danger" data-testid="admin-name-reset" disabled={busy} onClick={() => void run(() => resetName(user.id, user.displayName))}>
              Reset name
            </button>
          </>
        )}
        {canLock && (
          <button type="button" className="btn small" data-testid="admin-name-lock" disabled={busy} onClick={() => void setLock(!user.nameLocked)}>
            {user.nameLocked ? 'Unlock name' : 'Lock name'}
          </button>
        )}
      </div>
    </section>
  )
}

interface ScanResult { checked: number; held: number; aiChecked: boolean; nextCursor: number | null; remaining: number }

/** Owner only. Checks every account's names in batches of 25 (respects the free AI quota: one AI request per batch). */
export function NameScanButton({ me, onDone }: { me: Me; onDone: () => void }) {
  const [progress, setProgress] = useState<string | null>(null)
  if (me.role !== 'owner') return null

  const scan = async () => {
    const ok = await confirmDialog({
      title: 'Scan existing names?',
      body: 'Every account’s display name and @handle is checked with the word filter and, when AI moderation is on, the AI (one AI request per 25 accounts). Accounts that fail are hidden until they rename, and appear in the moderation queue.',
      confirmLabel: 'Scan names',
    })
    if (!ok) return
    let cursor: number | null = 0
    let checked = 0
    let held = 0
    let aiSkipped = false
    try {
      while (cursor != null) {
        setProgress(`Checked ${checked}...`)
        const r: ScanResult = await req<ScanResult>('POST', '/admin/name-holds/scan', { cursor })
        checked += r.checked
        held += r.held
        if (!r.aiChecked) aiSkipped = true
        cursor = r.nextCursor
      }
      toast.success(`Checked ${checked} account${checked === 1 ? '' : 's'}: ${held} hidden.${aiSkipped ? ' The AI was unavailable for some, so only the word filter checked those.' : ''}`)
      onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setProgress(null)
    }
  }

  return (
    <button type="button" className="btn small" data-testid="admin-name-scan" disabled={progress != null} onClick={() => void scan()}>
      {progress ?? 'Scan existing names'}
    </button>
  )
}

/** Moderation queue: what a name flag means, plus Reset name. Dismiss approves the name; Uphold keeps it hidden. */
export function NameFlagExtras({ flag, onDone }: { flag: Flag; onDone: () => void }) {
  const [busy, setBusy] = useState(false)
  if (!isNameFlag(flag)) return null
  const reset = async () => {
    setBusy(true)
    try {
      if (await resetName(flag.user.id, flag.user.displayName)) onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="flag-meta" data-testid="admin-flag-name">
      <span className="muted-text">Account name. Dismiss approves it and shows the account again; Uphold keeps it hidden until they rename.</span>
      {flag.status === 'open' && (
        <button type="button" className="btn small" data-testid="admin-flag-name-reset" disabled={busy} onClick={() => void reset()}>
          Reset name
        </button>
      )}
    </div>
  )
}

/** AI moderation settings: whether the AI also checks account names (on register, rename and scans). manage_ai. */
export function NameAiCheckToggle({ me }: { me: Me }) {
  const [on, setOn] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const editable = can(me, 'manage_ai')
  useEffect(() => {
    if (!editable) return
    req<{ name_ai_check?: boolean }>('GET', '/admin/settings').then((s) => setOn(s.name_ai_check !== false)).catch((e: Error) => setError(e.message))
  }, [editable])
  if (!editable) return null
  const save = async (next: boolean) => {
    setError(null)
    setOn(next)
    try { await req('PATCH', '/admin/settings', { name_ai_check: next }) } catch (e) { setOn(!next); setError(errorMessage(e)) }
  }
  return (
    <div className="field" data-testid="admin-name-ai-check">
      {on !== null && (
        <label className="toggle-row">
          <input type="checkbox" checked={on} data-testid="admin-name-ai-check-toggle" onChange={(e) => void save(e.target.checked)} />
          <span>Also check usernames and display names with the AI (one request per sign-up or rename; the word filter always checks names)</span>
        </label>
      )}
      {error && <div className="form-error" role="alert">{error}</div>}
    </div>
  )
}
