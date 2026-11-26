export type SettingsTab = 'profile' | 'account' | 'privacy' | 'notifications' | 'appearance'

/** Order = how often people need them. Each tab has one job; the hint says what lives there. */
export const SETTINGS_TABS: { id: SettingsTab; label: string; hint: string; icon: string }[] = [
  { id: 'profile', label: 'Profile', hint: 'Photo, name, @handle, status', icon: '🙂' },
  { id: 'appearance', label: 'Appearance', hint: 'Theme, background, text size', icon: '🎨' },
  { id: 'notifications', label: 'Notifications', hint: 'Pop-ups, push, sounds, quiet hours', icon: '🔔' },
  { id: 'privacy', label: 'Privacy & safety', hint: 'Who can find you, blocked people', icon: '🛡️' },
  { id: 'account', label: 'Account', hint: 'Password, log out, delete', icon: '🔑' },
]

export function isSettingsTab(value: unknown): value is SettingsTab {
  return SETTINGS_TABS.some((t) => t.id === value)
}
