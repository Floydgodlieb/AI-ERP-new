import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DomainError } from '../../shared/errors'
import { accountByRole } from '../core/ledger'
import { agedItems, balanceSheet, glLines, profitAndLoss } from '../core/reports'
import { quarterScenario } from '../core/scenario.fixture'
import { computeTaxReturn } from '../core/taxreturn'
import { all, get, type DB } from '../db'
import { QUERY_METRICS, answerQuery, type QueryAnswer } from './query'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-10-05'))
afterEach(() => void delete process.env.HELDER_TODAY)

const Q3 = { from: '2026-07-01', to: '2026-09-30' }
const YEAR = { from: '2026-01-01', to: '2026-12-31' }
const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0)
const snapshot = (db: DB) => JSON.stringify(all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
  .map((t) => [t.name, get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)!.n]))
/** What every answer promises: the formula adds up to the value, and so do the rows. */
function addsUp(a: QueryAnswer) {
  expect(sum(a.formula.map((t) => t.value)), `${a.metric} formula`).toBe(a.value)
  if (a.rows) expect(sum(a.rows.map((r) => r.value)), `${a.metric} rows`).toBe(a.value)
}

describe('answerQuery equals the reports', () => {
  it('revenue, costs, gross margin and result of a period are the profit-and-loss figures', () => {
    const { db } = quarterScenario()
    for (const period of [Q3, YEAR, { from: '2026-06-15', to: '2026-08-10' }]) {
      const pnl = profitAndLoss(db, period.from, period.to)
      const value = (metric: 'revenue' | 'costs' | 'gross_margin' | 'result') => answerQuery(db, { metric, period }).value
      expect(value('revenue')).toBe(pnl.revenue_cents)
      expect(value('costs')).toBe(pnl.operating_costs_cents)
      expect(value('gross_margin')).toBe(pnl.gross_margin_cents)
      expect(value('result')).toBe(pnl.net_result_cents)
    }
    expect(answerQuery(db, { metric: 'revenue', period: YEAR }).value).toBe(3050_55) // the worked example in scenario.fixture.ts
    expect(answerQuery(db, { metric: 'result', period: YEAR }).value).toBe(1776_56)
  })

  it('every metric adds up, with and without a breakdown', () => {
    const { db } = quarterScenario()
    for (const metric of QUERY_METRICS) {
      addsUp(answerQuery(db, { metric, period: Q3 }))
      for (const dimension of ['month', 'customer', 'supplier', 'product', 'account'] as const) addsUp(answerQuery(db, { metric, period: YEAR, dimension }))
    }
  })

  it('breaks a flow down by month, customer, product and account', () => {
    const f = quarterScenario()
    const pnl = profitAndLoss(f.db, YEAR.from, YEAR.to)
    const by = (dimension: 'month' | 'customer' | 'product' | 'account') => answerQuery(f.db, { metric: 'revenue', period: YEAR, dimension }).rows!
    expect(by('month').map((r) => [r.key, r.value])).toEqual(pnl.months.map((m) => [m.month, m.revenue_cents]))
    expect(by('account').map((r) => [r.label.nl.split(' ')[0], r.value]).sort()).toEqual(pnl.accounts.filter((a) => a.grp === 'revenue').map((a) => [a.code, a.amount_cents]).sort())
    // NL customer: S0 245 + S1 660 + S3 1050.55 - C0 245; then the US export 736 and the Belgian sale 604
    expect(by('customer').map((r) => [r.key, r.value])).toEqual([[String(f.customerNl), 1710_55], [String(f.customerUs), 736_00], [String(f.customerEu), 604_00]])
    expect(by('product').find((r) => r.key === String(f.grinder))!.value).toBe(349_00 + 736_00)
    expect(by('product').find((r) => r.key === 'none')!.value).toBe(1050_55) // advice and the book have no product
    // a row's drill-down lists exactly the lines behind it
    for (const r of [...by('customer'), ...by('month'), ...by('account')]) expect(0 - glLines(f.db, r.drill).total_cents).toBe(r.value)
    const one = answerQuery(f.db, { metric: 'revenue', period: YEAR, contact: f.customerEu })
    expect(one.value).toBe(604_00)
    expect(one.label.nl).toContain('Brasserie Lumière')
    expect(answerQuery(f.db, { metric: 'revenue', period: YEAR, item: f.training }).value).toBe(170_00 + 255_00)
  })

  it('top customers and products are revenue; top suppliers is what was bought', () => {
    const f = quarterScenario()
    const customers = answerQuery(f.db, { metric: 'top_customers', period: YEAR })
    expect(customers.value).toBe(profitAndLoss(f.db, YEAR.from, YEAR.to).revenue_cents)
    expect(customers.rows![0].key).toBe(String(f.customerNl))
    expect(answerQuery(f.db, { metric: 'top_products', period: YEAR }).rows![0].key).toBe(String(f.grinder))
    const suppliers = answerQuery(f.db, { metric: 'top_suppliers', period: YEAR })
    expect(suppliers.rows!.map((r) => [r.key, r.value])).toEqual([[String(f.supplierNl), 1400_00 + 99_99], [String(f.supplierEu), 1040_00]])
  })

  it('gross margin comes with its share of revenue, and a flow with the period before', () => {
    const { db } = quarterScenario()
    const margin = answerQuery(db, { metric: 'gross_margin', period: YEAR })
    expect(margin.value).toBe(3050_55 - 938_00)
    expect(margin.share_bp).toBe(6925) // 2112.55 / 3050.55
    expect(answerQuery(db, { metric: 'gross_margin', period: { from: '2025-01-01', to: '2025-12-31' } }).share_bp).toBeNull()
    const q3 = answerQuery(db, { metric: 'revenue', period: Q3 })
    expect(q3.compare).toEqual({ from: '2026-04-01', to: '2026-06-30', value: 245_00 })
    expect(answerQuery(db, { metric: 'revenue', period: { from: '2026-07-10', to: '2026-07-19' } }).compare).toMatchObject({ from: '2026-06-30', to: '2026-07-09' })
  })

  it('cash, receivables, payables and overdue are the balance sheet and the aged lists', () => {
    const f = quarterScenario()
    const period = { from: '2026-09-01', to: '2026-09-30' }
    const bs = balanceSheet(f.db, period.to)
    const cash = answerQuery(f.db, { metric: 'cash', period })
    expect(cash).toMatchObject({ value: bs.groups.cash, from: null, to: '2026-09-30' })
    expect(cash.value).toBe(403_30)
    expect(cash.compare).toEqual({ from: null, to: '2026-08-30', value: balanceSheet(f.db, '2026-08-30').groups.cash })
    const [owed, owing] = [agedItems(f.db, 'sale', period.to), agedItems(f.db, 'purchase', period.to)]
    const ar = answerQuery(f.db, { metric: 'receivables', period })
    expect(ar.value).toBe(owed.total.total_cents)
    expect(ar.value).toBe(1364_67)
    expect(ar.rows!.map((r) => [r.label.nl, r.value])).toEqual([['Café De Gouden Lepel', 760_67], ['Brasserie Lumière BV', 604_00]])
    expect(glLines(f.db, (ar.drill as { gl: object }).gl).total_cents).toBe(ar.value)
    expect(answerQuery(f.db, { metric: 'payables', period }).value).toBe(owing.total.total_cents)
    expect(answerQuery(f.db, { metric: 'payables', period }).value).toBe(-get<{ c: number }>(f.db, 'SELECT SUM(amount_cents) AS c FROM gl WHERE account_id = ?', accountByRole(f.db, 'ap').id)!.c)
    // S2 (due 4 Sep) and S3 (due 11 Sep) are late on 30 Sep
    const late = answerQuery(f.db, { metric: 'overdue', period })
    expect(late.value).toBe(owed.total.total_cents - owed.total.current_cents)
    expect(late.value).toBe(1364_67)
    expect(answerQuery(f.db, { metric: 'overdue', period, contact: f.customerEu }).value).toBe(604_00)
    expect(answerQuery(f.db, { metric: 'receivables', period, contact: f.supplierNl }).value).toBe(0)
  })

  it('a balance asked for a period that runs past today is the balance of today', () => {
    const { db } = quarterScenario()
    expect(answerQuery(db, { metric: 'cash', period: YEAR })).toMatchObject({ to: '2026-10-05', value: balanceSheet(db, '2026-10-05').groups.cash })
  })

  it('VAT due is the tax return of the period', () => {
    const { db } = quarterScenario()
    const vat = answerQuery(db, { metric: 'vat_due', period: Q3 })
    const ret = computeTaxReturn(db, Q3.from, Q3.to)
    expect(vat.value).toBe(ret.payable_cents)
    expect(vat.value).toBe(235_00)
    expect(vat.formula[0].value + vat.formula[1].value).toBe(ret.raw_payable_cents)
    expect(vat.drill).toEqual({ href: '/tax' })
    const q2 = answerQuery(db, { metric: 'vat_due', period: { from: '2026-04-01', to: '2026-06-30' } })
    expect(q2).toMatchObject({ value: -104_00, label: { nl: 'Btw die je terugkrijgt' } })
    expect(vat.compare!.value).toBe(-104_00)
  })

  it('stock value is the stock on the balance sheet; units sold count credit notes back', () => {
    const f = quarterScenario()
    const stock = answerQuery(f.db, { metric: 'stock_value', period: YEAR })
    expect(stock.value).toBe(balanceSheet(f.db, '2026-10-05').groups.inventory)
    expect(stock.value).toBe(1302_00)
    expect(stock.rows!.map((r) => [r.key, r.value])).toEqual([[String(f.espresso), 1092_00], [String(f.grinder), 210_00]])
    expect(answerQuery(f.db, { metric: 'stock_value', period: YEAR, item: f.grinder }).value).toBe(210_00)
    expect(answerQuery(f.db, { metric: 'stock_on_hand', period: YEAR, item: f.espresso })).toMatchObject({ value: 78_000, unit: 'milli' }) // 100 - 10 - 20 + 10 - 2
    const sold = answerQuery(f.db, { metric: 'units_sold', period: YEAR })
    expect(sold.rows!.find((r) => r.key === String(f.espresso))!.value).toBe(20_000) // 10 + 20 - 10 credited
    expect(answerQuery(f.db, { metric: 'units_sold', period: Q3, item: f.grinder })).toMatchObject({ value: 3_000, unit: 'milli' })
    expect(answerQuery(f.db, { metric: 'units_sold', period: YEAR, item: f.grinder, contact: f.customerUs }).value).toBe(2_000)
  })

  it('keeps ten rows and puts the rest in "other"', () => {
    const { db } = quarterScenario()
    const rows = answerQuery(db, { metric: 'result', period: YEAR, dimension: 'account' }).rows!
    expect(rows.length).toBeLessThanOrEqual(11)
    expect(rows.slice(0, -1).every((r, i, a) => i === 0 || a[i - 1].value >= r.value)).toBe(true)
  })

  it('reads only, and refuses a bad period or an unknown contact or product', () => {
    const { db } = quarterScenario()
    const before = snapshot(db)
    for (const metric of QUERY_METRICS) answerQuery(db, { metric, period: YEAR, dimension: 'customer' })
    expect(snapshot(db)).toBe(before)
    const code = (fn: () => unknown) => { try { fn() } catch (e) { return (e as DomainError).code } }
    expect(code(() => answerQuery(db, { metric: 'revenue', period: { from: '2026-09-30', to: '2026-07-01' } }))).toBe('INVALID_PERIOD')
    expect(code(() => answerQuery(db, { metric: 'revenue', period: { from: "2026-01-01' OR 1=1 --", to: '2026-12-31' } }))).toBe('INVALID_PERIOD')
    expect(code(() => answerQuery(db, { metric: 'revenue', period: YEAR, contact: 9999 }))).toBe('NOT_FOUND')
    expect(code(() => answerQuery(db, { metric: 'units_sold', period: YEAR, item: 9999 }))).toBe('NOT_FOUND')
  })
})
