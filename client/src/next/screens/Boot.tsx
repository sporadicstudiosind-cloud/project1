import { useEffect, useRef, useState } from 'react'
import { Logo } from './Logo'
import './screens.css'

/** The tier is read from <html data-motion>; reduced-motion users get the lite path too. */
function isLite(): boolean {
  try {
    return document.documentElement.dataset.motion === 'lite' || window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch { return false }
}

const BUBBLES = [
  { x: -120, y: -80, s: 22, d: 0 }, { x: 130, y: -60, s: 16, d: 40 }, { x: -90, y: 90, s: 18, d: 70 },
  { x: 110, y: 100, s: 26, d: 20 }, { x: 0, y: -130, s: 14, d: 90 }, { x: -20, y: 140, s: 12, d: 50 },
]
const ASSEMBLE_MS = 600 // bubbles fly in (0-350) then the logo pops and wobbles (350-600)
const REVEAL_MS = 240

/** Boot splash: logo assembles from bubbles, then liquid glass parts to reveal the app. The intro plays for visitors; people who are signed in skip it. */
export function Boot({ ready, onDone }: { ready: boolean; onDone: () => void }) {
  const lite = useRef(isLite()).current
  // Signed in here before: no waiting for the intro, the glass parts the moment the chats are there.
  const [back] = useState(() => { try { return localStorage.getItem('sc-in') === '1' } catch { return false } })
  const [assembled, setAssembled] = useState(back)
  const [revealing, setRevealing] = useState(false)
  const done = useRef(onDone)
  done.current = onDone

  useEffect(() => {
    if (lite || back) return
    const t = window.setTimeout(() => setAssembled(true), ASSEMBLE_MS)
    return () => window.clearTimeout(t)
  }, [lite, back])

  useEffect(() => {
    if (lite) { if (ready) done.current(); return }
    if (!(ready && assembled)) return
    setRevealing(true)
    const t = window.setTimeout(() => done.current(), REVEAL_MS)
    return () => window.clearTimeout(t)
  }, [lite, ready, assembled])

  if (lite) {
    return <div className="sc-boot sc-boot--lite" role="status" aria-label="Loading SillyChat"><Logo size={72} /></div>
  }
  return (
    <div className={`sc-boot${revealing ? ' sc-boot--reveal' : ''}${back ? ' sc-boot--back' : ''}`} role="status" aria-label="Loading SillyChat">
      <div className="sc-boot-pane sc-boot-pane--l" />
      <div className="sc-boot-pane sc-boot-pane--r" />
      <div className="sc-boot-center">
        {!back && BUBBLES.map((b, i) => (
          <span key={i} className="sc-boot-bubble" style={{ ['--bx' as string]: `${b.x}px`, ['--by' as string]: `${b.y}px`, width: b.s, height: b.s, animationDelay: `${b.d}ms` }} />
        ))}
        <Logo className="sc-boot-logo" size={96} />
      </div>
    </div>
  )
}
