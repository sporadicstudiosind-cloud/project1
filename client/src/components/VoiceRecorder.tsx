import { useEffect, useRef, useState } from 'react'
import { actions } from '../actions'
import { api, errorMessage } from '../api'
import { FIcon } from './featureIcons'
import { Icon, IconButton } from './Icon'
import './features.css'

const MAX_RECORD_MS = 5 * 60 * 1000

/** Recording needs both MediaRecorder and getUserMedia; without them the mic button is hidden. */
export function voiceSupported(): boolean {
  return typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder.isTypeSupported !== 'function') return undefined
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find((t) => MediaRecorder.isTypeSupported(t))
}

function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

function micError(err: unknown): string {
  if (err instanceof DOMException && err.name === 'NotAllowedError') return 'Microphone permission was denied'
  if (err instanceof DOMException && err.name === 'NotFoundError') return 'No microphone found'
  return 'Could not start recording'
}

interface VoiceRecorderProps {
  conversationId: number
  disabled?: boolean
}

/**
 * Mic button for the composer. Recording replaces the composer row with a timer and
 * stop/cancel controls; on stop the clip is uploaded and sent as an attachment-only message.
 */
export function VoiceRecorder({ conversationId, disabled }: VoiceRecorderProps) {
  const [supported] = useState(voiceSupported)
  const [recording, setRecording] = useState(false)
  const [sending, setSending] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const mimeRef = useRef('audio/webm')
  const cancelledRef = useRef(false)
  const startedAtRef = useRef(0)
  const timerRef = useRef<number | null>(null)

  const releaseMedia = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    recorderRef.current = null
  }

  // Stop the microphone if the composer unmounts mid-recording (e.g. the conversation changes).
  useEffect(() => {
    return () => {
      cancelledRef.current = true
      const rec = recorderRef.current
      if (rec && rec.state !== 'inactive') rec.stop()
      releaseMedia()
    }
  }, [])

  const finish = async () => {
    const chunks = chunksRef.current
    chunksRef.current = []
    const cancelled = cancelledRef.current
    releaseMedia()
    setRecording(false)
    if (cancelled || chunks.length === 0) return
    const type = mimeRef.current.split(';')[0]
    const ext = type.includes('mp4') ? 'mp4' : 'webm'
    const file = new File([new Blob(chunks, { type })], `voice-${Date.now()}.${ext}`, { type })
    setSending(true)
    try {
      const attachment = await api.upload(file)
      await actions.sendMessage(conversationId, { body: '', attachment })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSending(false)
    }
  }

  const stop = () => {
    const rec = recorderRef.current
    if (!rec || rec.state === 'inactive') return
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current)
      timerRef.current = null
    }
    rec.stop() // triggers onstop -> finish()
  }

  const cancel = () => {
    cancelledRef.current = true
    stop()
  }

  const start = async () => {
    setError(null)
    cancelledRef.current = false
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      const mimeType = pickMimeType()
      const rec = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      mimeRef.current = rec.mimeType || mimeType || 'audio/webm'
      chunksRef.current = []
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      rec.onstop = () => void finish()
      recorderRef.current = rec
      rec.start(1000)
      startedAtRef.current = Date.now()
      setElapsed(0)
      setRecording(true)
      timerRef.current = window.setInterval(() => {
        const ms = Date.now() - startedAtRef.current
        setElapsed(ms)
        if (ms >= MAX_RECORD_MS) stop()
      }, 250)
    } catch (err) {
      releaseMedia()
      setError(micError(err))
    }
  }

  if (!supported) return null

  if (recording || sending || error) {
    return (
      <div className="voice-overlay" role="status" data-testid="voice-bar">
        {recording && (
          <>
            <span className="voice-dot" aria-hidden="true" />
            <span className="voice-timer" data-testid="voice-timer">{formatElapsed(elapsed)}</span>
            <span className="voice-spacer" />
            <button type="button" className="btn small ghost" data-testid="voice-cancel" onClick={cancel}>
              Cancel
            </button>
            <IconButton label="Stop and send" testid="voice-stop" className="voice-stop" onClick={stop}>
              <FIcon name="stop" size={16} />
            </IconButton>
          </>
        )}
        {sending && <span className="voice-timer">Sending voice message...</span>}
        {!recording && !sending && error && (
          <>
            <span className="form-error voice-error">{error}</span>
            <span className="voice-spacer" />
            <IconButton label="Dismiss" onClick={() => setError(null)}>
              <Icon name="close" size={16} />
            </IconButton>
          </>
        )}
      </div>
    )
  }

  return (
    <IconButton label="Record voice message" testid="voice-record" disabled={disabled} onClick={() => void start()}>
      <FIcon name="mic" size={18} />
    </IconButton>
  )
}
