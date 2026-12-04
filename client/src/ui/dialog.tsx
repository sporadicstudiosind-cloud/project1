import { useId, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { Modal } from '../components/Modal'
import { createStore, useStore } from './store'

export interface ConfirmOptions {
  title: string
  body?: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  /** Styles the confirm button as destructive and focuses Cancel by default. */
  danger?: boolean
}

export interface PromptOptions {
  title: string
  /** Visible label for the field (also the accessible name). */
  label: string
  initial?: string
  /** Use a textarea. Ctrl/Cmd+Enter submits. */
  multiline?: boolean
  placeholder?: string
  /** data-testid for the text field. */
  testid?: string
  maxLength?: number
  /** Input type for the single-line field (e.g. 'date'). Default 'text'. */
  inputType?: 'text' | 'date'
  /** Upper bound for a date field (YYYY-MM-DD). */
  max?: string
  confirmLabel?: string
  cancelLabel?: string
}

interface ConfirmRequest {
  id: number
  kind: 'confirm'
  opts: ConfirmOptions
  resolve: (value: boolean) => void
}

interface PromptRequest {
  id: number
  kind: 'prompt'
  opts: PromptOptions
  resolve: (value: string | null) => void
}

type DialogRequest = ConfirmRequest | PromptRequest

const dialogStore = createStore<DialogRequest[]>([])
let nextId = 1

function enqueue(request: DialogRequest) {
  dialogStore.set((prev) => [...prev, request])
}

function finish(id: number) {
  dialogStore.set((prev) => prev.filter((r) => r.id !== id))
}

/**
 * Asks the user to confirm. Resolves true on confirm, false on Cancel, Escape, or a scrim click.
 * Dialogs are shown one at a time, in the order they were requested.
 */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    enqueue({ id: nextId++, kind: 'confirm', opts, resolve })
  })
}

/**
 * Asks for text. Resolves with the entered value (not trimmed), or null on Cancel, Escape, or a scrim click.
 */
export function promptDialog(opts: PromptOptions): Promise<string | null> {
  return new Promise((resolve) => {
    enqueue({ id: nextId++, kind: 'prompt', opts, resolve })
  })
}

function ConfirmView({ req }: { req: ConfirmRequest }) {
  const { title, body, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = false } = req.opts
  const cancel = () => {
    req.resolve(false)
    finish(req.id)
  }
  const confirm = () => {
    req.resolve(true)
    finish(req.id)
  }
  return (
    <Modal title={title} onClose={cancel} layer="top">
      {body !== undefined && body !== null && (
        <div className="ui-dialog-body">{typeof body === 'string' ? <p>{body}</p> : body}</div>
      )}
      <div className="ui-dialog-foot">
        <button type="button" className="btn" data-autofocus={danger ? 'true' : undefined} onClick={cancel}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={danger ? 'btn primary ui-danger' : 'btn primary'}
          data-autofocus={danger ? undefined : 'true'}
          onClick={confirm}
        >
          {confirmLabel}
        </button>
      </div>
    </Modal>
  )
}

function PromptView({ req }: { req: PromptRequest }) {
  const { title, label, initial = '', multiline = false, placeholder, testid, maxLength, confirmLabel = 'Save', cancelLabel = 'Cancel' } =
    req.opts
  const [value, setValue] = useState(initial)
  const fieldId = useId()
  const cancel = () => {
    req.resolve(null)
    finish(req.id)
  }
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    req.resolve(value)
    finish(req.id)
  }
  const onTextareaKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
      e.preventDefault()
      submit()
    }
  }
  return (
    <Modal title={title} onClose={cancel} layer="top">
      <form className="ui-dialog-body" onSubmit={submit}>
        <label className="label" htmlFor={fieldId}>
          {label}
        </label>
        {multiline ? (
          <textarea
            id={fieldId}
            className="input"
            data-autofocus="true"
            rows={4}
            data-testid={testid}
            maxLength={maxLength}
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={onTextareaKey}
          />
        ) : (
          <input
            id={fieldId}
            className="input"
            type={req.opts.inputType ?? 'text'}
            max={req.opts.max}
            data-autofocus="true"
            data-testid={testid}
            maxLength={maxLength}
            value={value}
            placeholder={placeholder}
            onChange={(e) => setValue(e.target.value)}
          />
        )}
        <div className="ui-dialog-foot">
          <button type="button" className="btn" onClick={cancel}>
            {cancelLabel}
          </button>
          <button type="submit" className="btn primary">
            {confirmLabel}
          </button>
        </div>
      </form>
    </Modal>
  )
}

/** Renders the pending confirm/prompt dialog. Mount once near the app root (or use UiHosts). */
export function DialogHost() {
  const queue = useStore(dialogStore)
  const req = queue[0]
  if (!req) return null
  return req.kind === 'confirm' ? <ConfirmView key={req.id} req={req} /> : <PromptView key={req.id} req={req} />
}
