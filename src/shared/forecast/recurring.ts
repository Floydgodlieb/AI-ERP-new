// Recurring costs and income found in plain dated amounts (research/forecast.md section 7):
// a steady rhythm between the dates and a steady amount. The result feeds the cash forecast
// (RecurringCost in cash.ts takes cadence, amount and next_date as they are) and the missing-bill detector.
import { addDays, addMonths, daysBetween, endOfMonth, isISODate, startOfMonth, startOfWeek, type ISODate } from '../dates'
import { DomainError } from '../errors'
import type { RecurringInterval } from './cash'
import { mad, median } from './stats'

/** Per rhythm: the usual gap in days, how many days a gap may be off, and the calendar months it steps by (0 = steps in days). */
export const CADENCES: Record<RecurringInterval, { days: number; tolerance: number; months: number }> = {
  weekly: { days: 7, tolerance: 1, months: 0 },
  biweekly: { days: 14, tolerance: 2, months: 0 },
  fourweekly: { days: 28, tolerance: 2, months: 0 },
  monthly: { days: 30.44, tolerance: 4, months: 1 },
  quarterly: { days: 91.3, tolerance: 10, months: 3 },
  halfyearly: { days: 182.6, tolerance: 15, months: 6 },
  yearly: { days: 365.25, tolerance: 20, months: 12 },
}

export interface RecurringSeries {
  key: string
  cadence: RecurringInterval
  /** Occurrences found (several amounts on one day count as one). */
  n: number
  /** What the next occurrence is expected to be: the median of the last three, with the sign of the input. */
  amount_cents: number
  /** The amount barely moves (spread up to 5%); otherwise it varies by up to 30%. */
  fixed: boolean
  /** Share of the gaps that fit the rhythm (0.75..1); a gap of two periods counts as one missed occurrence. */
  regularity: number
  last_date: ISODate
  /** The occurrence expected after last_date. It lies in the past when that one has not shown up yet. */
  next_date: ISODate
  /** The last occurrence is at most one and a half periods ago: count on it in a forecast. */
  active: boolean
  confidence: 'high' | 'medium'
  /** Amount per occurrence, oldest first, with the sign of the input. */
  amounts_cents: number[]
}

function invalid(field: string): never {
  throw new DomainError('FORECAST_INPUT', { nl: `Ongeldige waarde voor terugkerende posten: ${field}`, en: `Invalid value for recurring items: ${field}` })
}

/**
 * Find the recurring series in dated amounts. `key` is what makes two amounts the same kind of thing for the
 * caller (supplier or IBAN plus ledger account; the wage accounts for payroll); money in and money out under
 * one key are separate series. Pass the last 13 months; a longer window also finds half-yearly and yearly items.
 * Throws DomainError FORECAST_INPUT on an invalid date or a non-integer amount.
 */
export function detectRecurring(transactions: { date: ISODate; amount_cents: number; key: string }[], today: ISODate): RecurringSeries[] {
  if (!isISODate(today)) invalid('today')
  const groups = new Map<string, { key: string; sign: number; perDay: Map<ISODate, number> }>()
  for (const t of transactions) {
    if (!isISODate(t.date)) invalid('date')
    if (!Number.isSafeInteger(t.amount_cents)) invalid('amount_cents')
    if (t.amount_cents === 0) continue
    const sign = Math.sign(t.amount_cents)
    const id = `${sign}|${t.key}`
    let g = groups.get(id)
    if (!g) groups.set(id, (g = { key: t.key, sign, perDay: new Map() }))
    // one occurrence per day: a payroll run is many payments on the same date
    g.perDay.set(t.date, (g.perDay.get(t.date) ?? 0) + Math.abs(t.amount_cents))
  }

  const out: RecurringSeries[] = []
  for (const { key, sign, perDay } of groups.values()) {
    const dates = [...perDay.keys()].sort()
    if (dates.length < 3) continue
    const gaps = dates.slice(1).map((d, i) => daysBetween(dates[i], d))
    const gap = median(gaps)
    const cadence = (Object.keys(CADENCES) as RecurringInterval[]).reduce((a, b) => (Math.abs(gap - CADENCES[b].days) < Math.abs(gap - CADENCES[a].days) ? b : a))
    const { days, tolerance, months } = CADENCES[cadence]
    if (Math.abs(gap - days) > tolerance) continue
    const regularity = gaps.filter((g) => Math.abs(g - days) <= tolerance || Math.abs(g - 2 * days) <= tolerance).length / gaps.length
    if (regularity < 0.75) continue
    const amounts = dates.map((d) => perDay.get(d)!)
    const spread = mad(amounts) / median(amounts)
    if (spread > 0.3) continue

    const last = dates[dates.length - 1]
    let next = addDays(last, days)
    if (months) {
      // calendar rhythms land on their usual day of the month; a weekend date is paid on Monday
      const usualDay = Math.round(median(dates.map((d) => Number(d.slice(8)))))
      // the usual day nearest to one period after the last occurrence: a payment that slipped across a
      // month end (the 31st paid on Monday the 2nd) must not move the next one a whole month
      const due = addDays(last, Math.round(days))
      next = [-1, 0, 1]
        .map((k) => addMonths(startOfMonth(due), k))
        .map((month) => addDays(month, Math.min(usualDay, Number(endOfMonth(month).slice(8))) - 1))
        .reduce((a, b) => (Math.abs(daysBetween(due, b)) < Math.abs(daysBetween(due, a)) ? b : a))
      const weekday = daysBetween(startOfWeek(next), next)
      if (weekday > 4) next = addDays(next, 7 - weekday)
    }
    const fixed = spread <= 0.05
    out.push({
      key, cadence, n: dates.length,
      amount_cents: sign * Math.round(median(amounts.slice(-3))),
      fixed, regularity, last_date: last, next_date: next,
      active: daysBetween(last, today) <= 1.5 * days,
      confidence: fixed && regularity >= 0.9 && dates.length >= (months >= 3 ? 4 : 6) ? 'high' : 'medium',
      amounts_cents: amounts.map((a) => sign * a),
    })
  }
  return out
}
