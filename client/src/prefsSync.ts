// ---- prefs ---- Applies the account's appearance prefs to this device and seeds the account from local values.
import { getThemeSetting, setThemeSetting } from './theme'
import { getChatBg, setChatBg } from './chatbg'
import {
  getDensity, getFontSize, getReduceMotionPref, setDensity, setFontSize, setReduceMotionPref,
} from './components/settings/appearance'
import { queuePrefsSync, setPrefsSyncEnabled, withoutPrefsSync } from './prefsQueue'
import type { AccountPrefs } from './types'

function local(): Required<Omit<AccountPrefs, 'motion' | 'ultra' | 'homeWidgets'>> {
  return {
    mode: getThemeSetting(), chatBg: getChatBg(), density: getDensity(), fontSize: getFontSize(), reduceMotion: getReduceMotionPref(),
  }
}

/**
 * Sign-in / account update: account prefs win over local ones. Keys the account has never stored are seeded from
 * this device (when they differ from the defaults), so an existing user's setup follows them to other devices.
 */
export function applyAccountPrefs(prefs: AccountPrefs | undefined): void {
  const p = prefs ?? {}
  const cur = local()
  withoutPrefsSync(() => {
    if (p.mode && p.mode !== cur.mode) setThemeSetting(p.mode)
    if (p.chatBg && p.chatBg !== cur.chatBg) setChatBg(p.chatBg)
    if (p.density && p.density !== cur.density) setDensity(p.density)
    if (p.fontSize && p.fontSize !== cur.fontSize) setFontSize(p.fontSize)
    if (p.reduceMotion !== undefined && p.reduceMotion !== cur.reduceMotion) setReduceMotionPref(p.reduceMotion)
  })
  setPrefsSyncEnabled(true)
  const seed: AccountPrefs = {}
  if (p.mode === undefined && cur.mode !== 'system') seed.mode = cur.mode
  if (p.chatBg === undefined && cur.chatBg !== 'none') seed.chatBg = cur.chatBg
  if (p.density === undefined && cur.density !== 'comfortable') seed.density = cur.density
  if (p.fontSize === undefined && cur.fontSize !== 'M') seed.fontSize = cur.fontSize
  if (p.reduceMotion === undefined && cur.reduceMotion !== null) seed.reduceMotion = cur.reduceMotion
  if (Object.keys(seed).length) queuePrefsSync(seed)
}

export function stopPrefsSync(): void {
  setPrefsSyncEnabled(false)
}
