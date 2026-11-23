import { useFlagBadge } from '../../modstate'
import { IconButton } from '../Icon'
import { ShieldIcon } from './shared'

/** Shield button in the sidebar head (admins only). Badge counts moderation:flag events since the console was last opened. */
export function AdminButton({ onClick }: { onClick: () => void }) {
  const count = useFlagBadge()
  return (
    <IconButton
      label={count > 0 ? `Admin console, ${count} new flag${count === 1 ? '' : 's'}` : 'Admin console'}
      testid="admin-button"
      className="admin-button"
      onClick={onClick}
    >
      <ShieldIcon size={18} />
      {count > 0 && (
        <span className="admin-badge" data-testid="admin-badge">
          {count > 99 ? '99+' : count}
        </span>
      )}
    </IconButton>
  )
}
