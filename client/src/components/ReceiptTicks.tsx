import { useEffect, useRef, useState } from 'react'
import { receiptState } from '../receipts'
import type { Conversation, Me, Message } from '../types'
import { ReadByPopover } from './ReadByPopover'
import '../receipts.css'

interface ReceiptTicksProps {
  msg: Message
  conv: Conversation
  me: Me
}

const LABEL = { sent: 'Sent', delivered: 'Delivered', read: 'Read' } as const

/** Sent / delivered / read ticks on one of my own messages. Group chats open a "Read by" popover on click. */
export function ReceiptTicks({ msg, conv, me }: ReceiptTicksProps) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const readOn = me.readReceipts !== false

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  if (msg.deleted || msg.kind === 'system') return null

  const state = receiptState(msg, conv, me.id, readOn)
  const color = state === 'read' ? 'var(--receipt-read)' : 'var(--receipt-sent)'
  const double = state !== 'sent'
  const svg = (
    <svg className="receipt-svg" viewBox="0 0 16 10" width="16" height="10" aria-hidden="true">
      <path d="M1 5.5l3 3L9.5 1.5" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      {double && (
        <path d="M6 5.5l3 3L15 1.5" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  )

  if (conv.type !== 'group') {
    return (
      <span className="receipt-wrap" ref={wrapRef}>
        <span className="receipt-ticks" data-testid="receipt-ticks" data-state={state} title={LABEL[state]} aria-label={LABEL[state]}>
          {svg}
        </span>
      </span>
    )
  }

  return (
    <span className="receipt-wrap" ref={wrapRef}>
      <button
        type="button"
        className="receipt-ticks receipt-button"
        data-testid="receipt-ticks"
        data-state={state}
        aria-label={`${LABEL[state]}. Show who read this`}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {svg}
      </button>
      {open && <ReadByPopover msg={msg} conv={conv} me={me} showRead={readOn} onClose={() => setOpen(false)} />}
    </span>
  )
}
