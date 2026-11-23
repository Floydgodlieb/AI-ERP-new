import { useEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { IconButton } from './Button'

export interface ModalProps {
  open: boolean
  /** Called for Esc, the close button and a click outside. The parent owns `open`. */
  onClose: () => void
  title: ReactNode
  /** Mounted only while open, so form state starts fresh each time. */
  children: ReactNode
  /** Pinned action row, right-aligned. */
  footer?: ReactNode
}

function Modal({ open, onClose, title, children, footer, className }: ModalProps & { className: string }) {
  const { t } = useI18n()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    if (open && !dialog.open) {
      dialog.showModal()
      // the browser focuses the close button; a field marked data-autofocus takes it instead
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus()
    }
    if (!open && dialog.open) dialog.close()
  }, [open])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault() // Esc asks the parent; the effect above does the closing
        onClose()
      }}
      // mousedown, not click: selecting text in a field and releasing outside must not close the form
      onMouseDown={(e) => e.target === ref.current && onClose()}
      className={cx('flex-col bg-surface text-ink shadow-lg open:flex', className)}
    >
      {open && (
        <>
          <header className="flex items-center justify-between gap-3 border-b py-2 pr-2 pl-4">
            <h2 className="min-w-0 truncate text-base font-semibold">{title}</h2>
            <IconButton icon={X} label={t('common.close')} onClick={onClose} />
          </header>
          <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
          {footer && <footer className="flex flex-wrap justify-end gap-2 border-t px-4 py-3">{footer}</footer>}
        </>
      )}
    </dialog>
  )
}

const WIDTH = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' }

/** Centred modal on the native <dialog>: focus trap, Esc and backdrop come from the browser. */
export function Dialog({ size = 'md', ...props }: ModalProps & { size?: keyof typeof WIDTH }) {
  return <Modal {...props} className={cx('m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] rounded-xl', WIDTH[size])} />
}

/** Side panel on desktop (right edge, full height), full-screen sheet on a phone. */
export function Drawer({ wide, ...props }: ModalProps & { wide?: boolean }) {
  return <Modal {...props} className={cx('my-0 mr-0 ml-auto h-dvh max-h-none w-full max-w-none', wide ? 'md:w-[48rem]' : 'md:w-[30rem]')} />
}
