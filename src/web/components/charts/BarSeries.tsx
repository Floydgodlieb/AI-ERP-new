import { Bar, BarChart, CartesianGrid, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts'
import { useI18n } from '../../lib/i18n'
import { ChartFrame, ChartTooltip } from './frame'
import { GRID_PROPS, MARGIN, SURFACE, X_AXIS, Y_AXIS, ZERO, slotColor, useChartFmt, yScale, type Unit } from './theme'

export interface BarSeriesProps<T extends { x: string }> {
  /** One row per group, in axis order. `x` is the axis label, already formatted; other fields are free (e.g. from/to for a drill-down). */
  data: T[]
  /** The numeric fields to draw. `slot` = palette slot 1–8 (default: position); keep it the same wherever the series appears. */
  series: { key: keyof T & string; label: string; slot?: number }[]
  /** Accessible name: what the chart shows ("Omzet en kosten per maand"). */
  label: string
  /** Stack the series on top of each other instead of side by side. */
  stacked?: boolean
  /** Scale of the values. Default 'money' (cents). */
  unit?: Unit
  /** Plot height in px. Default 240. */
  height?: number
  /** Makes every bar a drill-down: called with the row and the series key. Also reachable by keyboard through the table view. */
  onBarClick?: (row: T, seriesKey: keyof T & string) => void
}

/** Columns per group: several series side by side, or stacked. */
export function BarSeries<T extends { x: string }>({ data, series, label, stacked, unit, height = 240, onBarClick }: BarSeriesProps<T>) {
  const { t } = useI18n()
  const f = useChartFmt(unit)
  const num = (row: T, key: keyof T) => Number(row[key] ?? 0)
  const color = (i: number) => slotColor(series[i].slot ?? i + 1)
  // a stack reaches the sum of its positive (and of its negative) parts
  const extent = data.flatMap((row) => {
    const values = series.map((s) => num(row, s.key))
    return stacked ? [values.reduce((sum, v) => sum + Math.max(v, 0), 0), values.reduce((sum, v) => sum + Math.min(v, 0), 0)] : values
  })
  return (
    <ChartFrame
      label={label}
      legend={series.map((s, i) => ({ label: s.label, color: color(i), kind: 'rect' }))}
      table={{
        head: [t('common.chart.period'), ...series.map((s) => s.label)],
        rows: data.map((row) => [
          row.x,
          ...series.map((s) =>
            onBarClick ? (
              <button key={s.key} type="button" className="underline" onClick={() => onBarClick(row, s.key)}>
                {f.value(num(row, s.key))}
              </button>
            ) : (
              f.value(num(row, s.key))
            ),
          ),
        ]),
      }}
    >
      <BarChart responsive width="100%" height={height} data={data} margin={MARGIN} barGap={2} barCategoryGap="20%">
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="x" {...X_AXIS} />
        <YAxis {...Y_AXIS} {...yScale(extent)} tickFormatter={f.axis} />
        {extent.some((v) => v < 0) && <ReferenceLine y={0} stroke={ZERO} />}
        <Tooltip isAnimationActive={false} cursor={{ fill: 'var(--color-sunken)' }} content={(p) => <ChartTooltip {...p} value={f.value} topFirst={stacked} />} />
        {series.map((s, i) => (
          <Bar<Record<string, unknown>>
            key={s.key}
            dataKey={s.key}
            name={s.label}
            stackId={stacked ? 'stack' : undefined}
            fill={color(i)}
            maxBarSize={24}
            // the gap between stacked segments is a stroke in the surface colour; only the top segment gets the rounded end
            stroke={stacked ? SURFACE : undefined}
            strokeWidth={stacked ? 2 : undefined}
            radius={!stacked || i === series.length - 1 ? [4, 4, 0, 0] : undefined}
            activeBar={{ fillOpacity: 0.8 }}
            // a small bar is hard to hit: its whole column takes the click (not in a stack, where columns overlap)
            background={onBarClick && !stacked ? { fill: 'transparent' } : undefined}
            cursor={onBarClick ? 'pointer' : undefined}
            onClick={onBarClick && ((item) => onBarClick(item.payload as T, s.key))}
            isAnimationActive={false}
          />
        ))}
      </BarChart>
    </ChartFrame>
  )
}
