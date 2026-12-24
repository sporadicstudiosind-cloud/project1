import { metaOnce } from './metaOnce'
import { useSyncExternalStore } from 'react'
import { req } from './api'
import { getNotifSettings } from './notifications/settings'
import { playNotificationSound } from './notifications/sound'
import { socket } from './socket'
import { store } from './store'
import { toast } from './ui'

// Voice calls (1.7): DMs and groups of any size, up to 8 people in a call, or 3 when
// someone is on a phone (everyone sends sound to everyone, which is a lot for a phone). Each pair connects over WebRTC through the server's relay
// (iceTransportPolicy 'relay'), so nobody sees anyone's IP address. Whoever joins makes the offers, so two people never
// offer to each other at once. The server keeps who is in which call (call:state); nothing is recorded.

export interface CallPeer { id: number; connected: boolean; speaking: boolean }
export interface CallState {
  /** The call I am in (or joining). */
  conversationId: number | null
  phase: 'idle' | 'joining' | 'on' | 'reconnecting'
  peers: CallPeer[]
  muted: boolean
  speaking: boolean
  startedAt: number
  /** Calls going on in my chats: conversation id -> user ids. */
  active: Record<number, number[]>
  /** Those of them with somebody on a phone: they stay small. */
  phones: number[]
  ring: { conversationId: number; from: number } | null
}
const IDLE = { conversationId: null, phase: 'idle' as const, peers: [], muted: false, speaking: false, startedAt: 0 }
let state: CallState = { ...IDLE, active: {}, phones: [], ring: null }
const subs = new Set<() => void>()
const set = (p: Partial<CallState>) => { state = { ...state, ...p }; subs.forEach((f) => f()) }
export const useCall = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => state)

export const callsSupported = () => typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
/** A phone by its browser, or by its small touch screen (phones can ask for the "desktop site"). Tablets count as computers. */
export const onPhone = /iPhone|iPod|Android.+Mobile/i.test(navigator.userAgent) || (window.matchMedia?.('(pointer: coarse)').matches === true && Math.min(screen.width, screen.height) < 600)
export const CALL_MAX = 8
export const CALL_MAX_PHONE = 3
/** How many people a call in this chat holds for me. */
export const callRoom = (conversationId: number) => (onPhone || state.phones.includes(conversationId) ? CALL_MAX_PHONE : CALL_MAX)
let enabled: Promise<boolean> | null = null
export const callsEnabled = () => (enabled ??= metaOnce().then((m) => !!m.callsEnabled && callsSupported()).catch(() => { enabled = null; return false }))

const MAX_CALL_MS = 2 * 3600_000 // the relay login lasts this long; also ends calls people forgot about
const RING_MS = 30_000
interface Peer { pc: RTCPeerConnection; audio: HTMLAudioElement; waiting: RTCIceCandidateInit[]; analyser?: AnalyserNode; warned?: boolean }
const peers = new Map<number, Peer>()
let mic: MediaStream | null = null
let micAnalyser: AnalyserNode | null = null
let ctx: AudioContext | null = null
let rtc: RTCConfiguration = {}
let timers: number[] = []
let attempt = 0 // bumped on every join and leave, so a slow microphone prompt cannot start a call that was cancelled

const patchPeer = (id: number, p: Partial<CallPeer>) => set({ peers: state.peers.map((x) => (x.id === id ? { ...x, ...p } : x)) })

function analyse(stream: MediaStream): AnalyserNode | undefined {
  try {
    ctx ??= new AudioContext()
    void ctx.resume().catch(() => undefined)
    const a = ctx.createAnalyser(); a.fftSize = 8192 // about 170 ms, so nothing between two checks is missed
    ctx.createMediaStreamSource(stream).connect(a)
    return a
  } catch { return undefined }
}
const buf = new Uint8Array(8192)
function loud(a: AnalyserNode | null | undefined): boolean {
  if (!a) return false
  a.getByteTimeDomainData(buf)
  let sum = 0
  for (const v of buf) sum += (v - 128) ** 2
  return Math.sqrt(sum / buf.length) > 3
}

function dropPeer(id: number) {
  const p = peers.get(id)
  if (!p) return
  peers.delete(id)
  p.pc.onicecandidate = p.pc.ontrack = p.pc.onconnectionstatechange = null
  p.pc.close()
  p.audio.srcObject = null; p.audio.remove()
}

function makePeer(id: number): Peer {
  dropPeer(id)
  const pc = new RTCPeerConnection(rtc)
  const audio = document.createElement('audio')
  audio.autoplay = true
  audio.dataset.testid = 'call-audio'
  document.body.append(audio)
  const p: Peer = { pc, audio, waiting: [] }
  peers.set(id, p)
  for (const t of mic?.getTracks() ?? []) pc.addTrack(t, mic!)
  pc.onicecandidate = (e) => { if (e.candidate) socket.emit('call:signal', { to: id, candidate: e.candidate.toJSON() }) }
  pc.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track])
    audio.srcObject = stream
    void audio.play().catch(() => undefined)
    p.analyser = analyse(stream)
  }
  pc.onconnectionstatechange = () => {
    patchPeer(id, { connected: pc.connectionState === 'connected' })
    if (pc.connectionState === 'connected') void limitBitrate(pc)
    if (pc.connectionState === 'failed' && !p.warned) { p.warned = true; toast.error('Could not connect the call. This network may block calls.') }
  }
  if (!state.peers.some((x) => x.id === id)) set({ peers: [...state.peers, { id, connected: false, speaking: false }] })
  return p
}
/** Speech is clear at 32 kbps, and it keeps relay use tiny (about 15 MB an hour each way). */
async function limitBitrate(pc: RTCPeerConnection) {
  for (const s of pc.getSenders()) {
    const params = s.getParameters()
    if (!params.encodings?.length) continue
    params.encodings[0].maxBitrate = 32_000
    await s.setParameters(params).catch(() => undefined)
  }
}
async function offer(id: number) {
  const p = makePeer(id)
  await p.pc.setLocalDescription(await p.pc.createOffer())
  socket.emit('call:signal', { to: id, description: p.pc.localDescription!.toJSON() })
}

function stop() {
  attempt++
  for (const id of [...peers.keys()]) dropPeer(id)
  mic?.getTracks().forEach((t) => t.stop())
  mic = null; micAnalyser = null
  void ctx?.close().catch(() => undefined); ctx = null
  timers.forEach((t) => window.clearInterval(t)); timers = []
  set(IDLE)
}

export async function joinCall(conversationId: number): Promise<void> {
  if (state.conversationId === conversationId) return
  if (state.conversationId) leaveCall()
  const mine = ++attempt
  set({ ...IDLE, conversationId, phase: 'joining', ring: null })
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  } catch (e) {
    if (mine !== attempt) return
    stop()
    const name = e instanceof DOMException ? e.name : ''
    toast.error(name === 'NotAllowedError' ? 'Allow the microphone in your browser to join calls' : name === 'NotFoundError' ? 'No microphone found' : 'Could not use your microphone')
    return
  }
  if (mine !== attempt) { stream.getTracks().forEach((t) => t.stop()); return }
  mic = stream
  micAnalyser = analyse(stream) ?? null
  socket.emit('call:join', { conversationId, phone: onPhone })
}
export function leaveCall(): void {
  if (!state.conversationId) return
  socket.emit('call:leave')
  stop()
}
export function toggleMute(): void {
  const muted = !state.muted
  mic?.getAudioTracks().forEach((t) => { t.enabled = !muted })
  set({ muted })
}
export const declineCall = () => set({ ring: null })
export const reportInCall = (conversationId: number, userId: number, reason: string) => req<{ ok: boolean }>('POST', '/calls/report', { conversationId, userId, reason })

function startTimers() {
  if (timers.length) return
  timers = [
    window.setInterval(() => socket.emit('call:beat'), 30_000),
    window.setInterval(() => {
      if (state.phase === 'on' && Date.now() - state.startedAt > MAX_CALL_MS) { leaveCall(); toast.info('Calls end after 2 hours. Start another any time.'); return }
      const me = !state.muted && loud(micAnalyser)
      const next = state.peers.map((p) => { const s = loud(peers.get(p.id)?.analyser); return s === p.speaking ? p : { ...p, speaking: s } })
      if (me !== state.speaking || next.some((p, i) => p !== state.peers[i])) set({ speaking: me, peers: next })
    }, 200),
  ]
}

let ringTimer = 0
function onRing(d: { conversationId: number; from: number }) {
  const conv = store.getState().conversations[d.conversationId]
  const me = store.getState().me
  if (!conv || conv.muted || conv.notify === 'none' || me?.status === 'dnd' || state.conversationId) return
  set({ ring: d })
  const s = getNotifSettings()
  let n = 0
  window.clearInterval(ringTimer)
  const beat = () => {
    if (!state.ring || n++ * 2500 > RING_MS) { window.clearInterval(ringTimer); if (state.ring) set({ ring: null }); return }
    if (s.sound) playNotificationSound(s.volume, { force: true })
  }
  beat()
  ringTimer = window.setInterval(beat, 2500)
}

let wired = false
/** Listens for calls. Called once by the 1.5+ shell (classic 1.4 has no calls). */
export function wireCalls(): void {
  if (wired) { socket.emit('call:sync'); return }
  wired = true
  socket.on('call:list', (d: { active: Record<number, number[]>; phones?: number[] }) => set({ active: d.active, phones: d.phones ?? [] }))
  socket.on('call:state', (d: { conversationId: number; users: number[]; phone?: boolean }) => {
    const active = { ...state.active }
    if (d.users.length) active[d.conversationId] = d.users; else delete active[d.conversationId]
    const meId = store.getState().me?.id
    const ring = state.ring?.conversationId === d.conversationId && (!d.users.length || d.users.includes(meId ?? -1)) ? null : state.ring
    const phones = state.phones.filter((id) => id !== d.conversationId)
    if (d.phone) phones.push(d.conversationId)
    set({ active, phones, ring })
    if (state.conversationId !== d.conversationId || state.phase !== 'on') return
    // Someone left: close that connection. Newcomers offer to us, so there is nothing to do for them but show them.
    for (const p of state.peers) if (!d.users.includes(p.id)) dropPeer(p.id)
    const known = state.peers.filter((p) => d.users.includes(p.id))
    set({ peers: [...known, ...d.users.filter((id) => id !== meId && !known.some((p) => p.id === id)).map((id) => ({ id, connected: false, speaking: false }))] })
  })
  socket.on('call:ring', onRing)
  socket.on('call:joined', (d: { conversationId: number; iceServers: RTCIceServer[]; peers: number[]; direct?: boolean }) => {
    if (state.conversationId !== d.conversationId || !mic) { socket.emit('call:leave'); return }
    rtc = { iceServers: d.iceServers, iceTransportPolicy: d.direct ? 'all' : 'relay' } // `direct` is a test-server setting
    set({ phase: 'on', startedAt: state.startedAt || Date.now(), peers: d.peers.map((id) => ({ id, connected: false, speaking: false })) })
    startTimers()
    for (const id of d.peers) void offer(id).catch(() => undefined)
  })
  socket.on('call:signal', async (d: { conversationId: number; from: number; description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) => {
    if (d.conversationId !== state.conversationId || !mic) return
    try {
      if (d.description?.type === 'offer') {
        const p = makePeer(d.from)
        await p.pc.setRemoteDescription(d.description)
        for (const c of p.waiting.splice(0)) await p.pc.addIceCandidate(c)
        await p.pc.setLocalDescription(await p.pc.createAnswer())
        socket.emit('call:signal', { to: d.from, description: p.pc.localDescription!.toJSON() })
        return
      }
      const p = peers.get(d.from)
      if (!p) return
      if (d.description) {
        await p.pc.setRemoteDescription(d.description)
        for (const c of p.waiting.splice(0)) await p.pc.addIceCandidate(c)
      } else if (d.candidate) {
        if (p.pc.remoteDescription) await p.pc.addIceCandidate(d.candidate); else p.waiting.push(d.candidate)
      }
    } catch (e) { console.warn('[call] signal failed', e) }
  })
  socket.on('call:ended', (d: { conversationId: number | null; reason?: string }) => {
    if (!state.conversationId || (d.conversationId && d.conversationId !== state.conversationId)) return
    stop()
    if (d.reason) toast.info(d.reason)
  })
  socket.on('connect', () => {
    socket.emit('call:sync')
    if (state.phase === 'reconnecting' && state.conversationId) socket.emit('call:join', { conversationId: state.conversationId, rejoin: true, phone: onPhone })
  })
  socket.on('disconnect', (reason: string) => {
    if (!state.conversationId) return
    if (reason === 'io client disconnect' || reason === 'io server disconnect') { stop(); return } // signed out or banned
    for (const id of [...peers.keys()]) dropPeer(id)
    set({ phase: 'reconnecting', peers: [] })
  })
  socket.emit('call:sync')
}
