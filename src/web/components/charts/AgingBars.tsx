import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'

export interface AgingBucket {
  key: string
  /** "Nog niet vervallen", "1–30 dagen te laat" … */
  label: string
  cents: number
  /** neutral (default) = not due yet, warn = late, danger = long overdue. */
  tone?: 'neutral' | 'warn' | 'danger'
}

export interface AgingBarsProps {
  /** In age order, youngest first. */
  buckets: AgingBucket[]
  /** Accessible name: "Nog te ontvangen naar ouderdom". */
  label: string
  /** Makes every row a button, e.g. to open the invoices in that bucket. */
  onBucketClick?: (bucket: AgingBucket) => void
}

const FILL = { neutral: 'bg-chart-1', warn: 'bg-warn', danger: 'bg-danger' }

/** Open amounts per age bucket as labelled horizontal bars; every amount is printed, so nothing depends on hover or colour. */
export function AgingBars({ buckets, label, onBucketClick }: AgingBarsProps) {
  const fmt = useFmt()
  const max = Math.max(0, ...buckets.map((b) => b.cents))
  return (
    <ul aria-label={label} className="grid grid-cols-[auto_minmax(2rem,1fr)_auto] gap-x-3">
      {buckets.map((b) => {
        const Row = onBucketClick ? 'button' : 'div'
        return (
          <li key={b.key} className="col-span-full grid grid-cols-subgrid">
            <Row
              type={onBucketClick ? 'button' : undefined}
              onClick={onBucketClick && (() => onBucketClick(b))}
              className={cx('col-span-full grid min-h-10 grid-cols-subgrid items-center rounded-md text-left', onBucketClick && 'hover:bg-sunken')}
            >
              <span className="text-ink-2">{b.label}</span>
              <span className="block">
                <span
                  className={cx('block h-2 rounded-r-sm', FILL[b.tone ?? 'neutral'])}
                  style={{ width: max > 0 && b.cents > 0 ? `${(b.cents / max) * 100}%` : 0, minWidth: b.cents > 0 ? 2 : 0 }}
                />
              </span>
              <span className="text-right font-medium tabular-nums">{fmt.money(b.cents)}</span>
            </Row>
          </li>
        )
      })}
    </ul>
  )
}
