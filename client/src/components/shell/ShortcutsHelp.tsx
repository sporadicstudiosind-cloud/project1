import { Modal } from '../Modal'
import { MOD_KEY } from './useGlobalShortcuts'
import './shell.css'

interface ShortcutRow {
  keys: string[]
  label: string
}

interface ShortcutGroup {
  title: string
  rows: ShortcutRow[]
}

const GROUPS: ShortcutGroup[] = [
  {
    title: 'Find and move',
    rows: [
      { keys: [MOD_KEY, 'K'], label: 'Quick switcher: jump to a conversation or start a DM' },
      { keys: [MOD_KEY, 'Shift', 'F'], label: 'Search messages' },
      { keys: ['Alt', '↑ / ↓'], label: 'Previous or next conversation' },
      { keys: ['Alt', 'Shift', '↑ / ↓'], label: 'Previous or next unread conversation' },
      { keys: ['/'], label: 'Filter conversations' },
    ],
  },
  {
    title: 'Messages',
    rows: [
      { keys: ['↑'], label: 'Edit your last message (when the composer is empty)' },
      { keys: ['Esc'], label: 'Cancel a reply or an edit, close a dialog' },
    ],
  },
  {
    title: 'Help',
    rows: [{ keys: ['?'], label: 'Show this list' }],
  },
]

export function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose}>
      <div className="shortcuts" data-testid="shortcuts-help">
        {GROUPS.map((group) => (
          <section key={group.title} className="shortcuts-group">
            <h3>{group.title}</h3>
            <ul className="shortcuts-list">
              {group.rows.map((row) => (
                <li key={row.label}>
                  <span className="shortcuts-keys">
                    {row.keys.map((k) => (
                      <kbd key={k} className="sc-kbd">
                        {k}
                      </kbd>
                    ))}
                  </span>
                  <span className="shortcuts-label">{row.label}</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
        <p className="muted-text shortcuts-foot">
          Ctrl/Cmd+K and Alt+arrows also work while you type. The single-key shortcuts wait until you leave a text box.
        </p>
      </div>
    </Modal>
  )
}
