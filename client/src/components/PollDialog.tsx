import { useState } from 'react'
import { createPoll } from '../featureActions'
import { errorMessage } from '../api'
import { FIcon } from './featureIcons'
import { Icon, IconButton } from './Icon'
import { Modal } from './Modal'
import './features.css'

const MIN_OPTIONS = 2
const MAX_OPTIONS = 10

/** Composer button that opens the poll dialog. */
export function PollButton({ conversationId }: { conversationId: number }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <IconButton label="Create poll" testid="poll-create" onClick={() => setOpen(true)}>
        <FIcon name="poll" size={18} />
      </IconButton>
      {open && <PollDialog conversationId={conversationId} onClose={() => setOpen(false)} />}
    </>
  )
}

export function PollDialog({ conversationId, onClose }: { conversationId: number; onClose: () => void }) {
  const [question, setQuestion] = useState('')
  const [options, setOptions] = useState<string[]>(['', ''])
  const [multiple, setMultiple] = useState(false)
  const [anonymous, setAnonymous] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const trimmedQuestion = question.trim()
  const cleaned = options.map((o) => o.trim()).filter((o) => o.length > 0)
  const valid = trimmedQuestion.length > 0 && cleaned.length >= MIN_OPTIONS

  const setOption = (index: number, value: string) =>
    setOptions((cur) => cur.map((o, i) => (i === index ? value : o)))

  const submit = async () => {
    if (!valid || busy) return
    setBusy(true)
    setError(null)
    try {
      await createPoll(conversationId, { question: trimmedQuestion, options: cleaned, multiple, anonymous })
      onClose()
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <Modal title="Create poll" onClose={onClose}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label className="field">
          <span className="label">Question</span>
          <input
            className="input"
            data-testid="poll-question"
            autoFocus
            maxLength={200}
            placeholder="Ask a question"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
          />
        </label>

        <div className="field">
          <span className="label">Options</span>
          {options.map((opt, i) => (
            <div key={i} className="poll-opt-edit">
              <input
                className="input"
                data-testid="poll-option-input"
                maxLength={100}
                placeholder={`Option ${i + 1}`}
                aria-label={`Option ${i + 1}`}
                value={opt}
                onChange={(e) => setOption(i, e.target.value)}
              />
              {options.length > MIN_OPTIONS && (
                <IconButton
                  label="Remove option"
                  onClick={() => setOptions((cur) => cur.filter((_, idx) => idx !== i))}
                >
                  <Icon name="close" size={14} />
                </IconButton>
              )}
            </div>
          ))}
          <button
            type="button"
            className="btn small ghost"
            data-testid="poll-add-option"
            disabled={options.length >= MAX_OPTIONS}
            onClick={() => setOptions((cur) => [...cur, ''])}
          >
            Add option
          </button>
        </div>

        <label className="check-row">
          <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
          Allow multiple choices
        </label>
        <label className="check-row">
          <input type="checkbox" checked={anonymous} onChange={(e) => setAnonymous(e.target.checked)} />
          Anonymous voting
        </label>

        {error && <div className="form-error">{error}</div>}
        <div className="modal-foot">
          <button className="btn primary" type="submit" data-testid="poll-submit" disabled={!valid || busy}>
            Create poll
          </button>
        </div>
      </form>
    </Modal>
  )
}
