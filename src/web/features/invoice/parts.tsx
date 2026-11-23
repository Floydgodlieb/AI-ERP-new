// Small pieces shared by the invoice and contact screens.
import { useEffect, useState, type ReactNode } from 'react'
import { CircleX, TriangleExclamationPoint, X } from 'lucide-react'
import { Badge, IconButton, inputClass, type Issue, type Tone } from '../../components/ui'
import { cx } from '../../lib/cx'
import { useI18n } from '../../lib/i18n'
import { matchOptions, moveActive, type Kind, type PickOption, type Status } from './model'

/** `value`, but only after it has stood still for `ms`: for search fields and the live preview. */
export function useDebounced<T>(value: T, ms = 300): T {
  const [seen, setSeen] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSeen(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return seen
}

const STATUS_TONE: Record<Status, Tone> = { draft: 'neutral', open: 'info', overdue: 'danger', paid: 'ok' }

export function StatusBadge({ status, kind, refund }: { status: Status; kind: Kind; refund?: boolean }) {
  const { t } = useI18n()
  return <Badge tone={STATUS_TONE[status]}>{status === 'open' ? t(refund ? `sales.open.refund.${kind}` : `sales.status.open.${kind}`) : t(`common.status.${status}`)}</Badge>
}

/** Issues of the country rules as lines under the field they are about. */
export function IssueList({ issues }: { issues: Issue[] }) {
  const { tl } = useI18n()
  if (!issues.length) return null
  return (
    <ul className="mt-1.5 space-y-1">
      {issues.map((issue, i) => {
        const isError = issue.severity === 'error'
        const Icon = isError ? CircleX : TriangleExclamationPoint
        return (
          <li key={i} className={cx('flex items-start gap-2 rounded-md px-2.5 py-1.5 text-xs', isError ? 'bg-danger-soft' : 'bg-warn-soft')}>
            <Icon className={cx('mt-0.5 size-3.5 shrink-0', isError ? 'text-danger' : 'text-warn')} aria-hidden />
            {tl(issue.text)}
          </li>
        )
      })}
    </ul>
  )
}

export interface PickListProps {
  options: PickOption[]
  value: number | null
  onChange: (id: number | null) => void
  /** Accessible name. */
  label: string
  placeholder?: string
  /** Shows a button that empties the choice. */
  clearable?: boolean
  invalid?: boolean
  /** Last row of the open list, e.g. "add a new one". Receives a function that closes the list. */
  footer?: (close: () => void) => ReactNode
}

/** Searchable pick-list: type to narrow, arrows and Enter or a tap to choose. Never free text. */
export function PickList({ options, value, onChange, label, placeholder, clearable, invalid, footer }: PickListProps) {
  const { t } = useI18n()
  const [text, setText] = useState<string | null>(null) // null = closed
  const [active, setActive] = useState(0)
  const selected = options.find((o) => o.id === value)
  const shown = text == null ? [] : matchOptions(options, text)
  const pick = (id: number | null) => {
    onChange(id)
    setText(null)
  }
  return (
    <div className="relative" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setText(null)}>
      <input
        role="combobox"
        aria-label={label}
        aria-expanded={text != null}
        aria-autocomplete="list"
        aria-invalid={invalid || undefined}
        autoComplete="off"
        className={cx(inputClass, clearable && selected && 'pr-10')}
        value={text ?? selected?.label ?? ''}
        placeholder={selected?.label ?? placeholder ?? t('common.choose')}
        onFocus={() => {
          setText('')
          setActive(0)
        }}
        onChange={(e) => {
          setText(e.target.value)
          setActive(0)
        }}
        onKeyDown={(e) => {
          if (text == null) return
          const next = moveActive(e.key, active, shown.length)
          if (next != null) {
            e.preventDefault()
            setActive(next)
          } else if (e.key === 'Enter' && shown[active]) {
            e.preventDefault()
            pick(shown[active].id)
          } else if (e.key === 'Escape') {
            e.stopPropagation() // close the list, not the dialog around it
            setText(null)
          }
        }}
      />
      {clearable && selected && text == null && <IconButton size="sm" icon={X} label={t('sales.pick.clear')} className="absolute top-0 right-0 md:top-0.5" onClick={() => onChange(null)} />}
      {text != null && (
        <ul role="listbox" className="absolute z-30 mt-1 max-h-64 w-full min-w-56 overflow-y-auto rounded-md border bg-surface py-1 shadow-md">
          {shown.map((o, i) => (
            <li key={o.id} role="option" aria-selected={o.id === value}>
              <button
                type="button"
                tabIndex={-1}
                // keep the focus in the field, or the list closes before the click lands
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o.id)}
                className={cx('flex min-h-10 w-full items-center justify-between gap-3 px-2.5 py-1 text-left md:min-h-8', i === active ? 'bg-brand-soft' : 'hover:bg-sunken')}
              >
                <span className="min-w-0 truncate">{o.label}</span>
                {o.hint && <span className="shrink-0 text-xs text-ink-3">{o.hint}</span>}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2.5 py-2 text-ink-3">{t('sales.pick.none')}</li>}
          {footer && <li className="mt-1 border-t px-1 pt-1" onMouseDown={(e) => e.preventDefault()}>{footer(() => setText(null))}</li>}
        </ul>
      )}
    </div>
  )
}
