// cashForecastInput on the year of overview.fixture.ts: every figure ties to the books.
import { afterAll, describe, expect, it } from 'vitest'
import { buildCashForecast } from '../../shared/forecast'
import { createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { agedItems, balanceSheet, profitAndLoss } from '../core/reports'
import { computeTaxReturn, upcomingTaxObligations } from '../core/taxreturn'
import { packOf } from '../core/company'
import { testDb } from '../testing'
import { cashForecastInput } from './forecastInput'
import { shopYear, TODAY, undone } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

const sum = (xs: { amount_cents: number }[]) => xs.reduce((s, x) => s + x.amount_cents, 0)

describe('cashForecastInput', () => {
  const s = shopYear()
  const { db } = s
  const input = cashForecastInput(db, TODAY)

  it('reads only', () => {
    const changes = () => db.prepare('SELECT total_changes() AS n').get()
    const before = changes()
    cashForecastInput(db, TODAY)
    cashForecastInput(db, '2026-06-30')
    expect(changes()).toEqual(before)
  })

  it('opening cash is the bank balance in the ledger', () => {
    expect(input.opening_cash_cents).toBe(balanceSheet(db, TODAY).groups.cash)
    expect(input.opening_cash_cents).toBeGreaterThan(0)
  })

  it('open items add up to the aged receivables and payables', () => {
    expect(sum(input.receivables)).toBe(agedItems(db, 'sale', TODAY).total.total_cents)
    expect(sum(input.payables)).toBe(agedItems(db, 'purchase', TODAY).total.total_cents)
    expect(input.receivables.length).toBeGreaterThan(0)
    expect(input.on_order_cents).toBe(0)
    expect(input.receivables[0]).toMatchObject({ type: 'invoice', contact: 'Café De Gouden Lepel', href: expect.stringMatching(/^\/sales\/\d+$/) })
  })

  it('history is the profit and loss of every complete month, ending with last month', () => {
    const pnl = profitAndLoss(db, '2026-01-01', '2026-09-30')
    expect(input.history_months).toEqual(pnl.months.map((m) => m.month))
    expect(input.history_months.at(-1)).toBe('2026-09')
    expect(input.history).toEqual(pnl.months.map((m) => ({ revenue_cents: m.revenue_cents, cost_of_sales_cents: m.cost_of_sales_cents, operating_costs_cents: m.operating_costs_cents })))
    const mtd = profitAndLoss(db, '2026-10-01', TODAY)
    expect(input.month_to_date).toEqual({ revenue_cents: mtd.revenue_cents, cost_of_sales_cents: mtd.cost_of_sales_cents, operating_costs_cents: mtd.operating_costs_cents })
  })

  it('expects payment by each contact’s own habit', () => {
    // the café pays 20 days after the invoice on 30 days terms: 10 days early
    const cafe = input.receivables.filter((r) => r.contact_id === s.customerNl)
    expect(cafe.length).toBeGreaterThan(0)
    for (const r of cafe) expect(r.expected_date).toBe(r.due_date < '2026-10-29' ? '2026-10-26' : new Date(Date.parse(r.due_date) - 10 * 86_400_000).toISOString().slice(0, 10))
    expect(input.params.dso_days).toBe(20)
    expect(input.params.dpo_days).toBe(14)
    expect(input.params.receivables_late_days).toBeGreaterThanOrEqual(0)
  })

  it('finds the recurring costs, not the goods bought for resale', () => {
    const byLabel = Object.fromEntries(input.recurring.map((r) => [r.label, r]))
    expect(Object.keys(byLabel).sort()).toEqual(['Belkabel Telecom', 'Pakhuis Zeven Verhuur B.V.', 'Windkracht Elf Energie B.V.'])
    expect(byLabel['Pakhuis Zeven Verhuur B.V.']).toMatchObject({ contact: 'Pakhuis Zeven Verhuur B.V.', amount_cents: 1200_00, interval: 'monthly' })
    expect(byLabel['Belkabel Telecom']).toMatchObject({ contact: null, amount_cents: 60_50, interval: 'monthly', next_date: '2026-10-26' }) // the 25th is a Sunday
  })

  it('takes tax from the core: open obligations and the estimate of the tax on profit', () => {
    const vat = upcomingTaxObligations(db).filter((o) => o.amount_cents)
    const pnl = profitAndLoss(db, '2026-01-01', TODAY)
    const profitTax = packOf(db).corporateTax!(pnl.net_result_cents + pnl.groups.tax, 'bv')
    expect(input.taxes.map(({ label: _, ...t }) => t)).toEqual([
      ...vat.map((o) => ({ date: o.due_date, amount_cents: o.amount_cents, certainty: o.status === 'filed' ? 'known' : 'estimated' })),
      { date: packOf(db).taxReturn.dueDate('2026-12-31', 'year'), amount_cents: profitTax, certainty: 'estimated' },
    ])
    expect(vat.length).toBe(1) // Q1-Q3 are filed and paid: only the running quarter
    expect(profitTax).toBeGreaterThan(0)
  })

  it('params come from the last twelve months', () => {
    const p = input.params
    const pnl = profitAndLoss(db, '2026-01-01', '2026-09-30')
    expect(p.vat_period_months).toBe(3)
    expect(p.gross_margin_bp).toBe(Math.round((pnl.gross_margin_cents * 10_000) / pnl.revenue_cents))
    expect(p.vat_on_sales_bp).toBeGreaterThan(800) // mostly 9%, some 21% and some 0%
    expect(p.vat_on_sales_bp).toBeLessThan(1100)
    expect(p.largest_customer_share_bp).toBeGreaterThan(9000) // the café
    expect(p.vat_on_costs_bp).toBeGreaterThan(0)
  })

  it('counts a purchase order on order as money still to pay', () => {
    undone(db, () => {
      const po = createPurchaseOrder(db, { supplier_id: s.supplierNl, order_date: '2026-10-12', expected_date: '2026-10-22', lines: [{ item_id: s.espresso, qty_milli: 100_000 }] })
      expect(cashForecastInput(db, TODAY).on_order_cents).toBe(0) // a draft is not a commitment
      setPurchaseOrderStatus(db, po.order.id, 'ordered')
      const i = cashForecastInput(db, TODAY)
      expect(i.on_order_cents).toBe(1400_00)
      expect(i.payables.at(-1)).toMatchObject({ type: 'purchase_order', id: po.order.id, amount_cents: 1400_00, due_date: '2026-11-21', contact: 'Branderij Van Dijk B.V.' })
      expect(sum(i.payables) - i.on_order_cents).toBe(agedItems(db, 'purchase', TODAY).total.total_cents)
    })
  })

  it('looks back: the books as they stood on an earlier day', () => {
    const june = cashForecastInput(db, '2026-06-30')
    expect(june.opening_cash_cents).toBe(balanceSheet(db, '2026-06-30').groups.cash)
    expect(sum(june.receivables)).toBe(agedItems(db, 'sale', '2026-06-30').total.total_cents)
    expect(sum(june.payables)).toBe(agedItems(db, 'purchase', '2026-06-30').total.total_cents)
    expect(june.history_months).toEqual(['2026-01', '2026-02', '2026-03', '2026-04', '2026-05'])
    // Q1 was paid in April: on 30 June only the second quarter is owed, on 10 July it is a known amount due at the end of the month
    const q2 = computeTaxReturn(db, '2026-04-01', '2026-06-30').raw_payable_cents
    expect(june.taxes[0]).toMatchObject({ date: '2026-07-31', amount_cents: q2, certainty: 'estimated' })
    const july = cashForecastInput(db, '2026-07-10').taxes
    expect(july).toMatchObject([
      { date: '2026-07-31', certainty: 'known', amount_cents: computeTaxReturn(db, '2026-04-01', '2026-06-30').payable_cents }, // as filed, in whole euros
      { date: '2026-10-31', certainty: 'estimated', amount_cents: computeTaxReturn(db, '2026-07-01', '2026-07-10').raw_payable_cents },
      { certainty: 'estimated' }, // tax on profit
    ])
  })

  it('feeds the engine as it is', () => {
    const f = buildCashForecast(input)
    expect(f.months).toHaveLength(12)
    expect(f.weeks[0].closing_cents).toBe(input.opening_cash_cents + f.weeks[0].inflow_cents - f.weeks[0].outflow_cents)
  })
})

describe('cashForecastInput, edge cases', () => {
  it('never expects an overdue invoice in the past', () => {
    const { db, customerEu } = shopYear(true) // the brasserie did not pay the training of 15 August
    const input = cashForecastInput(db, TODAY)
    const late = input.receivables.filter((r) => r.contact_id === customerEu && r.due_date < TODAY)
    expect(late).toHaveLength(1)
    expect(late[0].expected_date).toBe('2026-10-26')
    for (const o of [...input.receivables, ...input.payables]) expect(o.expected_date >= TODAY).toBe(true)
    // Q2 is filed and not paid, Q3 is not filed
    expect(input.taxes.slice(0, 2).map((t) => t.certainty)).toEqual(['known', 'estimated'])
  })

  it('a company without a single booking gives an empty, valid input', () => {
    const { db } = testDb()
    const input = cashForecastInput(db, TODAY)
    expect(input).toMatchObject({ opening_cash_cents: 0, history: [], receivables: [], payables: [], recurring: [], taxes: [], on_order_cents: 0 })
    expect(input.params).toMatchObject({ dso_days: 30, dpo_days: 30, gross_margin_bp: 0, vat_on_sales_bp: 0 })
    const f = buildCashForecast(input)
    expect(f.minBalance.cents).toBe(0)
    expect(f.zeroDate).toBeNull()
  })
})
