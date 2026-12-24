import { useEffect, useState } from 'react'
import { convTitle, nameIn } from '../../conv'
import { errorMessage } from '../../api'
import { useAppState } from '../../hooks'
import { useViewAs } from '../../viewAs'
import type { Conversation, Me } from '../../types'
import { promptDialog, toast } from '../../ui'
import { Avatar, Button, Icon, IconButton } from '../../ds'
import { actions } from '../../actions'
import { callRoom, callsEnabled, declineCall, joinCall, leaveCall, onPhone, reportInCall, toggleMute, useCall, wireCalls } from '../../voice'
import { FloatMenu } from './FloatMenu'
import './voice.css'

export const canCall = (c: Conversation) => !c.isGlobal && c.members.length > 1

/** Chat top bar: start a call, or join the one going on. */
export function CallButton({ conv }: { conv: Conversation }) {
  const call = useCall()
  const viewing = useViewAs()
  const [on, setOn] = useState(false)
  useEffect(() => { void callsEnabled().then(setOn) }, [])
  if (!on || viewing || !canCall(conv) || call.conversationId === conv.id) return null
  const n = call.active[conv.id]?.length ?? 0
  const full = n >= callRoom(conv.id)
  if (n) return <Button size="sm" className="nx-call-join" data-testid="call-join" disabled={full} title={full ? (onPhone ? 'Phones can only join calls of up to 3 people' : 'No room left in this call') : undefined} onClick={() => void joinCall(conv.id)}>{!full ? `Join call (${n})` : onPhone ? 'Computers only' : 'Call full'}</Button>
  return <IconButton label="Start voice call" className="nx-act" data-testid="call-start" onClick={() => void joinCall(conv.id)}><Icon name="phone" size={20} /></IconButton>
}

function Clock({ since }: { since: number }) {
  const [, tick] = useState(0)
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t) }, [])
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000))
  return <time className="nx-call-time">{Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}</time>
}

/** Strip under the top bar while in a call, on every screen. */
export function CallBar({ me }: { me: Me }) {
  const call = useCall()
  const { conversations } = useAppState()
  const [menu, setMenu] = useState<HTMLElement | null>(null)
  const conv = call.conversationId ? conversations[call.conversationId] : undefined
  if (!call.conversationId) return null
  const member = (id: number) => conv?.members.find((m) => m.id === id)
  const name = (id: number) => conv ? nameIn(conv, id, member(id)?.displayName ?? 'Someone') : 'Someone'
  const report = async (id: number) => {
    const convId = call.conversationId!
    const reason = await promptDialog({ title: `Report ${name(id)}`, label: 'What happened?', confirmLabel: 'Send report', maxLength: 500 })
    if (!reason?.trim()) return
    try { await reportInCall(convId, id, reason.trim()); toast.success('Report sent to staff') } catch (e) { toast.error(errorMessage(e)) }
  }
  const status = call.phase === 'joining' ? 'Joining…' : call.phase === 'reconnecting' ? 'Reconnecting…' : !call.peers.length ? 'Waiting for others' : call.peers.some((p) => p.connected) ? null : 'Connecting…'
  return (
    <section className="nx-call" aria-label="Voice call" data-testid="call-bar" data-phase={call.phase}>
      <div className="nx-call-people">
        <span className="nx-call-who" data-speaking={call.speaking ? '' : undefined} title="You"><Avatar size="sm" name={me.displayName} src={me.avatarUrl ?? undefined} color={me.avatarColor} /></span>
        {call.peers.map((p) => (
          <span key={p.id} className="nx-call-who" data-testid={`call-peer-${p.id}`} data-connected={p.connected ? '' : undefined} data-speaking={p.speaking ? '' : undefined} title={name(p.id)}>
            <Avatar size="sm" name={name(p.id)} src={member(p.id)?.avatarUrl ?? undefined} color={member(p.id)?.avatarColor} />
          </span>
        ))}
      </div>
      <button type="button" className="nx-call-title" onClick={() => void actions.openConversation(call.conversationId!)}>
        <strong>{conv ? convTitle(conv, me.id) : 'Voice call'}</strong>
        <span role="status">{status ?? <Clock since={call.startedAt} />}</span>
      </button>
      {call.peers.length > 0 && <IconButton label="Report someone" data-testid="call-report" onClick={(e) => setMenu(e.currentTarget)}><Icon name="flag" size={18} /></IconButton>}
      <IconButton label={call.muted ? 'Unmute' : 'Mute'} aria-pressed={call.muted} className={`nx-call-mute${call.muted ? ' is-on' : ''}`} data-testid="call-mute" onClick={toggleMute}><Icon name={call.muted ? 'mic-off' : 'mic'} size={20} /></IconButton>
      <Button size="sm" variant="danger" data-testid="call-leave" onClick={leaveCall}>Leave</Button>
      {menu && <FloatMenu anchor={menu} onClose={() => setMenu(null)} label="Report someone" items={call.peers.map((p) => ({ id: String(p.id), label: `Report ${name(p.id)}`, icon: <Icon name="flag" size={16} />, onSelect: () => void report(p.id) }))} />}
    </section>
  )
}

/** Someone is calling me (DMs only). */
export function IncomingCall() {
  const { ring } = useCall()
  useEffect(wireCalls, []) // here, not in the bar: this one is mounted on every screen
  const { conversations } = useAppState()
  const conv = ring ? conversations[ring.conversationId] : undefined
  const who = conv?.members.find((m) => m.id === ring?.from)
  if (!ring || !who) return null
  return (
    <div className="nx-ring" role="alertdialog" aria-label={`${who.displayName} is calling`} data-testid="call-ring">
      <Avatar size="lg" name={who.displayName} src={who.avatarUrl ?? undefined} color={who.avatarColor} />
      <div className="nx-ring-text"><strong>{who.displayName}</strong><span>Voice call</span></div>
      <Button size="sm" variant="secondary" data-testid="call-decline" onClick={declineCall}>Decline</Button>
      <Button size="sm" data-testid="call-accept" onClick={() => { void actions.openConversation(ring.conversationId); void joinCall(ring.conversationId) }}>Answer</Button>
    </div>
  )
}
