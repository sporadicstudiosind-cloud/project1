import { useId, useRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react'
import { useState } from 'react'
import { cx } from './util'
import { Sparkles } from './display'

/* ---------------- Button ---------------- */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'
export type ButtonSize = 'sm' | 'md' | 'lg'
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
  loading?: boolean
  icon?: ReactNode
}
export function Button({ variant = 'primary', size = 'md', loading, icon, className, children, disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button
      type={type}
      className={cx('ds-btn', `ds-btn--${variant}`, size !== 'md' && `ds-btn--${size}`, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="ds-spinner" aria-hidden="true" /> : icon}
      {children}
    </button>
  )
}

/* ---------------- IconButton ---------------- */
export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Required: icon-only buttons need an accessible name. */
  label: string
  size?: ButtonSize
  solid?: boolean
}
export function IconButton({ label, size = 'md', solid, className, children, type = 'button', ...rest }: IconButtonProps) {
  return (
    <button type={type} aria-label={label} title={label}
      className={cx('ds-iconbtn', size !== 'md' && `ds-iconbtn--${size}`, solid && 'ds-iconbtn--solid', className)} {...rest}>
      {children}
    </button>
  )
}

/* ---------------- Input / TextArea ---------------- */
interface FieldExtra { label?: string; hint?: string; error?: string }

export function Input({ label, hint, error, className, id, ...rest }: InputHTMLAttributes<HTMLInputElement> & FieldExtra) {
  const auto = useId(); const fid = id ?? auto
  const desc = error || hint ? `${fid}-d` : undefined
  return (
    <div className="ds-field">
      {label && <label className="ds-label" htmlFor={fid}>{label}</label>}
      <input id={fid} className={cx('ds-input', className)} aria-invalid={error ? true : undefined} aria-describedby={desc} {...rest} />
      {(error || hint) && <span id={desc} className={cx('ds-hint', error && 'ds-hint--error')}>{error || hint}</span>}
    </div>
  )
}

export function TextArea({ label, hint, error, className, id, rows = 3, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & FieldExtra) {
  const auto = useId(); const fid = id ?? auto
  const desc = error || hint ? `${fid}-d` : undefined
  return (
    <div className="ds-field">
      {label && <label className="ds-label" htmlFor={fid}>{label}</label>}
      <textarea id={fid} rows={rows} className={cx('ds-input', className)} aria-invalid={error ? true : undefined} aria-describedby={desc} {...rest} />
      {(error || hint) && <span id={desc} className={cx('ds-hint', error && 'ds-hint--error')}>{error || hint}</span>}
    </div>
  )
}

/* ---------------- Switch ---------------- */
export interface SwitchProps {
  checked: boolean
  onChange: (next: boolean) => void
  label?: string
  disabled?: boolean
  'aria-label'?: string
}
export function Switch({ checked, onChange, label, disabled, ...rest }: SwitchProps) {
  const [burst, setBurst] = useState(0)
  const btn = (
    <span className="ds-switch-wrap">
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} className="ds-switch"
        aria-label={label ? undefined : rest['aria-label']} onClick={() => { if (!checked) setBurst(n => n + 1); onChange(!checked) }} />
      <Sparkles burst={burst} />
    </span>
  )
  if (!label) return btn
  return (
    <label className="ds-switch-row">
      {btn}<span>{label}</span>
    </label>
  )
}

/* ---------------- Tabs ---------------- */
export interface TabItem { id: string; label: ReactNode; content?: ReactNode }
export interface TabsProps {
  tabs: TabItem[]
  value: string
  onChange: (id: string) => void
  'aria-label'?: string
}
export function Tabs({ tabs, value, onChange, ...rest }: TabsProps) {
  const uid = useId()
  const refs = useRef<Record<string, HTMLButtonElement | null>>({})
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex(t => t.id === value)
    let n = -1
    if (e.key === 'ArrowRight') n = (i + 1) % tabs.length
    else if (e.key === 'ArrowLeft') n = (i - 1 + tabs.length) % tabs.length
    else if (e.key === 'Home') n = 0
    else if (e.key === 'End') n = tabs.length - 1
    if (n < 0) return
    e.preventDefault()
    onChange(tabs[n].id)
    refs.current[tabs[n].id]?.focus()
  }
  const active = tabs.find(t => t.id === value)
  return (
    <div>
      <div className="ds-tablist" role="tablist" aria-label={rest['aria-label']} onKeyDown={onKey}>
        {tabs.map(t => (
          <button key={t.id} ref={el => { refs.current[t.id] = el }} type="button" role="tab" className="ds-tab"
            id={`${uid}-t-${t.id}`} aria-selected={t.id === value} aria-controls={`${uid}-p-${t.id}`}
            tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}>
            {t.label}
          </button>
        ))}
      </div>
      {active?.content !== undefined && (
        <div className="ds-tabpanel" role="tabpanel" id={`${uid}-p-${active.id}`} aria-labelledby={`${uid}-t-${active.id}`}>{active.content}</div>
      )}
    </div>
  )
}
