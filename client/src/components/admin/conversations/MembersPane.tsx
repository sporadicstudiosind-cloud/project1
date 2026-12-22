import { useEffect, useState } from 'react'
import type { Me } from '../../../types'
import { confirmDialog, promptDialog } from '../../../ui'
import { askReason, fmtDate, fmtDateTime, Guard, Notice, Pager, relativeTime, StatusChip, useLoader, useNotice } from '../shared'
import { nf } from '../analytics/charts'
import { Loading } from '../analytics/parts'
import { convApi, lacksPermission, type ConvMember } from './api'

const NOTIFY_LABEL: Record<ConvMember['notify'], string> = { all: 'All messages', mentions: 'Mentions only', none: 'Muted' }
const GROUP_ROLE: Record<ConvMember['groupRole'], string> = { owner: 'Owner', admin: 'Admin', member: 'Member' }

export function MembersPane({
  conversationId,
  canAdd,
  reason,
  onOpenUser,
  onFilterMember,
  onDeleted,
}: {
  conversationId: number
  /** Site owner, in a group. */
  canAdd?: boolean
  reason?: string
  me: Me
  onOpenUser?: (id: number) => void
  onFilterMember: (username: string) => void
  onDeleted: () => void
}) {
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const list = useLoader(() => convApi.members(conversationId, q, page, reason), [conversationId, q, page, reason])
  const { notice, ok, fail, setNotice } = useNotice()

  useEffect(() => {
    const t = window.setTimeout(() => {
      setQ(input.trim())
      setPage(1)
    }, 300)
    return () => window.clearTimeout(t)
  }, [input])

  const add = async () => {
    const username = await promptDialog({ title: 'Add someone to this group', label: 'Username (yours works too)', placeholder: '@username', confirmLabel: 'Add', maxLength: 64, testid: 'admin-add-member-input' })
    if (!username?.trim()) return
    setNotice(null)
    try {
      const { displayName } = await convApi.addMember(conversationId, username.trim())
      ok(`${displayName} was added. The group sees that you did this.`)
      list.reload()
    } catch (err) {
      fail(err)
    }
  }

  const remove = async (m: ConvMember) => {
    const yes = await confirmDialog({
      title: `Remove ${m.displayName} from this group?`,
      body: 'They lose access to the conversation straight away. If they are the last member, the group is deleted. The removal is recorded in the audit log.',
      confirmLabel: 'Remove from group',
      danger: true,
    })
    if (!yes) return
    const why = await askReason({ title: 'Reason for removing this member', confirmLabel: 'Remove', required: false })
    if (why === null) return
    setNotice(null)
    try {
      const res = await convApi.removeMember(conversationId, m.id, why || undefined)
      if (res.conversationDeleted) {
        onDeleted()
        return
      }
      ok(`${m.displayName} was removed from the group`)
      list.reload()
    } catch (err) {
      fail(err)
    }
  }

  const data = list.data
  return (
    <div className="an-view" data-testid="admin-conversation-members">
      <div className="cv-pane-tools">
        <input className="input cv-search" type="search" placeholder="Search members" aria-label="Search members" value={input} onChange={(e) => setInput(e.target.value)} />
        {data && <span className="muted-text" role="status">{nf(data.total)} member{data.total === 1 ? '' : 's'}</span>}
        {canAdd && <button type="button" className="btn small" data-testid="admin-add-member" onClick={() => void add()}>Add someone</button>}
      </div>
      <Notice notice={notice} />
      {!data ? <Loading error={list.error} /> : (
        <>
          <div className="table-wrap">
            <table className="admin-table cv-members">
              <caption className="sr-only">Members of this conversation</caption>
              <thead>
                <tr>
                  <th scope="col">Member</th>
                  <th scope="col">Group role</th>
                  <th scope="col" className="hide-sm">Nickname</th>
                  <th scope="col" className="hide-sm">Joined</th>
                  <th scope="col" className="hide-sm">Last read</th>
                  <th scope="col" className="num">Messages</th>
                  <th scope="col" className="hide-sm">Notifications</th>
                  <th scope="col"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {data.members.map((m) => (
                  <tr key={m.id} data-testid="admin-conversation-member-row">
                    <td>
                      <div className="user-cell-text">
                        <span className="user-name">{m.displayName}</span>
                        <span className="muted-text cv-sub">
                          @{m.username}
                          {m.siteRole !== 'user' && <> · <strong>{m.siteRole === 'mod' ? 'Mod' : m.siteRole === 'trial' ? 'Trial mod' : m.siteRole === 'admin' ? 'Admin' : 'Owner'}</strong></>}
                        </span>
                        {(m.banned || m.suspended) && (
                          <span className="cv-flags">
                            {m.banned && <StatusChip tone="danger">Banned</StatusChip>}
                            {m.suspended && <StatusChip tone="warning">Suspended</StatusChip>}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>{GROUP_ROLE[m.groupRole]}</td>
                    <td className="hide-sm">{m.nickname ?? <span className="muted-text">—</span>}</td>
                    <td className="nowrap hide-sm" title={fmtDateTime(m.joinedAt)}>{fmtDate(m.joinedAt)}</td>
                    <td className="nowrap hide-sm" title={m.lastReadAt ? fmtDateTime(m.lastReadAt) : undefined}>
                      {m.lastReadAt ? relativeTime(m.lastReadAt) : <span className="muted-text">Nothing read</span>}
                    </td>
                    <td className="num" title={m.lastMessageAt ? `Last message ${fmtDateTime(m.lastMessageAt)}` : undefined}>{nf(m.messageCount)}</td>
                    <td className="hide-sm">
                      {NOTIFY_LABEL[m.notify]}
                      {(m.archived || m.pinned) && <span className="muted-text"> · {[m.pinned && 'pinned', m.archived && 'archived'].filter(Boolean).join(', ')}</span>}
                    </td>
                    <td>
                      <div className="cv-row-actions">
                        {onOpenUser && (
                          <button type="button" className="btn small ghost" onClick={() => onOpenUser(m.id)} aria-label={`Open ${m.displayName} in Users`}>
                            Open user
                          </button>
                        )}
                        <button type="button" className="btn small ghost" onClick={() => onFilterMember(m.username)} aria-label={`Conversations ${m.displayName} is in`}>
                          Their chats
                        </button>
                        {!lacksPermission(m.removable) && (
                          <Guard allowed={!m.removable} reason={m.removable}>
                            <button type="button" className="btn small ghost danger" data-testid="admin-conversation-remove-member" onClick={() => void remove(m)} aria-label={`Remove ${m.displayName} from the group`}>
                              Remove
                            </button>
                          </Guard>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {data.members.length === 0 && <p className="muted-text table-empty">No members match.</p>}
          </div>
          {data.total > data.pageSize && <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />}
        </>
      )}
    </div>
  )
}
