import { useId, useRef, type ReactNode } from 'react'
import { Icon, IconButton } from './Icon'
import { useFocusTrap } from '../ui/focus'
import { useEscape } from '../ui/overlays'
import { useBackLayer } from '../backstack'

interface ModalProps {
  title: string
  onClose: () => void
  children: ReactNode
  /** 'top' stacks the dialog above admin overlays (used by the UI kit's confirm and prompt dialogs). */
  layer?: 'top'
}

/**
 * Modal dialog. Focus moves into the dialog on open, Tab stays inside it, Escape and a click on the
 * scrim close it, and focus returns to the element that opened it. The dialog is labelled by its title.
 */
export function Modal({ title, onClose, children, layer }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  useFocusTrap(ref, true)
  useEscape(onClose)
  useBackLayer(true, onClose)

  return (
    <div
      className={layer === 'top' ? 'modal-backdrop ui-layer-top' : 'modal-backdrop'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <Icon name="close" />
          </IconButton>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}
