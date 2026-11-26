import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { Me } from '../types'
import { Modal } from './Modal'
import { AccountSection } from './settings/AccountSection'
import { AppearanceSection } from './settings/AppearanceSection'
import { NotificationsSection } from './settings/NotificationsSection'
import { PrivacySection } from './settings/PrivacySection'
import { ProfileSection } from './settings/ProfileSection'
import { SETTINGS_TABS, type SettingsTab } from './settings/tabs'
import './settings/settings.css'

export type { SettingsTab } from './settings/tabs'

/**
 * User settings as a tabbed dialog: left nav on desktop, a horizontal tab row on phones.
 * Panels stay mounted while hidden so unsaved edits survive switching tabs.
 */
export function SettingsModal({
  me,
  onClose,
  initialTab = 'profile',
}: {
  me: Me
  onClose: () => void
  initialTab?: SettingsTab
}) {
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const tabRefs = useRef<Partial<Record<SettingsTab, HTMLButtonElement | null>>>({})

  // On phones the tab row scrolls sideways: keep the selected tab in view.
  useEffect(() => {
    tabRefs.current[tab]?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [tab])

  const focusTab = (index: number) => {
    const next = SETTINGS_TABS[(index + SETTINGS_TABS.length) % SETTINGS_TABS.length]
    setTab(next.id)
    tabRefs.current[next.id]?.focus()
  }

  const onTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    switch (e.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        e.preventDefault()
        focusTab(index + 1)
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        e.preventDefault()
        focusTab(index - 1)
        break
      case 'Home':
        e.preventDefault()
        focusTab(0)
        break
      case 'End':
        e.preventDefault()
        focusTab(SETTINGS_TABS.length - 1)
        break
    }
  }

  return (
    <Modal title="Settings" onClose={onClose}>
      <div className="settings-layout">
        <div className="settings-nav" role="tablist" aria-label="Settings sections">
          {SETTINGS_TABS.map((t, index) => {
            const selected = tab === t.id
            return (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[t.id] = el
                }}
                type="button"
                role="tab"
                id={`settings-${t.id}-tab`}
                aria-selected={selected}
                aria-controls={`settings-${t.id}-panel`}
                tabIndex={selected ? 0 : -1}
                data-testid={`settings-tab-${t.id}`}
                className={`settings-tab${selected ? ' selected' : ''}`}
                onClick={() => setTab(t.id)}
                onKeyDown={(e) => onTabKeyDown(e, index)}
              >
                <span className="settings-tab-icon" aria-hidden="true">{t.icon}</span>
                <span className="settings-tab-text">
                  <span className="settings-tab-label">{t.label}</span>
                  <span className="settings-tab-hint">{t.hint}</span>
                </span>
              </button>
            )
          })}
        </div>

        <div className="settings-content">
          <div role="tabpanel" id="settings-profile-panel" aria-labelledby="settings-profile-tab" hidden={tab !== 'profile'}>
            <ProfileSection me={me} />
          </div>
          <div role="tabpanel" id="settings-account-panel" aria-labelledby="settings-account-tab" hidden={tab !== 'account'}>
            <AccountSection me={me} onClose={onClose} />
          </div>
          <div role="tabpanel" id="settings-privacy-panel" aria-labelledby="settings-privacy-tab" hidden={tab !== 'privacy'}>
            <PrivacySection me={me} />
          </div>
          <div
            role="tabpanel"
            id="settings-notifications-panel"
            aria-labelledby="settings-notifications-tab"
            hidden={tab !== 'notifications'}
          >
            <NotificationsSection />
          </div>
          <div role="tabpanel" id="settings-appearance-panel" aria-labelledby="settings-appearance-tab" hidden={tab !== 'appearance'}>
            <AppearanceSection me={me} />
          </div>
        </div>
      </div>
    </Modal>
  )
}
