// ---- prefs ---- Applies the account's appearance prefs to this device and seeds the account from local values.
import { getThemeSetting, setThemeSetting } from './theme'
import { getChatBg, setChatBg } from './chatbg'
import {
  DEFAULT_LOOK, getDensity, getFontSize, getLook, getReduceMotionPref, setDensity, setFontSize, setLook, setReduceMotionPref, type Look,
} from './components/settings/appearance'
import { queuePrefsSync, setPrefsSyncEnabled, withoutPrefsSync } from './prefsQueue'
import type { AccountPrefs } from './types'

const LOOK = ['accent', 'bubble', 'font'] as const

function local(): Required<Omit<AccountPrefs, 'motion' | 'ultra' | 'homeWidgets' | 'homeBlocks'>> {
  return {
    mode: getThemeSetting(), chatBg: getChatBg(), density: getDensity(), fontSize: getFontSize(), reduceMotion: getReduceMotionPref(), ...getLook(),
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
    const look = Object.fromEntries(LOOK.filter((k) => p[k] !== undefined && p[k] !== cur[k]).map((k) => [k, p[k]])) as Partial<Look>
    if (Object.keys(look).length) setLook(look)
  })
  setPrefsSyncEnabled(true)
  const seed: AccountPrefs = {}
  if (p.mode === undefined && cur.mode !== 'system') seed.mode = cur.mode
  if (p.chatBg === undefined && cur.chatBg !== 'none') seed.chatBg = cur.chatBg
  if (p.density === undefined && cur.density !== 'comfortable') seed.density = cur.density
  if (p.fontSize === undefined && cur.fontSize !== 'M') seed.fontSize = cur.fontSize
  if (p.reduceMotion === undefined && cur.reduceMotion !== null) seed.reduceMotion = cur.reduceMotion
  for (const k of LOOK) if (p[k] === undefined && cur[k] !== DEFAULT_LOOK[k]) Object.assign(seed, { [k]: cur[k] })
  if (Object.keys(seed).length) queuePrefsSync(seed)
}

export function stopPrefsSync(): void {
  setPrefsSyncEnabled(false)
}
