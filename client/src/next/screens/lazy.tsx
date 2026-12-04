import { lazy, Suspense } from 'react'

/** Opt-in switch for the 1.5 UI. */
export function nextUiOn(): boolean {
  try { return localStorage.getItem('sc-next') === '1' } catch { return false }
}

const Login = lazy(() => import('./Login').then((m) => ({ default: m.Login })))
const Boot = lazy(() => import('./Boot').then((m) => ({ default: m.Boot })))

export function NextLogin() { return <Suspense fallback={null}><Login /></Suspense> }
export function NextBoot(props: { ready: boolean; onDone: () => void }) { return <Suspense fallback={null}><Boot {...props} /></Suspense> }
