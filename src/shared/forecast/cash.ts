// Cash forecast (research/forecast.md sections 1-4). One generator turns the input into dated cash
// events; the 13-week and the 12-month view are two bucketings of that one list, so they always agree.
// It runs three times (expected, pessimistic and optimistic revenue path) to get the band.
// Scenario levers are an overlay applied while generating: the input is never changed.
import { addDays, addMonths, daysBetween, endOfMonth, isISODate, monthKey, startOfMonth, startOfWeek, type ISODate } from '../dates'
import { DomainError, type L10n } from '../errors'
import { BP_SCALE, mulDiv, taxOn } from '../money'
import { term, type Formula } from './explain'
import { forecastMonthly, type SeriesMethod } from './series'

// ------------------------------------------------------------------ input

/** Profit-and-loss figures of one calendar month, excluding VAT, in cents. */
export interface MonthFigures {
  /** Net revenue. */
  revenue_cents: number
  /** Cost of the goods and services sold (purchases that move with sales). */
  cost_of_sales_cents: number
  /** All other costs: staff, rent, subscriptions, ... */
  operating_costs_cents: number
}

/** An unpaid posted invoice (receivable) or bill (payable). */
export interface OpenItem {
  /** Customer or supplier name. On payables it is matched against RecurringCost.contact. */
  contact: string
  /** Amount still open, including VAT, base currency, >= 0. */
  amount_cents: number
  due_date: ISODate
  /**
   * The day the money is expected to move: due date plus this contact's usual lateness (median days late, shrunk
   * to the company median). May lie in the past: the engine then assumes a week from today.
   */
  expected_date: ISODate
}

const INTERVALS = {
  weekly: ['d', 7], biweekly: ['d', 14], fourweekly: ['d', 28],
  monthly: ['m', 1], quarterly: ['m', 3], halfyearly: ['m', 6], yearly: ['m', 12],
} as const
export type RecurringInterval = keyof typeof INTERVALS

/** A cost that comes back on a fixed rhythm (rent, payroll, subscriptions). */
export interface RecurringCost {
  /**
   * Supplier name, or null (payroll). An occurrence is left out when an open payable of the same contact falls
   * due within 10 days of it (3 days for the weekly rhythms): that bill is already in `payables`.
   */
  contact: string | null
  /** Amount per occurrence as it leaves the bank (including VAT), >= 0. */
  amount_cents: number
  /** Next expected occurrence. Later ones follow by the interval; occurrences before `today` are ignored. */
  next_date: ISODate
  interval: RecurringInterval
}

/** A tax payment that is not among the payables. */
export interface TaxPayment {
  /** Payment date; a date before `today` counts as today. */
  date: ISODate
  /** Positive = to pay, negative = refund to receive. */
  amount_cents: number
  /** known = filed or assessed; estimated = derived from what is booked so far (the running VAT period, profit tax). */
  certainty: 'known' | 'estimated'
}

export interface CashParams {
  /** Days between invoicing a customer and being paid, 0..365. Sets when forecast sales arrive. */
  dso_days: number
  /** Days between receiving a bill and paying it, 0..365. Sets when forecast costs leave. */
  dpo_days: number
  /** VAT charged as a share of net revenue over the last 12 months, basis points 0..10000 (absorbs the mix of rates). */
  vat_on_sales_bp: number
  /**
   * Deductible VAT as a share of all net costs (cost of sales + operating costs, payroll included) over the last
   * 12 months, bp 0..10000. Applied to forecast purchases and, as the VAT inside them, to recurring costs.
   */
  vat_on_costs_bp: number
  /** Length of the VAT return period in months; periods are aligned to the calendar year. */
  vat_period_months: 1 | 3 | 12
  /** Gross margin = 1 - cost of sales / revenue, bp -10000..10000. Cost of forecast sales = revenue x (1 - margin). */
  gross_margin_bp: number
  /** Share of the largest customer in the last 12 months of revenue, bp 0..10000 (lever "lose largest customer"). */
  largest_customer_share_bp: number
  /** Band only: in the pessimistic run open receivables arrive this many days later (P80 - P50 of days late), 0..365. Default 0. */
  receivables_late_days?: number
  /** Band only: in the optimistic run they arrive this many days earlier (P50 - P20 of days late), 0..365. Default 0. */
  receivables_early_days?: number
}

/** Everything the cash forecast needs. All money is integer cents in base currency; nothing in here is ever changed. */
export interface CashForecastInput {
  /** Business "today". Bucket 0 of both views starts here. */
  today: ISODate
  /** Cash and bank balance at the start of today (add an undrawn credit line to count it as available). */
  opening_cash_cents: number
  /** Complete calendar months, oldest first, without gaps; the last one is the month before today's month. May be empty. */
  history: MonthFigures[]
  /**
   * What is already booked in today's (incomplete) month. The forecast for that month is reduced by it, because
   * its cash effect is already in the opening balance, the receivables or the payables.
   */
  month_to_date: MonthFigures
  /** Open sales invoices. More than 90 days overdue counts for half. */
  receivables: OpenItem[]
  /** Open purchase bills (not tax liabilities: those go in `taxes`). */
  payables: OpenItem[]
  recurring: RecurringCost[]
  /**
   * Tax still to pay or receive on everything that is booked: filed returns, the running VAT period up to today,
   * profit tax. VAT on forecast sales and costs is added by the engine and must not be included here.
   */
  taxes: TaxPayment[]
  params: CashParams
}

// ------------------------------------------------------------------ levers

/** What-if overlay on the forecast. NEUTRAL_LEVERS changes nothing; ranges are in LEVER_RANGES. */
export interface Levers {
  /** Sales volume, bp of forecast revenue (+1000 = 10% more sales). Cost of sales follows; already invoiced revenue does not change. */
  revenue_growth_bp: number
  /** Selling price, bp. Forecast revenue changes, cost of sales does not; no volume effect is assumed. */
  price_change_bp: number
  /** Customers pay this many days later (negative: earlier): open receivables and forecast sales. */
  customer_delay_days: number
  /** Pay suppliers this many days later (negative: earlier): payables not yet due and forecast costs. */
  supplier_delay_days: number
  /** Monthly cost of extra staff in cents, paid on the 25th from hire_start_month on. No VAT. */
  hire_monthly_cents: number
  /** 0 = this month ... 11. */
  hire_start_month: number
  /** One-off investment in cents, excluding VAT, paid on the first day of investment_month (today for month 0). */
  investment_cents: number
  /** 0 = this month ... 11. */
  investment_month: number
  /** Forecast revenue drops by the largest customer's share; open invoices are still paid. */
  lose_largest_customer: boolean
}

export const NEUTRAL_LEVERS: Levers = {
  revenue_growth_bp: 0, price_change_bp: 0, customer_delay_days: 0, supplier_delay_days: 0,
  hire_monthly_cents: 0, hire_start_month: 0, investment_cents: 0, investment_month: 0, lose_largest_customer: false,
}

/** Allowed range and slider step of every numeric lever (the default is the NEUTRAL_LEVERS value). */
export const LEVER_RANGES: Record<Exclude<keyof Levers, 'lose_largest_customer'>, { min: number; max: number; step: number }> = {
  revenue_growth_bp: { min: -5000, max: 5000, step: 100 },
  price_change_bp: { min: -1000, max: 2000, step: 100 },
  customer_delay_days: { min: -15, max: 60, step: 1 },
  supplier_delay_days: { min: -15, max: 30, step: 1 },
  hire_monthly_cents: { min: 0, max: 5_000_000, step: 50_000 },
  hire_start_month: { min: 0, max: 11, step: 1 },
  investment_cents: { min: 0, max: 100_000_000, step: 100_000 },
  investment_month: { min: 0, max: 11, step: 1 },
}

export const LEVER_LABELS: Record<keyof Levers, L10n> = {
  revenue_growth_bp: { nl: 'Omzetgroei (meer of minder verkopen)', en: 'Revenue growth (sales volume)' },
  price_change_bp: { nl: 'Prijswijziging', en: 'Price change' },
  customer_delay_days: { nl: 'Klanten betalen later (dagen)', en: 'Customers pay later (days)' },
  supplier_delay_days: { nl: 'Leveranciers later betalen (dagen)', en: 'Pay suppliers later (days)' },
  hire_monthly_cents: { nl: 'Nieuwe medewerker: kosten per maand', en: 'New hire: cost per month' },
  hire_start_month: { nl: 'Nieuwe medewerker: start over (maanden)', en: 'New hire: starts in (months)' },
  investment_cents: { nl: 'Eenmalige investering', en: 'One-off investment' },
  investment_month: { nl: 'Investering: over (maanden)', en: 'Investment: in (months)' },
  lose_largest_customer: { nl: 'Grootste klant valt weg', en: 'Largest customer leaves' },
}

// ------------------------------------------------------------------ result

export const INFLOWS = ['receivables', 'sales', 'tax_refund'] as const
export const OUTFLOWS = ['payables', 'cost_of_sales', 'operating_costs', 'tax', 'hire', 'investment'] as const
export type InflowCategory = (typeof INFLOWS)[number]
export type OutflowCategory = (typeof OUTFLOWS)[number]
type Category = InflowCategory | OutflowCategory

export const CATEGORY_LABELS: Record<Category, L10n> = {
  receivables: { nl: 'Nog te ontvangen', en: 'To receive' },
  sales: { nl: 'Verwachte nieuwe omzet', en: 'Expected new sales' },
  tax_refund: { nl: 'Belasting terug', en: 'Tax refund' },
  payables: { nl: 'Nog te betalen', en: 'To pay' },
  cost_of_sales: { nl: 'Verwachte inkoop', en: 'Expected purchases' },
  operating_costs: { nl: 'Bedrijfskosten', en: 'Operating costs' },
  tax: { nl: 'Belastingen', en: 'Taxes' },
  hire: { nl: 'Nieuwe medewerker', en: 'New hire' },
  investment: { nl: 'Investering', en: 'Investment' },
}

/**
 * known = open invoices and bills, recurring costs, known tax payments.
 * projected = forecast sales and costs, estimated and forecast tax, lever effects.
 */
export interface Split {
  known_cents: number
  projected_cents: number
}

export interface CashBucket {
  /** ISO week 'YYYY-Www' or month 'YYYY-MM'. */
  label: string
  /** First and last day, inclusive. Bucket 0 starts today. */
  from: ISODate
  to: ISODate
  inflows: Record<InflowCategory, Split>
  outflows: Record<OutflowCategory, Split>
  /** Totals of the two records above (all >= 0). */
  inflow_cents: number
  outflow_cents: number
  /** closing[n] = closing[n-1] + inflow - outflow; before bucket 0 it is opening_cash_cents. */
  closing_cents: number
  /** 80% band around closing_cents: in about 4 out of 5 cases the balance ends up inside. */
  lower_cents: number
  upper_cents: number
}

export interface CashForecast {
  /** 13 ISO weeks: the rest of this week, then 12 full weeks. */
  weeks: CashBucket[]
  /** 12 calendar months: the rest of this month, then 11 full months. */
  months: CashBucket[]
  /** Months (30.44 days, one decimal) from today to zeroDate; null = no shortfall within the 12 months. */
  runwayMonths: number | null
  /** Lowest end-of-day balance in the 12 months and the first day it is reached. */
  minBalance: { cents: number; date: ISODate }
  /** First day the balance ends below zero, or null. */
  zeroDate: ISODate | null
  /** How well the revenue method predicted this company's own past months one month ahead (wape 0.12 = 12% off; null = nothing to test on). */
  backtest: { method: SeriesMethod; wape: number | null; n: number }
  /**
   * "Waarom?": runway = the balance on zeroDate (on the last day when there is no shortfall); minBalance = the
   * balance on its date; drivers = closing balance from the opening balance and every category over the 12
   * months, largest first.
   */
  explain: { runway: Formula; minBalance: Formula; drivers: Formula }
}

// ------------------------------------------------------------------ engine

const MONTHS = 12
const WEEKS = 13
const DAYS_PER_MONTH = 30.44
const MAX_CENTS = 1e12 // keeps every sum far inside the safe-integer range
const NOTHING: MonthFigures = { revenue_cents: 0, cost_of_sales_cents: 0, operating_costs_cents: 0 }

interface Ev {
  /** Days from today. */
  day: number
  cents: number
  cat: Category
  known: boolean
}

const isInflow = (c: Category): c is InflowCategory => (INFLOWS as readonly string[]).includes(c)
const pct = (cents: number, bp: number): number => mulDiv(cents, bp, BP_SCALE)

function invalid(code: 'FORECAST_INPUT' | 'FORECAST_LEVER', what: L10n): never {
  throw new DomainError(code, { nl: `Ongeldige waarde voor de prognose: ${what.nl}`, en: `Invalid value for the forecast: ${what.en}` })
}
function int(v: unknown, min: number, max: number, field: string): void {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) invalid('FORECAST_INPUT', { nl: field, en: field })
}
function date(v: unknown, field: string): void {
  if (!isISODate(v)) invalid('FORECAST_INPUT', { nl: field, en: field })
}

function checkInput(i: CashForecastInput): void {
  date(i.today, 'today')
  int(i.opening_cash_cents, -MAX_CENTS, MAX_CENTS, 'opening_cash_cents')
  for (const h of [...i.history, i.month_to_date]) {
    int(h.revenue_cents, -MAX_CENTS, MAX_CENTS, 'revenue_cents')
    int(h.cost_of_sales_cents, -MAX_CENTS, MAX_CENTS, 'cost_of_sales_cents')
    int(h.operating_costs_cents, -MAX_CENTS, MAX_CENTS, 'operating_costs_cents')
  }
  for (const o of [...i.receivables, ...i.payables]) {
    int(o.amount_cents, 0, MAX_CENTS, 'amount_cents')
    date(o.due_date, 'due_date')
    date(o.expected_date, 'expected_date')
  }
  for (const r of i.recurring) {
    int(r.amount_cents, 0, MAX_CENTS, 'recurring.amount_cents')
    date(r.next_date, 'recurring.next_date')
    if (!Object.hasOwn(INTERVALS, r.interval)) invalid('FORECAST_INPUT', { nl: 'recurring.interval', en: 'recurring.interval' })
  }
  for (const t of i.taxes) {
    int(t.amount_cents, -MAX_CENTS, MAX_CENTS, 'taxes.amount_cents')
    date(t.date, 'taxes.date')
  }
  const p = i.params
  int(p.dso_days, 0, 365, 'dso_days')
  int(p.dpo_days, 0, 365, 'dpo_days')
  int(p.vat_on_sales_bp, 0, BP_SCALE, 'vat_on_sales_bp')
  int(p.vat_on_costs_bp, 0, BP_SCALE, 'vat_on_costs_bp')
  int(p.gross_margin_bp, -BP_SCALE, BP_SCALE, 'gross_margin_bp')
  int(p.largest_customer_share_bp, 0, BP_SCALE, 'largest_customer_share_bp')
  int(p.receivables_late_days ?? 0, 0, 365, 'receivables_late_days')
  int(p.receivables_early_days ?? 0, 0, 365, 'receivables_early_days')
  if (![1, 3, 12].includes(p.vat_period_months)) invalid('FORECAST_INPUT', { nl: 'vat_period_months', en: 'vat_period_months' })
}

function checkLevers(levers: Partial<Levers>): Levers {
  const lv = { ...NEUTRAL_LEVERS, ...levers }
  for (const key of Object.keys(LEVER_RANGES) as (keyof typeof LEVER_RANGES)[]) {
    const v: unknown = lv[key]
    if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < LEVER_RANGES[key].min || v > LEVER_RANGES[key].max) invalid('FORECAST_LEVER', LEVER_LABELS[key])
  }
  if (typeof lv.lose_largest_customer !== 'boolean') invalid('FORECAST_LEVER', LEVER_LABELS.lose_largest_customer)
  return lv
}

// shortcut: VAT is due on the last day of the month after the period (the Dutch rule) and a refund arrives on
// that same day instead of about 30 days later; take due dates from the jurisdiction pack when a second country is added.
function vatDueDate(monthStart: ISODate, periodMonths: number): ISODate {
  const untilPeriodEnd = (periodMonths - (Number(monthStart.slice(5, 7)) % periodMonths)) % periodMonths
  return endOfMonth(addMonths(monthStart, untilPeriodEnd + 1))
}

function isoWeek(monday: ISODate): string {
  const thursday = addDays(monday, 3) // a week belongs to the year of its Thursday
  const year = thursday.slice(0, 4)
  return `${year}-W${String(Math.floor(daysBetween(`${year}-01-01`, thursday) / 7) + 1).padStart(2, '0')}`
}

/** All cash events from today to the end of the horizon for one revenue path. */
function simulate(input: CashForecastInput, lv: Levers, revenue: number[], opex: number[], receivableShift: number): Ev[] {
  const { today, params: p } = input
  const first = startOfMonth(today)
  const end = endOfMonth(addMonths(first, MONTHS - 1))
  const horizon = daysBetween(today, end)
  const evs: Ev[] = []
  // `day` counts from today; anything before today happens today, anything after the horizon is left out
  const at = (day: number, cents: number, cat: Category, known: boolean) => {
    if (cents > 0 && day <= horizon) evs.push({ day: Math.max(0, day), cents, cat, known })
  }
  const add = (on: ISODate, cents: number, cat: Category, known: boolean) => at(daysBetween(today, on), cents, cat, known)

  // known layer
  // an expected date that has already passed means "any day now": assume a week from today
  const settle = (expected: ISODate, shift: number) => addDays(expected < today ? addDays(today, 7) : expected, shift)
  for (const r of input.receivables) {
    // more than 90 days overdue: as likely lost as paid, so it counts for half
    const cents = daysBetween(r.due_date, today) > 90 ? mulDiv(r.amount_cents, 1, 2) : r.amount_cents
    // the band shifts only what is not due yet: an overdue invoice already sits at "a week from today", and pulling
    // that whole block forward would widen the first week of the band upward and let it drop the week after
    add(settle(r.expected_date, lv.customer_delay_days + (r.due_date >= today ? receivableShift : 0)), cents, 'receivables', true)
  }
  // only bills that are not yet due can still be stretched
  for (const b of input.payables) add(settle(b.expected_date, b.due_date >= today ? lv.supplier_delay_days : 0), b.amount_cents, 'payables', true)
  for (const t of input.taxes) add(t.date, Math.abs(t.amount_cents), t.amount_cents < 0 ? 'tax_refund' : 'tax', t.certainty === 'known')

  const monthOf = (d: ISODate) => (Number(d.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(d.slice(5, 7)) - Number(first.slice(5, 7))
  const recurring: number[] = Array(MONTHS).fill(0)
  for (const r of input.recurring) {
    const [unit, n] = INTERVALS[r.interval]
    for (let k = 0; ; k++) {
      const on = unit === 'd' ? addDays(r.next_date, k * n) : addMonths(r.next_date, k * n)
      if (on > end) break
      if (on < today) continue
      if (input.payables.some((b) => b.contact === r.contact && Math.abs(daysBetween(b.due_date, on)) <= (unit === 'd' ? 3 : 10))) continue
      add(on, r.amount_cents, 'operating_costs', true)
      recurring[monthOf(on)] += r.amount_cents
    }
  }

  // projected layer: what is not invoiced or billed yet
  // shortcut: one lag (DSO / DPO) instead of a histogram of payment lags; replace it when the weekly view proves too smooth or too lumpy.
  const lagIn = Math.max(0, p.dso_days + lv.customer_delay_days)
  const lagOut = Math.max(0, p.dpo_days + lv.supplier_delay_days)
  const weekday = daysBetween(startOfWeek(today), today) // 0 = Monday
  const vatDue = new Map<ISODate, number>()
  for (let m = 0; m < MONTHS; m++) {
    const start = addMonths(first, m)
    const to = endOfMonth(start)
    const booked = m === 0 ? input.month_to_date : NOTHING
    const volume = pct(pct(revenue[m], BP_SCALE + lv.revenue_growth_bp), lv.lose_largest_customer ? BP_SCALE - p.largest_customer_share_bp : BP_SCALE)
    const sales = Math.max(0, pct(volume, BP_SCALE + lv.price_change_bp) - booked.revenue_cents)
    const cos = Math.max(0, pct(volume, BP_SCALE - p.gross_margin_bp) - booked.cost_of_sales_cents)
    const salesVat = taxOn(sales, p.vat_on_sales_bp)
    const cosVat = taxOn(cos, p.vat_on_costs_bp)
    // operating costs including VAT; recurring costs are the known part of that budget
    const budget = opex[m] - booked.operating_costs_cents
    const other = Math.max(0, budget + taxOn(budget, p.vat_on_costs_bp) - recurring[m])
    const opexGross = recurring[m] + other
    const opexVat = opexGross - mulDiv(opexGross, BP_SCALE, BP_SCALE + p.vat_on_costs_bp)

    const lastDay = daysBetween(today, to)
    const workdays: number[] = []
    for (let d = Math.max(0, daysBetween(today, start)); d <= lastDay; d++) if ((weekday + d) % 7 < 5) workdays.push(d)
    if (!workdays.length) workdays.push(lastDay)
    const spread = (total: number, lag: number, cat: Category) => {
      let done = 0
      workdays.forEach((d, i) => {
        // the running total is rounded, not each day: adds up exactly, and a larger month never gives less to date
        const cumulative = mulDiv(total, i + 1, workdays.length)
        at(d + lag, cumulative - done, cat, false)
        done = cumulative
      })
    }
    spread(sales + salesVat, lagIn, 'sales')
    spread(cos + cosVat, lagOut, 'cost_of_sales')
    spread(other, lagOut, 'operating_costs')

    const due = vatDueDate(start, p.vat_period_months)
    vatDue.set(due, (vatDue.get(due) ?? 0) + salesVat - cosVat - opexVat)
  }
  for (const [on, cents] of vatDue) add(on, Math.abs(cents), cents < 0 ? 'tax_refund' : 'tax', false)

  for (let m = lv.hire_start_month; m < MONTHS; m++) add(addDays(addMonths(first, m), 24), lv.hire_monthly_cents, 'hire', false)
  // shortcut: the investment is taken excluding VAT (VAT paid and reclaimed at once, no loan); model the VAT timing and financing when owners ask for it.
  add(lv.investment_month ? addMonths(first, lv.investment_month) : today, lv.investment_cents, 'investment', false)
  return evs
}

interface Range {
  label: string
  from: ISODate
  to: ISODate
}

/** Sum the events into contiguous buckets that start today and chain the balance through them. */
function bucketise(evs: Ev[], input: CashForecastInput, ranges: Range[]): CashBucket[] {
  const split = (): Split => ({ known_cents: 0, projected_cents: 0 })
  const buckets: CashBucket[] = ranges.map((r) => ({
    ...r,
    inflows: { receivables: split(), sales: split(), tax_refund: split() },
    outflows: { payables: split(), cost_of_sales: split(), operating_costs: split(), tax: split(), hire: split(), investment: split() },
    inflow_cents: 0, outflow_cents: 0, closing_cents: 0, lower_cents: 0, upper_cents: 0,
  }))
  const lastDay = ranges.map((r) => daysBetween(input.today, r.to))
  for (const e of evs) {
    const b = buckets[lastDay.findIndex((d) => e.day <= d)]
    if (!b) continue
    const part = e.known ? 'known_cents' : 'projected_cents'
    if (isInflow(e.cat)) {
      b.inflows[e.cat][part] += e.cents
      b.inflow_cents += e.cents
    } else {
      b.outflows[e.cat][part] += e.cents
      b.outflow_cents += e.cents
    }
  }
  let balance = input.opening_cash_cents
  for (const b of buckets) {
    balance += b.inflow_cents - b.outflow_cents
    b.closing_cents = balance
  }
  return buckets
}

/**
 * The cash forecast for the next 13 weeks and 12 months, with runway, lowest balance and their arithmetic.
 * `levers` is an overlay (missing keys are neutral); the input is not modified and neutral levers give the
 * base forecast exactly. Throws DomainError FORECAST_INPUT (malformed input) or FORECAST_LEVER (lever out of range).
 */
export function buildCashForecast(input: CashForecastInput, levers: Partial<Levers> = {}): CashForecast {
  checkInput(input)
  const lv = checkLevers(levers)
  const { today, opening_cash_cents: opening, params: p } = input
  const first = startOfMonth(today)
  const monday = startOfWeek(today)

  const revenue = forecastMonthly(input.history.map((h) => h.revenue_cents), MONTHS)
  const opex = forecastMonthly(input.history.map((h) => h.operating_costs_cents), MONTHS).forecast
  const expected = simulate(input, lv, revenue.forecast, opex, 0)
  const pessimistic = simulate(input, lv, revenue.lowPath, opex, p.receivables_late_days ?? 0)
  const optimistic = simulate(input, lv, revenue.highPath, opex, -(p.receivables_early_days ?? 0))

  const view = (ranges: Range[]): CashBucket[] => {
    const buckets = bucketise(expected, input, ranges)
    const low = bucketise(pessimistic, input, ranges)
    const high = bucketise(optimistic, input, ranges)
    buckets.forEach((b, i) => {
      // less revenue also means fewer purchases, so the pessimistic run is not always the lowest: take the envelope
      const closings = [b.closing_cents, low[i].closing_cents, high[i].closing_cents]
      b.lower_cents = Math.min(...closings)
      b.upper_cents = Math.max(...closings)
    })
    return buckets
  }
  const weeks = view(Array.from({ length: WEEKS }, (_, w) => {
    const from = addDays(monday, 7 * w)
    return { label: isoWeek(from), from: w ? from : today, to: addDays(from, 6) }
  }))
  const months = view(Array.from({ length: MONTHS }, (_, m) => {
    const from = addMonths(first, m)
    return { label: monthKey(from), from: m ? from : today, to: endOfMonth(from) }
  }))

  // end-of-day position of the expected run, with the receipts and payments that led to it
  const end = months[MONTHS - 1].to
  const ins: number[] = Array(daysBetween(today, end) + 1).fill(0)
  const outs = [...ins]
  for (const e of expected) (isInflow(e.cat) ? ins : outs)[e.day] += e.cents
  let inflow = 0
  let outflow = 0
  const points = ins.map((cents, day) => {
    inflow += cents
    outflow += outs[day]
    return { day, inflow, outflow, balance: opening + inflow - outflow }
  })
  type Point = (typeof points)[number]
  const lowest = points.reduce((a, b) => (b.balance < a.balance ? b : a))
  const zero = points.find((pt) => pt.balance < 0)
  const last = points[points.length - 1]

  const openingTerm = term('opening', 'Saldo vandaag', 'Balance today', opening, 'cents')
  const balanceOn = (key: string, title: L10n, pt: Point): Formula => ({
    key,
    title,
    expression: 'opening + inflows - outflows',
    terms: [
      openingTerm,
      term('inflows', 'Verwachte ontvangsten tot en met deze dag', 'Expected receipts up to and including this day', pt.inflow, 'cents'),
      term('outflows', 'Verwachte betalingen tot en met deze dag', 'Expected payments up to and including this day', pt.outflow, 'cents'),
    ],
    result: term('balance', 'Saldo op deze dag', 'Balance on this day', pt.balance, 'cents'),
    date: addDays(today, pt.day),
  })
  const total = (s: Split) => s.known_cents + s.projected_cents
  const drivers = [
    ...INFLOWS.map((cat) => ({ cat, sign: '+', cents: months.reduce((s, b) => s + total(b.inflows[cat]), 0) })),
    ...OUTFLOWS.map((cat) => ({ cat, sign: '-', cents: months.reduce((s, b) => s + total(b.outflows[cat]), 0) })),
  ].filter((d) => d.cents > 0).sort((a, b) => b.cents - a.cents)

  return {
    weeks,
    months,
    runwayMonths: zero ? Math.round((zero.day / DAYS_PER_MONTH) * 10) / 10 : null,
    minBalance: { cents: lowest.balance, date: addDays(today, lowest.day) },
    zeroDate: zero ? addDays(today, zero.day) : null,
    backtest: { method: revenue.method, ...revenue.backtest },
    explain: {
      runway: zero
        ? balanceOn('runway', { nl: 'Op deze dag komt het saldo onder nul', en: 'On this day the balance drops below zero' }, zero)
        : balanceOn('runway', { nl: 'Geen tekort verwacht (12+ maanden)', en: 'No shortfall expected (12+ months)' }, last),
      minBalance: balanceOn('min_balance', { nl: 'Laagste saldo', en: 'Lowest balance' }, lowest),
      drivers: {
        key: 'drivers',
        title: { nl: 'Waardoor het saldo de komende 12 maanden verandert', en: 'What moves the balance over the next 12 months' },
        expression: ['opening', ...drivers.map((d) => `${d.sign} ${d.cat}`)].join(' '),
        terms: [openingTerm, ...drivers.map((d) => term(d.cat, CATEGORY_LABELS[d.cat].nl, CATEGORY_LABELS[d.cat].en, d.cents, 'cents'))],
        result: term('closing', 'Saldo aan het einde', 'Closing balance', last.balance, 'cents'),
        date: end,
      },
    },
  }
}
