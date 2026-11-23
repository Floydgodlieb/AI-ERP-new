// Prognose outside JSX: the what-if levers live in the URL (the command bar links to /forecast?revenue_growth_bp=1000).
import { LEVER_RANGES, NEUTRAL_LEVERS, type Levers } from '../../../shared/forecast/cash'
import { addDays } from '../../../shared/dates'
import type { ForecastPoint } from '../../components/charts'

type NumericLever = keyof typeof LEVER_RANGES
export const NUMERIC_LEVERS = Object.keys(LEVER_RANGES) as NumericLever[]

/** Levers from the query string; anything missing or not a whole number is neutral, anything outside the API's range is pulled to its edge. */
export function leversFromQuery(q: URLSearchParams): Levers {
  const levers = { ...NEUTRAL_LEVERS, lose_largest_customer: q.get('lose_largest_customer') === 'true' }
  for (const key of NUMERIC_LEVERS) {
    const text = q.get(key)
    const n = Number(text)
    if (text && Number.isInteger(n)) levers[key] = Math.min(LEVER_RANGES[key].max, Math.max(LEVER_RANGES[key].min, n))
  }
  return levers
}

/** The query string with these levers: neutral ones are left out, every other parameter (the tab) stays. */
export function leversToQuery(levers: Levers, current: URLSearchParams): URLSearchParams {
  const q = new URLSearchParams(current)
  for (const key of Object.keys(NEUTRAL_LEVERS) as (keyof Levers)[]) {
    if (levers[key] === NEUTRAL_LEVERS[key]) q.delete(key)
    else q.set(key, String(levers[key]))
  }
  return q
}

export const sameLevers = (a: Levers, b: Levers): boolean => (Object.keys(NEUTRAL_LEVERS) as (keyof Levers)[]).every((k) => a[k] === b[k])

/** Units sold per week, then the (flat) expectation for the next `weeks` weeks; the last sold week joins the two lines. */
export function demandPoints(history: { period: string; qty_milli: number }[], perWeekMilli: number, weeks = 13): ForecastPoint[] {
  const past: ForecastPoint[] = history.map((h) => ({ date: h.period, actual: h.qty_milli }))
  const last = past.at(-1)
  if (!last) return []
  last.forecast = last.actual
  return [...past, ...Array.from({ length: weeks }, (_, i) => ({ date: addDays(last.date, 7 * (i + 1)), forecast: perWeekMilli }))]
}
