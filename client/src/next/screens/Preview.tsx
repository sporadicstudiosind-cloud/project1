import { Login } from './Login'
import { Resting } from './Resting'
import { Offline } from './Offline'
import { Boot } from './Boot'
import { SidebarSkeleton, MessagesSkeleton, AdminTableSkeleton } from './Skeletons'

export default function Preview() {
  const q = new URLSearchParams(location.search)
  const s = q.get('screen')
  document.documentElement.dataset.glass = 'full'
  if (s === 'resting') return <Resting message={q.get('m') ?? 'Back soon. Thanks for your patience!'} />
  if (s === 'offline') return <Offline variant="screen" nextRetryAt={Date.now() + 8000} attempt={2} onRetry={() => {}} />
  if (s === 'boot') return <Boot ready={false} onDone={() => {}} />
  if (s === 'skeletons') return <div className="ds-root" style={{ display: 'grid', gap: 16, padding: 16 }}><SidebarSkeleton /><MessagesSkeleton /><AdminTableSkeleton /></div>
  return <Login />
}
