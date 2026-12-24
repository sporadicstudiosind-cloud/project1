import { useState, type ReactNode } from 'react'
import { currentTheme, setThemeSetting } from '../../theme'
import { ThemeGallery } from './ThemeGallery'
import { ChatBackgroundPicker } from './ChatBackgroundPicker'
import { EffectsSetting } from './EffectsSetting'
import { TryNew, UseOld } from './NextBetaToggle'
import type { Me } from '../../types'
import {
  effectiveReduceMotion,
  getDensity,
  getFontSize,
  getReduceMotionPref,
  setDensity,
  setFontSize,
  setReduceMotionPref,
  type Density,
  type FontSize,
} from './appearance'

export type ThemeChoice = 'system' | 'light' | 'dark'

/** theme.ts stores only light or dark. "System" is no stored choice, so the page follows the OS. */
const THEME_KEY = 'sillychat-theme'

function storedThemeChoice(): ThemeChoice {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark') return v
  } catch {
    // Storage blocked: treat as system.
  }
  return 'system'
}

function chooseTheme(choice: ThemeChoice): void {
  setThemeSetting(choice) // ---- prefs ---- also syncs to the account
}

const DENSITY_OPTIONS: { value: Density; label: string; hint: string }[] = [
  { value: 'comfortable', label: 'Comfortable', hint: 'More space between messages and rows.' },
  { value: 'compact', label: 'Compact', hint: 'Fits more messages on screen.' },
]

const FONT_OPTIONS: { value: FontSize; label: string }[] = [
  { value: 'S', label: 'Small' },
  { value: 'M', label: 'Medium' },
  { value: 'L', label: 'Large' },
  { value: 'XL', label: 'Extra large' },
]

const THEME_OPTIONS: { value: ThemeChoice; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/** `themes`: 1.5 passes its own picker (mode, graphics level, themes, ULTRA effects) in place of the 1.4 controls, and gets
 *  the shared ones (background, density, text size) to place above its theme cards. */
export function AppearanceSection({ me, themes }: { me?: Me; themes?: (basics: ReactNode) => ReactNode }) {
  const [theme, setTheme] = useState<ThemeChoice>(storedThemeChoice)
  const [density, setDensityState] = useState<Density>(getDensity)
  const [fontSize, setFontSizeState] = useState<FontSize>(getFontSize)
  const [reduceMotion, setReduceMotion] = useState<boolean>(effectiveReduceMotion)
  const [motionFollowsSystem, setMotionFollowsSystem] = useState<boolean>(getReduceMotionPref() === null)


  const pickTheme = (choice: ThemeChoice) => {
    chooseTheme(choice)
    setTheme(choice)
  }

  const pickDensity = (value: Density) => {
    setDensity(value)
    setDensityState(value)
  }

  const pickFont = (value: FontSize) => {
    setFontSize(value)
    setFontSizeState(value)
  }

  const toggleMotion = (on: boolean) => {
    setReduceMotionPref(on)
    setReduceMotion(on)
    setMotionFollowsSystem(false)
  }

  const resetMotion = () => {
    setReduceMotionPref(null)
    setReduceMotion(effectiveReduceMotion())
    setMotionFollowsSystem(true)
  }

  const basics = (
    <>
      <ChatBackgroundPicker />

      <fieldset className="settings-fieldset">
        <legend className="label">Density</legend>
        <div className="segmented" role="radiogroup" aria-label="Density">
          {DENSITY_OPTIONS.map((o) => (
            <label key={o.value} className={`segment${density === o.value ? ' selected' : ''}`}>
              <input
                type="radio"
                name="density"
                value={o.value}
                checked={density === o.value}
                data-testid={`settings-density-${o.value}`}
                onChange={() => pickDensity(o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
        <span className="field-hint">{DENSITY_OPTIONS.find((o) => o.value === density)?.hint}</span>
      </fieldset>

      <fieldset className="settings-fieldset">
        <legend className="label">Text size</legend>
        <div className="segmented" role="radiogroup" aria-label="Text size">
          {FONT_OPTIONS.map((o) => (
            <label key={o.value} className={`segment${fontSize === o.value ? ' selected' : ''}`}>
              <input
                type="radio"
                name="font-size"
                value={o.value}
                checked={fontSize === o.value}
                data-testid={`settings-font-${o.value}`}
                onChange={() => pickFont(o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </>
  )

  return (
    <div className="settings-section-body">
      <h3 className="settings-h">Appearance</h3>
      <TryNew />

      {themes ? themes(basics) : (<>
      <fieldset className="settings-fieldset">
        <legend className="label">Mode</legend>
        <div className="segmented" role="radiogroup" aria-label="Light or dark mode">
          {THEME_OPTIONS.map((o) => (
            <label key={o.value} className={`segment${theme === o.value ? ' selected' : ''}`}>
              <input
                type="radio"
                name="theme"
                value={o.value}
                checked={theme === o.value}
                data-testid={`settings-theme-${o.value}`}
                onChange={() => pickTheme(o.value)}
              />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
        <span className="field-hint">
          Currently {currentTheme() === 'dark' ? 'dark' : 'light'}.{' '}
          {theme === 'system' ? 'Following your device setting.' : ''}
        </span>
      </fieldset>

      {me && <ThemeGallery me={me} />}
      </>)}

      {!themes && basics}

      {!themes && <EffectsSetting />}

      <div className="settings-block">
        <label className="toggle-row">
          <input
            type="checkbox"
            data-testid="settings-reduce-motion"
            checked={reduceMotion}
            onChange={(e) => toggleMotion(e.target.checked)}
          />
          <span>Reduce motion</span>
        </label>
        <span className="field-hint">
          Turns off most animations and transitions.{' '}
          {motionFollowsSystem ? 'Following your device setting.' : (
            <button type="button" className="link-btn" onClick={resetMotion}>
              Use device setting
            </button>
          )}
        </span>
      </div>
      <UseOld />
    </div>
  )
}
