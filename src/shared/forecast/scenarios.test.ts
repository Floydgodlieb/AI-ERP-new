import { describe, expect, it } from 'vitest'
import { DomainError } from '../errors'
import { buildCashForecast, LEVER_LABELS, LEVER_RANGES, NEUTRAL_LEVERS, type CashForecastInput } from './cash'
import { compareScenarios, SCENARIOS } from './scenarios'
import * as api from './index'

// Monday 1 February 2027; six flat months: revenue 100,000.00, operating costs 20,000.00; margin 40%, no VAT, paid on the day
const steady = (opening: number): CashForecastInput => ({
  today: '2027-02-01', opening_cash_cents: opening,
  history: Array(6).fill({ revenue_cents: 10_000_000, cost_of_sales_cents: 6_000_000, operating_costs_cents: 2_000_000 }),
  month_to_date: { revenue_cents: 0, cost_of_sales_cents: 0, operating_costs_cents: 0 },
  receivables: [], payables: [], recurring: [], taxes: [],
  params: { dso_days: 0, dpo_days: 0, vat_on_sales_bp: 0, vat_on_costs_bp: 0, vat_period_months: 3, gross_margin_bp: 4000, largest_customer_share_bp: 2500 },
})

describe('scenarios', () => {
  it('presets are valid levers with labels in both languages', () => {
    expect(SCENARIOS.map((s) => s.key)).toEqual(['basis', 'groei', 'tegenwind'])
    expect(SCENARIOS[0].levers).toEqual(NEUTRAL_LEVERS)
    for (const s of SCENARIOS) {
      expect(s.label.nl.length > 0 && s.label.en.length > 0).toBe(true)
      expect(Object.keys(s.levers).sort()).toEqual(Object.keys(NEUTRAL_LEVERS).sort())
      expect(() => buildCashForecast(steady(0), s.levers)).not.toThrow()
    }
    expect(Object.keys(LEVER_LABELS).sort()).toEqual(Object.keys(NEUTRAL_LEVERS).sort())
    for (const key of Object.keys(LEVER_RANGES) as (keyof typeof LEVER_RANGES)[]) {
      expect(NEUTRAL_LEVERS[key]).toBeGreaterThanOrEqual(LEVER_RANGES[key].min)
      expect(NEUTRAL_LEVERS[key]).toBeLessThanOrEqual(LEVER_RANGES[key].max)
    }
  })

  it('ux-UX-05: states the balance after 12 months, where growth shows even when the lowest balance does not move', () => {
    const [basis, groei] = compareScenarios(steady(5_000_000))
    expect(basis.endBalance_cents).toBe(buildCashForecast(steady(5_000_000)).months[11].closing_cents)
    expect(groei.endBalance_cents).toBe(buildCashForecast(steady(5_000_000), SCENARIOS[1].levers).months[11].closing_cents)
    expect(groei.endBalance_cents).not.toBe(basis.endBalance_cents)
  })

  it('compares the presets with the base', () => {
    const [basis, groei, tegenwind] = compareScenarios(steady(5_000_000))
    // base: +1,000.00 on each of February's 20 working days, so the first day is the lowest
    expect(basis).toMatchObject({ key: 'basis', label: { nl: 'Basis', en: 'Base' }, runwayMonths: null, zeroDate: null, minBalance: { cents: 5_100_000, date: '2027-02-01' } })
    expect(basis.delta).toEqual({ minBalance_cents: 0, zeroDate_days: null })
    // +15%: 115,000 - 69,000 - 20,000 = 26,000.00 a month
    expect(groei).toMatchObject({ key: 'groei', runwayMonths: null, minBalance: { cents: 5_130_000, date: '2027-02-01' }, delta: { minBalance_cents: 30_000, zeroDate_days: null } })
    // -15% and 14 days later: ten working days of costs (3,550.00 a day) before the first receipt on 15 February
    expect(tegenwind).toMatchObject({ key: 'tegenwind', runwayMonths: null, minBalance: { cents: 1_450_000, date: '2027-02-12' }, delta: { minBalance_cents: -3_650_000, zeroDate_days: null } })
    expect(tegenwind.levers).toEqual(SCENARIOS[2].levers)

    // with 30,000.00 in the bank the headwind runs dry on the ninth working day
    const tight = compareScenarios(steady(3_000_000))[2]
    expect(tight).toMatchObject({ zeroDate: '2027-02-11', runwayMonths: 0.3, minBalance: { cents: -550_000, date: '2027-02-12' }, delta: { zeroDate_days: null } })
  })

  it('own scenarios: the shift of the zero date in days', () => {
    const burning: CashForecastInput = { ...steady(2_500_000), history: [], recurring: [{ contact: null, amount_cents: 1_000_000, next_date: '2027-02-15', interval: 'monthly' }] }
    const [invest] = compareScenarios(burning, [{ key: 'machine', label: { nl: 'Machine kopen', en: 'Buy a machine' }, levers: { ...NEUTRAL_LEVERS, investment_cents: 1_000_000 } }])
    expect(invest).toMatchObject({
      key: 'machine', zeroDate: '2027-03-15', runwayMonths: 1.4, minBalance: { cents: -10_500_000, date: '2028-01-15' },
      delta: { minBalance_cents: -1_000_000, zeroDate_days: -31 },
    })
    expect(compareScenarios(burning, [])).toEqual([])
  })

  it('a preset outside the lever ranges is refused', () => {
    const bad = [{ key: 'x', label: { nl: 'x', en: 'x' }, levers: { ...NEUTRAL_LEVERS, price_change_bp: 2001 } }]
    expect(() => compareScenarios(steady(0), bad)).toThrow(DomainError)
    expect(() => compareScenarios(steady(0), bad)).toThrow(/FORECAST_LEVER/)
  })

  it('index re-exports the public API', () => {
    for (const name of ['median', 'mad', 'modifiedZ', 'quantile', 'linearTrend', 'wape', 'mase', 'forecastMonthly', 'buildCashForecast', 'compareScenarios', 'SCENARIOS', 'NEUTRAL_LEVERS', 'LEVER_RANGES', 'term'])
      expect(api).toHaveProperty(name)
  })
})
