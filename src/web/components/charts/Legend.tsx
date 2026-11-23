import { cx } from '../../lib/cx'

export interface LegendItem {
  label: string
  /** CSS colour of the mark, e.g. slotColor(2). */
  color: string
  /** The key mirrors the mark: line (default), dash = projected line, rect = bar, area or band. */
  kind?: 'line' | 'dash' | 'rect'
}

/** Names the series of a chart. Text stays in ink; only the key beside it carries the colour. */
export function Legend({ items }: { items: LegendItem[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
      {items.map(({ label, color, kind = 'line' }) => (
        <li key={label} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className={cx('inline-block shrink-0', kind === 'rect' ? 'size-2.5 rounded-[2px]' : 'w-4 border-t-2', kind === 'dash' && 'border-dashed')}
            style={kind === 'rect' ? { background: color } : { borderColor: color }}
          />
          {label}
        </li>
      ))}
    </ul>
  )
}
