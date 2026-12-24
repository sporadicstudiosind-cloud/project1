import { useEffect, useState } from 'react'
import { actions } from '../../actions'
import { adminApi } from '../../adminApi'
import { errorMessage } from '../../api'
import { selection, useSelection } from '../../selection'
import type { Me, Message } from '../../types'
import { toast } from '../../ui'
import { canModerate } from '../admin/access'
import { confirmDelete } from './MessageMenu'

/** Replaces the composer while selecting: "N selected · Delete · Cancel". Deletes own messages normally, others as staff. */
export function SelectionBar({ convId, items, me, staffOnly = false }: { convId: number; items: Message[]; me: Me; staffOnly?: boolean }) {
  const sel = useSelection()
  const [busy, setBusy] = useState(false)
  useEffect(() => () => selection.clear(), [convId])
  const targets = items.filter((m) => sel.ids.has(m.id) && m.id > 0 && !m.deleted && ((!staffOnly && m.userId === me.id) || canModerate(me, m.author, 'delete_messages')))

  const del = async () => {
    if (!targets.length || !(await confirmDelete())) return
    setBusy(true)
    let failed = 0
    for (const m of targets) {
      try {
        if (!staffOnly && m.userId === me.id) await actions.deleteMessage(convId, m.id)
        else await adminApi.deleteMessage(m.id)
      } catch (err) {
        failed++
        if (failed === 1) toast.error(errorMessage(err))
      }
    }
    setBusy(false)
    toast.success(`Deleted ${targets.length - failed} message${targets.length - failed === 1 ? '' : 's'}`)
    selection.clear()
  }

  return (
    <div className="selection-bar" data-testid="selection-bar">
      <span>{sel.ids.size} selected{targets.length < sel.ids.size ? ` · ${targets.length} deletable` : ''}</span>
      <span style={{ display: 'flex', gap: 8 }}>
        <button type="button" className="btn small" onClick={() => selection.clear()} disabled={busy}>Cancel</button>
        <button type="button" className="btn small danger" data-testid="selection-delete" onClick={() => void del()} disabled={busy || !targets.length}>
          Delete{targets.length ? ` (${targets.length})` : ''}
        </button>
      </span>
    </div>
  )
}
