import { useEffect } from 'react'
import { applyGlassLevel } from '../../ds'
import { ThemePicker } from './ThemePicker'
import { THEMES } from './data'
import type { ThemeState } from '../../palette'

const q = new URLSearchParams(location.search)
const demo: ThemeState = {
  stats: {}, unlockAll: false, defaultTheme: 'bubblegum',
  themes: THEMES.filter((t) => t.id !== 'ultra-aurora' && t.id !== 'ultra-stardust' && t.id !== 'ultra-parallax').map((t, i) => ({
    id: t.id, name: t.name, requirement: i % 3 === 0 && t.id !== 'bubblegum' ? { stat: t.id === 'ultra' ? 'all' : 'messages', count: t.id === 'ultra' ? 17 : 100, label: t.id === 'ultra' ? 'Unlock every other achievement' : 'Send 100 messages' } : null,
    progress: i % 3 === 0 ? 40 : null, unlocked: q.get('lock') === '0' || (i % 3 !== 0 && t.id !== 'ultra'), granted: false,
    achievement: i % 3 === 0 ? { title: 'Chatterbox', emoji: '🐠' } : null,
  })),
}
export default function ThemesScreen() {
  useEffect(() => { applyGlassLevel('full') }, [])
  return (
    <div className="ds-root" style={{ minHeight: '100vh', padding: 24 }}>
      <div style={{ maxWidth: 1100, margin: '0 auto' }}><ThemePicker me={{ theme: q.get('t') }} demo={{ state: demo, selected: q.get('t') ?? undefined }} /></div>
    </div>
  )
}
