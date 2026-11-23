// Anomaly detectors (research/forecast.md section 6). Pure functions on plain rows; every finding carries the
// numbers that explain it. Not here, because it needs state: cooldowns, ranking and "this is expected".
import { daysBetween, isISODate, type ISODate } from '../dates'
import { DomainError } from '../errors'
import { BP_SCALE, QTY_SCALE, mulDiv } from '../money'
import { CADENCES, type RecurringSeries } from './recurring'
import { mad, median, modifiedZ, sum } from './stats'

export type Id = string | number

function invalid(field: string): never {
  throw new DomainError('FORECAST_INPUT', { nl: `Ongeldige waarde voor de controles: ${field}`, en: `Invalid value for the checks: ${field}` })
}
const whole = (v: number, field: string): void => {
  if (!Number.isSafeInteger(v)) invalid(field)
}

/** Rows per key, oldest first (same day: input order). */
function grouped<T extends { date: ISODate }>(rows: T[], key: (row: T) => Id): T[][] {
  const groups = new Map<Id, T[]>()
  for (const row of rows) {
    if (!isISODate(row.date)) invalid('date')
    const k = key(row)
    const g = groups.get(k)
    if (g) g.push(row)
    else groups.set(k, [row])
  }
  return [...groups.values()].map((g) => g.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)))
}

/** The smallest difference worth someone's attention: EUR 250, or 0.5% of an average month's revenue when that is more. */
export const materiality = (avg_monthly_revenue_cents: number): number =>
  Math.max(25_000, Number.isFinite(avg_monthly_revenue_cents) ? Math.round(avg_monthly_revenue_cents / 200) : 0)

export interface Bill {
  id: Id
  supplier: Id
  date: ISODate
  /** Invoice number as the supplier wrote it. */
  number: string
  gross_cents: number
  /** Part of a recurring series (same amount every period is then normal). */
  recurring?: boolean
}

export interface AmountFinding {
  kind: 'unusual_amount'
  id: Id
  supplier: Id
  date: ISODate
  amount_cents: number
  /** Median of this supplier's earlier bills. */
  usual_cents: number
  difference_cents: number
  /** Modified z-score on the log scale (beyond +/- 3.5 is unusual); null when the earlier bills are nearly all the same amount. */
  z: number | null
  /** Earlier bills compared with. */
  n: number
}

/**
 * Bills whose amount is out of line with at least 8 earlier bills of the same supplier and differs from the
 * usual amount by at least `materiality_cents`. Every bill is tested against the ones before it; credit notes are skipped.
 */
export function unusualAmounts(bills: Bill[], materiality_cents: number): AmountFinding[] {
  const out: AmountFinding[] = []
  for (const group of grouped(bills, (b) => b.supplier)) {
    const earlier: number[] = []
    for (const b of group) {
      whole(b.gross_cents, 'gross_cents')
      if (b.gross_cents <= 0) continue
      if (earlier.length >= 8) {
        const usual = Math.round(median(earlier))
        const difference = b.gross_cents - usual
        const z = modifiedZ(Math.log(b.gross_cents), earlier.map(Math.log))
        // no spread at all among the earlier bills: any difference would score infinitely, so require 20%
        const odd = z === null ? Math.abs(difference) > 0.2 * usual : Math.abs(z) > 3.5
        if (odd && Math.abs(difference) >= materiality_cents) {
          out.push({ kind: 'unusual_amount', id: b.id, supplier: b.supplier, date: b.date, amount_cents: b.gross_cents, usual_cents: usual, difference_cents: difference, z, n: earlier.length })
        }
      }
      earlier.push(b.gross_cents)
    }
  }
  return out
}

export interface DuplicateFinding {
  kind: 'duplicate_invoice'
  /** block = same invoice number; high = same amount within 7 days and a nearly identical number; medium = same amount within 30 days. */
  tier: 'block' | 'high' | 'medium'
  id: Id
  duplicate_of: Id
  supplier: Id
  gross_cents: number
  days_apart: number
  /** Characters that differ between the two cleaned-up invoice numbers. */
  number_distance: number
}

// INV-00123, inv 123 and Inv.0123 are one number: zeros that lead a run of digits carry no meaning
const cleanNumber = (n: string): string => n.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(^|[A-Z])0+(?=\d)/g, '$1')

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)))
    row = next
  }
  return row[b.length]
}

const TIERS = ['medium', 'high', 'block'] as const

/**
 * Bills that look like a second copy of an earlier bill of the same supplier: one finding per suspect bill,
 * pointing at its strongest earlier match. The "same amount within 30 days" tier is skipped for recurring bills.
 */
export function duplicateInvoices(bills: Bill[]): DuplicateFinding[] {
  const out: DuplicateFinding[] = []
  // shortcut: every bill is compared with all earlier bills of its supplier (quadratic), index by number and amount when one supplier has tens of thousands of bills
  for (const group of grouped(bills, (b) => b.supplier)) {
    const numbers = group.map((b) => cleanNumber(b.number))
    group.forEach((b, j) => {
      whole(b.gross_cents, 'gross_cents')
      let best: DuplicateFinding | null = null
      for (let i = 0; i < j; i++) {
        const a = group[i]
        const days = daysBetween(a.date, b.date)
        const same = a.gross_cents === b.gross_cents
        const tier =
          numbers[i] !== '' && numbers[i] === numbers[j] ? 'block'
          : same && days <= 7 && editDistance(numbers[i], numbers[j]) <= 2 ? 'high'
          : same && days <= 30 && !a.recurring && !b.recurring ? 'medium'
          : null
        if (tier && (!best || TIERS.indexOf(tier) > TIERS.indexOf(best.tier))) {
          best = { kind: 'duplicate_invoice', tier, id: b.id, duplicate_of: a.id, supplier: b.supplier, gross_cents: b.gross_cents, days_apart: days, number_distance: editDistance(numbers[i], numbers[j]) }
        }
      }
      if (best) out.push(best)
    })
  }
  return out
}

export interface PurchaseLine {
  supplier: Id
  item: Id
  date: ISODate
  /** Net price per unit after discount, in base currency. */
  unit_price_cents: number
  qty_milli: number
}

export interface PriceFinding {
  kind: 'price_increase'
  supplier: Id
  item: Id
  date: ISODate
  unit_price_cents: number
  /** Median of the previous purchases (at most 5). */
  usual_price_cents: number
  increase_bp: number
  /** What the increase had to exceed: 5%, or more when this price normally moves around. */
  threshold_bp: number
  yearly_qty_milli: number
  /** The increase times the quantity bought in the last 12 months. */
  impact_cents: number
  n: number
}

/**
 * Items whose latest purchase price from a supplier is clearly above what was paid before and costs at least
 * EUR 250 a year at the current volume. Lines with a quantity of zero or less (returns) are ignored.
 */
export function priceIncreases(lines: PurchaseLine[]): PriceFinding[] {
  const out: PriceFinding[] = []
  for (const l of lines) {
    whole(l.unit_price_cents, 'unit_price_cents')
    whole(l.qty_milli, 'qty_milli')
  }
  for (const group of grouped(lines.filter((l) => l.qty_milli > 0), (l) => `${l.supplier}|${l.item}`)) {
    const latest = group[group.length - 1]
    const previous = group.slice(-6, -1).map((l) => l.unit_price_cents)
    const usual = median(previous)
    if (!(usual > 0)) continue
    const rise = (latest.unit_price_cents - usual) / usual
    const threshold = Math.max(0.05, (3 * 1.4826 * mad(previous)) / usual)
    if (rise < threshold) continue
    // shortcut: the quantity bought in the last 12 months stands for a year's volume, which understates the impact for an item bought for less than a year
    const yearly = sum(group.filter((l) => daysBetween(l.date, latest.date) < 365).map((l) => l.qty_milli))
    whole(yearly, 'qty_milli')
    const impact = mulDiv(Math.round(latest.unit_price_cents - usual), yearly, QTY_SCALE)
    if (impact < 25_000) continue
    out.push({
      kind: 'price_increase', supplier: latest.supplier, item: latest.item, date: latest.date,
      unit_price_cents: latest.unit_price_cents, usual_price_cents: Math.round(usual),
      increase_bp: Math.round(rise * BP_SCALE), threshold_bp: Math.round(threshold * BP_SCALE),
      yearly_qty_milli: yearly, impact_cents: impact, n: previous.length,
    })
  }
  return out
}

export interface StepFinding {
  kind: 'recurring_increase'
  key: string
  /** Median of the (at most 5) occurrences before the last two. */
  usual_cents: number
  amount_cents: number
  increase_bp: number
  /** 2 = more than 5% above usual twice in a row; 1 = more than 15% once. */
  periods: 1 | 2
}

/** A recurring cost without item lines that stepped up: over 5% for two periods, or over 15% at once. */
export function recurringIncrease(series: RecurringSeries): StepFinding | null {
  const amounts = series.amounts_cents.map(Math.abs)
  if (amounts.length < 3 || !amounts.every(Number.isFinite)) return null
  const usual = median(amounts.slice(-7, -2))
  const [before, last] = amounts.slice(-2)
  if (!(usual > 0)) return null
  const twice = before > 1.05 * usual && last > 1.05 * usual
  if (!twice && last <= 1.15 * usual) return null
  return { kind: 'recurring_increase', key: series.key, usual_cents: Math.round(usual), amount_cents: last, increase_bp: Math.round((last / usual - 1) * BP_SCALE), periods: twice ? 2 : 1 }
}

export interface MarginFinding {
  kind: 'margin_shift'
  /** Gross margin of the month tested and of the three months before it together. */
  margin_bp: number
  usual_margin_bp: number
  /** margin_bp - usual_margin_bp: negative = margin fell. */
  shift_bp: number
  revenue_cents: number
  /** Gross profit the shift added or cost in this month. */
  impact_cents: number
}

/**
 * Gross margin of the last month against the three months before it, weighted by revenue: a shift of 3
 * percentage points or more, in a month with at least half the usual revenue. Months are closed months, oldest first.
 */
export function marginShift(months: { revenue_cents: number; cost_cents: number }[]): MarginFinding | null {
  for (const m of months) {
    whole(m.revenue_cents, 'revenue_cents')
    whole(m.cost_cents, 'cost_cents')
  }
  if (months.length < 4) return null
  const month = months[months.length - 1]
  const trailing = months.slice(-4, -1)
  const revenue = sum(trailing.map((m) => m.revenue_cents))
  // the research's third condition (impact of at least 1% of a month's revenue) follows from these two
  if (month.revenue_cents <= 0 || revenue <= 0 || month.revenue_cents * 6 < revenue) return null
  const margin = mulDiv(month.revenue_cents - month.cost_cents, BP_SCALE, month.revenue_cents)
  const usual = mulDiv(revenue - sum(trailing.map((m) => m.cost_cents)), BP_SCALE, revenue)
  if (Math.abs(margin - usual) < 300) return null
  return { kind: 'margin_shift', margin_bp: margin, usual_margin_bp: usual, shift_bp: margin - usual, revenue_cents: month.revenue_cents, impact_cents: mulDiv(margin - usual, month.revenue_cents, BP_SCALE) }
}

export interface SlowPayerFinding {
  kind: 'slow_payer'
  /** Median days late of the last 3 paid invoices, and of the (at most 9) before those. */
  recent_days: number
  before_days: number
  drift_days: number
  open_cents: number
  n: number
}

/**
 * One customer who has started paying later: the last 3 paid invoices against the 3 to 9 before, at least 10
 * days and 50% later, while the customer owes at least EUR 1,000 or 2% of all receivables.
 * `days_late` = days between due date and payment per paid invoice, oldest first (negative = early).
 */
export function slowPayerDrift(days_late: number[], open_cents: number, receivables_cents: number): SlowPayerFinding | null {
  if (!days_late.every(Number.isFinite)) invalid('days_late')
  whole(open_cents, 'open_cents')
  whole(receivables_cents, 'receivables_cents')
  if (days_late.length < 6) return null
  const recent = median(days_late.slice(-3))
  const before = median(days_late.slice(-12, -3))
  const drift = recent - before
  if (drift < 10 || drift < 0.5 * Math.max(0, before)) return null
  if (open_cents < Math.max(100_000, mulDiv(receivables_cents, 200, BP_SCALE))) return null
  return { kind: 'slow_payer', recent_days: recent, before_days: before, drift_days: drift, open_cents, n: days_late.length }
}

export interface MissingFinding {
  kind: 'missing_recurring'
  key: string
  cadence: RecurringSeries['cadence']
  expected_date: ISODate
  days_late: number
  amount_cents: number
}

/**
 * Recurring series (from detectRecurring) whose next occurrence is overdue by more than 5 days or a quarter
 * of the period. After a second missed occurrence the series counts as ended and is no longer reported.
 */
export function missingRecurring(series: RecurringSeries[], today: ISODate): MissingFinding[] {
  if (!isISODate(today)) invalid('today')
  return series.flatMap((s): MissingFinding[] => {
    if (!isISODate(s.next_date) || !Object.hasOwn(CADENCES, s.cadence)) invalid('series')
    const { days } = CADENCES[s.cadence]
    const grace = Math.max(5, 0.25 * days)
    const late = daysBetween(s.next_date, today)
    if (late <= grace || late > grace + days) return []
    return [{ kind: 'missing_recurring', key: s.key, cadence: s.cadence, expected_date: s.next_date, days_late: late, amount_cents: s.amount_cents }]
  })
}

export type Finding = AmountFinding | DuplicateFinding | PriceFinding | StepFinding | MarginFinding | SlowPayerFinding | MissingFinding
