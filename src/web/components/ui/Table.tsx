import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronUp, ChevronsUpDown, Download } from 'lucide-react'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { Button } from './Button'
import { downloadCsv, sortRows, toCsv, type DataColumn } from './tableData'

export interface Column<T> extends DataColumn<T> {
  /** Custom cell. Default: `value` shown according to `format`. */
  cell?: (row: T) => ReactNode
  /** Default: right for money, qty and percent, else left. */
  align?: 'left' | 'right'
  /** Extra classes for the column's cells, e.g. a width. */
  className?: string
}

export interface TableProps<T> {
  columns: Column<T>[]
  rows: T[]
  rowKey: (row: T) => string | number
  /** Makes rows clickable (and Enter-able). Buttons inside a cell must call e.stopPropagation(). */
  onRowClick?: (row: T) => void
  /** Marks the row whose detail is shown next to the table. */
  selected?: (row: T) => boolean
  /** File name without ".csv"; shows the export button above the table. */
  csvName?: string
  /** CSS max-height of the scroll area the header sticks in. Default '70dvh'; 'none' lets the page scroll instead. */
  maxHeight?: string
  /** Shown instead of rows when there are none. Default: "Niets om te tonen". */
  empty?: ReactNode
}

/**
 * Sortable data table. On a phone it scrolls sideways with the first column pinned,
 * so put the identifying column (number, name) first.
 */
export function Table<T>({ columns, rows, rowKey, onRowClick, selected, csvName, maxHeight = '70dvh', empty }: TableProps<T>) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | null>(null)

  const sortValue = sort && columns.find((c) => c.key === sort.key)?.value
  const sorted = sort && sortValue ? sortRows(rows, sortValue, sort.dir) : rows
  const right = (c: Column<T>) => (c.align ?? (c.format && c.format !== 'date' ? 'right' : 'left')) === 'right'

  const show = (c: Column<T>, row: T): ReactNode => {
    if (c.cell) return c.cell(row)
    const v = c.value?.(row)
    if (v == null) return ''
    if (c.format === 'date') return fmt.date(String(v))
    if (typeof v !== 'number') return v
    return c.format === 'money' ? fmt.money(v) : c.format === 'qty' ? fmt.qty(v) : c.format === 'percent' ? fmt.percent(v, 1) : v
  }

  return (
    <div>
      {csvName && (
        <div className="flex justify-end px-2 py-1">
          <Button size="sm" variant="ghost" icon={Download} disabled={rows.length === 0} onClick={() => downloadCsv(csvName, toCsv(columns, sorted, lang))}>
            {t('common.exportCsv')}
          </Button>
        </div>
      )}
      <div className="overflow-auto" style={{ maxHeight }}>
        <table className="w-full border-separate border-spacing-0">
          <thead>
            <tr>
              {columns.map((c, i) => {
                const dir = sort?.key === c.key ? sort.dir : null
                const Arrow = dir === 'asc' ? ChevronUp : dir === 'desc' ? ChevronDown : ChevronsUpDown
                return (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={dir === 'asc' ? 'ascending' : dir === 'desc' ? 'descending' : undefined}
                    className={cx(
                      'sticky top-0 border-b bg-sunken px-3 py-2 text-xs font-semibold whitespace-nowrap text-ink-2',
                      i === 0 ? 'left-0 z-20' : 'z-10',
                      right(c) ? 'text-right' : 'text-left',
                      c.className,
                    )}
                  >
                    {c.value ? (
                      <button
                        type="button"
                        className={cx('-my-2 inline-flex min-h-10 items-center gap-1 py-2 hover:text-ink md:min-h-0', right(c) && 'flex-row-reverse')}
                        onClick={() => setSort({ key: c.key, dir: dir === 'asc' ? 'desc' : 'asc' })}
                      >
                        {c.header}
                        <Arrow className={cx('size-3.5', !dir && 'opacity-40')} aria-hidden />
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                )
              })}
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => (
              <tr
                key={rowKey(row)}
                className={cx('group', onRowClick && 'cursor-pointer')}
                aria-selected={selected ? selected(row) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onClick={onRowClick && (() => onRowClick(row))}
                onKeyDown={onRowClick && ((e) => e.key === 'Enter' && e.target === e.currentTarget && onRowClick(row))}
              >
                {columns.map((c, i) => (
                  <td
                    key={c.key}
                    className={cx(
                      'border-b px-3 py-2',
                      selected?.(row) ? 'bg-brand-soft' : cx('bg-surface', onRowClick && 'group-hover:bg-sunken'),
                      // pinned first column: narrow on a phone so the figures next to it stay in view
                      i === 0 && 'sticky left-0 z-[1] max-w-[42vw] truncate font-medium md:max-w-none md:overflow-visible md:whitespace-normal',
                      right(c) && 'text-right whitespace-nowrap tabular-nums',
                      c.format === 'date' && 'whitespace-nowrap!', // a date broken over two lines makes every row taller
                      c.className,
                    )}
                  >
                    {show(c, row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && <div className="px-4 py-8 text-center text-ink-3">{empty ?? t('common.empty')}</div>}
      </div>
    </div>
  )
}
