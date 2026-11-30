import { useState } from 'react'
import type { Me } from '../../../types'
import { StorageView } from './StorageView'
import { StatusView } from './StatusView'
import { can, canBase } from '../access'
import '../analytics/analytics.css'
import './system.css'

type View = 'storage' | 'status'
const VIEWS: { key: View; label: string }[] = [
  { key: 'storage', label: 'Storage' },
  { key: 'status', label: 'Status' },
]

/** view_system (the server enforces it too): database and file storage, deploy info, jobs and free-plan limits. */
export function SystemTab({ me }: { me: Me }) {
  const [view, setView] = useState<View>('storage')
  // The console lists this section only with view_system; render nothing (not a placeholder) for anyone else.
  if (!can(me, 'view_system')) return null
  // Deleting and purging files needs delete_messages from the base role (server requireDelete), not just a custom role.
  const canDelete = canBase(me, 'delete_messages')
  return (
    <div className="an sy" data-testid="admin-system">
      <div className="an-subnav" role="tablist" aria-label="System views">
        {VIEWS.map((v) => (
          <button key={v.key} type="button" role="tab" aria-selected={view === v.key} className={view === v.key ? 'on' : ''} data-testid={`system-tab-${v.key}`} onClick={() => setView(v.key)}>
            {v.label}
          </button>
        ))}
      </div>
      {view === 'storage' ? <StorageView canDelete={canDelete} /> : <StatusView />}
    </div>
  )
}
