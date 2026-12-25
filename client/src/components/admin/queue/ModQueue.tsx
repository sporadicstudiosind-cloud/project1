import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { adminApi, adminUx2Api } from '../../../adminApi'
import { errorMessage } from '../../../api'
import { onFlagEvent } from '../../../modstate'
import { requestSpectate } from '../../../spectate'
import type { FlagStatus, Me, Message, Severity } from '../../../types'
import { confirmDialog, toast } from '../../../ui'
import { Avatar } from '../../Avatar'
import { RoleBadge } from '../../RoleBadge'
import { can, useSafety } from '../access'
import { NameFlagExtras } from '../NameHolds'
import { askReason, fmtDateTime, MIN_REASON, Pager, relativeTime, SeverityChip } from '../shared'
import { isTypingOrModified } from '../ux2/keyboard'
import { requestTranscriptFocus } from '../ux2/transcriptFocus'
import { anyDismiss, canDismiss, queueApi, TYPE_LABEL, type QueueFlag, type QueueGroup, type QueuePage, type QueueQuery, type QueueType } from './api'
import '../ux2/ux2.css'
import './queue.css'

// ---- mod queue ---- One list of everything that needs staff attention: user reports, AI and word-filter flags, image
// flags and name holds. Grouped by author by default (one spammer's flood is one item), newest or most severe first.
// Keyboard triage (j/k, d, h, x, w, s, b, o, l, space), auto-advance after each action, bulk select. Every control is
// rendered only when the viewer may use it: the server sends `can` per author, computed with the endpoints' own
// permission and rank rules, and the endpoints check again.

const TYPE_FILTERS: { key: QueueType | 'all'; label: string }[] = [
  { key: 'all', label: 'Everything' },
  { key: 'report', label: 'Reports' },
  { key: 'ai', label: 'AI flags' },
  { key: 'filter', label: 'Word filter' },
  { key: 'image', label: 'Images' },
  { key: 'name', label: 'Names' },
]
const STATUS_OPTIONS: { key: FlagStatus | 'all'; label: string }[] = [
  { key: 'open', label: 'Needs review' },
  { key: 'upheld', label: 'Upheld' },
  { key: 'dismissed', label: 'Dismissed' },
  { key: 'all', label: 'All' },
]
const CATEGORY_OPTIONS: { key: string; label: string }[] = [
  { key: 'all', label: 'Any category' },
  { key: 'harassment', label: 'Harassment' },
  { key: 'hate', label: 'Hate' },
  { key: 'threats_violence', label: 'Threats' },
  { key: 'sexual_minors', label: 'Minors' },
  { key: 'sexual_explicit', label: 'Explicit' },
  { key: 'self_harm', label: 'Self-harm' },
  { key: 'spam_scam', label: 'Spam / scam' },
  { key: 'academic_dishonesty', label: 'Cheating' },
  { key: 'unwanted_advances', label: 'Creepy / unwanted advances' },
  { key: 'doxxing_privacy', label: 'Privacy' },
  { key: 'illegal_goods', label: 'Illegal goods' },
  { key: 'reported', label: 'Reported' },
  { key: 'blocklist', label: 'Blocklist' },
]
const SUSPEND_OPTIONS: { label: string; ms: number }[] = [
  { label: '1 hour', ms: 3600e3 },
  { label: '24 hours', ms: 24 * 3600e3 },
  { label: '3 days', ms: 3 * 24 * 3600e3 },
  { label: '7 days', ms: 7 * 24 * 3600e3 },
  { label: '30 days', ms: 30 * 24 * 3600e3 },
]
const REASON_PRESETS = ['Spam', 'Harassment', 'Hate speech', 'Explicit content', 'Repeated rule breaking']
const CONTEXT_REASON = 'Mod queue review'
const BULK_MAX = 100

type PanelKind = 'warn' | 'suspend' | 'ban'
const DEFAULT_QUERY: QueueQuery = { status: 'open', type: 'all', severity: 'all', category: 'all', sort: 'newest', group: 'author', page: 1 }
// Filters survive leaving the section and coming back (module state, never storage), like the Conversations list.
let savedQuery: QueueQuery = DEFAULT_QUERY

export function sourceLabel(flag: Pick<QueueFlag, 'source' | 'reporter' | 'model'>): string {
  if (flag.source === 'report') return flag.reporter ? `Reported by ${flag.reporter.displayName} (@${flag.reporter.username})` : 'User report'
  if (flag.source === 'admin') return flag.model === 'blocklist' ? 'Word filter (blocklist)' : 'Flagged by staff'
  if ((flag.model ?? '').startsWith('name-check')) return 'Name check'
  if ((flag.model ?? '').startsWith('image')) return 'AI image scan'
  return flag.model ? `AI moderation · ${flag.model}` : 'AI moderation'
}

/** A reason preset that fits the flags (used as the default so s/b + Enter is two keys). */
function suggestedReason(g: QueueGroup): string {
  const cats = new Set(g.flags.flatMap((f) => f.categories))
  if (cats.has('spam_scam') || g.count >= 5) return 'Spam'
  if (cats.has('harassment') || cats.has('threats_violence')) return 'Harassment'
  if (cats.has('hate')) return 'Hate speech'
  if (cats.has('sexual_explicit')) return 'Explicit content'
  return 'Repeated rule breaking'
}

const chunks = <T,>(list: T[], n: number): T[][] => {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n))
  return out
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const convLabel = (c: QueueFlag['conversation']) => (c ? c.name ?? (c.type === 'dm' ? 'Direct message' : 'Group chat') : null)

export function ModQueue({
  me,
  onOpenConversation,
  onOpenUser,
}: {
  me: Me
  /** Omitted when the account cannot open Conversations: "Open chat" is then not rendered. */
  onOpenConversation?: (conversationId: number) => void
  /** Omitted when the account cannot open Users. */
  onOpenUser?: (userId: number) => void
}) {
  const policy = useSafety()
  const [query, setQueryState] = useState<QueueQuery>(savedQuery)
  const [data, setData] = useState<QueuePage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [cursor, setCursor] = useState(0)
  const [picked, setPicked] = useState<Set<string>>(() => new Set())
  const [panel, setPanel] = useState<{ key: string; kind: PanelKind } | null>(null)
  const [busy, setBusy] = useState(false)
  const [showKeys, setShowKeys] = useState(true)
  const busyRef = useRef(false)
  const listRef = useRef<HTMLDivElement>(null)
  const cursorKeyRef = useRef<string | null>(null)
  const seq = useRef(0)

  const setQuery = (patch: Partial<QueueQuery>) => {
    const next = { ...query, page: 1, ...patch }
    savedQuery = next
    setQueryState(next)
    setPicked(new Set())
    setCursor(0)
    cursorKeyRef.current = null
  }

  const load = useCallback(() => {
    const mine = ++seq.current
    setLoading(true)
    queueApi
      .list(query)
      .then((page) => {
        if (mine !== seq.current) return
        setData(page)
        setError(null)
        // Keep the cursor on the same item when it is still listed; otherwise stay at the same position (= the next item).
        const key = cursorKeyRef.current
        const at = key ? page.groups.findIndex((g) => g.key === key) : -1
        setCursor((c) => (at >= 0 ? at : Math.min(c, Math.max(0, page.groups.length - 1))))
        setPicked((cur) => new Set([...cur].filter((k) => page.groups.some((g) => g.key === k))))
      })
      .catch((err) => {
        if (mine === seq.current) setError(errorMessage(err))
      })
      .finally(() => {
        if (mine === seq.current) setLoading(false)
      })
  }, [query])

  useEffect(() => {
    load()
  }, [load])

  // Live queue: new flags refetch (debounced so a flood is one request).
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = onFlagEvent(() => {
      clearTimeout(timer)
      timer = setTimeout(load, 500)
    })
    return () => {
      clearTimeout(timer)
      off()
    }
  }, [load])

  const groups = useMemo(() => data?.groups ?? [], [data])
  const current = groups[cursor] as QueueGroup | undefined
  useEffect(() => {
    cursorKeyRef.current = current?.key ?? null
  }, [current?.key])

  // Keep the cursor item in view.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-queue-index="${cursor}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const reviewOpen = query.status === 'open'
  const canOpenChat = !!onOpenConversation
  const canSpectate = !!data?.canSpectate && can(me, 'spectate_conversations')

  /** Removes items from view at once (auto-advance), then refetches for the server's view. */
  const dropAndReload = (keys: string[]) => {
    if (reviewOpen && keys.length) {
      setData((d) => (d ? { ...d, groups: d.groups.filter((g) => !keys.includes(g.key)), total: Math.max(0, d.total - keys.length) } : d))
      setPicked((cur) => new Set([...cur].filter((k) => !keys.includes(k))))
      cursorKeyRef.current = null
    }
    load()
  }

  /** One action at a time: blocks key repeats and double clicks while a request or a confirm is open. */
  const guarded = async (fn: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      await fn()
    } catch (err) {
      toast.error(errorMessage(err), { duration: 9000 })
      load()
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  const reviewIds = async (ids: number[], action: 'dismiss' | 'uphold') => {
    if (ids.length === 1) await adminApi.reviewFlag(ids[0], action)
    else for (const part of chunks(ids, BULK_MAX)) await adminUx2Api.bulkReviewFlags(part, action)
  }

  const openIds = (g: QueueGroup) => (reviewOpen ? g.flagIds : g.flags.filter((f) => f.status === 'open').map((f) => f.id))

  // ----- item actions -----
  const dismissGroup = (g: QueueGroup) =>
    void guarded(async () => {
      const ids = openIds(g)
      if (!ids.length || !anyDismiss(g, me.id)) return
      await reviewIds(ids, 'dismiss')
      toast.success(ids.length === 1 ? 'Dismissed' : `Dismissed ${plural(ids.length, 'flag')}`)
      dropAndReload([g.key])
    })

  const hideGroup = (g: QueueGroup) =>
    void guarded(async () => {
      const ids = openIds(g)
      if (!ids.length || !g.can.review) return
      await reviewIds(ids, 'uphold')
      toast.success(ids.length === 1 ? 'Upheld: message hidden' : `Upheld ${plural(ids.length, 'flag')}: messages hidden`)
      dropAndReload([g.key])
    })

  const deleteGroup = (g: QueueGroup) =>
    void guarded(async () => {
      if (!g.can.delete) return
      const targets = g.flags.filter((f) => f.status === 'open' && f.messageId && !f.messageDeleted)
      if (!targets.length) return
      if (targets.length > 1) {
        const yes = await confirmDialog({
          title: `Delete ${plural(targets.length, 'message')}?`,
          body: 'The messages are removed for everyone and their flags are upheld.',
          confirmLabel: 'Delete',
          danger: true,
        })
        if (!yes) return
      }
      for (const f of targets) await adminApi.deleteMessage(f.messageId)
      if (g.can.review) await reviewIds(targets.map((f) => f.id), 'uphold')
      toast.success(targets.length === 1 ? 'Message deleted' : `Deleted ${plural(targets.length, 'message')}`)
      dropAndReload(g.count === targets.length ? [g.key] : [])
    })

  const flagAction = (g: QueueGroup, f: QueueFlag, action: 'dismiss' | 'uphold' | 'delete' | 'reopen') =>
    void guarded(async () => {
      if (action === 'reopen') {
        await adminUx2Api.reopenFlag(f.id)
        toast.success('Flag reopened')
      } else if (action === 'delete') {
        await adminApi.deleteMessage(f.messageId)
        if (g.can.review && f.status === 'open') await adminApi.reviewFlag(f.id, 'uphold')
        toast.success('Message deleted')
      } else {
        await adminApi.reviewFlag(f.id, action)
        toast.success(action === 'dismiss' ? 'Dismissed' : 'Upheld: message hidden')
      }
      dropAndReload(g.count === 1 && action !== 'reopen' ? [g.key] : [])
    })

  const openChat = (f: QueueFlag | undefined) => {
    if (!f?.conversationId || !onOpenConversation) return
    requestTranscriptFocus(f.conversationId, f.messageId)
    onOpenConversation(f.conversationId)
  }

  const spectate = async (f: QueueFlag | undefined) => {
    if (!f?.conversationId || !canSpectate) return
    let reason: string | undefined
    if (policy.transcriptReason) {
      const entered = await askReason({ title: 'Why are you watching this conversation?', confirmLabel: 'Spectate live', required: true })
      if (entered === null) return
      reason = entered
    }
    requestSpectate({ conversationId: f.conversationId, reason })
  }

  /** Warn / suspend / ban the author, then (optionally) uphold the group's open flags. */
  const punish = (g: QueueGroup, kind: PanelKind, opts: { reason: string; ms?: number; upholdFlags: boolean }) =>
    void guarded(async () => {
      if (!g.user) return
      const uid = g.user.id
      const reason = opts.reason.trim()
      if (kind === 'warn') await adminUx2Api.addUserNote(uid, 'warning', reason)
      else if (kind === 'suspend') await adminApi.updateUser(uid, { suspendedUntil: Date.now() + (opts.ms ?? 24 * 3600e3), reason })
      else await adminApi.updateUser(uid, { banned: true, banReason: reason, reason })
      const ids = openIds(g)
      if (opts.upholdFlags && ids.length && g.can.review) await reviewIds(ids, 'uphold')
      setPanel(null)
      toast.success(`${kind === 'warn' ? 'Warned' : kind === 'suspend' ? 'Suspended' : 'Banned'} @${g.user.username}${opts.upholdFlags && ids.length ? ` and upheld ${plural(ids.length, 'flag')}` : ''}`)
      dropAndReload(opts.upholdFlags ? [g.key] : [])
    })

  const openPanel = (g: QueueGroup | undefined, kind: PanelKind) => {
    if (!g?.user || !g.can[kind]) return
    if (kind === 'ban' && g.user.bannedAt) return
    setPanel({ key: g.key, kind })
  }

  // ----- selection -----
  const togglePick = (key: string) =>
    setPicked((cur) => {
      const next = new Set(cur)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const pickedGroups = groups.filter((g) => picked.has(g.key))
  const pickedIds = pickedGroups.filter((g) => g.can.review).flatMap(openIds)
  const allPicked = groups.length > 0 && groups.every((g) => picked.has(g.key))

  const bulk = (action: 'dismiss' | 'uphold') =>
    void guarded(async () => {
      if (!pickedIds.length) return
      const count = plural(pickedIds.length, 'flag')
      if (action === 'uphold') {
        const yes = await confirmDialog({
          title: `Uphold ${count}?`,
          body: 'Each flagged message is hidden and its author gets a strike.',
          confirmLabel: 'Uphold and hide',
          danger: true,
        })
        if (!yes) return
      }
      await reviewIds(pickedIds, action)
      toast.success(`${action === 'uphold' ? 'Upheld' : 'Dismissed'} ${count}`)
      dropAndReload(pickedGroups.map((g) => g.key))
      setPicked(new Set())
    })

  // ----- keyboard triage -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isTypingOrModified(e) || busyRef.current || panel) return
      if (document.querySelector('.admin-drawer, [role="alertdialog"]')) return
      const g = groups[cursor]
      const key = e.key
      const run = (fn: () => void) => {
        e.preventDefault()
        fn()
      }
      switch (key) {
        case 'j':
        case 'ArrowDown':
          if (key === 'ArrowDown' && !(e.target instanceof HTMLElement && e.target.closest('.mq'))) return
          run(() => setCursor((c) => Math.min(c + 1, Math.max(0, groups.length - 1))))
          break
        case 'k':
        case 'ArrowUp':
          if (key === 'ArrowUp' && !(e.target instanceof HTMLElement && e.target.closest('.mq'))) return
          run(() => setCursor((c) => Math.max(c - 1, 0)))
          break
        case ' ':
          if (g && (e.target as HTMLElement | null)?.tagName !== 'BUTTON') run(() => togglePick(g.key))
          break
        case 'd':
          if (g && anyDismiss(g, me.id) && reviewOpen) run(() => dismissGroup(g))
          break
        case 'h':
        case 'u':
          if (g?.can.review && reviewOpen) run(() => hideGroup(g))
          break
        case 'x':
          if (g?.can.delete) run(() => deleteGroup(g))
          break
        case 'w':
          if (g) run(() => openPanel(g, 'warn'))
          break
        case 's':
          if (g) run(() => openPanel(g, 'suspend'))
          break
        case 'b':
          if (g) run(() => openPanel(g, 'ban'))
          break
        case 'o':
          if (g && canOpenChat) run(() => openChat(g.flags.find((f) => f.conversationId)))
          break
        case 'l':
          if (g && canSpectate) run(() => void spectate(g.flags.find((f) => f.conversationId)))
          break
        case 'p':
          if (g?.user && onOpenUser) run(() => onOpenUser(g.user!.id))
          break
        case '?':
          run(() => setShowKeys((v) => !v))
          break
        default:
          break
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // Rebuilt with the latest list and cursor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups, cursor, panel, reviewOpen, canOpenChat, canSpectate])

  const counts = data?.counts
  const anyReview = groups.some((g) => g.can.review)

  return (
    <div className="mq admin-stack" data-testid="admin-queue">
      <div className="mq-toolbar">
        <div className="chips mq-types" role="group" aria-label="Show">
          {TYPE_FILTERS.map((t) => {
            const n = counts ? counts[t.key] : undefined
            return (
              <button
                key={t.key}
                type="button"
                className={`filter-chip${query.type === t.key ? ' active' : ''}`}
                aria-pressed={query.type === t.key}
                data-testid={`admin-queue-type-${t.key}`}
                onClick={() => setQuery({ type: t.key })}
              >
                {t.label}
                {n !== undefined && n > 0 && <span className="mq-chip-count">{n > 999 ? '999+' : n}</span>}
              </button>
            )
          })}
        </div>
        <span className="ux2-queue-count" data-testid="admin-queue-count" aria-live="polite">
          {reviewOpen ? 'Needs review' : 'Showing'}: <strong>{counts ? counts.all.toLocaleString() : '…'}</strong>
        </span>
      </div>

      <div className="mq-filters">
        <label className="mq-select">
          <span>Status</span>
          <select className="input" data-testid="admin-queue-status" value={query.status} onChange={(e) => setQuery({ status: e.target.value as FlagStatus | 'all' })}>
            {STATUS_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </label>
        <label className="mq-select">
          <span>Order</span>
          <select className="input" data-testid="admin-queue-sort" value={query.sort} onChange={(e) => setQuery({ sort: e.target.value as QueueQuery['sort'] })}>
            <option value="newest">Newest first</option>
            <option value="severity">Most severe first</option>
          </select>
        </label>
        <label className="mq-select">
          <span>Severity</span>
          <select className="input" data-testid="admin-queue-severity" value={query.severity} onChange={(e) => setQuery({ severity: e.target.value as Severity | 'all' })}>
            <option value="all">Any</option>
            <option value="high">High</option>
            <option value="medium">Medium</option>
            <option value="low">Low</option>
          </select>
        </label>
        <label className="mq-select">
          <span>Category</span>
          <select className="input" data-testid="admin-queue-category" value={query.category} onChange={(e) => setQuery({ category: e.target.value })}>
            {CATEGORY_OPTIONS.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
          </select>
        </label>
        <label className="toggle-row mq-group-toggle">
          <input
            type="checkbox"
            className="switch"
            data-testid="admin-queue-group"
            checked={query.group === 'author'}
            onChange={(e) => setQuery({ group: e.target.checked ? 'author' : 'none' })}
          />
          <span>Group by author</span>
        </label>
      </div>

      {showKeys ? (
        <div className="ux2-hints mq-keys" aria-label="Keyboard shortcuts" data-testid="admin-flag-keys">
          <span><kbd>J</kbd><kbd>K</kbd> move</span>
          <span><kbd>Space</kbd> select</span>
          {anyReview && reviewOpen && <span><kbd>D</kbd> dismiss</span>}
          {anyReview && reviewOpen && <span><kbd>H</kbd> uphold &amp; hide</span>}
          {groups.some((g) => g.can.delete) && <span><kbd>X</kbd> delete</span>}
          {groups.some((g) => g.can.warn) && <span><kbd>W</kbd> warn</span>}
          {groups.some((g) => g.can.suspend) && <span><kbd>S</kbd> suspend</span>}
          {groups.some((g) => g.can.ban) && <span><kbd>B</kbd> ban</span>}
          {canOpenChat && <span><kbd>O</kbd> open chat</span>}
          {canSpectate && <span><kbd>L</kbd> spectate</span>}
          {onOpenUser && <span><kbd>P</kbd> profile</span>}
          <button type="button" className="btn small ghost mq-keys-toggle" onClick={() => setShowKeys(false)}>Hide <kbd>?</kbd></button>
        </div>
      ) : (
        <button type="button" className="btn small ghost mq-keys-show" onClick={() => setShowKeys(true)}>Keyboard shortcuts <kbd>?</kbd></button>
      )}

      {picked.size > 0 && (
        <div className="ux2-bulkbar" role="region" aria-label="Bulk actions" data-testid="admin-flag-bulk-bar">
          <span className="ux2-bulkbar-count" data-testid="admin-flag-bulk-count">
            {plural(picked.size, 'item')} selected · {plural(pickedIds.length, 'flag')}
          </span>
          {reviewOpen && pickedIds.length > 0 && (
            <>
              <button type="button" className="btn small" data-testid="admin-bulk-dismiss" disabled={busy} onClick={() => bulk('dismiss')}>
                Dismiss selected
              </button>
              <button type="button" className="btn small danger" data-testid="admin-bulk-uphold" disabled={busy} onClick={() => bulk('uphold')}>
                Uphold &amp; hide selected
              </button>
            </>
          )}
          <button type="button" className="btn small ghost" onClick={() => setPicked(new Set())}>Clear</button>
        </div>
      )}

      {error && <div className="form-error">{error}</div>}
      {loading && !data && <p className="muted-text">Loading the queue...</p>}
      {data && groups.length === 0 && (
        <div className="mq-empty" data-testid="admin-queue-empty">
          <strong>{reviewOpen ? 'All clear.' : 'Nothing here.'}</strong>
          <span className="muted-text">{reviewOpen ? 'Nothing needs review in this view. New flags appear here live.' : 'No items match these filters.'}</span>
        </div>
      )}

      {groups.length > 0 && (
        <label className="mq-select-all">
          <input type="checkbox" data-testid="admin-flag-select-all" checked={allPicked} onChange={() => setPicked(allPicked ? new Set() : new Set(groups.map((g) => g.key)))} />
          <span className="muted-text">Select all on this page</span>
        </label>
      )}

      <div className="mq-list" ref={listRef}>
        {groups.map((g, i) => (
          <QueueItem
            key={g.key}
            index={i}
            me={me}
            group={g}
            grouped={query.group === 'author'}
            active={i === cursor}
            selected={picked.has(g.key)}
            busy={busy}
            reviewOpen={reviewOpen}
            panel={panel?.key === g.key ? panel.kind : null}
            transcriptReason={policy.transcriptReason}
            requireReason={policy.requireReason}
            canOpenChat={canOpenChat}
            canSpectate={canSpectate}
            onFocus={() => setCursor(i)}
            onPick={() => togglePick(g.key)}
            onDismiss={() => dismissGroup(g)}
            onHide={() => hideGroup(g)}
            onDelete={() => deleteGroup(g)}
            onFlag={(f, a) => flagAction(g, f, a)}
            onOpenChat={openChat}
            onSpectate={(f) => void spectate(f)}
            onOpenUser={onOpenUser && g.user ? () => onOpenUser(g.user!.id) : undefined}
            onPanel={(kind) => (kind ? openPanel(g, kind) : setPanel(null))}
            onPunish={(kind, opts) => punish(g, kind, opts)}
            onNameDone={() => dropAndReload([g.key])}
          />
        ))}
      </div>

      <Pager page={query.page} total={data?.total ?? 0} pageSize={data?.pageSize ?? 20} onPage={(p) => { savedQuery = { ...query, page: p }; setQueryState(savedQuery); setCursor(0) }} />
    </div>
  )
}

interface ItemProps {
  index: number
  me: Me
  group: QueueGroup
  grouped: boolean
  active: boolean
  selected: boolean
  busy: boolean
  reviewOpen: boolean
  panel: PanelKind | null
  transcriptReason: boolean
  requireReason: boolean
  canOpenChat: boolean
  canSpectate: boolean
  onFocus: () => void
  onPick: () => void
  onDismiss: () => void
  onHide: () => void
  onDelete: () => void
  onFlag: (f: QueueFlag, action: 'dismiss' | 'uphold' | 'delete' | 'reopen') => void
  onOpenChat: (f: QueueFlag) => void
  onSpectate: (f: QueueFlag) => void
  onOpenUser?: () => void
  onPanel: (kind: PanelKind | null) => void
  onPunish: (kind: PanelKind, opts: { reason: string; ms?: number; upholdFlags: boolean }) => void
  onNameDone: () => void
}

function QueueItem(p: ItemProps) {
  const { group: g } = p
  const u = g.user
  const more = g.count - g.flags.length
  const openCount = p.reviewOpen ? g.flagIds.length : g.flags.filter((f) => f.status === 'open').length
  const suspended = !!u?.suspendedUntil && u.suspendedUntil > Date.now()
  const types = [...new Set(g.flags.map((f) => f.type))]
  const contextFlag = g.flags.find((f) => f.messageId && f.conversationId && f.type !== 'name')
  const canDeleteAny = g.can.delete && g.flags.some((f) => f.status === 'open' && f.messageId && !f.messageDeleted)
  const multi = g.count > 1

  return (
    <article
      className={`mq-item sev-border-${g.maxSeverity}${p.active ? ' is-active' : ''}${p.selected ? ' is-selected' : ''}`}
      data-testid="admin-queue-item"
      data-queue-index={p.index}
      data-count={g.count}
      aria-current={p.active ? 'true' : undefined}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button, a, input, select, textarea, label')) p.onFocus()
      }}
    >
      <header className="mq-head">
        <label className="mq-pick" aria-label={u ? `Select items from @${u.username}` : 'Select item'}>
          <input type="checkbox" data-testid="admin-flag-select" checked={p.selected} onChange={p.onPick} />
        </label>
        {u && <Avatar name={u.displayName} color={u.avatarColor} url={u.avatarUrl} size={34} />}
        <div className="mq-who">
          <span className="mq-name">
            {u ? u.displayName : 'Deleted account'} {u && u.role !== 'user' && <RoleBadge role={u.role} />}
          </span>
          {u && <span className="muted-text">@{u.username}{u.strikes ? ` · ${plural(u.strikes, 'strike')}` : ''}</span>}
        </div>
        <div className="mq-chips">
          {p.grouped && multi && <span className="chip mq-count" data-testid="admin-queue-group-count">{plural(g.count, 'flag')}</span>}
          <SeverityChip severity={g.maxSeverity} />
          {types.map((t) => <span key={t} className={`chip mq-type mq-type-${t}`}>{TYPE_LABEL[t]}</span>)}
          {u?.bannedAt && <span className="status-chip banned">Banned</span>}
          {suspended && <span className="status-chip suspended">Suspended</span>}
          <span className="muted-text mq-time" title={fmtDateTime(g.latestAt)}>{relativeTime(g.latestAt)}</span>
        </div>
      </header>

      <div className="mq-flags">
        {g.flags.map((f) => (
          <FlagRow key={f.id} {...p} flag={f} compact={multi} showContext={p.active && f.id === contextFlag?.id} />
        ))}
        {more > 0 && <p className="muted-text mq-more">+ {plural(more, 'more flag')} from this author{g.flagIds.length < g.count ? ' (actions cover the newest 200)' : ''}</p>}
      </div>

      <footer className="mq-actions">
        {multi && p.reviewOpen && anyDismiss(g, p.me.id) && openCount > 0 && (
          <>
            <button type="button" className="btn small" data-testid={multi ? 'admin-queue-group-dismiss' : 'admin-flag-dismiss'} disabled={p.busy} onClick={p.onDismiss} title="D">
              {multi ? `Dismiss all ${openCount}` : 'Dismiss'}
            </button>
            {g.can.review && <button type="button" className="btn small" data-testid={multi ? 'admin-queue-group-hide' : 'admin-flag-uphold'} disabled={p.busy} onClick={p.onHide} title="H: the flag is upheld, the message hidden and the author gets a strike">
              {multi ? `Uphold & hide all ${openCount}` : 'Uphold & hide'}
            </button>}
          </>
        )}
        {multi && canDeleteAny && (
          <button type="button" className="btn small danger" data-testid={multi ? 'admin-queue-group-delete' : 'admin-flag-delete'} disabled={p.busy} onClick={p.onDelete} title="X">
            {multi ? 'Delete shown messages' : 'Delete message'}
          </button>
        )}
        <span className="mq-actions-sep" aria-hidden="true" />
        {g.can.warn && u && (
          <button type="button" className="btn small" data-testid="admin-queue-warn" disabled={p.busy} aria-expanded={p.panel === 'warn'} onClick={() => p.onPanel(p.panel === 'warn' ? null : 'warn')} title="W">
            Warn
          </button>
        )}
        {g.can.suspend && u && (
          <button type="button" className="btn small" data-testid="admin-queue-suspend" disabled={p.busy} aria-expanded={p.panel === 'suspend'} onClick={() => p.onPanel(p.panel === 'suspend' ? null : 'suspend')} title="S">
            {suspended ? 'Extend suspension' : 'Suspend'}
          </button>
        )}
        {g.can.ban && u && !u.bannedAt && (
          <button type="button" className="btn small danger" data-testid="admin-queue-ban" disabled={p.busy} aria-expanded={p.panel === 'ban'} onClick={() => p.onPanel(p.panel === 'ban' ? null : 'ban')} title="B">
            Ban
          </button>
        )}
        {p.onOpenUser && (
          <button type="button" className="btn small ghost" data-testid="admin-queue-profile" onClick={p.onOpenUser} title="P">
            Profile
          </button>
        )}
      </footer>

      {p.panel && u && (
        <AuthorPanel
          kind={p.panel}
          username={u.username}
          defaultReason={suggestedReason(g)}
          openCount={g.can.review ? openCount : 0}
          requireReason={p.requireReason}
          busy={p.busy}
          onCancel={() => p.onPanel(null)}
          onSubmit={(opts) => p.onPunish(p.panel!, opts)}
        />
      )}
    </article>
  )
}

function FlagRow(p: ItemProps & { flag: QueueFlag; compact: boolean; showContext: boolean }) {
  const { flag: f, group: g } = p
  const open = f.status === 'open'
  const conv = convLabel(f.conversation)
  return (
    <section className={`admin-flag-row mq-flag sev-border-${f.severity}`} data-testid="admin-flag-row" data-flag-id={f.id} data-message-id={f.messageId ?? undefined} data-flag-type={f.type}>
      <div className="mq-flag-meta">
        <SeverityChip severity={f.severity} />
        <span className={`chip mq-type mq-type-${f.type}`}>{TYPE_LABEL[f.type]}</span>
        {!open && <span className={`status-chip flag-${f.status}`}>{f.status}</span>}
        {f.messageHidden && <span className="hidden-tag">Hidden</span>}
        {f.messageDeleted && <span className="hidden-tag">Deleted</span>}
        <span className="mq-src">{sourceLabel(f)}</span>
        {conv && <span className="muted-text">in {conv}</span>}
        <span className="muted-text" title={fmtDateTime(f.createdAt)}>{relativeTime(f.createdAt)}</span>
      </div>
      {f.categories.filter((c) => c !== 'reported').length > 0 && (
        <div className="chips mq-cats">
          {f.categories.filter((c) => c !== 'reported').map((c) => <span key={c} className="chip category-chip">{c.replace(/_/g, ' ')}</span>)}
        </div>
      )}
      {f.reason && <p className="flag-reason">{f.reason}</p>}
      <NameFlagExtras flag={f} onDone={p.onNameDone} />
      {p.showContext ? (
        <ContextView flag={f} transcriptReason={p.transcriptReason} enabled={can(p.me, 'view_conversations')} />
      ) : (
        <blockquote className="flag-snapshot">{f.body || <em className="muted-text">(no text captured)</em>}</blockquote>
      )}
      {f.attachment && <AttachmentPreview attachment={f.attachment} sensitive={f.type === 'image'} />}
      <div className="mq-flag-actions">
        {open && p.reviewOpen && canDismiss(g, f, p.me.id) && (
          <>
            <button type="button" className="btn tiny" data-testid="admin-flag-dismiss" disabled={p.busy} onClick={() => p.onFlag(f, 'dismiss')}>Dismiss</button>
            {g.can.review && <button type="button" className="btn tiny" data-testid="admin-flag-uphold" disabled={p.busy} onClick={() => p.onFlag(f, 'uphold')}>Uphold &amp; hide</button>}
          </>
        )}
        {open && g.can.delete && f.messageId && !f.messageDeleted && (
          <button type="button" className="btn tiny danger" data-testid="admin-flag-delete" disabled={p.busy} onClick={() => p.onFlag(f, 'delete')}>Delete</button>
        )}
        {!open && g.can.review && (
          <button type="button" className="btn tiny" data-testid="admin-flag-reopen" disabled={p.busy} onClick={() => p.onFlag(f, 'reopen')}>Reopen</button>
        )}
        {p.canOpenChat && f.conversationId && (
          <button type="button" className="btn tiny ghost" data-testid="admin-flag-open-conversation" onClick={() => p.onOpenChat(f)}>Open chat</button>
        )}
        {p.canSpectate && f.conversationId && (
          <button type="button" className="btn tiny ghost" data-testid="admin-flag-spectate" onClick={() => p.onSpectate(f)}>
            <span className="cv-live-dot" aria-hidden="true" /> Spectate
          </button>
        )}
      </div>
    </section>
  )
}

/** The flagged message with a couple of messages around it (the audited admin transcript endpoint, one request). */
function ContextView({ flag, transcriptReason, enabled }: { flag: QueueFlag; transcriptReason: boolean; enabled: boolean }) {
  const [msgs, setMsgs] = useState<Message[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [reason, setReason] = useState<string | null>(transcriptReason ? null : CONTEXT_REASON)

  useEffect(() => {
    if (!enabled || !reason || !flag.conversationId || !flag.messageId) return
    let live = true
    adminUx2Api
      .conversationWindow(flag.conversationId, { around: flag.messageId, limit: 5, reason })
      .then((r) => { if (live) setMsgs(r.messages) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [enabled, reason, flag.conversationId, flag.messageId])

  const snapshot = <blockquote className="flag-snapshot">{flag.body || <em className="muted-text">(no text captured)</em>}</blockquote>
  if (!enabled || failed) return snapshot
  if (!reason) {
    return (
      <>
        {snapshot}
        <button
          type="button"
          className="btn tiny ghost"
          data-testid="admin-queue-context-load"
          onClick={async () => {
            const r = await askReason({ title: 'Why are you reading this conversation?', confirmLabel: 'Show context', required: true })
            if (r) setReason(r)
          }}
        >
          Show surrounding messages
        </button>
      </>
    )
  }
  if (!msgs) return snapshot
  return (
    <ol className="mq-context" data-testid="admin-queue-context" aria-label="The flagged message with the messages around it">
      {msgs.map((m) => {
        const target = m.id === flag.messageId
        return (
          <li key={m.id} className={target ? 'is-target' : undefined}>
            <span className="mq-context-author">{m.author?.displayName ?? 'Someone'}</span>
            <span className="mq-context-body">
              {target ? (flag.body || m.body) : m.deleted ? <em className="muted-text">(deleted)</em> : m.body || (m.attachment ? <em className="muted-text">(attachment)</em> : '')}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function AttachmentPreview({ attachment, sensitive }: { attachment: NonNullable<QueueFlag['attachment']>; sensitive: boolean }) {
  const [shown, setShown] = useState(!sensitive)
  const isImage = attachment.type.startsWith('image/')
  if (!isImage) return <p className="muted-text mq-attach">Attachment: {attachment.name || attachment.type || 'file'}</p>
  return (
    <div className={`mq-attach-img${shown ? '' : ' is-blurred'}`}>
      <img src={attachment.url} alt={attachment.name || 'Flagged image'} loading="lazy" />
      {!shown && (
        <button type="button" className="btn tiny" data-testid="admin-queue-image-reveal" onClick={() => setShown(true)}>
          Show image
        </button>
      )}
    </div>
  )
}

function AuthorPanel({
  kind,
  username,
  defaultReason,
  openCount,
  requireReason,
  busy,
  onCancel,
  onSubmit,
}: {
  kind: PanelKind
  username: string
  defaultReason: string
  openCount: number
  requireReason: boolean
  busy: boolean
  onCancel: () => void
  onSubmit: (opts: { reason: string; ms?: number; upholdFlags: boolean }) => void
}) {
  const [reason, setReason] = useState(kind === 'warn' ? `Please follow the rules: ${defaultReason.toLowerCase()}.` : defaultReason)
  const [ms, setMs] = useState(SUSPEND_OPTIONS[1].ms)
  const [upholdFlags, setUpholdFlags] = useState(true)
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  const needs = kind === 'warn' ? 1 : requireReason ? MIN_REASON : 0
  const ready = reason.trim().length >= needs && !busy
  const submit = () => ready && onSubmit({ reason, ms: kind === 'suspend' ? ms : undefined, upholdFlags: upholdFlags && openCount > 0 })
  const title = kind === 'warn' ? `Warn @${username}` : kind === 'suspend' ? `Suspend @${username}` : `Ban @${username}`
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onCancel()
    } else if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
      e.preventDefault()
      submit()
    }
  }
  return (
    <div className="mq-panel inline-panel" role="group" aria-label={title} data-testid={`admin-queue-panel-${kind}`} onKeyDown={onKeyDown}>
      <strong className="mq-panel-title">{title}</strong>
      {kind === 'suspend' && (
        <div className="chips" role="group" aria-label="Suspend for">
          {SUSPEND_OPTIONS.map((o) => (
            <button key={o.label} type="button" className={`filter-chip${ms === o.ms ? ' active' : ''}`} aria-pressed={ms === o.ms} onClick={() => setMs(o.ms)}>
              {o.label}
            </button>
          ))}
        </div>
      )}
      <label className="field">
        <span className="label">{kind === 'warn' ? 'Warning they will see' : `Reason${requireReason ? '' : ' (optional)'}, kept in the audit log`}</span>
        <input ref={inputRef} className="input" data-testid="admin-queue-reason" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </label>
      {kind !== 'warn' && (
        <div className="chips" role="group" aria-label="Reason presets">
          {REASON_PRESETS.map((r) => (
            <button key={r} type="button" className={`filter-chip${reason === r ? ' active' : ''}`} onClick={() => setReason(r)}>
              {r}
            </button>
          ))}
        </div>
      )}
      {openCount > 0 && (
        <label className="toggle-row">
          <input type="checkbox" checked={upholdFlags} data-testid="admin-queue-uphold-too" onChange={(e) => setUpholdFlags(e.target.checked)} />
          <span>Also uphold {plural(openCount, 'open flag')} and hide the messages</span>
        </label>
      )}
      <div className="btn-row">
        <button type="button" className="btn small" onClick={onCancel}>Cancel</button>
        <button type="button" className={`btn small ${kind === 'warn' ? 'primary' : 'danger'}`} data-testid="admin-queue-panel-submit" disabled={!ready} onClick={submit}>
          {kind === 'warn' ? 'Send warning' : kind === 'suspend' ? 'Suspend' : 'Ban'} <kbd>Enter</kbd>
        </button>
      </div>
    </div>
  )
}
