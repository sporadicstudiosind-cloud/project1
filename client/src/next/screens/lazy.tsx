import { lazy, Suspense } from 'react'

/** Is this device on the 1.5 UI? On unless switched back to classic. */
export function nextUiOn(): boolean {
  try {
    const q = new URLSearchParams(location.search).get('next')
    if (q === '0') return false
    if (q === '1') return true
    return localStorage.getItem('sc-next') !== '0'
  } catch { return true }
}

const Login = lazy(() => import('./Login').then((m) => ({ default: m.Login })))
const Boot = lazy(() => import('./Boot').then((m) => ({ default: m.Boot })))

export function NextLogin() { return <Suspense fallback={null}><Login /></Suspense> }
export function NextBoot(props: { ready: boolean; onDone: () => void }) { return <Suspense fallback={null}><Boot {...props} /></Suspense> }
