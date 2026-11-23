import { io } from 'socket.io-client'

// Singleton. Connected after login (see realtime.ts), disconnected on logout.
export const socket = io({ withCredentials: true, autoConnect: false })
