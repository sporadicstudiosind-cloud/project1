// Socket.IO-compatible client over a plain WebSocket (the Cloudflare Worker's /ws endpoint).
// Wire protocol: JSON text frames {"event": string, "data": any} in both directions.
// Local events: 'connect', 'disconnect' (reason string), 'connect_error'. Server close code 4001 (ban, password
// change, logout elsewhere) reports reason 'io server disconnect' and does not reconnect, like socket.io.

type Handler = (...args: any[]) => void
type Ack = (res: unknown) => void

const HEARTBEAT_MS = 25_000
const MAX_BACKOFF_MS = 15_000
const BASE_BACKOFF_MS = 500
const MAX_QUEUE = 200
const KICKED = 4001

export function wsUrl(loc: Location = window.location): string {
  return `${loc.protocol === 'https:' ? 'wss' : 'ws'}://${loc.host}/ws`
}

export class WsTransport {
  id: string | undefined = undefined

  private handlers = new Map<string, Set<Handler>>()
  private ws: WebSocket | null = null
  private opened = false
  private wantConnect = false
  private attempt = 0
  private retryTimer: number | undefined
  private heartbeatTimer: number | undefined
  private queue: Array<{ frame: string; ack?: Ack }> = []
  private pendingAcks: Ack[] = []

  get connected(): boolean {
    return this.opened
  }

  on(event: string, fn: Handler): this {
    let set = this.handlers.get(event)
    if (!set) this.handlers.set(event, (set = new Set()))
    set.add(fn)
    return this
  }

  off(event: string, fn?: Handler): this {
    if (!fn) this.handlers.delete(event)
    else this.handlers.get(event)?.delete(fn)
    return this
  }

  /** Sends an event. `ack` (used by 'presence:refresh') resolves from the next 'presence:list' frame. */
  emit(event: string, data?: unknown, ack?: Ack): this {
    const frame = JSON.stringify({ event, data: data ?? null })
    if (this.ws && this.opened) {
      this.ws.send(frame)
      if (ack && event === 'presence:refresh') this.pendingAcks.push(ack)
    } else if (this.wantConnect && event !== 'typing' && this.queue.length < MAX_QUEUE) {
      // Connecting or waiting to reconnect: keep it for the next open. Typing is ephemeral, so it is dropped.
      this.queue.push({ frame, ack: event === 'presence:refresh' ? ack : undefined })
    }
    return this
  }

  connect(): this {
    this.wantConnect = true
    this.clearRetry()
    this.open()
    return this
  }

  disconnect(): this {
    this.wantConnect = false
    this.clearRetry()
    this.stopHeartbeat()
    const ws = this.ws
    const wasOpen = this.opened
    this.ws = null
    this.resetState()
    this.queue = []
    try {
      ws?.close(1000, 'client disconnect')
    } catch {
      // already closing
    }
    if (wasOpen) this.dispatch('disconnect', 'io client disconnect')
    return this
  }

  private open(): void {
    if (this.ws) return
    let ws: WebSocket
    try {
      ws = new WebSocket(wsUrl())
    } catch (err) {
      this.dispatch('connect_error', err instanceof Error ? err : new Error(String(err)))
      this.scheduleRetry()
      return
    }
    this.ws = ws
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.opened = true
      this.attempt = 0
      this.id = randomId()
      this.startHeartbeat()
      const queued = this.queue
      this.queue = []
      for (const item of queued) {
        ws.send(item.frame)
        if (item.ack) this.pendingAcks.push(item.ack)
      }
      this.dispatch('connect')
    }
    ws.onmessage = (ev) => {
      if (this.ws === ws) this.onFrame(typeof ev.data === 'string' ? ev.data : '')
    }
    ws.onerror = () => {
      // A close event always follows; the error is reported there.
    }
    ws.onclose = (ev) => {
      if (this.ws !== ws) return
      this.ws = null
      this.stopHeartbeat()
      const wasOpen = this.opened
      this.resetState()
      if (wasOpen) {
        this.dispatch('disconnect', ev.code === KICKED ? 'io server disconnect' : 'transport close')
      } else {
        this.dispatch('connect_error', new Error(`WebSocket closed before open (code ${ev.code})`))
      }
      if (ev.code === KICKED) {
        this.wantConnect = false
        this.queue = []
        return
      }
      if (this.wantConnect) this.scheduleRetry()
    }
  }

  private onFrame(raw: string): void {
    let msg: { event?: unknown; data?: unknown }
    try {
      msg = JSON.parse(raw)
    } catch {
      return
    }
    if (typeof msg.event !== 'string' || msg.event === 'pong') return
    if (msg.event === 'presence:list') this.pendingAcks.shift()?.(msg.data)
    this.dispatch(msg.event, msg.data)
  }

  private dispatch(event: string, ...args: unknown[]): void {
    const set = this.handlers.get(event)
    if (!set) return
    for (const fn of [...set]) {
      try {
        fn(...args)
      } catch (err) {
        console.error(`[realtime] handler for ${event} failed`, err)
      }
    }
  }

  private scheduleRetry(): void {
    this.clearRetry()
    const base = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** Math.min(this.attempt, 10))
    const delay = base / 2 + Math.random() * (base / 2) // jitter in [base/2, base]
    this.attempt++
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = undefined
      if (this.wantConnect) this.open()
    }, delay)
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) window.clearTimeout(this.retryTimer)
    this.retryTimer = undefined
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.heartbeatTimer = window.setInterval(() => {
      if (this.ws && this.opened) this.ws.send(JSON.stringify({ event: 'ping', data: null }))
    }, HEARTBEAT_MS)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== undefined) window.clearInterval(this.heartbeatTimer)
    this.heartbeatTimer = undefined
  }

  private resetState(): void {
    this.opened = false
    this.id = undefined
    this.pendingAcks = []
  }
}

function randomId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36)
}
