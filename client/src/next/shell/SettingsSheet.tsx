import { useEffect, useState } from 'react'
import { actions } from '../../actions'
import { AccountSection } from '../../components/settings/AccountSection'
import { AppearanceSection } from '../../components/settings/AppearanceSection'
import { NotificationsSection } from '../../components/settings/NotificationsSection'
import { PrivacySection } from '../../components/settings/PrivacySection'
import { ProfileSection } from '../../components/settings/ProfileSection'
import { SETTINGS_TABS, type SettingsTab } from '../../components/settings/tabs'
import { useServerMeta } from '../../components/shell/meta'
import type { Me } from '../../types'
import { Sheet } from '../../ds'
import { ThemePicker } from '../themes/ThemePicker'
import { useIsMobile } from './hooks'

/** Settings: the five 1.4 tabs and their sections, in a ds Sheet. Sections stay mounted so edits survive tab switches. */
export function SettingsSheet({ me, tab: initial, onClose }: { me: Me; tab: SettingsTab; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>(initial)
  const phone = useIsMobile() // phones pick the section from the You page, so each one is its own page
  const meta = useServerMeta()
  useEffect(() => setTab(initial), [initial])
  return (
    <Sheet open onClose={onClose} title={phone ? SETTINGS_TABS.find((t) => t.id === tab)!.label : 'Settings'}>
      <div className="nx-settings">
        {!phone && <div className="nx-settings-tabs" role="tablist" aria-label="Settings sections">
          {SETTINGS_TABS.map((t) => (
            <button key={t.id} type="button" role="tab" id={`settings-${t.id}-tab`} aria-selected={tab === t.id} aria-controls={`settings-${t.id}-panel`} data-testid={`settings-tab-${t.id}`} className={`nx-settings-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => setTab(t.id)}>
              <span aria-hidden="true">{t.icon}</span> {t.label}
            </button>
          ))}
        </div>}
        <div className="settings-content nx-settings-content">
          <div role="tabpanel" id="settings-profile-panel" aria-labelledby="settings-profile-tab" hidden={tab !== 'profile'}><ProfileSection me={me} /></div>
          <div role="tabpanel" id="settings-account-panel" aria-labelledby="settings-account-tab" hidden={tab !== 'account'}><AccountSection me={me} onClose={onClose} /></div>
          <div role="tabpanel" id="settings-privacy-panel" aria-labelledby="settings-privacy-tab" hidden={tab !== 'privacy'}><PrivacySection me={me} /></div>
          <div role="tabpanel" id="settings-notifications-panel" aria-labelledby="settings-notifications-tab" hidden={tab !== 'notifications'}><NotificationsSection /></div>
          <div role="tabpanel" id="settings-appearance-panel" aria-labelledby="settings-appearance-tab" hidden={tab !== 'appearance'}><AppearanceSection me={me} themes={(basics) => <ThemePicker me={me} defaultTheme={meta.defaultTheme ?? undefined} extras={basics} onSaved={(u) => actions.applyUser(u)} />} /></div>
        </div>
      </div>
    </Sheet>
  )
}
