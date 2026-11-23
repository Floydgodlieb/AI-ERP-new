// Named scenarios: each is a set of levers laid over the same base input and reduced to the two numbers
// an owner compares: how long the money lasts and the lowest balance.
import { daysBetween, type ISODate } from '../dates'
import type { L10n } from '../errors'
import { buildCashForecast, NEUTRAL_LEVERS, type CashForecastInput, type Levers } from './cash'

export interface Scenario {
  key: string
  label: L10n
  levers: Levers
}

export const SCENARIOS: Scenario[] = [
  { key: 'basis', label: { nl: 'Basis', en: 'Base' }, levers: NEUTRAL_LEVERS },
  // 15% more sales and one extra employee (4,500 a month) from next month
  { key: 'groei', label: { nl: 'Groei', en: 'Growth' }, levers: { ...NEUTRAL_LEVERS, revenue_growth_bp: 1500, hire_monthly_cents: 450_000, hire_start_month: 1 } },
  // 15% fewer sales and customers paying two weeks later
  { key: 'tegenwind', label: { nl: 'Tegenwind', en: 'Headwind' }, levers: { ...NEUTRAL_LEVERS, revenue_growth_bp: -1500, customer_delay_days: 14 } },
]

export interface ScenarioResult extends Scenario {
  /** Months until the balance drops below zero; null = no shortfall within 12 months. */
  runwayMonths: number | null
  minBalance: { cents: number; date: ISODate }
  zeroDate: ISODate | null
  /** The balance at the end of the 12 months: where scenarios differ even when the lowest balance is the same day. */
  endBalance_cents: number
  /** Scenario minus base (the same input with neutral levers). */
  delta: {
    minBalance_cents: number
    /** Days the money lasts longer (+) or shorter (-); null when either of the two has no shortfall. */
    zeroDate_days: number | null
  }
}

/** Runs every scenario over the same input. Throws what buildCashForecast throws (FORECAST_INPUT, FORECAST_LEVER). */
export function compareScenarios(input: CashForecastInput, list: Scenario[] = SCENARIOS): ScenarioResult[] {
  const base = buildCashForecast(input)
  return list.map((s) => {
    const f = buildCashForecast(input, s.levers)
    return {
      ...s,
      runwayMonths: f.runwayMonths,
      minBalance: f.minBalance,
      zeroDate: f.zeroDate,
      endBalance_cents: f.months[f.months.length - 1].closing_cents,
      delta: {
        minBalance_cents: f.minBalance.cents - base.minBalance.cents,
        zeroDate_days: f.zeroDate && base.zeroDate ? daysBetween(base.zeroDate, f.zeroDate) : null,
      },
    }
  })
}
