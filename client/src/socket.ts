import { WsTransport } from './wsTransport'

// Singleton. Connected after login (see realtime.ts), disconnected on logout.
//
// The backend decides the transport: the Cloudflare Worker reports realtime: 'ws' in /api/meta (native WebSocket
// at /ws); the Node server does not (Socket.IO). The choice is made once at startup. Until it is known, calls are
// recorded here and replayed onto the chosen transport, so feature code can use `socket` like a Socket.IO client.

type Handler = (...args: any[]) => void

interface Transport {
  readonly connected: boolean
  readonly id?: string
  on(event: string, fn: Handler): unknown
  off(event: string, fn?: Handler): unknown
  emit(event: string, data?: unknown, ack?: (res: unknown) => void): unknown
  connect(): unknown
  disconnect(): unknown
}

class RealtimeSocket {
  private handlers: Array<[string, Handler]> = []
  private outbox: Array<[string, unknown, ((res: unknown) => void) | undefined]> = []
  private transport: Transport | null = null
  private wantConnect = false

  get connected(): boolean {
    return this.transport?.connected ?? false
  }

  get id(): string | undefined {
    return this.transport?.id
  }

  on(event: string, fn: Handler): this {
    this.handlers.push([event, fn])
    this.transport?.on(event, fn)
    return this
  }

  off(event: string, fn?: Handler): this {
    this.handlers = this.handlers.filter(([e, f]) => e !== event || (fn !== undefined && f !== fn))
    this.transport?.off(event, fn)
    return this
  }

  emit(event: string, data?: unknown, ack?: (res: unknown) => void): this {
    if (this.transport) this.transport.emit(event, data, ack)
    else this.outbox.push([event, data, ack])
    return this
  }

  connect(): this {
    this.wantConnect = true
    this.transport?.connect()
    return this
  }

  disconnect(): this {
    this.wantConnect = false
    this.outbox = []
    this.transport?.disconnect()
    return this
  }

  /** Called once, when the transport is chosen. Replays listeners, queued emits and a pending connect. */
  attach(transport: Transport): void {
    this.transport = transport
    for (const [event, fn] of this.handlers) transport.on(event, fn)
    const queued = this.outbox
    this.outbox = []
    for (const [event, data, ack] of queued) transport.emit(event, data, ack)
    if (this.wantConnect) transport.connect()
  }
}

async function usesWebSocket(): Promise<boolean> {
  try {
    const res = await fetch('/api/meta', { headers: { Accept: 'application/json' } })
    const meta: unknown = await res.json()
    return typeof meta === 'object' && meta !== null && (meta as { realtime?: unknown }).realtime === 'ws'
  } catch {
    return false // Node server (or unreachable): keep Socket.IO
  }
}

export const socket = new RealtimeSocket()

// Socket.IO is only downloaded when the backend uses it (the Node server); Cloudflare never does.
void usesWebSocket().then(async (ws) => {
  if (ws) return socket.attach(new WsTransport())
  const { io } = await import('socket.io-client')
  socket.attach(io({ withCredentials: true, autoConnect: false }) as unknown as Transport)
})
