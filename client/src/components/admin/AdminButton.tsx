import { useFlagBadge } from '../../modstate'
import { IconButton } from '../Icon'
import { ShieldIcon } from './shared'

/**
 * Shield button in the sidebar head (admins only). Badge counts moderation:flag events since the console was last opened;
 * it is shown only to accounts that can review flags (`showBadge`), so nobody sees a count for a queue they cannot open.
 */
export function AdminButton({ onClick, showBadge = true }: { onClick: () => void; showBadge?: boolean }) {
  const flagCount = useFlagBadge()
  const count = showBadge ? flagCount : 0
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
