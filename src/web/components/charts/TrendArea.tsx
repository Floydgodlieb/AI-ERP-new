import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts'
import { useI18n } from '../../lib/i18n'
import { ChartFrame, ChartTooltip } from './frame'
import { ACTIVE_DOT, GRID_PROPS, MARGIN, MUTED, X_AXIS, Y_AXIS, ZERO, slotColor, useChartFmt, yScale, type Unit } from './theme'

export interface TrendPoint {
  /** Axis label, already formatted ("jan", "wk 46"). */
  x: string
  value: number
  /** The same period one step back (last year, last month); drawn only when `compareLabel` is given. */
  compare?: number | null
}

export interface TrendAreaProps {
  /** Oldest first. */
  data: TrendPoint[]
  /** What is plotted ("Omzet"): the accessible name and the series name in the tooltip and legend. */
  label: string
  /** Name of the comparison line, e.g. "Vorig jaar". */
  compareLabel?: string
  /** Scale of the values. Default 'money' (cents). */
  unit?: Unit
  /** Plot height in px. Default 240. */
  height?: number
}

/** One measure over time as a line with a light wash, optionally against a muted comparison line. */
export function TrendArea({ data, label, compareLabel, unit, height = 240 }: TrendAreaProps) {
  const { t } = useI18n()
  const f = useChartFmt(unit)
  const color = slotColor(1)
  return (
    <ChartFrame
      label={label}
      legend={compareLabel ? [{ label, color }, { label: compareLabel, color: MUTED }] : undefined}
      table={{
        head: [t('common.chart.period'), label, ...(compareLabel ? [compareLabel] : [])],
        rows: data.map((p) => [p.x, f.value(p.value), ...(compareLabel ? [p.compare == null ? '' : f.value(p.compare)] : [])]),
      }}
    >
      <ComposedChart responsive width="100%" height={height} data={data} margin={MARGIN}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="x" {...X_AXIS} />
        <YAxis {...Y_AXIS} {...yScale(data.flatMap((p) => [p.value, compareLabel ? p.compare : null]))} tickFormatter={f.axis} />
        {data.some((p) => p.value < 0) && <ReferenceLine y={0} stroke={ZERO} />}
        <Tooltip isAnimationActive={false} cursor={{ stroke: ZERO }} content={(p) => <ChartTooltip {...p} value={f.value} topFirst />} />
        {compareLabel && <Line dataKey="compare" name={compareLabel} stroke={MUTED} strokeWidth={2} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />}
        <Area dataKey="value" name={label} stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
      </ComposedChart>
    </ChartFrame>
  )
}
