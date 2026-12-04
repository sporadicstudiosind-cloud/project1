import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/figtree'
import '@fontsource-variable/bricolage-grotesque'
import './index.css'
import { initTheme } from './theme'
import { registerPwa } from './pwa'
import { consumePushDeepLink, initPushBridge } from './push'
import App from './App.tsx'
import './motion.css'
import './motion2.css'
import './redesign.css'
import './themes.css'
import './themes-extra.css'
import './themes-ultra.css'
import './mobilefix.css'
import './chatbg.css'
import './chattheme.css'
import './menus.css'
import './polish.css' // keep last: glass, spring motion and type polish layer on top (see motion.ts)
import { initMotion } from './motion'
initMotion()
import { initChatBg } from './chatbg'
initChatBg()
// Remember the last input type so touch/mouse users don't get keyboard focus rings on menus.
for (const [ev, kind] of [['pointerdown', 'pointer'], ['keydown', 'keyboard']] as const) {
  window.addEventListener(ev, () => { document.documentElement.dataset.input = kind }, { capture: true, passive: true })
}
import { tellServiceWorker } from './notifications/settings'
tellServiceWorker()
import { initPalette } from './palette'
initPalette()
import { initUltraLens } from './ultra-lens'
initUltraLens()

initTheme()
registerPwa()
consumePushDeepLink()
initPushBridge()

if (new URLSearchParams(location.search).get('screen') === 'themes') {
  void import('./next/themes/_ThemesScreen.tsx').then(({ default: S }) => { createRoot(document.getElementById('root')!).render(<StrictMode><S /></StrictMode>) })
} else if (new URLSearchParams(location.search).get('ds') === '1') {
  // Design-system preview (dev aid): lazy, never loaded in normal use.
  void import('./DsPreview.tsx').then(({ default: DsPreview }) => {
    createRoot(document.getElementById('root')!).render(<StrictMode><DsPreview /></StrictMode>)
  })
} else if (new URLSearchParams(location.search).get('screen')) {
  // 1.5 screens preview (dev aid): ?screen=login|resting|offline|boot|skeletons
  void import('./next/screens/Preview.tsx').then(({ default: P }) => {
    createRoot(document.getElementById('root')!).render(<StrictMode><P /></StrictMode>)
  })
} else createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
