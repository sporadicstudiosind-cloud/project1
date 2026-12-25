import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Avatar, Button, Input } from '../../../ds'
import { adminApi, adminUx2Api } from '../../../adminApi'
import { errorMessage } from '../../../api'
import { can, useSafety } from '../../../components/admin/access'
import { anyDismiss, canDismiss, queueApi, TYPE_LABEL, type QueueFlag, type QueueGroup, type QueuePage, type QueueQuery, type QueueType } from '../../../components/admin/queue/api'
import { NameFlagExtras } from '../../../components/admin/NameHolds'
import { requestTranscriptFocus } from '../../../components/admin/ux2/transcriptFocus'
import { onFlagEvent } from '../../../modstate'
import { requestSpectate } from '../../../spectate'
import type { FlagStatus, Me, Message, Severity } from '../../../types'
import { Chip, Problem, ago, fmtTime, useConfirm, useRun } from '../kit'

// One inbox: reports, AI / word-filter / image flags, hidden messages (upheld) and name approvals (name holds).

const VIEWS: { key: string; label: string; status: FlagStatus | 'all' }[] = [
  { key: 'open', label: 'Needs review', status: 'open' },
  { key: 'hidden', label: 'Hidden', status: 'upheld' },
  { key: 'dismissed', label: 'Dismissed', status: 'dismissed' },
  { key: 'all', label: 'Everything', status: 'all' },
]
const TYPES: { key: QueueType | 'all'; label: string }[] = [
  { key: 'all', label: 'All kinds' }, { key: 'report', label: 'Reports' }, { key: 'ai', label: 'AI flags' }, { key: 'filter', label: 'Word filter' },
  { key: 'image', label: 'Images' }, { key: 'name', label: 'Name approvals' },
]
const SUSPEND = [{ label: '1 hour', ms: 3600e3 }, { label: '24 hours', ms: 864e5 }, { label: '3 days', ms: 3 * 864e5 }, { label: '7 days', ms: 7 * 864e5 }]
const PRESETS = ['Spam', 'Harassment', 'Hate speech', 'Explicit content', 'Repeated rule breaking']
const BULK_MAX = 100
type Panel = 'warn' | 'suspend' | 'ban'
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
const tone = (s: Severity): 'danger' | 'warn' | 'neutral' => (s === 'high' ? 'danger' : s === 'medium' ? 'warn' : 'neutral')
const chunks = <T,>(a: T[], n: number): T[][] => { const o: T[][] = []; for (let i = 0; i < a.length; i += n) o.push(a.slice(i, i + n)); return o }

let saved: QueueQuery = { status: 'open', type: 'all', severity: 'all', category: 'all', sort: 'newest', group: 'author', page: 1 }

export function Reports({ me, onOpenUser, onOpenChat }: { me: Me; onOpenUser?: (id: number) => void; onOpenChat?: (id: number) => void }) {
  const policy = useSafety()
  const { ask, node } = useConfirm()
  const { run } = useRun()
  const [query, setQ] = useState<QueueQuery>(saved)
  const [data, setData] = useState<QueuePage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [cursor, setCursor] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [panel, setPanel] = useState<{ key: string; kind: Panel } | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const seq = useRef(0)
  const keyRef = useRef<string | null>(null)

  const setQuery = (p: Partial<QueueQuery>) => { const n = { ...query, page: 1, ...p }; saved = n; setQ(n); setPicked(new Set()); setCursor(0); keyRef.current = null }
  const load = useCallback(() => {
    const mine = ++seq.current
    queueApi.list(query).then((page) => {
      if (mine !== seq.current) return
      setData(page); setError(null)
      const at = keyRef.current ? page.groups.findIndex((g) => g.key === keyRef.current) : -1
      setCursor((c) => (at >= 0 ? at : Math.min(c, Math.max(0, page.groups.length - 1))))
      setPicked((cur) => new Set([...cur].filter((k) => page.groups.some((g) => g.key === k))))
    }).catch((e) => { if (mine === seq.current) setError(errorMessage(e)) })
  }, [query])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const off = onFlagEvent(() => { clearTimeout(t); t = setTimeout(load, 500) })
    return () => { clearTimeout(t); off() }
  }, [load])

  const groups = useMemo(() => data?.groups ?? [], [data])
  const current = groups[cursor] as QueueGroup | undefined
  useEffect(() => { keyRef.current = current?.key ?? null }, [current?.key])
  const reviewOpen = query.status === 'open'
  const canSpectate = !!data?.canSpectate && can(me, 'spectate_conversations')

  const drop = (keys: string[]) => {
    if (reviewOpen && keys.length) {
      setData((d) => (d ? { ...d, groups: d.groups.filter((g) => !keys.includes(g.key)), total: Math.max(0, d.total - keys.length) } : d))
      setPicked((c) => new Set([...c].filter((k) => !keys.includes(k))))
      keyRef.current = null
    }
    load()
  }
  const guarded = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true)
    try { await fn() } catch (e) { await run(() => Promise.reject(e)); load() } finally { busyRef.current = false; setBusy(false) }
  }
  const review = async (ids: number[], action: 'dismiss' | 'uphold') => {
    if (ids.length === 1) await adminApi.reviewFlag(ids[0], action)
    else for (const part of chunks(ids, BULK_MAX)) await adminUx2Api.bulkReviewFlags(part, action)
  }
  const openIds = (g: QueueGroup) => (reviewOpen ? g.flagIds : g.flags.filter((f) => f.status === 'open').map((f) => f.id))

  const dismissGroup = (g: QueueGroup) => void guarded(async () => { const ids = openIds(g); if (!ids.length || !anyDismiss(g, me.id)) return; await review(ids, 'dismiss'); drop([g.key]) })
  const hideGroup = (g: QueueGroup) => void guarded(async () => { const ids = openIds(g); if (!ids.length || !g.can.review) return; await review(ids, 'uphold'); drop([g.key]) })
  const deleteGroup = (g: QueueGroup) => void guarded(async () => {
    if (!g.can.delete) return
    const targets = g.flags.filter((f) => f.status === 'open' && f.messageId && !f.messageDeleted)
    if (!targets.length) return
    const a = await ask({ title: `Delete ${plural(targets.length, 'message')}?`, body: 'They are removed for everyone and their flags are upheld.', confirmLabel: 'Delete', danger: true })
    if (!a) return
    for (const f of targets) await adminApi.deleteMessage(f.messageId)
    if (g.can.review) await review(targets.map((f) => f.id), 'uphold')
    drop(g.count === targets.length ? [g.key] : [])
  })
  const flagAction = (g: QueueGroup, f: QueueFlag, action: 'dismiss' | 'uphold' | 'delete' | 'reopen') => void guarded(async () => {
    if (action === 'reopen') await adminUx2Api.reopenFlag(f.id)
    else if (action === 'delete') { await adminApi.deleteMessage(f.messageId); if (g.can.review && f.status === 'open') await adminApi.reviewFlag(f.id, 'uphold') }
    else await adminApi.reviewFlag(f.id, action)
    drop(g.count === 1 && action !== 'reopen' ? [g.key] : [])
  })
  const punish = (g: QueueGroup, kind: Panel, o: { reason: string; ms?: number; uphold: boolean }) => void guarded(async () => {
    if (!g.user) return
    const reason = o.reason.trim()
    if (kind === 'warn') await adminUx2Api.addUserNote(g.user.id, 'warning', reason)
    else if (kind === 'suspend') await adminApi.updateUser(g.user.id, { suspendedUntil: Date.now() + (o.ms ?? 864e5), reason })
    else await adminApi.updateUser(g.user.id, { banned: true, banReason: reason, reason })
    const ids = openIds(g)
    if (o.uphold && ids.length && g.can.review) await review(ids, 'uphold')
    setPanel(null); drop(o.uphold ? [g.key] : [])
  })
  const spectate = async (f: QueueFlag) => {
    if (!f.conversationId || !canSpectate) return
    let reason: string | undefined
    if (policy.transcriptReason) { const a = await ask({ title: 'Why are you watching this chat?', confirmLabel: 'Watch live', reason: 'required' }); if (!a) return; reason = a.reason }
    requestSpectate({ conversationId: f.conversationId, reason })
  }
  const openChat = (f: QueueFlag) => { if (f.conversationId && onOpenChat) { requestTranscriptFocus(f.conversationId, f.messageId); onOpenChat(f.conversationId) } }

  const pickedGroups = groups.filter((g) => picked.has(g.key))
  const pickedIds = pickedGroups.filter((g) => g.can.review).flatMap(openIds)
  const pickedDismiss = pickedGroups.filter((g) => anyDismiss(g, me.id)).flatMap(openIds)
  const toggle = (k: string) => setPicked((c) => { const n = new Set(c); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const allPicked = groups.length > 0 && groups.every((g) => picked.has(g.key))
  const bulk = (action: 'dismiss' | 'uphold') => void guarded(async () => {
    const ids = action === 'dismiss' ? pickedDismiss : pickedIds
    if (!ids.length) return
    if (action === 'uphold') { const a = await ask({ title: `Uphold ${plural(pickedIds.length, 'flag')}?`, body: 'Each flagged message is hidden and its author gets a strike.', confirmLabel: 'Uphold and hide', danger: true }); if (!a) return }
    await review(ids, action)
    drop(pickedGroups.map((g) => g.key)); setPicked(new Set())
  })

  // j / k move, d dismisses, h hides, x deletes (the 1.4 triage keys; ignored while typing or when a dialog is open).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || busyRef.current || panel) return
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
      if (document.querySelector('[role="alertdialog"], [role="dialog"]:not(.adm-root)')) return
      const g = groups[cursor]
      if (e.key === 'j') { e.preventDefault(); setCursor((c) => Math.min(c + 1, Math.max(0, groups.length - 1))) }
      else if (e.key === 'k') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)) }
      else if (e.key === 'd' && g && anyDismiss(g, me.id) && reviewOpen) { e.preventDefault(); dismissGroup(g) }
      else if ((e.key === 'h' || e.key === 'u') && g?.can.review && reviewOpen) { e.preventDefault(); hideGroup(g) }
      else if (e.key === 'x' && g?.can.delete) { e.preventDefault(); deleteGroup(g) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, cursor, panel, reviewOpen])

  const view = VIEWS.find((v) => v.status === query.status)?.key ?? 'open'
  const counts = data?.counts
  return (
    <div className="adm-stack" data-testid="admin-queue">
      {node}
      <div className="adm-row">
        <div className="adm-pills" role="group" aria-label="Inbox view">
          {VIEWS.map((v) => <button key={v.key} type="button" className="adm-pill" aria-pressed={view === v.key} data-testid={v.key === 'open' ? 'admin-queue-view-open' : `admin-queue-view-${v.key}`} onClick={() => setQuery({ status: v.status })}>{v.label}</button>)}
        </div>
        <span className="adm-sub" data-testid="admin-queue-count" aria-live="polite">{reviewOpen ? 'Needs review' : 'Showing'}: <strong>{counts ? counts.all.toLocaleString() : '...'}</strong></span>
      </div>
      <div className="adm-pills" role="group" aria-label="Kind">
        {TYPES.map((t) => <button key={t.key} type="button" className="adm-pill" aria-pressed={query.type === t.key} data-testid={`admin-queue-type-${t.key}`} onClick={() => setQuery({ type: t.key })}>{t.label}{counts && counts[t.key] > 0 ? ` · ${counts[t.key] > 999 ? '999+' : counts[t.key]}` : ''}</button>)}
      </div>
      <div className="adm-row">
        <select className="adm-select" aria-label="Order" data-testid="admin-queue-sort" value={query.sort} onChange={(e) => setQuery({ sort: e.target.value as QueueQuery['sort'] })}><option value="newest">Newest first</option><option value="severity">Most severe first</option></select>
        <select className="adm-select" aria-label="Severity" data-testid="admin-queue-severity" value={query.severity} onChange={(e) => setQuery({ severity: e.target.value as Severity | 'all' })}><option value="all">Any severity</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option></select>
        <label className="adm-row" style={{ gap: 6 }}>
          <input type="checkbox" className="adm-check" data-testid="admin-queue-group" checked={query.group === 'author'} onChange={(e) => setQuery({ group: e.target.checked ? 'author' : 'none' })} />
          <span className="adm-sub">Group by author</span>
        </label>
        <span className="adm-sub" data-testid="admin-flag-keys">Tip: j / k move, d dismiss, h hide, x delete</span>
      </div>

      {error && <Problem message={error} onRetry={load} />}
      {!data && !error && <p className="adm-sub">Loading the inbox...</p>}
      {data && groups.length === 0 && <div className="adm-empty" data-testid="admin-queue-empty"><strong>{reviewOpen ? 'All clear' : 'Nothing here'}</strong><span>{reviewOpen ? 'Nothing needs review. New items show up here live.' : 'No items match these filters.'}</span></div>}
      {groups.length > 0 && (
        <label className="adm-row" style={{ gap: 6 }}>
          <input type="checkbox" className="adm-check" data-testid="admin-flag-select-all" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(groups.map((g) => g.key)))} />
          <span className="adm-sub">Select all on this page</span>
        </label>
      )}

      <div className="adm-stack">
        {groups.map((g, i) => (
          <Item key={g.key} meId={me.id} g={g} index={i} active={i === cursor} selected={picked.has(g.key)} grouped={query.group === 'author'} reviewOpen={reviewOpen} busy={busy}
            canChat={!!onOpenChat} canSpectate={canSpectate} canContext={can(me, 'view_conversations')} requireReason={policy.requireReason} transcriptReason={policy.transcriptReason}
            panel={panel?.key === g.key ? panel.kind : null}
            onFocus={() => setCursor(i)} onPick={() => toggle(g.key)} onDismiss={() => dismissGroup(g)} onHide={() => hideGroup(g)} onDelete={() => deleteGroup(g)}
            onFlag={(f, a) => flagAction(g, f, a)} onChat={openChat} onSpectate={(f) => void spectate(f)} onUser={onOpenUser && g.user ? () => onOpenUser(g.user!.id) : undefined}
            onPanel={(k) => (k && g.can[k] ? setPanel({ key: g.key, kind: k }) : setPanel(null))} onPunish={(k, o) => punish(g, k, o)} onNameDone={() => drop([g.key])} ask={ask} />
        ))}
      </div>

      {data && data.total > data.pageSize && (
        <div className="adm-row" style={{ justifyContent: 'center' }}>
          <Button size="sm" variant="secondary" disabled={query.page <= 1} onClick={() => { saved = { ...query, page: query.page - 1 }; setQ(saved) }}>Previous</Button>
          <span className="adm-sub">Page {query.page} of {Math.ceil(data.total / data.pageSize)}</span>
          <Button size="sm" variant="secondary" disabled={query.page * data.pageSize >= data.total} onClick={() => { saved = { ...query, page: query.page + 1 }; setQ(saved) }}>Next</Button>
        </div>
      )}

      {pickedGroups.length > 0 && (
        <div className="adm-bulkbar" role="region" aria-label="Bulk actions" data-testid="admin-flag-bulk-bar">
          <strong data-testid="admin-flag-bulk-count">{plural(pickedGroups.length, 'item')} selected</strong>
          {pickedDismiss.length > 0 && <Button size="sm" variant="secondary" disabled={busy} data-testid="admin-bulk-dismiss" onClick={() => bulk('dismiss')}>Dismiss all</Button>}
          {pickedIds.length > 0 && <Button size="sm" variant="danger" disabled={busy} data-testid="admin-bulk-uphold" onClick={() => bulk('uphold')}>Uphold and hide all</Button>}
          <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
        </div>
      )}
    </div>
  )
}

interface ItemProps {
  meId: number; g: QueueGroup; index: number; active: boolean; selected: boolean; grouped: boolean; reviewOpen: boolean; busy: boolean
  canChat: boolean; canSpectate: boolean; canContext: boolean; requireReason: boolean; transcriptReason: boolean; panel: Panel | null
  onFocus: () => void; onPick: () => void; onDismiss: () => void; onHide: () => void; onDelete: () => void
  onFlag: (f: QueueFlag, a: 'dismiss' | 'uphold' | 'delete' | 'reopen') => void; onChat: (f: QueueFlag) => void; onSpectate: (f: QueueFlag) => void
  onUser?: () => void; onPanel: (k: Panel | null) => void; onPunish: (k: Panel, o: { reason: string; ms?: number; uphold: boolean }) => void; onNameDone: () => void
  ask: ReturnType<typeof useConfirm>['ask']
}

function Item(p: ItemProps) {
  const { g } = p
  const u = g.user
  const multi = g.count > 1
  const more = g.count - g.flags.length
  const openCount = p.reviewOpen ? g.flagIds.length : g.flags.filter((f) => f.status === 'open').length
  const suspended = !!u?.suspendedUntil && u.suspendedUntil > Date.now()
  const types = [...new Set(g.flags.map((f) => f.type))]
  const ctxFlag = g.flags.find((f) => f.messageId && f.conversationId && f.type !== 'name')
  const canDeleteAny = g.can.delete && g.flags.some((f) => f.status === 'open' && f.messageId && !f.messageDeleted)
  return (
    <article className="adm-card" data-testid="admin-queue-item" data-queue-index={p.index} data-count={g.count} aria-current={p.active ? 'true' : undefined}
      style={{ borderColor: p.active ? 'var(--ds-accent)' : undefined }} onClick={(e) => { if (!(e.target as HTMLElement).closest('button,a,input,select,textarea,label')) p.onFocus() }}>
      <div className="adm-row">
        <input type="checkbox" className="adm-check" data-testid="admin-flag-select" checked={p.selected} onChange={p.onPick} aria-label={u ? `Select items from @${u.username}` : 'Select item'} />
        {u && <Avatar name={u.displayName} src={u.avatarUrl ?? undefined} color={u.avatarColor} />}
        <div className="adm-grow"><strong>{u ? u.displayName : 'Deleted account'}</strong><div className="adm-sub">{u ? `@${u.username}${u.strikes ? ` · ${plural(u.strikes, 'strike')}` : ''}` : ''}</div></div>
        {p.grouped && multi && <span data-testid="admin-queue-group-count"><Chip>{plural(g.count, 'flag')}</Chip></span>}
        <Chip tone={tone(g.maxSeverity)}>{g.maxSeverity}</Chip>
        {types.map((t) => <Chip key={t} tone="accent">{TYPE_LABEL[t]}</Chip>)}
        {u?.bannedAt && <Chip tone="danger">Banned</Chip>}
        {suspended && <Chip tone="warn">Suspended</Chip>}
        <span className="adm-sub" title={fmtTime(g.latestAt)}>{ago(g.latestAt)}</span>
      </div>

      {g.flags.map((f) => <FlagRow key={f.id} {...p} flag={f} showContext={p.active && f.id === ctxFlag?.id} />)}
      {more > 0 && <p className="adm-sub">+ {plural(more, 'more flag')} from this author</p>}

      <div className="adm-row">
        {multi && p.reviewOpen && anyDismiss(g, p.meId) && openCount > 0 && (
          <Button size="sm" variant="secondary" data-testid="admin-queue-group-dismiss" disabled={p.busy} onClick={p.onDismiss}>{!g.can.review && g.user?.id === p.meId ? 'Dismiss all but reports' : `Dismiss all ${openCount}`}</Button>
        )}
        {multi && p.reviewOpen && g.can.review && openCount > 0 && (
          <Button size="sm" variant="secondary" data-testid="admin-queue-group-hide" disabled={p.busy} onClick={p.onHide}>Uphold and hide all {openCount}</Button>
        )}
        {multi && canDeleteAny && <Button size="sm" variant="danger" data-testid="admin-queue-group-delete" disabled={p.busy} onClick={p.onDelete}>Delete shown messages</Button>}
        {u && g.can.warn && <Button size="sm" variant="secondary" data-testid="admin-queue-warn" disabled={p.busy} aria-expanded={p.panel === 'warn'} onClick={() => p.onPanel(p.panel === 'warn' ? null : 'warn')}>Warn</Button>}
        {u && g.can.suspend && <Button size="sm" variant="secondary" data-testid="admin-queue-suspend" disabled={p.busy} aria-expanded={p.panel === 'suspend'} onClick={() => p.onPanel(p.panel === 'suspend' ? null : 'suspend')}>{suspended ? 'Extend suspension' : 'Suspend'}</Button>}
        {u && g.can.ban && !u.bannedAt && <Button size="sm" variant="danger" data-testid="admin-queue-ban" disabled={p.busy} aria-expanded={p.panel === 'ban'} onClick={() => p.onPanel(p.panel === 'ban' ? null : 'ban')}>Ban</Button>}
        {p.onUser && <Button size="sm" variant="ghost" data-testid="admin-queue-profile" onClick={p.onUser}>Open profile</Button>}
      </div>
      {p.panel && u && <PunishPanel kind={p.panel} username={u.username} openCount={g.can.review ? openCount : 0} requireReason={p.requireReason} busy={p.busy} onCancel={() => p.onPanel(null)} onSubmit={(o) => p.onPunish(p.panel!, o)} />}
    </article>
  )
}

function FlagRow(p: ItemProps & { flag: QueueFlag; showContext: boolean }) {
  const { flag: f, g } = p
  const open = f.status === 'open'
  const cats = f.categories.filter((c) => c !== 'reported')
  return (
    <section className="adm-stack" style={{ gap: 'var(--ds-space-2)', paddingLeft: 'var(--ds-space-3)', borderLeft: `3px solid var(--ds-${f.severity === 'high' ? 'danger' : f.severity === 'medium' ? 'warn' : 'border'})` }}
      data-testid="admin-flag-row" data-flag-id={f.id} data-message-id={f.messageId ?? undefined} data-flag-type={f.type}>
      <div className="adm-row">
        <Chip tone={tone(f.severity)}>{f.severity}</Chip>
        <Chip tone="accent">{TYPE_LABEL[f.type]}</Chip>
        {!open && <Chip>{f.status === 'upheld' ? 'hidden' : f.status}</Chip>}
        {f.messageHidden && <Chip tone="warn">Hidden</Chip>}
        {f.messageDeleted && <Chip tone="danger">Deleted</Chip>}
        <span className="adm-sub">{source(f)}</span>
        {f.conversation && <span className="adm-sub">in {f.conversation.name ?? (f.conversation.type === 'dm' ? 'a direct message' : `chat ${f.conversation.id}`)}</span>}
        <span className="adm-sub">{ago(f.createdAt)}</span>
      </div>
      {cats.length > 0 && <div className="adm-row">{cats.map((c) => <Chip key={c}>{c.replace(/_/g, ' ')}</Chip>)}</div>}
      {f.reason && <p className="adm-sub" style={{ margin: 0 }}>{f.reason}</p>}
      <NameFlagExtras flag={f} onDone={p.onNameDone} />
      {p.showContext ? <Context flag={f} transcriptReason={p.transcriptReason} enabled={p.canContext} ask={p.ask} /> : <blockquote className="adm-quote">{f.body || <em>(no text captured)</em>}</blockquote>}
      {f.attachment && <Attachment a={f.attachment} sensitive={f.type === 'image'} />}
      <div className="adm-row">
        {open && p.reviewOpen && canDismiss(g, f, p.meId) && (
          <Button size="sm" variant="secondary" data-testid="admin-flag-dismiss" disabled={p.busy} onClick={() => p.onFlag(f, 'dismiss')}>Dismiss</Button>
        )}
        {open && p.reviewOpen && g.can.review && (
          <Button size="sm" variant="secondary" data-testid="admin-flag-uphold" disabled={p.busy} onClick={() => p.onFlag(f, 'uphold')}>Uphold and hide</Button>
        )}
        {open && p.reviewOpen && !canDismiss(g, f, p.meId) && f.type === 'report' && g.user?.id === p.meId && <span className="adm-sub">Someone reported you, so another admin or the owner has to clear this one.</span>}
        {open && g.can.delete && f.messageId && !f.messageDeleted && <Button size="sm" variant="danger" data-testid="admin-flag-delete" disabled={p.busy} onClick={() => p.onFlag(f, 'delete')}>Delete message</Button>}
        {!open && g.can.review && <Button size="sm" variant="secondary" data-testid="admin-flag-reopen" disabled={p.busy} onClick={() => p.onFlag(f, 'reopen')}>Reopen</Button>}
        {p.canChat && f.conversationId && <Button size="sm" variant="ghost" data-testid="admin-flag-open-conversation" onClick={() => p.onChat(f)}>Open chat</Button>}
        {p.canSpectate && f.conversationId && <Button size="sm" variant="ghost" data-testid="admin-flag-spectate" onClick={() => p.onSpectate(f)}>Watch live</Button>}
      </div>
    </section>
  )
}

function source(f: Pick<QueueFlag, 'source' | 'reporter' | 'model'>): string {
  if (f.source === 'report') return f.reporter ? `Reported by ${f.reporter.displayName} (@${f.reporter.username})` : 'User report'
  if (f.source === 'admin') return f.model === 'blocklist' ? 'Word filter (blocklist)' : 'Flagged by staff'
  if ((f.model ?? '').startsWith('name-check')) return 'Name check'
  if ((f.model ?? '').startsWith('image')) return 'AI image scan'
  return f.model ? `AI moderation · ${f.model}` : 'AI moderation'
}

function Context({ flag, transcriptReason, enabled, ask }: { flag: QueueFlag; transcriptReason: boolean; enabled: boolean; ask: ItemProps['ask'] }) {
  const [msgs, setMsgs] = useState<Message[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [reason, setReason] = useState<string | null>(transcriptReason ? null : 'Mod queue review')
  useEffect(() => {
    if (!enabled || !reason || !flag.conversationId || !flag.messageId) return
    let live = true
    adminUx2Api.conversationWindow(flag.conversationId, { around: flag.messageId, limit: 5, reason }).then((r) => { if (live) setMsgs(r.messages) }).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [enabled, reason, flag.conversationId, flag.messageId])
  const snap = <blockquote className="adm-quote">{flag.body || <em>(no text captured)</em>}</blockquote>
  if (!enabled || failed) return snap
  if (!reason) return (<>{snap}<div><Button size="sm" variant="ghost" data-testid="admin-queue-context-load" onClick={async () => { const a = await ask({ title: 'Why are you reading this chat?', confirmLabel: 'Show messages', reason: 'required' }); if (a) setReason(a.reason) }}>Show surrounding messages</Button></div></>)
  if (!msgs) return snap
  return (
    <ol className="adm-ctx" data-testid="admin-queue-context" aria-label="The flagged message with the messages around it">
      {msgs.map((m) => <li key={m.id} className={m.id === flag.messageId ? 'is-target' : undefined}><b>{m.author?.displayName ?? 'Someone'}</b>: {m.id === flag.messageId ? flag.body || m.body : m.deleted ? <em>(deleted)</em> : m.body || (m.attachment ? <em>(attachment)</em> : '')}</li>)}
    </ol>
  )
}

function Attachment({ a, sensitive }: { a: NonNullable<QueueFlag['attachment']>; sensitive: boolean }) {
  const [shown, setShown] = useState(!sensitive)
  if (!a.type.startsWith('image/')) return <p className="adm-sub">Attachment: {a.name || a.type || 'file'}</p>
  return (
    <div className={shown ? undefined : 'adm-blurred'}>
      <img className="adm-thumb" src={a.url} alt={a.name || 'Flagged image'} loading="lazy" />
      {!shown && <Button size="sm" variant="secondary" data-testid="admin-queue-image-reveal" onClick={() => setShown(true)}>Show image</Button>}
    </div>
  )
}

function PunishPanel({ kind, username, openCount, requireReason, busy, onCancel, onSubmit }: { kind: Panel; username: string; openCount: number; requireReason: boolean; busy: boolean; onCancel: () => void; onSubmit: (o: { reason: string; ms?: number; uphold: boolean }) => void }) {
  const [reason, setReason] = useState(kind === 'warn' ? 'Please follow the rules.' : '')
  const [ms, setMs] = useState(SUSPEND[1].ms)
  const [uphold, setUphold] = useState(true)
  const need = kind === 'warn' ? 1 : requireReason ? 3 : 0
  const ready = reason.trim().length >= need && !busy
  const title = kind === 'warn' ? `Warn @${username}` : kind === 'suspend' ? `Suspend @${username}` : `Ban @${username}`
  return (
    <div className="adm-stack" role="group" aria-label={title} data-testid={`admin-queue-panel-${kind}`}>
      <strong>{title}</strong>
      {kind === 'suspend' && <div className="adm-pills" role="group" aria-label="Suspend for">{SUSPEND.map((o) => <button key={o.label} type="button" className="adm-pill" aria-pressed={ms === o.ms} onClick={() => setMs(o.ms)}>{o.label}</button>)}</div>}
      <Input label={kind === 'warn' ? 'Warning they will see' : `Reason${requireReason ? '' : ' (optional)'}, kept in the audit log`} data-testid="admin-queue-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      {kind !== 'warn' && <div className="adm-pills">{PRESETS.map((r) => <button key={r} type="button" className="adm-pill" aria-pressed={reason === r} onClick={() => setReason(r)}>{r}</button>)}</div>}
      {openCount > 0 && <label className="adm-row" style={{ gap: 6 }}><input type="checkbox" className="adm-check" data-testid="admin-queue-uphold-too" checked={uphold} onChange={(e) => setUphold(e.target.checked)} /><span>Also uphold {plural(openCount, 'open flag')} and hide the messages</span></label>}
      <div className="adm-row">
        <Button size="sm" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button size="sm" variant={kind === 'warn' ? 'primary' : 'danger'} data-testid="admin-queue-panel-submit" disabled={!ready} onClick={() => onSubmit({ reason, ms: kind === 'suspend' ? ms : undefined, uphold: uphold && openCount > 0 })}>{kind === 'warn' ? 'Send warning' : kind === 'suspend' ? 'Suspend' : 'Ban'}</Button>
      </div>
    </div>
  )
}
