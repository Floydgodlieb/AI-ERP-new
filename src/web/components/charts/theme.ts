// One look for every chart: thin marks, a hairline grid that recedes, figures in the app's own number format.
import { useMemo } from 'react'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'

/** How a chart's numbers are scaled: money = integer cents, qty = thousandths, count = plain numbers. */
export type Unit = 'money' | 'qty' | 'count'

export const GRID = 'var(--color-chart-grid)'
export const AXIS = 'var(--color-chart-axis)'
export const BAND = 'var(--color-chart-band)'
export const MUTED = 'var(--color-chart-muted)'
export const SURFACE = 'var(--color-surface)'
export const ZERO = 'var(--color-line-strong)'

/**
 * Colour of palette slot 1–8 (--color-chart-N in index.css). The order is fixed, never cycled: give a series
 * the same slot on every screen. Past 8 there is no colour left to tell apart, so it gets the muted grey:
 * fold those series into "Overig" instead.
 */
export const slotColor = (slot: number): string => (Number.isInteger(slot) && slot >= 1 && slot <= 8 ? `var(--color-chart-${slot})` : MUTED)

const tick = { fill: AXIS, fontSize: 12 }
export const X_AXIS = { tickLine: false, axisLine: { stroke: GRID }, tick, tickMargin: 6, minTickGap: 8, interval: 'equidistantPreserveStart' } as const
export const Y_AXIS = { tickLine: false, axisLine: false, tick, width: 'auto' } as const
export const GRID_PROPS = { vertical: false, stroke: GRID } as const
export const MARGIN = { top: 8, right: 8, bottom: 0, left: 0 }
/** The dot under the pointer: series colour with a ring in the surface colour, so it stays readable on its line. */
export const ACTIVE_DOT = { r: 4, stroke: SURFACE, strokeWidth: 2 }

/**
 * Round axis ticks that cover every value and always include 0: steps of 1, 2 or 5 × 10ⁿ, about four of them.
 * Recharts' own ticks are round in the stored unit (cents), which prints as "€ 16,5K".
 */
export function niceTicks(values: (number | null | undefined)[]): number[] {
  const nums = values.filter((v): v is number => v != null)
  const lo = Math.min(0, ...nums)
  const hi = Math.max(0, ...nums)
  const raw = (hi - lo) / 4
  const pow = 10 ** Math.floor(Math.log10(raw || 1))
  const step = Math.max(1, [1, 2, 5, 10].find((m) => m * pow >= raw)! * pow) // whole units: every scale here is integer
  const ticks: number[] = []
  for (let i = Math.floor(lo / step); i <= Math.ceil(hi / step); i++) ticks.push(i * step)
  return ticks.length > 1 ? ticks : [0, step] // nothing but zeros still gets an axis
}

/** YAxis props for a set of values: the nice ticks and a domain that ends on them. */
export function yScale(values: (number | null | undefined)[]) {
  const ticks = niceTicks(values)
  return { ticks, domain: [ticks[0], ticks[ticks.length - 1]] as [number, number] }
}

/** `value` for tooltips and the table view (exact), `axis` for tick labels (compact money: € 12,5K). */
export function useChartFmt(unit: Unit = 'money') {
  const fmt = useFmt()
  const { lang } = useI18n()
  return useMemo(() => {
    const count = new Intl.NumberFormat(LOCALE[lang])
    const value = (v: number): string => (unit === 'money' ? fmt.money(v) : unit === 'qty' ? fmt.qty(v) : count.format(v))
    return { value, axis: (v: number): string => (unit === 'money' ? fmt.moneyCompact(v) : value(v)) }
  }, [fmt, lang, unit])
}
