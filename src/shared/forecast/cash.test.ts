import { describe, expect, it } from 'vitest'
import { addDays, daysBetween } from '../dates'
import { DomainError } from '../errors'
import { buildCashForecast, LEVER_RANGES, NEUTRAL_LEVERS, type CashBucket, type CashForecast, type CashForecastInput, type CashParams, type Levers, type MonthFigures } from './cash'

const NOTHING: MonthFigures = { revenue_cents: 0, cost_of_sales_cents: 0, operating_costs_cents: 0 }
const PARAMS: CashParams = { dso_days: 0, dpo_days: 0, vat_on_sales_bp: 0, vat_on_costs_bp: 0, vat_period_months: 3, gross_margin_bp: 4000, largest_customer_share_bp: 2500 }

// 2027-02-01 is a Monday and February 2027 is exactly four ISO weeks (20 working days)
const input = (over: Partial<CashForecastInput> = {}): CashForecastInput => ({
  today: '2027-02-01', opening_cash_cents: 5_000_000, history: [], month_to_date: NOTHING,
  receivables: [], payables: [], recurring: [], taxes: [], params: PARAMS, ...over,
})
// six identical months: revenue 100,000.00, cost of sales 60,000.00, operating costs 20,000.00 -> a flat forecast of the same
const STEADY: MonthFigures[] = Array(6).fill({ revenue_cents: 10_000_000, cost_of_sales_cents: 6_000_000, operating_costs_cents: 2_000_000 })
const withVat = (over: Partial<CashForecastInput> = {}) => input({ history: STEADY, params: { ...PARAMS, vat_on_sales_bp: 2100, vat_on_costs_bp: 2100 }, ...over })
const closings = (b: CashBucket[]) => b.map((x) => x.closing_cents)

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    if (e instanceof DomainError) return e.code
    throw e
  }
  return 'no error'
}

describe('buildCashForecast: hand-built cases', () => {
  it('ux-UX-07: the band does not pull an overdue invoice forward, only one that is not due yet', () => {
    const params = { ...PARAMS, receivables_early_days: 5, receivables_late_days: 4 }
    // overdue since January: the server expects it "any day now", a week from today (Monday 8 February, week 2)
    const overdue = buildCashForecast(input({ params, receivables: [{ contact: 'Laat B.V.', amount_cents: 1_000_000, due_date: '2027-01-10', expected_date: '2027-02-08' }] }))
    expect(overdue.weeks.slice(0, 2).map((w) => [w.lower_cents, w.closing_cents, w.upper_cents])).toEqual([[5_000_000, 5_000_000, 5_000_000], [6_000_000, 6_000_000, 6_000_000]])
    // not due yet: five days early lands in the first week
    const due = buildCashForecast(input({ params, receivables: [{ contact: 'Op tijd B.V.', amount_cents: 1_000_000, due_date: '2027-02-08', expected_date: '2027-02-08' }] }))
    expect(due.weeks[0]).toMatchObject({ closing_cents: 5_000_000, upper_cents: 6_000_000 })
  })

  it('known items only: both views, lowest balance and the filled-in formulas', () => {
    const f = buildCashForecast(input({
      opening_cash_cents: 1_000_000,
      receivables: [{ contact: 'Klant A', amount_cents: 500_000, due_date: '2027-02-10', expected_date: '2027-02-10' }],
      payables: [{ contact: 'Leverancier B', amount_cents: 200_000, due_date: '2027-02-03', expected_date: '2027-02-03' }],
      recurring: [{ contact: 'Verhuurder', amount_cents: 50_000, next_date: '2027-02-15', interval: 'monthly' }],
      taxes: [{ date: '2027-02-28', amount_cents: 100_000, certainty: 'known' }],
    }))
    expect(f.weeks).toHaveLength(13)
    expect(f.months).toHaveLength(12)
    expect(f.weeks.map((w) => w.label)).toEqual(['2027-W05', '2027-W06', '2027-W07', '2027-W08', '2027-W09', '2027-W10', '2027-W11', '2027-W12', '2027-W13', '2027-W14', '2027-W15', '2027-W16', '2027-W17'])
    expect(f.weeks[0]).toMatchObject({ from: '2027-02-01', to: '2027-02-07' })
    expect(f.weeks[12]).toMatchObject({ from: '2027-04-26', to: '2027-05-02' })
    expect(f.months.map((m) => m.label)).toEqual(['2027-02', '2027-03', '2027-04', '2027-05', '2027-06', '2027-07', '2027-08', '2027-09', '2027-10', '2027-11', '2027-12', '2028-01'])
    expect(f.months[11]).toMatchObject({ from: '2028-01-01', to: '2028-01-31' })

    expect(closings(f.weeks)).toEqual([800_000, 1_300_000, 1_250_000, 1_150_000, 1_150_000, 1_150_000, 1_100_000, 1_100_000, 1_100_000, 1_100_000, 1_050_000, 1_050_000, 1_050_000])
    expect(closings(f.months)).toEqual([1_150_000, 1_100_000, 1_050_000, 1_000_000, 950_000, 900_000, 850_000, 800_000, 750_000, 700_000, 650_000, 600_000])
    expect(f.weeks[1].inflows.receivables).toEqual({ known_cents: 500_000, projected_cents: 0 })
    expect(f.weeks[0].outflows.payables).toEqual({ known_cents: 200_000, projected_cents: 0 })
    expect(f.weeks[2].outflows.operating_costs).toEqual({ known_cents: 50_000, projected_cents: 0 })
    expect(f.weeks[3].outflows.tax).toEqual({ known_cents: 100_000, projected_cents: 0 })
    expect(f.months[0]).toMatchObject({ inflow_cents: 500_000, outflow_cents: 350_000 })
    // nothing is projected, so there is nothing to be unsure about
    for (const b of [...f.weeks, ...f.months]) expect([b.lower_cents, b.upper_cents]).toEqual([b.closing_cents, b.closing_cents])

    expect(f.minBalance).toEqual({ cents: 600_000, date: '2028-01-15' })
    expect(f.zeroDate).toBeNull()
    expect(f.runwayMonths).toBeNull()
    expect(f.backtest).toEqual({ method: 'none', wape: null, n: 0 })

    expect(f.explain.minBalance).toMatchObject({ key: 'min_balance', expression: 'opening + inflows - outflows', date: '2028-01-15' })
    expect(f.explain.minBalance.terms.map((t) => [t.key, t.value, t.unit])).toEqual([['opening', 1_000_000, 'cents'], ['inflows', 500_000, 'cents'], ['outflows', 900_000, 'cents']])
    expect(f.explain.minBalance.result).toMatchObject({ key: 'balance', value: 600_000 })
    expect(f.explain.runway).toMatchObject({ key: 'runway', date: '2028-01-31', title: { en: 'No shortfall expected (12+ months)' }, result: { value: 600_000 } })
    expect(f.explain.drivers.expression).toBe('opening - operating_costs + receivables - payables - tax')
    expect(f.explain.drivers.terms.map((t) => t.value)).toEqual([1_000_000, 600_000, 500_000, 200_000, 100_000])
    expect(f.explain.drivers.terms[1].label).toEqual({ nl: 'Bedrijfskosten', en: 'Operating costs' })
    expect(f.explain.drivers.result).toMatchObject({ key: 'closing', value: 600_000 })
  })

  it('projected sales, costs and VAT: per working day, VAT paid a month after each quarter', () => {
    const f = buildCashForecast(withVat())
    // per month: sales 121,000.00 and purchases 72,600.00 incl. VAT, other costs 24,200.00 incl. VAT -> +24,200.00
    // week 1 has 5 of February's 20 working days
    expect(f.weeks[0].inflows.sales).toEqual({ known_cents: 0, projected_cents: 3_025_000 })
    expect(f.weeks[0].outflows.cost_of_sales).toEqual({ known_cents: 0, projected_cents: 1_815_000 })
    expect(f.weeks[0].outflows.operating_costs).toEqual({ known_cents: 0, projected_cents: 605_000 })
    expect(closings(f.weeks).slice(0, 4)).toEqual([5_605_000, 6_210_000, 6_815_000, 7_420_000])
    // the two views are the same events: the week ending 28 February closes where February closes
    expect(f.weeks[3].closing_cents).toBe(f.months[0].closing_cents)
    // VAT per month 21,000 - 12,600 - 4,200 = 4,200.00; Feb+Mar due 30 April, then quarters due 31 Jul, 31 Oct, 31 Jan
    expect(f.months[2].outflows.tax).toEqual({ known_cents: 0, projected_cents: 840_000 })
    expect(f.months.map((m) => m.outflows.tax.projected_cents)).toEqual([0, 0, 840_000, 0, 0, 1_260_000, 0, 0, 1_260_000, 0, 0, 1_260_000])
    expect(closings(f.months)).toEqual([
      7_420_000, 9_840_000, 11_420_000, 13_840_000, 16_260_000, 17_420_000,
      19_840_000, 22_260_000, 23_420_000, 25_840_000, 28_260_000, 29_420_000,
    ])
    expect(f.backtest).toEqual({ method: 'ses', wape: null, n: 0 })
    expect(f.minBalance).toEqual({ cents: 5_121_000, date: '2027-02-01' })
    // revenue is a forecast, so the band opens up around the expected balance
    expect(f.months[11].lower_cents).toBeLessThan(f.months[11].closing_cents)
    expect(f.months[11].upper_cents).toBeGreaterThan(f.months[11].closing_cents)
  })

  it('VAT period of a month or a year; more deductible than charged VAT is a refund', () => {
    const monthly = buildCashForecast(withVat({ params: { ...PARAMS, vat_on_sales_bp: 2100, vat_on_costs_bp: 2100, vat_period_months: 1 } }))
    expect(monthly.months.map((m) => m.outflows.tax.projected_cents)).toEqual([0, ...Array(11).fill(420_000)])
    const yearly = buildCashForecast(withVat({ params: { ...PARAMS, vat_on_sales_bp: 2100, vat_on_costs_bp: 2100, vat_period_months: 12 } }))
    expect(yearly.months.map((m) => m.outflows.tax.projected_cents)).toEqual([...Array(11).fill(0), 11 * 420_000])
    const refund = buildCashForecast(input({ history: STEADY, params: { ...PARAMS, vat_on_costs_bp: 2100 } }))
    expect(refund.months[2].inflows.tax_refund).toEqual({ known_cents: 0, projected_cents: 2 * 1_680_000 })
    expect(refund.months[2].outflows.tax.projected_cents).toBe(0)
  })

  it('DSO and DPO delay the money; the customer and supplier levers shift it further', () => {
    const lagged = input({ history: STEADY, params: { ...PARAMS, dso_days: 30, dpo_days: 30 } })
    const f = buildCashForecast(lagged)
    expect(f.months[0]).toMatchObject({ inflow_cents: 0, outflow_cents: 0, closing_cents: 5_000_000 })
    // March: all of February, plus 1 March (1 of 23 working days) which lands on 31 March
    expect(f.months[1].inflows.sales.projected_cents).toBe(10_000_000 + 434_783)
    expect(f.months[1].outflows.cost_of_sales.projected_cents).toBe(6_000_000 + 260_870)
    expect(f.months[1].outflows.operating_costs.projected_cents).toBe(2_000_000 + 86_957)
    expect(f.months[1].closing_cents).toBe(5_000_000 + 2_086_956)

    // 10 days later: only sales up to 19 February (15 of 20 days) arrive in March
    const late = buildCashForecast(lagged, { customer_delay_days: 10 })
    expect(late.months[1].inflows.sales.projected_cents).toBe(7_500_000)
    expect(late.months[1].closing_cents).toBe(5_000_000 + 7_500_000 - 8_347_827)
    // paying suppliers 30 days later moves every cost out of March
    const stretched = buildCashForecast(lagged, { supplier_delay_days: 30 })
    expect(stretched.months[1].outflow_cents).toBe(0)
    // the lag cannot go below zero
    expect(buildCashForecast(input({ history: STEADY }), { customer_delay_days: -15 }).months[0].closing_cents).toBe(7_000_000)
  })

  it('revenue levers: volume moves purchases, price does not, the largest customer takes its share', () => {
    const base = withVat()
    expect(buildCashForecast(base, { revenue_growth_bp: 1000 }).months[0]).toMatchObject({
      inflows: { sales: { projected_cents: 13_310_000 } }, outflows: { cost_of_sales: { projected_cents: 7_986_000 } }, closing_cents: 7_904_000,
    })
    expect(buildCashForecast(base, { price_change_bp: 1000 }).months[0]).toMatchObject({
      inflows: { sales: { projected_cents: 13_310_000 } }, outflows: { cost_of_sales: { projected_cents: 7_260_000 } }, closing_cents: 8_630_000,
    })
    expect(buildCashForecast(base, { lose_largest_customer: true }).months[0]).toMatchObject({
      inflows: { sales: { projected_cents: 9_075_000 } }, outflows: { cost_of_sales: { projected_cents: 5_445_000 } }, closing_cents: 6_210_000,
    })
    // price +10% adds 2,100.00 VAT a month: 6,300.00 instead of 4,200.00
    expect(buildCashForecast(base, { price_change_bp: 1000 }).months[2].outflows.tax.projected_cents).toBe(1_260_000)
  })

  it('hire and investment levers are dated one-off and monthly outflows', () => {
    const base = withVat()
    const hire = buildCashForecast(base, { hire_monthly_cents: 450_000, hire_start_month: 1 })
    expect(hire.months.map((m) => m.outflows.hire.projected_cents)).toEqual([0, ...Array(11).fill(450_000)])
    expect(closings(hire.months).slice(0, 3)).toEqual([7_420_000, 9_390_000, 10_520_000])
    // paid on the 25th: in the week of 22-28 March
    expect(hire.weeks[7].outflows.hire.projected_cents).toBe(450_000)

    const invest = buildCashForecast(base, { investment_cents: 2_000_000, investment_month: 2 })
    expect(invest.months.map((m) => m.outflows.investment.projected_cents)).toEqual([0, 0, 2_000_000, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    expect(invest.months[2].closing_cents).toBe(9_420_000)
    const now = buildCashForecast(base, { investment_cents: 2_000_000 })
    expect(now.weeks[0].outflows.investment.projected_cents).toBe(2_000_000)
    expect(now.minBalance).toEqual({ cents: 3_121_000, date: '2027-02-01' })
  })

  it('what is already booked this month is not forecast again; the rest is spread over the days left', () => {
    const booked = buildCashForecast(withVat({ month_to_date: { revenue_cents: 4_000_000, cost_of_sales_cents: 2_000_000, operating_costs_cents: 500_000 } }))
    expect(booked.months[0]).toMatchObject({
      inflows: { sales: { projected_cents: 7_260_000 } },
      outflows: { cost_of_sales: { projected_cents: 4_840_000 }, operating_costs: { projected_cents: 1_815_000 } },
      closing_cents: 5_605_000,
    })
    const ahead = buildCashForecast(withVat({ month_to_date: { revenue_cents: 12_000_000, cost_of_sales_cents: 7_000_000, operating_costs_cents: 2_500_000 } }))
    expect(ahead.months[0]).toMatchObject({ inflow_cents: 0, outflow_cents: 0 })
    expect(ahead.months[1].inflows.sales.projected_cents).toBe(12_100_000)

    // from Monday 15 February 10 working days are left
    const mid = buildCashForecast(input({ today: '2027-02-15', history: STEADY }))
    expect(mid.weeks[0]).toMatchObject({ from: '2027-02-15', to: '2027-02-21', inflow_cents: 5_000_000, outflow_cents: 4_000_000 })
    expect(mid.months[0]).toMatchObject({ from: '2027-02-15', to: '2027-02-28', inflow_cents: 10_000_000, outflow_cents: 8_000_000 })
    // a weekend start: Saturday 27 and Sunday 28 February have no working day, the month lands on its last day
    const weekend = buildCashForecast(input({ today: '2027-02-27', history: STEADY }))
    expect(weekend.weeks[0]).toMatchObject({ from: '2027-02-27', to: '2027-02-28', inflow_cents: 10_000_000 })
  })

  it('receivables and payables: late ones a week from now, very old ones for half, levers shift them', () => {
    const open = input({
      receivables: [
        { contact: 'Te laat', amount_cents: 300_000, due_date: '2027-01-10', expected_date: '2027-01-20' },
        { contact: 'Stokoud', amount_cents: 100_001, due_date: '2026-10-01', expected_date: '2026-10-15' },
        { contact: 'Op tijd', amount_cents: 70_000, due_date: '2027-03-01', expected_date: '2027-03-05' },
      ],
      payables: [
        { contact: 'Achterstallig', amount_cents: 40_000, due_date: '2027-01-15', expected_date: '2027-01-20' },
        { contact: 'Loopt nog', amount_cents: 90_000, due_date: '2027-02-10', expected_date: '2027-02-12' },
      ],
    })
    const f = buildCashForecast(open)
    expect(f.weeks.slice(0, 5).map((w) => [w.inflow_cents, w.outflow_cents])).toEqual([[0, 0], [350_001, 130_000], [0, 0], [0, 0], [70_000, 0]])
    const later = buildCashForecast(open, { customer_delay_days: 10, supplier_delay_days: 20 })
    // receipts move 10 days; the overdue bill stays, the running one moves from 12 February to 4 March
    expect(later.weeks.slice(0, 7).map((w) => [w.inflow_cents, w.outflow_cents])).toEqual([[0, 0], [0, 40_000], [350_001, 0], [0, 0], [0, 90_000], [0, 0], [70_000, 0]])
    // paying earlier never moves money into the past
    const sooner = buildCashForecast(open, { customer_delay_days: -15, supplier_delay_days: -15 })
    expect(sooner.weeks[0]).toMatchObject({ inflow_cents: 350_001, outflow_cents: 90_000 })
    expect(open.receivables[0].expected_date).toBe('2027-01-20')
  })

  it('the band also covers customers paying later or earlier than usual', () => {
    const f = buildCashForecast(input({
      receivables: [{ contact: 'Klant A', amount_cents: 500_000, due_date: '2027-02-05', expected_date: '2027-02-05' }],
      params: { ...PARAMS, receivables_late_days: 7, receivables_early_days: 3 },
    }))
    expect(f.weeks[0]).toMatchObject({ closing_cents: 5_500_000, lower_cents: 5_000_000, upper_cents: 5_500_000 })
    expect(f.weeks[1]).toMatchObject({ closing_cents: 5_500_000, lower_cents: 5_500_000, upper_cents: 5_500_000 })
  })

  it('recurring costs: rhythm, month-end clamping, part of the cost budget, skipped when already billed', () => {
    const monthEnd = buildCashForecast(input({ recurring: [{ contact: null, amount_cents: 10_000, next_date: '2027-01-31', interval: 'monthly' }] }))
    // 31 January is past; then 28 Feb, 31 Mar, ... 31 Jan 2028: one per month, no drift to the 28th
    expect(monthEnd.months.map((m) => m.outflows.operating_costs.known_cents)).toEqual(Array(12).fill(10_000))
    expect(monthEnd.minBalance).toEqual({ cents: 4_880_000, date: '2028-01-31' })

    const weekly = buildCashForecast(input({ recurring: [{ contact: null, amount_cents: 1_000, next_date: '2027-02-03', interval: 'weekly' }] }))
    expect(weekly.weeks.map((w) => w.outflow_cents)).toEqual(Array(13).fill(1_000))
    const quarterly = buildCashForecast(input({ recurring: [{ contact: null, amount_cents: 1_000, next_date: '2027-03-10', interval: 'quarterly' }] }))
    expect(quarterly.months.map((m) => m.outflow_cents)).toEqual([0, 1_000, 0, 0, 1_000, 0, 0, 1_000, 0, 0, 1_000, 0])

    // operating costs forecast 20,000.00 a month: 5,000.00 of it is the known rent, the rest is projected
    const rent = buildCashForecast(input({ history: STEADY, recurring: [{ contact: 'Verhuurder', amount_cents: 500_000, next_date: '2027-02-01', interval: 'monthly' }] }))
    expect(rent.months[0].outflows.operating_costs).toEqual({ known_cents: 500_000, projected_cents: 1_500_000 })
    const heavy = buildCashForecast(input({ history: STEADY, recurring: [{ contact: 'Verhuurder', amount_cents: 2_500_000, next_date: '2027-02-01', interval: 'monthly' }] }))
    expect(heavy.months[0].outflows.operating_costs).toEqual({ known_cents: 2_500_000, projected_cents: 0 })

    const billed = buildCashForecast(input({
      payables: [{ contact: 'KPN', amount_cents: 6_050, due_date: '2027-02-20', expected_date: '2027-02-20' }],
      recurring: [{ contact: 'KPN', amount_cents: 6_050, next_date: '2027-02-18', interval: 'monthly' }, { contact: 'Ziggo', amount_cents: 4_000, next_date: '2027-02-18', interval: 'monthly' }],
    }))
    expect(billed.months[0].outflows).toMatchObject({ payables: { known_cents: 6_050 }, operating_costs: { known_cents: 4_000 } })
    expect(billed.months[1].outflows.operating_costs.known_cents).toBe(10_050)
  })

  it('tax payments: known or estimated, refunds are inflows, overdue ones are paid today', () => {
    const f = buildCashForecast(input({
      taxes: [
        { date: '2027-04-30', amount_cents: 300_000, certainty: 'estimated' },
        { date: '2027-03-15', amount_cents: -120_000, certainty: 'known' },
        { date: '2027-01-31', amount_cents: 80_000, certainty: 'known' },
      ],
    }))
    expect(f.weeks[0].outflows.tax).toEqual({ known_cents: 80_000, projected_cents: 0 })
    expect(f.months[1].inflows.tax_refund).toEqual({ known_cents: 120_000, projected_cents: 0 })
    expect(f.months[2].outflows.tax).toEqual({ known_cents: 0, projected_cents: 300_000 })
    expect(f.months[11].closing_cents).toBe(5_000_000 - 80_000 + 120_000 - 300_000)
  })

  it('runway: the first day the balance ends below zero, in months of 30.44 days', () => {
    const f = buildCashForecast(input({ opening_cash_cents: 2_500_000, recurring: [{ contact: null, amount_cents: 1_000_000, next_date: '2027-02-15', interval: 'monthly' }] }))
    expect(f.zeroDate).toBe('2027-04-15')
    expect(f.runwayMonths).toBe(2.4) // 73 days
    expect(f.minBalance).toEqual({ cents: -9_500_000, date: '2028-01-15' })
    expect(f.explain.runway).toMatchObject({ date: '2027-04-15', title: { nl: 'Op deze dag komt het saldo onder nul' }, result: { value: -500_000 } })
    expect(f.explain.runway.terms.map((t) => t.value)).toEqual([2_500_000, 0, 3_000_000])

    const overdrawn = buildCashForecast(input({ opening_cash_cents: -1 }))
    expect(overdrawn).toMatchObject({ zeroDate: '2027-02-01', runwayMonths: 0, minBalance: { cents: -1, date: '2027-02-01' } })
    const exactlyZero = buildCashForecast(input({ opening_cash_cents: 0 }))
    expect(exactlyZero).toMatchObject({ zeroDate: null, runwayMonths: null, minBalance: { cents: 0, date: '2027-02-01' } })
  })

  it('rejects malformed input and levers outside their range', () => {
    expect(code(() => buildCashForecast(input({ today: '2027-02-30' })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ opening_cash_cents: Number.NaN })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ opening_cash_cents: 10.5 })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ history: [{ ...NOTHING, revenue_cents: Infinity }] })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ receivables: [{ contact: 'x', amount_cents: -1, due_date: '2027-02-01', expected_date: '2027-02-01' }] })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ payables: [{ contact: 'x', amount_cents: 1, due_date: 'soon', expected_date: '2027-02-01' }] })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ recurring: [{ contact: null, amount_cents: 1, next_date: '2027-02-01', interval: 'daily' as 'weekly' }] })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ params: { ...PARAMS, vat_period_months: 2 as 3 } })))).toBe('FORECAST_INPUT')
    expect(code(() => buildCashForecast(input({ params: { ...PARAMS, gross_margin_bp: 10_001 } })))).toBe('FORECAST_INPUT')

    expect(code(() => buildCashForecast(input(), { revenue_growth_bp: 5001 }))).toBe('FORECAST_LEVER')
    expect(code(() => buildCashForecast(input(), { customer_delay_days: 1.5 }))).toBe('FORECAST_LEVER')
    expect(code(() => buildCashForecast(input(), { hire_monthly_cents: Number.NaN }))).toBe('FORECAST_LEVER')
    expect(code(() => buildCashForecast(input(), { investment_month: 12 }))).toBe('FORECAST_LEVER')
    expect(code(() => buildCashForecast(input(), { lose_largest_customer: 1 as unknown as boolean }))).toBe('FORECAST_LEVER')
    expect(code(() => buildCashForecast(input(), { revenue_growth_bp: 5000, customer_delay_days: -15 }))).toBe('no error')
  })
})

// ------------------------------------------------------------------ properties over seeded random inputs

// mulberry32: small seeded generator so the property tests are reproducible
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function randomInput(r: () => number): CashForecastInput {
  const whole = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1))
  const pick = <T>(xs: readonly T[]): T => xs[whole(0, xs.length - 1)]
  const list = <T>(max: number, make: () => T): T[] => Array.from({ length: whole(0, max) }, make)
  const scale = 10 ** whole(3, 7)
  const money = () => whole(0, scale)
  const today = addDays('2026-01-01', whole(0, 800))
  const figures = (): MonthFigures => ({ revenue_cents: r() < 0.1 ? 0 : 3 * money(), cost_of_sales_cents: money(), operating_costs_cents: money() })
  const item = () => {
    const due = addDays(today, whole(-150, 120))
    return { contact: `c${whole(1, 5)}`, amount_cents: money(), due_date: due, expected_date: addDays(due, whole(-5, 45)) }
  }
  return {
    today,
    opening_cash_cents: whole(-scale, 5 * scale),
    history: list(26, figures),
    month_to_date: r() < 0.4 ? NOTHING : figures(),
    receivables: list(8, item),
    payables: list(8, item),
    recurring: list(5, () => ({
      contact: r() < 0.3 ? null : `c${whole(1, 5)}`, amount_cents: money(), next_date: addDays(today, whole(-40, 60)),
      interval: pick(['weekly', 'biweekly', 'fourweekly', 'monthly', 'quarterly', 'halfyearly', 'yearly'] as const),
    })),
    taxes: list(4, () => ({ date: addDays(today, whole(-10, 330)), amount_cents: whole(-scale, scale), certainty: pick(['known', 'estimated'] as const) })),
    params: {
      dso_days: whole(0, 90), dpo_days: whole(0, 90), vat_on_sales_bp: whole(0, 2100), vat_on_costs_bp: whole(0, 2100),
      vat_period_months: pick([1, 3, 12] as const), gross_margin_bp: whole(-2000, 9000), largest_customer_share_bp: whole(0, 8000),
      receivables_late_days: whole(0, 30), receivables_early_days: whole(0, 15),
    },
  }
}

function randomLevers(r: () => number): Levers {
  const lv: Levers = { ...NEUTRAL_LEVERS, lose_largest_customer: r() < 0.3 }
  for (const key of Object.keys(LEVER_RANGES) as (keyof typeof LEVER_RANGES)[]) {
    const { min, max } = LEVER_RANGES[key]
    if (r() < 0.6) lv[key] = min + Math.floor(r() * (max - min + 1))
  }
  return lv
}

/** Every number anywhere in the result is finite and every *_cents value is a whole number. */
function assertClean(value: unknown, key = ''): void {
  if (typeof value === 'number') {
    expect(Number.isFinite(value), `${key} is finite`).toBe(true)
    if (key.endsWith('_cents') || key === 'cents') expect(Number.isSafeInteger(value), `${key} is whole`).toBe(true)
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) assertClean(v, k)
  }
}

function assertChain(buckets: CashBucket[], opening: number, today: string): void {
  let previous = opening
  let nextFrom = today
  for (const b of buckets) {
    const inSum = Object.values(b.inflows).reduce((s, x) => s + x.known_cents + x.projected_cents, 0)
    const outSum = Object.values(b.outflows).reduce((s, x) => s + x.known_cents + x.projected_cents, 0)
    expect(b.inflow_cents).toBe(inSum)
    expect(b.outflow_cents).toBe(outSum)
    for (const s of [...Object.values(b.inflows), ...Object.values(b.outflows)]) expect(s.known_cents >= 0 && s.projected_cents >= 0).toBe(true)
    expect(b.closing_cents).toBe(previous + b.inflow_cents - b.outflow_cents)
    expect(b.lower_cents).toBeLessThanOrEqual(b.closing_cents)
    expect(b.upper_cents).toBeGreaterThanOrEqual(b.closing_cents)
    expect(b.from).toBe(nextFrom)
    expect(b.to >= b.from).toBe(true)
    previous = b.closing_cents
    nextFrom = addDays(b.to, 1)
  }
}

const frozen = <T>(value: T): T => {
  if (value && typeof value === 'object') Object.values(value).forEach(frozen)
  return Object.freeze(value)
}

describe('buildCashForecast: properties', () => {
  it('balances chain exactly, bands contain the forecast, nothing is NaN, the input is untouched', () => {
    const r = rng(4680)
    for (let run = 0; run < 150; run++) {
      const inp = frozen(randomInput(r))
      const before = JSON.stringify(inp)
      const f = buildCashForecast(inp, randomLevers(r))
      expect(JSON.stringify(inp)).toBe(before)
      assertClean(f)
      expect(f.weeks).toHaveLength(13)
      expect(f.months).toHaveLength(12)
      assertChain(f.weeks, inp.opening_cash_cents, inp.today)
      assertChain(f.months, inp.opening_cash_cents, inp.today)

      // the two views are bucketings of the same events: where a week and a month end on the same day they agree
      for (const w of f.weeks) for (const m of f.months) if (w.to === m.to) expect(w.closing_cents).toBe(m.closing_cents)

      const all = [...f.weeks, ...f.months]
      for (const b of all) expect(f.minBalance.cents).toBeLessThanOrEqual(b.closing_cents)
      expect(f.minBalance.date >= inp.today && f.minBalance.date <= f.months[11].to).toBe(true)
      expect(f.zeroDate === null).toBe(f.minBalance.cents >= 0)
      expect(f.runwayMonths === null).toBe(f.zeroDate === null)
      if (f.zeroDate) {
        expect(f.zeroDate <= f.minBalance.date).toBe(true)
        expect(f.runwayMonths).toBe(Math.round((daysBetween(inp.today, f.zeroDate) / 30.44) * 10) / 10)
      }

      // every formula adds up
      for (const formula of [f.explain.runway, f.explain.minBalance]) {
        const [opening, inflows, outflows] = formula.terms.map((t) => t.value)
        expect(formula.result.value).toBe(opening + inflows - outflows)
      }
      expect(f.explain.minBalance.result.value).toBe(f.minBalance.cents)
      const d = f.explain.drivers
      const signs = d.expression.split(' ').filter((x) => x === '+' || x === '-')
      expect(d.terms.slice(1).reduce((s, t, i) => s + (signs[i] === '+' ? t.value : -t.value), d.terms[0].value)).toBe(d.result.value)
      expect(d.result.value).toBe(f.months[11].closing_cents)
    }
  })

  it('neutral levers reproduce the base exactly', () => {
    const r = rng(7)
    for (let run = 0; run < 40; run++) {
      const inp = randomInput(r)
      const base = buildCashForecast(inp)
      expect(buildCashForecast(inp, {})).toEqual(base)
      expect(buildCashForecast(inp, NEUTRAL_LEVERS)).toEqual(base)
      // a start month without an amount is still neutral
      expect(buildCashForecast(inp, { hire_start_month: 5, investment_month: 7 })).toEqual(base)
    }
  })

  const runningSales = (f: CashForecast) => {
    let total = 0
    return f.months.map((m) => (total += m.inflows.sales.projected_cents))
  }
  const never = (higher: CashBucket[], lower: CashBucket[], what: string) =>
    higher.forEach((b, i) => expect(b.closing_cents, `${what} ${b.label}`).toBeGreaterThanOrEqual(lower[i].closing_cents))

  it('more growth never lowers the money coming in from sales', () => {
    const r = rng(99)
    for (let run = 0; run < 60; run++) {
      const inp = randomInput(r)
      const other = randomLevers(r)
      const steps = [-5000, -1700, 0, 300, 5000].map((g) => runningSales(buildCashForecast(inp, { ...other, revenue_growth_bp: g })))
      for (let s = 1; s < steps.length; s++) steps[s].forEach((v, i) => expect(v).toBeGreaterThanOrEqual(steps[s - 1][i]))
    }
  })

  it('more growth never lowers any balance when sales are profitable and customers pay before suppliers and VAT are due', () => {
    const r = rng(2026)
    for (let run = 0; run < 60; run++) {
      const raw = randomInput(r)
      const dso = Math.floor(r() * 29)
      const vatOut = 900 + Math.floor(r() * 1201)
      const inp: CashForecastInput = {
        ...raw,
        // a real business size, so one cent of rounding cannot outweigh the margin
        history: raw.history.map((h) => ({ ...h, revenue_cents: 1_000_000 + (h.revenue_cents % 2_000_000) })),
        month_to_date: NOTHING,
        params: {
          ...raw.params, dso_days: dso, dpo_days: dso + Math.floor(r() * 30),
          gross_margin_bp: 1000 + Math.floor(r() * 8001), vat_on_sales_bp: vatOut, vat_on_costs_bp: Math.floor(r() * (vatOut + 1)),
        },
      }
      const other = { ...randomLevers(r), price_change_bp: 0, customer_delay_days: 0, supplier_delay_days: 0 }
      const steps = [-5000, -1500, 0, 500, 2500, 5000].map((g) => buildCashForecast(inp, { ...other, revenue_growth_bp: g }))
      for (let s = 1; s < steps.length; s++) {
        never(steps[s].weeks, steps[s - 1].weeks, 'week')
        never(steps[s].months, steps[s - 1].months, 'month')
        expect(steps[s].minBalance.cents).toBeGreaterThanOrEqual(steps[s - 1].minBalance.cents)
      }
    }
  })

  it('a longer customer payment delay never raises cash, in any week or month', () => {
    const r = rng(31)
    for (let run = 0; run < 60; run++) {
      const inp = randomInput(r)
      const other = randomLevers(r)
      const steps = [-15, -4, 0, 1, 9, 30, 60].map((d) => buildCashForecast(inp, { ...other, customer_delay_days: d }))
      for (let s = 1; s < steps.length; s++) {
        never(steps[s - 1].weeks, steps[s].weeks, 'week')
        never(steps[s - 1].months, steps[s].months, 'month')
        expect(steps[s].minBalance.cents).toBeLessThanOrEqual(steps[s - 1].minBalance.cents)
      }
    }
  })

  it('empty and tiny histories give a complete, sane forecast', () => {
    for (let n = 0; n <= 13; n++) {
      const f = buildCashForecast(input({ history: Array(n).fill({ revenue_cents: 1_000_000, cost_of_sales_cents: 400_000, operating_costs_cents: 300_000 }) }))
      assertClean(f)
      assertChain(f.weeks, 5_000_000, '2027-02-01')
      assertChain(f.months, 5_000_000, '2027-02-01')
      expect(f.backtest.method).toBe(n === 0 ? 'none' : n < 6 ? 'mean' : n < 12 ? 'ses' : 'seasonal')
      expect(f.backtest.n).toBe(Math.max(0, n - 6))
      // margin 40%: 10,000 - 6,000 - 3,000 = +1,000.00 a month
      expect(f.months[11].closing_cents).toBe(n === 0 ? 5_000_000 : 5_000_000 + 12 * 100_000)
    }
    const allZero = buildCashForecast(input({ history: Array(8).fill(NOTHING) }))
    expect(allZero.months[11]).toMatchObject({ closing_cents: 5_000_000, lower_cents: 5_000_000, upper_cents: 5_000_000 })
  })
})
