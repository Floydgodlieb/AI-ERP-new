import type { ReactNode } from 'react'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'

export interface KpiTileProps {
  label: string
  /** Already formatted, e.g. fmt.moneyCompact(cents). */
  value: ReactNode
  /** Change against the comparison period in basis points (1250 = +12.5%). `goodWhen: 'down'` for costs and days. */
  delta?: { bp: number; goodWhen?: 'up' | 'down'; label?: string }
  /** A chart sized to its box (96 × 36 px), e.g. a Sparkline from components/charts. */
  sparkline?: ReactNode
  /** Makes the whole tile a link to where the figure is explained. */
  to?: string
  /** Extra row at the bottom that stays clickable on a linked tile, e.g. a WhyPopover. */
  children?: ReactNode
}

export function KpiTile({ label, value, delta, sparkline, to, children }: KpiTileProps) {
  const fmt = useFmt()
  const up = !!delta && delta.bp > 0
  const good = up === ((delta?.goodWhen ?? 'up') === 'up')
  const Arrow = !delta?.bp ? Minus : up ? ArrowUpRight : ArrowDownRight
  return (
    <div className={cx('relative rounded-lg border bg-surface p-4 shadow-xs', to && 'transition-shadow hover:border-line-strong hover:shadow-sm')}>
      <p className="text-xs font-medium text-ink-2">
        {/* the link's ::after covers the tile, so the tile is one link without nesting buttons inside an <a> */}
        {to ? (
          <Link to={to} className="after:absolute after:inset-0 after:rounded-lg">
            {label}
          </Link>
        ) : (
          label
        )}
      </p>
      <div className="mt-1 flex items-end justify-between gap-3">
        <p className="text-xl font-semibold tracking-tight tabular-nums md:text-2xl">{value}</p>
        {sparkline && <div className="h-9 w-24 shrink-0">{sparkline}</div>}
      </div>
      {delta && (
        <p className="mt-1 flex items-center gap-1.5 text-xs">
          <span className={cx('inline-flex items-center gap-0.5 font-medium tabular-nums', !delta.bp ? 'text-ink-3' : good ? 'text-ok' : 'text-danger')}>
            <Arrow className="size-3.5" aria-hidden />
            {/* the sign in text, as on the year line: the arrow and the colour are not read out */}
            {up ? '+' : delta.bp < 0 ? '−' : ''}
            {fmt.percent(Math.abs(delta.bp), 1)}
          </span>
          {delta.label && <span className="text-ink-3">{delta.label}</span>}
        </p>
      )}
      {children && <div className="relative z-10 mt-1.5">{children}</div>}
    </div>
  )
}
