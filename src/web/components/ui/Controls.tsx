import type { ReactNode } from 'react'
import { cx } from '../../lib/cx'

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  hint?: ReactNode
  disabled?: boolean
}

/** On/off switch with its label; the whole row is the button. */
export function Toggle({ checked, onChange, label, hint, disabled }: ToggleProps) {
  return (
    <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)} className="flex w-full items-start gap-3 py-2.5 text-left disabled:opacity-50 md:py-1">
      <span className={cx('mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full p-0.5 transition-colors', checked ? 'bg-brand' : 'bg-line-strong')}>
        <span className={cx('size-4 rounded-full bg-white shadow-xs transition-transform', checked && 'translate-x-4')} />
      </span>
      <span>
        <span className="block font-medium">{label}</span>
        {hint && <span className="block text-xs text-ink-3">{hint}</span>}
      </span>
    </button>
  )
}

export interface SegmentedProps<V extends string> {
  options: { value: V; label: string; count?: number }[]
  value: V
  onChange: (value: V) => void
  /** Accessible name of the group. */
  label?: string
}

/** Pick one of a few: list filters (Alle / Klanten / Leveranciers), periods, the language switch. */
export function Segmented<V extends string>({ options, value, onChange, label }: SegmentedProps<V>) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-md bg-sunken p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          onClick={() => onChange(o.value)}
          className={cx('min-h-10 shrink-0 rounded-sm px-3 py-1 text-xs font-medium whitespace-nowrap md:min-h-0 md:px-2.5', o.value === value ? 'bg-surface text-ink shadow-xs' : 'text-ink-2 hover:text-ink')}
        >
          {o.label}
          {o.count != null && <span className="ml-1.5 text-ink-3 tabular-nums">{o.count}</span>}
        </button>
      ))}
    </div>
  )
}
