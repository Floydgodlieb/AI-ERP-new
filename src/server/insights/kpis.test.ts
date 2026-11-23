// The tiles against the core reports, on the worked example of core/scenario.fixture.ts (figures by hand there).
import { afterAll, describe, expect, it } from 'vitest'
import { endOfMonth } from '../../shared/dates'
import { agedItems, balanceSheet, glLines, profitAndLoss } from '../core/reports'
import { quarterScenario } from '../core/scenario.fixture'
import { testDb } from '../testing'
import { kpis, type Kpi } from './kpis'

const TODAY = '2026-09-30'
process.env.HELDER_TODAY = TODAY // before the scenario is built: the tiles are computed while the tests are collected
afterAll(() => { delete process.env.HELDER_TODAY })

describe('kpis', () => {
  const s = quarterScenario()
  const { db } = s
  const k = kpis(db)
  const tiles: Kpi[] = [k.revenue, k.gross_margin, k.operating_costs, k.result, k.cash, k.receivables, k.payables, k.stock]

  it('shows this month to date exactly as the profit and loss statement does', () => {
    const pnl = profitAndLoss(db, '2026-09-01', TODAY)
    expect([k.as_of, k.from]).toEqual([TODAY, '2026-09-01'])
    expect(k.revenue.value_cents).toBe(491_00) // export 736.00 less the credit note of 245.00
    expect([k.revenue.value_cents, k.gross_margin.value_cents, k.operating_costs.value_cents, k.result.value_cents])
      .toEqual([pnl.revenue_cents, pnl.gross_margin_cents, pnl.operating_costs_cents, pnl.net_result_cents])
    expect(k.gross_margin.margin_bp).toBe(Math.round((pnl.gross_margin_cents / pnl.revenue_cents) * 10_000))
  })

  it('compares with the same days one month and one year earlier', () => {
    const [month, year] = [profitAndLoss(db, '2026-08-01', '2026-08-30'), profitAndLoss(db, '2025-09-01', '2025-09-30')]
    expect(k.revenue.prev_month_cents).toBe(1654_55)
    expect([k.revenue.prev_month_cents, k.gross_margin.prev_month_cents, k.operating_costs.prev_month_cents, k.result.prev_month_cents])
      .toEqual([month.revenue_cents, month.gross_margin_cents, month.operating_costs_cents, month.net_result_cents])
    expect([k.revenue.prev_year_cents, k.result.prev_year_cents, k.gross_margin.prev_year_bp]).toEqual([year.revenue_cents, year.net_result_cents, null])
    expect(k.cash.prev_month_cents).toBe(balanceSheet(db, '2026-08-30').groups.cash)
    expect(k.stock.prev_month_cents).toBe(balanceSheet(db, '2026-08-30').groups.inventory)
    expect(k.receivables.prev_month_cents).toBe(agedItems(db, 'sale', '2026-08-30').total.total_cents)
    expect(k.payables.prev_month_cents).toBe(agedItems(db, 'purchase', '2026-08-30').total.total_cents)
    expect(k.cash.prev_year_cents).toBe(0)
  })

  it('shows today\'s positions exactly as the balance sheet and the open items do', () => {
    const bs = balanceSheet(db, TODAY)
    const [owed, owing] = [agedItems(db, 'sale', TODAY).total, agedItems(db, 'purchase', TODAY).total]
    expect([k.cash.value_cents, k.receivables.value_cents, k.payables.value_cents, k.stock.value_cents]).toEqual([403_30, 1364_67, 1160_99, 1302_00])
    expect([k.cash.value_cents, k.stock.value_cents]).toEqual([bs.groups.cash, bs.groups.inventory])
    expect([k.receivables.value_cents, k.payables.value_cents]).toEqual([owed.total_cents, owing.total_cents])
    expect(k.receivables.overdue_cents).toBe(owed.total_cents - owed.current_cents)
    expect(k.receivables.overdue_cents).toBe(1364_67) // both open invoices are past their due date
    expect(k.payables.overdue_cents).toBe(owing.total_cents - owing.current_cents)
    expect(k.receivables.avg_days_to_pay).toBe(14) // 15 and 13 days; the invoice settled by a credit note does not count
    expect(k.charts.aged_receivables).toEqual(owed)
  })

  it('gives every tile twelve months that end in its current value and equal the reports per month', () => {
    for (const t of tiles) {
      expect(t.series).toHaveLength(12)
      expect(t.series[0].month).toBe('2025-10')
      expect(t.series[11]).toEqual({ month: '2026-09', value_cents: t.value_cents })
    }
    for (const [i, { month }] of k.revenue.series.entries()) {
      const end = month === '2026-09' ? TODAY : endOfMonth(`${month}-01`)
      const pnl = profitAndLoss(db, `${month}-01`, end)
      const bs = balanceSheet(db, end)
      expect([k.revenue.series[i].value_cents, k.gross_margin.series[i].value_cents, k.operating_costs.series[i].value_cents, k.result.series[i].value_cents])
        .toEqual([pnl.revenue_cents, pnl.gross_margin_cents, pnl.operating_costs_cents, pnl.net_result_cents])
      expect([k.cash.series[i].value_cents, k.stock.series[i].value_cents]).toEqual([bs.groups.cash, bs.groups.inventory])
      expect(k.receivables.series[i].value_cents).toBe(agedItems(db, 'sale', end).total.total_cents)
      expect(k.payables.series[i].value_cents).toBe(agedItems(db, 'purchase', end).total.total_cents)
      expect(k.charts.months[i]).toEqual({ month, revenue_cents: pnl.revenue_cents, costs_cents: pnl.revenue_cents - pnl.net_result_cents, result_cents: pnl.net_result_cents })
    }
  })

  it('explains every tile: the terms make the figure and drill into the ledger lines behind them', () => {
    for (const t of tiles) {
      const signed = t.why.terms.map((term, i) => (t.why.expression.includes(' - ') && i > 0 ? -term.value : term.value))
      expect(signed.reduce((a, b) => a + b, 0), t.key).toBe(t.value_cents)
      expect(t.why.result.value).toBe(t.value_cents)
      expect(t.why.expression.split(/ [-+] /)).toEqual(t.why.terms.map((term) => term.key))
    }
    expect(k.result.why.expression).toBe('revenue - cogs - personnel - opex - depreciation - financial - tax')
    expect(-glLines(db, k.revenue.drill!).total_cents).toBe(k.revenue.value_cents)
    expect(glLines(db, k.cash.drill!).total_cents).toBe(k.cash.value_cents)
    expect(glLines(db, k.receivables.drill!).total_cents).toBe(k.receivables.value_cents)
    expect(-glLines(db, k.payables.drill!).total_cents).toBe(k.payables.value_cents)
    expect(glLines(db, k.stock.drill!).total_cents).toBe(k.stock.value_cents)
    expect(k.gross_margin.drill).toBeNull()
    for (const term of k.result.why.terms) expect(Math.abs(glLines(db, term.drill!).total_cents), term.key).toBe(Math.abs(term.value))
    expect(k.cash.why.terms.map((t) => t.key)).toEqual(['1100'])
  })

  it('charts the cash balance per week and where the revenue came from', () => {
    expect(k.charts.cash_weeks).toHaveLength(26)
    expect(k.charts.cash_weeks[25]).toEqual({ date: TODAY, balance_cents: 403_30 })
    for (const w of k.charts.cash_weeks) expect(w.balance_cents, w.date).toBe(balanceSheet(db, w.date).groups.cash)

    const year = profitAndLoss(db, '2025-10-01', TODAY).revenue_cents
    expect(year).toBe(3050_55)
    for (const part of [k.charts.revenue_by_group, k.charts.top_customers]) expect(part.reduce((sum, p) => sum + p.value_cents, 0)).toBe(year)
    // espresso 490.00 (245.00 sold and credited); grinders 349.00 + 736.00; training 170.00 + 255.00; lines without a product 1050.55
    expect(k.charts.revenue_by_group.map((p) => [p.key, p.value_cents])).toEqual([['Apparatuur', 1085_00], ['Koffie', 490_00], ['Diensten', 425_00], ['', 1050_55]])
    expect(k.charts.revenue_by_group[3].label).toEqual({ nl: 'Overig', en: 'Other' })
    expect(k.charts.top_customers.map((p) => [p.label.nl, p.value_cents])).toEqual([['Café De Gouden Lepel', 1710_55], ['Roastery Supply Inc.', 736_00], ['Brasserie Lumière BV', 604_00]])
    const top = k.charts.top_customers[0]
    expect(-glLines(db, top.drill!).total_cents).toBe(top.value_cents)
  })

  it('takes the length of the series from the caller and answers on empty books', () => {
    expect(kpis(db, { months: 3 }).revenue.series.map((p) => p.month)).toEqual(['2026-07', '2026-08', '2026-09'])
    const empty = kpis(testDb().db)
    expect([empty.revenue.value_cents, empty.cash.value_cents, empty.gross_margin.margin_bp, empty.receivables.avg_days_to_pay]).toEqual([0, 0, null, null])
    expect([empty.charts.revenue_by_group, empty.charts.top_customers, empty.cash.why.terms]).toEqual([[], [], []])
  })
})
