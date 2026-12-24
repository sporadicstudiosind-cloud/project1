import { useEffect, useState } from 'react'

/** Opens on #privacy or #terms from anywhere (signed in or not). Close returns to where you were. */
function useHashPage(hash: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => location.hash === hash)
  useEffect(() => {
    const on = () => setOpen(location.hash === hash)
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [hash])
  const close = () => {
    if (history.length > 1 && location.hash === hash) history.back()
    else { history.replaceState(null, '', location.pathname + location.search); setOpen(false) }
  }
  return [open, close]
}
export const usePrivacyRoute = () => useHashPage('#privacy')
export const useTermsRoute = () => useHashPage('#terms')

export function PrivacyLink({ children = 'Privacy policy', testId = 'privacy-link' }: { children?: string; testId?: string }) {
  return <a href="#privacy" className="privacy-link" data-testid={testId}>{children}</a>
}
export function TermsLink({ children = 'Terms of Service', testId = 'terms-link' }: { children?: string; testId?: string }) {
  return <a href="#terms" className="privacy-link" data-testid={testId}>{children}</a>
}
