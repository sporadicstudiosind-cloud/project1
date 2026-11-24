import { useEffect, useRef, useState } from 'react'
import { FIcon } from './featureIcons'
import './features.css'

function formatSeconds(s: number): string {
  if (!Number.isFinite(s) || s < 0) return '0:00'
  const total = Math.floor(s)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

/** Compact player for audio/* attachments: play/pause, seek bar, and elapsed / total time. */
export function AudioPlayer({ src, name }: { src: string; name: string }) {
  const audioRef = useRef<HTMLAudioElement>(null)
  const [playing, setPlaying] = useState(false)
  const [current, setCurrent] = useState(0)
  const [duration, setDuration] = useState(0)
  const [failed, setFailed] = useState(false)
  const [rate, setRate] = useState(1)

  useEffect(() => {
    const el = audioRef.current
    if (!el) return
    // MediaRecorder webm files report Infinity as their duration. Seeking far past the end
    // makes the browser scan the file, which yields the real duration; then we rewind.
    let probing = false
    const onDuration = () => {
      if (Number.isFinite(el.duration)) {
        setDuration(el.duration)
        if (probing) {
          probing = false
          el.currentTime = 0
        }
      } else if (!probing) {
        probing = true
        el.currentTime = 1e101
      }
    }
    const onTime = () => {
      if (!probing) setCurrent(el.currentTime)
    }
    const onPlay = () => setPlaying(true)
    const onPause = () => setPlaying(false)
    const onError = () => setFailed(true)
    el.addEventListener('loadedmetadata', onDuration)
    el.addEventListener('durationchange', onDuration)
    el.addEventListener('timeupdate', onTime)
    el.addEventListener('play', onPlay)
    el.addEventListener('pause', onPause)
    el.addEventListener('ended', onPause)
    el.addEventListener('error', onError)
    return () => {
      el.removeEventListener('loadedmetadata', onDuration)
      el.removeEventListener('durationchange', onDuration)
      el.removeEventListener('timeupdate', onTime)
      el.removeEventListener('play', onPlay)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('ended', onPause)
      el.removeEventListener('error', onError)
    }
  }, [src])

  const toggle = () => {
    const el = audioRef.current
    if (!el) return
    if (el.paused) {
      el.play().catch(() => setFailed(true))
    } else {
      el.pause()
    }
  }

  const cycleRate = () => {
    const next = rate === 1 ? 1.5 : rate === 1.5 ? 2 : 1
    setRate(next)
    if (audioRef.current) audioRef.current.playbackRate = next
  }

  const seek = (value: number) => {
    const el = audioRef.current
    if (!el) return
    el.currentTime = value
    setCurrent(value)
  }

  if (failed) {
    return (
      <a className="attach-file" href={src} target="_blank" rel="noopener noreferrer" download={name}>
        <FIcon name="mic" size={14} />
        <span>{name}</span>
      </a>
    )
  }

  return (
    <div className="audio-player" data-testid="audio-player">
      <audio ref={audioRef} src={src} preload="metadata" />
      <button
        type="button"
        className="audio-toggle"
        aria-label={playing ? 'Pause' : 'Play'}
        data-testid="audio-toggle"
        onClick={toggle}
      >
        {playing ? (
          <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="6" y="5" width="4" height="14" rx="1" />
            <rect x="14" y="5" width="4" height="14" rx="1" />
          </svg>
        ) : (
          <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M7 4.5v15l12-7.5z" />
          </svg>
        )}
      </button>
      <input
        className="audio-seek"
        type="range"
        min={0}
        max={duration || 0}
        step={0.1}
        value={Math.min(current, duration || current)}
        aria-label="Seek"
        aria-valuetext={`${formatSeconds(current)} of ${duration ? formatSeconds(duration) : 'unknown length'}`}
        onChange={(e) => seek(Number(e.target.value))}
      />
      <span className="audio-time">
        {formatSeconds(current)} / {duration ? formatSeconds(duration) : '--:--'}
      </span>
      <button
        type="button"
        className="audio-rate"
        data-testid="audio-rate"
        aria-label={`Playback speed ${rate}x`}
        title="Playback speed"
        onClick={cycleRate}
      >
        {rate}x
      </button>
    </div>
  )
}
