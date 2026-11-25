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
import './mobilefix.css'
import './chatbg.css'
import './chattheme.css'
import './menus.css'
import { initChatBg } from './chatbg'
initChatBg()
import { tellServiceWorker } from './notifications/settings'
tellServiceWorker()
import { initPalette } from './palette'
initPalette()

initTheme()
registerPwa()
consumePushDeepLink()
initPushBridge()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
