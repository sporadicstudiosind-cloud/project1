import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import { initTheme } from './theme'
import { registerPwa } from './pwa'
import { consumePushDeepLink, initPushBridge } from './push'
import App from './App.tsx'
import './motion.css'
import './motion2.css'

initTheme()
registerPwa()
consumePushDeepLink()
initPushBridge()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
