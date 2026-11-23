import { AXIS, slotColor } from './theme'

export interface SparklineProps {
  /** Oldest first, all on one scale (cents, counts …). Fewer than two points draws nothing. */
  values: number[]
  /** Accessible name, e.g. "Omzet, laatste 12 maanden". */
  label: string
}

/** Points in a 100 × 100 box, y pointing down; a flat series sits in the middle. */
export function sparkPoints(values: number[]): { x: number; y: number }[] {
  const min = Math.min(...values)
  const max = Math.max(...values)
  return values.map((v, i) => ({ x: values.length > 1 ? (i / (values.length - 1)) * 100 : 100, y: max === min ? 50 : 100 - ((v - min) / (max - min)) * 100 }))
}

/**
 * Trend without axes for a KPI tile; fills its parent box (KpiTile gives it 96 × 36 px).
 * The line is quiet, the dot marks the current period. No hover: the tile's figure is the value.
 */
export function Sparkline({ values, label }: SparklineProps) {
  if (values.length < 2) return null
  const points = sparkPoints(values)
  return (
    <div role="img" aria-label={label} className="size-full p-1">
      <div className="relative size-full">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="size-full overflow-visible">
          <polyline
            points={points.map((p) => `${p.x},${p.y}`).join(' ')}
            fill="none"
            stroke={AXIS}
            strokeWidth={1.5}
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {/* outside the stretched svg, so the dot stays round */}
        <span
          className="absolute right-0 size-2 translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-surface"
          style={{ top: `${points[points.length - 1].y}%`, background: slotColor(1) }}
        />
      </div>
    </div>
  )
}
