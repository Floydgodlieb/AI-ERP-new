import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react'
import { CircleCheck, CircleExclamationPoint, Info, X } from 'lucide-react'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { IconButton } from './Button'

export interface ToastOptions {
  tone?: 'ok' | 'danger' | 'info'
  /** Adds an "Ongedaan maken" button that calls this and closes the toast. */
  undo?: () => void
  /** A link-like button behind the message ("Bekijk"); choosing it closes the toast. */
  action?: { label: string; run: () => void }
}
type Shown = ToastOptions & { id: number; message: string }

const TONE = {
  ok: { icon: CircleCheck, color: 'text-ok' },
  danger: { icon: CircleExclamationPoint, color: 'text-danger' },
  info: { icon: Info, color: 'text-info' },
}

const ToastContext = createContext<(message: string, options?: ToastOptions) => void>(() => {})

/** const toast = useToast(); toast('Factuur geboekt', { undo: () => … }). Disappears after 5 s (8 s with undo). */
export const useToast = () => useContext(ToastContext)

// shortcut: toasts sit under an open modal <dialog> (top layer), so close the dialog before toasting;
// move the region to a manual popover if a toast must ever show above one.
export function ToastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const [toasts, setToasts] = useState<Shown[]>([])
  const nextId = useRef(0)
  const dismiss = (id: number) => setToasts((list) => list.filter((x) => x.id !== id))
  const toast = useCallback((message: string, options: ToastOptions = {}) => {
    const id = nextId.current++
    setToasts((list) => [...list.slice(-2), { ...options, id, message }])
    setTimeout(() => dismiss(id), options.undo ? 8000 : 5000)
  }, [])
  return (
    <ToastContext value={toast}>
      {children}
      {/* above the phone tab bar */}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex flex-col items-center gap-2 px-3 md:bottom-6">
        {toasts.map((x) => {
          const { icon: Icon, color } = TONE[x.tone ?? 'ok']
          return (
            <div key={x.id} role="status" className="pointer-events-auto flex max-w-full items-center gap-2 rounded-lg border bg-surface py-1.5 pr-1.5 pl-3 shadow-md">
              <Icon className={cx('size-4 shrink-0', color)} aria-hidden />
              <span className="min-w-0">{x.message}</span>
              {x.undo && (
                <button
                  type="button"
                  className="min-h-10 shrink-0 px-1.5 font-semibold text-brand hover:underline md:min-h-8"
                  onClick={() => {
                    x.undo!()
                    dismiss(x.id)
                  }}
                >
                  {t('common.undo')}
                </button>
              )}
              {x.action && (
                <button
                  type="button"
                  className="min-h-10 shrink-0 px-1.5 font-semibold text-brand hover:underline md:min-h-8"
                  onClick={() => {
                    x.action!.run()
                    dismiss(x.id)
                  }}
                >
                  {x.action.label}
                </button>
              )}
              <IconButton size="sm" icon={X} label={t('common.close')} onClick={() => dismiss(x.id)} />
            </div>
          )
        })}
      </div>
    </ToastContext>
  )
}
