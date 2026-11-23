import { useMemo } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, Tooltip, XAxis, YAxis } from 'recharts'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { ChartFrame, ChartTooltip } from './frame'
import { ACTIVE_DOT, AXIS, BAND, GRID_PROPS, X_AXIS, Y_AXIS, ZERO, slotColor, useChartFmt, yScale, type Unit } from './theme'

export interface ForecastPoint {
  /** ISO date of the value, e.g. the last day of the week or month. */
  date: string
  /** What really happened (history). */
  actual?: number | null
  /** What is expected. Give the last history point both `actual` and `forecast`, so the two lines join. */
  forecast?: number | null
  /** Uncertainty band around `forecast`; drawn where both are set. */
  low?: number | null
  high?: number | null
  /** Value per scenario key for the overlay lines. */
  scenarios?: Record<string, number | null>
}

export interface ForecastBandProps {
  /** Oldest first, history and forecast in one list. */
  data: ForecastPoint[]
  /** Accessible name: what the chart shows ("Banksaldo, verwachting 12 maanden"). */
  label: string
  /** Business date (Meta.today): the "Vandaag" marker sits on the last point on or before it. */
  today: string
  /** Overlay lines read from `ForecastPoint.scenarios[key]`. `slot` = palette slot (default 2, 3, …; 1 is the main line). */
  scenarios?: { key: string; label: string; slot?: number }[]
  /** Scale of the values. Default 'money' (cents). */
  unit?: Unit
  /** Plot height in px. Default 280. */
  height?: number
}

/** Rows as Recharts wants them: the band as a [low, high] pair, each scenario as its own field. */
export function forecastRows(data: ForecastPoint[]) {
  return data.map(({ scenarios, low, high, ...point }) => ({
    ...point,
    band: low != null && high != null ? [low, high] : null,
    ...Object.fromEntries(Object.entries(scenarios ?? {}).map(([key, v]) => [`s:${key}`, v])),
  }))
}

/**
 * History and forecast of one balance. What happened is a solid line; what is expected is dashed with a band
 * for the uncertainty. Scenario lines, the "today" marker and the zero line are drawn on top.
 */
export function ForecastBand({ data, label, today, scenarios = [], unit, height = 280 }: ForecastBandProps) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const f = useChartFmt(unit)
  const rows = useMemo(() => forecastRows(data), [data])
  const dayMonth = useMemo(() => new Intl.DateTimeFormat(LOCALE[lang], { day: 'numeric', month: 'short', timeZone: 'UTC' }), [lang])
  const color = slotColor(1)
  const scenarioColor = (i: number) => slotColor(scenarios[i].slot ?? i + 2)
  const todayX = data.findLast((p) => p.date <= today)?.date
  const text = (v: number | null | undefined) => (v == null ? '' : f.value(v))
  return (
    <ChartFrame
      label={label}
      legend={[
        { label: t('common.chart.actual'), color },
        { label: t('common.chart.forecast'), color, kind: 'dash' },
        { label: t('common.chart.band'), color: BAND, kind: 'rect' },
        ...scenarios.map((s, i) => ({ label: s.label, color: scenarioColor(i) })),
      ]}
      table={{
        head: [t('common.drill.date'), t('common.chart.actual'), t('common.chart.forecast'), t('common.chart.band'), ...scenarios.map((s) => s.label)],
        rows: data.map((p) => [
          fmt.date(p.date),
          text(p.actual),
          text(p.forecast),
          p.low != null && p.high != null ? `${f.value(p.low)} – ${f.value(p.high)}` : '',
          ...scenarios.map((s) => text(p.scenarios?.[s.key])),
        ]),
      }}
    >
      {/* room above the plot for the "Vandaag" label */}
      <ComposedChart responsive width="100%" height={height} data={rows} margin={{ top: 20, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid {...GRID_PROPS} />
        <XAxis dataKey="date" {...X_AXIS} tickFormatter={(iso: string) => dayMonth.format(new Date(iso))} />
        <YAxis {...Y_AXIS} {...yScale(data.flatMap((p) => [p.actual, p.forecast, p.low, p.high, ...scenarios.map((s) => p.scenarios?.[s.key])]))} tickFormatter={f.axis} />
        <Tooltip isAnimationActive={false} cursor={{ stroke: ZERO }} content={(p) => <ChartTooltip {...p} value={f.value} title={(iso) => fmt.date(iso)} topFirst />} />
        <Area dataKey="band" name={t('common.chart.band')} stroke="none" fill={BAND} fillOpacity={0.6} activeDot={false} isAnimationActive={false} />
        <ReferenceLine y={0} stroke={ZERO} />
        {todayX && <ReferenceLine x={todayX} stroke={AXIS} label={{ value: t('common.chart.today'), position: todayX === data[0].date ? 'insideTopLeft' : 'top', fill: AXIS, fontSize: 12 }} /* on the first point a centred label would sit on the axis figures */ />}
        {/* last scenario first, so the tooltip (top first) lists them in the given order */}
        {scenarios
          .map((s, i) => ({ ...s, color: scenarioColor(i) }))
          .reverse()
          .map((s) => (
            <Line key={s.key} dataKey={`s:${s.key}`} name={s.label} stroke={s.color} strokeWidth={1.5} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
          ))}
        <Line dataKey="forecast" name={t('common.chart.forecast')} stroke={color} strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
        <Line dataKey="actual" name={t('common.chart.actual')} stroke={color} strokeWidth={2} dot={false} activeDot={ACTIVE_DOT} isAnimationActive={false} />
      </ComposedChart>
    </ChartFrame>
  )
}
