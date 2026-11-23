// Prognose: the cash forecast with what-if levers, and demand per stock item. Mounted at /api/forecast.
import { Hono } from 'hono'
import { z } from 'zod'
import { addDays, type ISODate } from '../../shared/dates'
import {
  buildCashForecast, CATEGORY_LABELS, compareScenarios, INFLOWS, LEVER_LABELS, LEVER_RANGES, NEUTRAL_LEVERS, OUTFLOWS, SCENARIOS,
  type CashBucket, type CashForecast, type InflowCategory, type Levers, type OutflowCategory, type Scenario, type ScenarioResult,
} from '../../shared/forecast'
import { formatMoney, mulDiv } from '../../shared/money'
import type { L10n } from '../../shared/types'
import type { Ctx } from '../app'
import { today } from '../clock'
import { getCompany } from '../core/company'
import type { DB } from '../db'
import { demandFor, type ItemDemand } from '../insights/demandInput'
import { cashForecastInput, cashOn, type CashInput } from '../insights/forecastInput'

/** One invoice, bill, order or tax payment behind a driver. */
export interface DriverItem { label: string | L10n; amount_cents: number; date: ISODate; href: string | null }
/** A category of money in or out within one week or month. `items` (largest first, at most 5) only for open invoices, bills and taxes. */
export interface Driver {
  category: InflowCategory | OutflowCategory
  label: L10n
  direction: 'in' | 'out'
  cents: number
  known_cents: number
  projected_cents: number
  items: DriverItem[]
}
/** `drivers`: the three largest flows of the period. */
export type Bucket = CashBucket & { drivers: Driver[] }

export interface Backtest {
  /** Per tested month: the forecast made on the last day of the month before, against the balance the month really ended with. */
  months: { month: string; predicted_cents: number; actual_cents: number; error_cents: number }[]
  mean_abs_error_cents: number | null
  /** How far off the revenue method was on the company's own past months (0.12 = 12%); null = nothing to test on. */
  revenue_wape: number | null
  sentence: L10n
}

export interface CashView {
  as_of: ISODate
  /** Key of the named scenario shown, or 'custom' for own levers. */
  scenario: string
  levers: Levers
  /** rough = under 6 complete months of history, fair = under 12, good = 12 or more. */
  quality: { level: 'rough' | 'fair' | 'good'; history_months: number; note: L10n }
  opening_cash_cents: number
  weeks: Bucket[]
  months: Bucket[]
  runway_months: number | null
  min_balance: { cents: number; date: ISODate }
  zero_date: ISODate | null
  explain: CashForecast['explain']
  /** Every named scenario on the same books, side by side. */
  scenarios: ScenarioResult[]
  backtest: Backtest
  /** What the forecast was made from; buildCashForecast(input, levers) gives the same answer in the browser. */
  input: CashInput
}

export interface ScenarioList {
  scenarios: Scenario[]
  neutral: Levers
  ranges: typeof LEVER_RANGES
  labels: typeof LEVER_LABELS
  categories: typeof CATEGORY_LABELS
}

const l = (nl: string, en: string): L10n => ({ nl, en })
const BACKTEST_MONTHS = 3

const range = (key: keyof typeof LEVER_RANGES) => z.number().int().min(LEVER_RANGES[key].min).max(LEVER_RANGES[key].max).optional()
const LeversInput = z.strictObject({
  revenue_growth_bp: range('revenue_growth_bp'), price_change_bp: range('price_change_bp'),
  customer_delay_days: range('customer_delay_days'), supplier_delay_days: range('supplier_delay_days'),
  hire_monthly_cents: range('hire_monthly_cents'), hire_start_month: range('hire_start_month'),
  investment_cents: range('investment_cents'), investment_month: range('investment_month'),
  lose_largest_customer: z.boolean().optional(),
})
const CashBody = z.strictObject({ levers: LeversInput })
const CashQuery = z.object({ scenario: z.enum(SCENARIOS.map((s) => s.key) as [string, ...string[]]).default(SCENARIOS[0].key) })
const ItemId = z.coerce.number().int().positive()

/** The dated documents behind the known part of a forecast, on the day the engine expects the money to move. */
function knownItems(input: CashInput, lv: Levers): { category: Driver['category']; item: DriverItem }[] {
  const doc = (d: CashInput['receivables'][number]) => (d.number ? `${d.number} · ${d.contact}` : d.contact)
  return [
    ...input.receivables.map((r) => ({ category: 'receivables' as const, item: {
      label: doc(r), href: r.href, date: addDays(r.expected_date, lv.customer_delay_days),
      amount_cents: r.due_date < addDays(input.today, -90) ? mulDiv(r.amount_cents, 1, 2) : r.amount_cents, // as the engine counts it: half when over 90 days late
    } })),
    ...input.payables.map((p) => ({ category: 'payables' as const, item: {
      label: doc(p), href: p.href, date: addDays(p.expected_date, p.due_date >= input.today ? lv.supplier_delay_days : 0), amount_cents: p.amount_cents,
    } })),
    ...input.taxes.map((t) => ({ category: t.amount_cents < 0 ? 'tax_refund' as const : 'tax' as const, item: {
      label: t.label, href: '/tax', date: t.date < input.today ? input.today : t.date, amount_cents: Math.abs(t.amount_cents),
    } })),
  ]
}

function withDrivers(buckets: CashBucket[], known: ReturnType<typeof knownItems>): Bucket[] {
  return buckets.map((b) => {
    const flows = [
      ...INFLOWS.map((category) => ({ category, direction: 'in' as const, split: b.inflows[category] })),
      ...OUTFLOWS.map((category) => ({ category, direction: 'out' as const, split: b.outflows[category] })),
    ]
    const drivers = flows.map(({ category, direction, split }): Driver => ({
      category, direction, label: CATEGORY_LABELS[category], cents: split.known_cents + split.projected_cents, ...split,
      items: known.filter((k) => k.category === category && k.item.date >= b.from && k.item.date <= b.to).map((k) => k.item).sort((x, y) => y.amount_cents - x.amount_cents).slice(0, 5),
    })).filter((d) => d.cents > 0).sort((x, y) => y.cents - x.cents).slice(0, 3)
    return { ...b, drivers }
  })
}

/** The method tried on the company's own past: forecast each of the last months from the books as they stood the day before it began. */
function backtest(db: DB, input: CashInput, revenue_wape: number | null): Backtest {
  // a month counts when it is complete and something was booked before it
  const months = input.history_months.slice(1).slice(-BACKTEST_MONTHS).map((month) => {
    const past = buildCashForecast(cashForecastInput(db, addDays(`${month}-01`, -1)))
    const target = past.months[1] // bucket 0 is the single last day of the month before
    const actual_cents = cashOn(db, target.to)
    return { month, predicted_cents: target.closing_cents, actual_cents, error_cents: target.closing_cents - actual_cents }
  })
  const n = months.length
  if (!n) return { months, mean_abs_error_cents: null, revenue_wape, sentence: l(
    'Er is nog te weinig historie om de prognose op je eigen cijfers te testen.', 'There is not enough history yet to test the forecast on your own figures.') }
  const mean = Math.round(months.reduce((s, m) => s + Math.abs(m.error_cents), 0) / n)
  const currency = getCompany(db).base_currency
  const [nl, en] = [formatMoney(mean, currency, 'nl-NL', { noCents: true }), formatMoney(mean, currency, 'en-GB', { noCents: true })]
  return { months, mean_abs_error_cents: mean, revenue_wape, sentence: n === 1
    ? l(`Getest op je eigen cijfers: voor vorige maand zat de prognose van een maand vooruit er ${nl} naast.`, `Tested on your own figures: for last month the one-month-ahead forecast was ${en} off.`)
    : l(`Getest op je eigen cijfers: voor de laatste ${n} maanden zat de prognose van een maand vooruit er gemiddeld ${nl} naast.`,
      `Tested on your own figures: over the last ${n} months the one-month-ahead forecast was ${en} off on average.`) }
}

function quality(n: number): CashView['quality'] {
  if (n === 0) return { level: 'rough', history_months: n, note: l(
    'Ruwe schatting: er is nog geen volledige maand geboekt. Je ziet alleen wat nu al bekend is.', 'Rough estimate: no complete month has been booked yet. You only see what is already known.') }
  const months = l(n === 1 ? '1 maand' : `${n} maanden`, n === 1 ? '1 month' : `${n} months`)
  if (n < 6) return { level: 'rough', history_months: n, note: l(
    `Ruwe schatting: er is pas ${months.nl} historie. Zie het als richtlijn.`, `Rough estimate: there is only ${months.en} of history. Treat it as a guide.`) }
  const band = l('In ongeveer 4 van de 5 gevallen kom je binnen het gekleurde gebied uit.', 'In about 4 out of 5 cases you end up inside the shaded area.')
  return { level: n < 12 ? 'fair' : 'good', history_months: n, note: l(`Gebaseerd op ${months.nl} historie. ${band.nl}`, `Based on ${months.en} of history. ${band.en}`) }
}

/** Reads only. Throws NO_COMPANY (409) before a company is set up, FORECAST_LEVER (422) for a lever outside LEVER_RANGES. */
export function cashView(db: DB, levers: Partial<Levers> = {}, scenario = 'custom'): CashView {
  const input = cashForecastInput(db, today())
  const lv = { ...NEUTRAL_LEVERS, ...levers }
  const f = buildCashForecast(input, lv)
  const known = knownItems(input, lv)
  return {
    as_of: input.today, scenario, levers: lv, quality: quality(input.history.length), opening_cash_cents: input.opening_cash_cents,
    weeks: withDrivers(f.weeks, known), months: withDrivers(f.months, known),
    runway_months: f.runwayMonths, min_balance: f.minBalance, zero_date: f.zeroDate, explain: f.explain,
    scenarios: compareScenarios(input), backtest: backtest(db, input, f.backtest.wape), input,
  }
}

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/scenarios', (c) => c.json<ScenarioList>({ scenarios: SCENARIOS, neutral: NEUTRAL_LEVERS, ranges: LEVER_RANGES, labels: LEVER_LABELS, categories: CATEGORY_LABELS }))

  app.get('/cash', (c) => {
    const { scenario } = CashQuery.parse(c.req.query())
    return c.json<CashView>(cashView(ctx.db, SCENARIOS.find((s) => s.key === scenario)!.levers, scenario))
  })

  // a what-if: nothing is stored
  app.post('/cash', async (c) => c.json<CashView>(cashView(ctx.db, CashBody.parse(await c.req.json()).levers)))

  app.get('/demand', (c) => c.json<ItemDemand[]>(demandFor(ctx.db)))
  app.get('/demand/:itemId', (c) => c.json<ItemDemand>(demandFor(ctx.db, today(), ItemId.parse(c.req.param('itemId')))[0]))

  return app
}
