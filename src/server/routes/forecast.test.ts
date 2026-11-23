// /api/forecast on a coffee wholesaler with a steady trade: 14 complete months for the main tests, 2 months and none for the rough ones.
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { addDays, addMonths } from '../../shared/dates'
import { NEUTRAL_LEVERS, SCENARIOS, type Levers } from '../../shared/forecast'
import { createApp } from '../app'
import { createInvoice, postInvoice } from '../core/documents'
import { importBankTransactions, reconcile } from '../core/bank'
import { createContact } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { cashOn } from '../insights/forecastInput'
import { cashView, type CashView, type ScenarioList } from './forecast'
import type { ItemDemand } from '../insights/demandInput'

const TODAY = '2026-11-16'
beforeEach(() => void (process.env.HELDER_TODAY = TODAY))
afterAll(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }
function client(db: DB, headers: Record<string, string> = HEADERS) {
  const app = createApp({ db })
  return async <T = unknown>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/forecast${path}`, { method, headers, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as T }
  }
}
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))

/**
 * From `start` (the first of a month) to TODAY: 20,000 capital; on the 1st rent 1,200 (paid after 7 days); on the 2nd
 * 280 kg espresso bought at 14.00 + 9% (paid after 14 days); every Monday 60 kg sold at 24.50 + 9% (paid after 20 days).
 * Margin 43%, customers pay in 20 days, suppliers are paid in 14: growth costs money before it brings money in.
 */
function wholesaler(start: string) {
  const f = testDb()
  const { db } = f
  const landlord = createContact(db, { kind: 'supplier', name: 'Pakhuis Zeven Verhuur B.V.' }).id
  const events: { date: string; run: () => void }[] = []
  const on = (date: string, run: () => void) => void (date <= TODAY && events.push({ date, run }))
  const doc = (date: string, input: Omit<Parameters<typeof createInvoice>[1], 'issue_date'>, paidAfter: number) => {
    let inv: { id: number; gross_fc: number }
    on(date, () => void (inv = postInvoice(db, createInvoice(db, { ...input, issue_date: date }).invoice.id).invoice))
    on(addDays(date, paidAfter), () => void recordPayment(db, { invoice_id: inv.id, date: addDays(date, paidAfter), bank_account_id: f.bank, amount_fc: inv.gross_fc }))
  }
  on(start, () => {
    importBankTransactions(db, [{ bank_account_id: f.bank, date: start, amount_cents: 20_000_00, counterparty_name: 'Storting aandelenkapitaal', description: 'Kapitaal' }])
    reconcile(db, { bank_tx_id: 1, allocations: [{ type: 'account', account_id: accountId(db, '0800'), amount_cents: 20_000_00 }] })
  })
  for (let m = start, n = 1; m <= TODAY; m = addMonths(m, 1), n++) {
    doc(m, { kind: 'purchase', contact_id: landlord, external_ref: `HUUR-${n}`,
      lines: [{ description: 'Huur bedrijfsruimte', qty_milli: 1000, unit_price_fc: 1200_00, tax_code_id: taxCodeId(db, 'NL-P-0'), account_id: accountId(db, '4100') }] }, 7)
    doc(addDays(m, 1), { kind: 'purchase', contact_id: f.supplierNl, external_ref: `VD-${n}`,
      lines: [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 280_000, unit_price_fc: 14_00, tax_code_id: taxCodeId(db, 'NL-P-9') }] }, 14)
  }
  let monday = addDays(start, 2)
  while (new Date(monday).getUTCDay() !== 1) monday = addDays(monday, 1)
  for (; monday < TODAY; monday = addDays(monday, 7))
    doc(monday, { kind: 'sale', contact_id: f.customerNl, lines: [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 60_000, unit_price_fc: 24_50, tax_code_id: taxCodeId(db, 'NL-S-9') }] }, 20)
  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  for (const e of events) e.run()
  return f
}

const total = (v: CashView, pick: (b: CashView['months'][number]) => number) => v.months.reduce((s, b) => s + pick(b), 0)

describe('/api/forecast/cash', () => {
  const s = wholesaler('2025-09-01')
  const { db } = s
  const call = client(db)
  const whatIf = async (levers: Partial<Levers>) => (await call<CashView>('POST', '/cash', { levers })).body
  let base: CashView

  it('GET /cash gives the whole screen in one call, in under half a second, without writing', async () => {
    await call('GET', '/cash') // the first call also compiles the statements
    const changes = () => db.prepare('SELECT total_changes() AS n').get()
    const before = changes()
    const start = performance.now()
    const res = await call<CashView>('GET', '/cash')
    expect(performance.now() - start).toBeLessThan(500)
    expect(changes()).toEqual(before)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(json(cashView(db, NEUTRAL_LEVERS, 'basis')))
    base = res.body
    expect(base).toMatchObject({ as_of: TODAY, scenario: 'basis', levers: NEUTRAL_LEVERS, opening_cash_cents: cashOn(db, TODAY) })
    expect(base.quality).toMatchObject({ level: 'good', history_months: 14 })
    expect(base.quality.note.nl).toContain('14 maanden')
  })

  it('weeks and months are the same forecast: balance, band, known and projected parts', () => {
    expect(base.weeks).toHaveLength(13)
    expect(base.months).toHaveLength(12)
    for (const buckets of [base.weeks, base.months]) {
      let balance = base.opening_cash_cents
      for (const b of buckets) {
        balance += b.inflow_cents - b.outflow_cents
        expect(b.closing_cents).toBe(balance)
        expect(b.lower_cents).toBeLessThanOrEqual(b.closing_cents)
        expect(b.upper_cents).toBeGreaterThanOrEqual(b.closing_cents)
      }
    }
    expect(base.weeks[0].from).toBe(TODAY)
    expect(base.months[0]).toMatchObject({ label: '2026-11', from: TODAY, to: '2026-11-30' })
    // the three invoices of the last weeks are known money; the sales after that are projected
    expect(base.weeks[0].inflows.receivables.known_cents + base.weeks[1].inflows.receivables.known_cents + base.weeks[2].inflows.receivables.known_cents)
      .toBe(base.input.receivables.reduce((n, r) => n + r.amount_cents, 0))
    expect(base.months[3].inflows.sales.projected_cents).toBeGreaterThan(0)
    expect(base.min_balance.cents).toBe(Math.min(base.min_balance.cents, ...base.months.map((b) => b.closing_cents)))
    expect(base.zero_date).toBeNull()
    expect(base.runway_months).toBeNull()
    expect(base.explain.drivers.terms.length).toBeGreaterThan(0)
  })

  it('names the largest flows of every period, with the documents behind the known ones', () => {
    for (const b of [...base.weeks, ...base.months]) {
      expect(b.drivers.length).toBeLessThanOrEqual(3)
      expect(b.drivers.map((d) => d.cents)).toEqual(b.drivers.map((d) => d.cents).sort((x, y) => y - x))
      for (const d of b.drivers) {
        expect(d.cents).toBe(d.known_cents + d.projected_cents)
        expect(d.cents).toBe((d.direction === 'in' ? b.inflows : b.outflows)[d.category as never]['known_cents'] + (d.direction === 'in' ? b.inflows : b.outflows)[d.category as never]['projected_cents'])
        expect(d.label.nl).toBeTruthy()
      }
    }
    const received = base.weeks[0].drivers.find((d) => d.category === 'receivables')!
    expect(received.items).toHaveLength(1)
    expect(received.items[0]).toMatchObject({ amount_cents: received.known_cents, href: expect.stringMatching(/^\/sales\/\d+$/), label: expect.stringContaining('Café De Gouden Lepel') })
    const tax = base.months.flatMap((b) => b.drivers).find((d) => d.category === 'tax' && d.items.length)!
    expect(tax.items[0]).toMatchObject({ href: '/tax', label: { nl: expect.stringContaining('Btw') } })
  })

  it('puts the named scenarios side by side', async () => {
    expect(base.scenarios.map((x) => x.key)).toEqual(['basis', 'groei', 'tegenwind'])
    expect(base.scenarios[0]).toMatchObject({ minBalance: base.min_balance, zeroDate: base.zero_date, runwayMonths: base.runway_months, delta: { minBalance_cents: 0 } })
    const growth = (await call<CashView>('GET', '/cash?scenario=groei')).body
    expect(growth).toMatchObject({ scenario: 'groei', levers: SCENARIOS[1].levers, min_balance: base.scenarios[1].minBalance })
    expect(growth.scenarios).toEqual(base.scenarios)
    expect((await call('GET', '/cash?scenario=jackpot')).status).toBe(400)
  })

  it('tests the method on the company’s own last months', () => {
    const { backtest } = base
    expect(backtest.months.map((m) => m.month)).toEqual(['2026-08', '2026-09', '2026-10'])
    for (const m of backtest.months) {
      expect(m.actual_cents).toBe(cashOn(db, addDays(addMonths(`${m.month}-01`, 1), -1)))
      expect(m.error_cents).toBe(m.predicted_cents - m.actual_cents)
    }
    expect(backtest.mean_abs_error_cents).toBe(Math.round(backtest.months.reduce((n, m) => n + Math.abs(m.error_cents), 0) / 3))
    // a trade this steady is predicted a month ahead to within a week of sales
    expect(backtest.mean_abs_error_cents!).toBeLessThan(1700_00)
    expect(backtest.sentence.nl).toMatch(/^Getest op je eigen cijfers: voor de laatste 3 maanden zat de prognose van een maand vooruit er gemiddeld €\s[\d.]+ naast\.$/)
    expect(backtest.sentence.en).toContain('over the last 3 months')
    expect(backtest.revenue_wape).not.toBeNull()
  })

  it('levers move the forecast the right way', async () => {
    const end = (v: CashView) => v.months[11].closing_cents

    const hire = await whatIf({ hire_monthly_cents: 300_000, hire_start_month: 1 })
    expect(hire.scenario).toBe('custom')
    expect(end(hire)).toBe(end(base) - 11 * 300_000)
    expect(hire.min_balance.cents).toBeLessThan(base.min_balance.cents)
    expect(hire.months[0].closing_cents).toBe(base.months[0].closing_cents)

    const invest = await whatIf({ investment_cents: 1_000_000, investment_month: 2 })
    expect(invest.months[1].closing_cents).toBe(base.months[1].closing_cents)
    expect(invest.months[2].closing_cents).toBeLessThan(base.months[2].closing_cents)
    expect(invest.months[2].outflows.investment.projected_cents).toBeGreaterThanOrEqual(1_000_000)

    // customers paying a month later: the open invoices move out of the first weeks, and every week ends lower or equal
    const late = await whatIf({ customer_delay_days: 30 })
    expect(late.weeks[0].inflows.receivables.known_cents).toBe(0)
    late.weeks.forEach((w, i) => expect(w.closing_cents).toBeLessThanOrEqual(base.weeks[i].closing_cents))
    expect(late.weeks[0].drivers.find((d) => d.category === 'receivables')).toBeUndefined()
    // the documents listed under a driver are the ones the engine put in that week
    const shifted = late.weeks.flatMap((w) => w.drivers).filter((d) => d.category === 'receivables')
    expect(shifted.length).toBeGreaterThan(0)
    for (const d of shifted) expect(d.items.reduce((n, i) => n + i.amount_cents, 0)).toBe(d.known_cents)

    // more sales always bring in more from customers; whether cash rises depends on who is paid first
    const sales = (v: CashView) => total(v, (b) => b.inflows.sales.projected_cents)
    const more = await whatIf({ revenue_growth_bp: 2000 })
    const less = await whatIf({ revenue_growth_bp: -2000 })
    expect(sales(more)).toBeGreaterThan(sales(base))
    expect(sales(less)).toBeLessThan(sales(base))
    expect(total(more, (b) => b.outflows.cost_of_sales.projected_cents)).toBeGreaterThan(total(base, (b) => b.outflows.cost_of_sales.projected_cents))
    expect(end(more)).toBeGreaterThan(end(base)) // at 43% margin a year of extra sales pays for itself
    expect(end(less)).toBeLessThan(end(base))

    const price = await whatIf({ price_change_bp: 500 })
    expect(end(price)).toBeGreaterThan(end(base))
    expect(total(price, (b) => b.outflows.cost_of_sales.projected_cents)).toBe(total(base, (b) => b.outflows.cost_of_sales.projected_cents))

    const lost = await whatIf({ lose_largest_customer: true }) // the café is the only customer
    expect(sales(lost)).toBe(0)
    expect(end(lost)).toBeLessThan(end(base))
    expect(lost.zero_date).toBeNull() // the rent alone does not empty the account within a year

    const staff = await whatIf({ hire_monthly_cents: 1_500_000 })
    expect(staff.zero_date! > TODAY).toBe(true)
    expect(staff.min_balance.cents).toBeLessThan(0)
    expect(staff.runway_months).toBeGreaterThan(0)
    expect(staff.scenarios).toEqual(base.scenarios) // the named scenarios do not move with own levers

    expect(await whatIf({})).toEqual({ ...base, scenario: 'custom' })
  })

  it('refuses absurd levers and foreign requests', async () => {
    for (const levers of [
      { revenue_growth_bp: 999_999 }, { revenue_growth_bp: -5001 }, { revenue_growth_bp: 12.5 }, { revenue_growth_bp: '10' }, { customer_delay_days: 400 },
      { hire_monthly_cents: -1 }, { hire_start_month: 12 }, { investment_cents: 1e15 }, { lose_largest_customer: 'yes' }, { magic: 1 },
    ]) {
      const res = await call<{ error: { code: string } }>('POST', '/cash', { levers })
      expect([JSON.stringify(levers), res.status, res.body.error.code]).toEqual([JSON.stringify(levers), 400, 'INVALID_INPUT'])
    }
    expect((await call('POST', '/cash', {})).status).toBe(400)
    expect((await call('POST', '/cash', { levers: {}, as_of: '2020-01-01' })).status).toBe(400)
    expect((await call('POST', '/cash', '{ not json')).status).toBe(400)
    expect((await client(db, { host: 'localhost' })('POST', '/cash', { levers: {} })).status).toBe(403)
  })

  it('GET /scenarios gives the named scenarios and the slider bounds', async () => {
    const res = await call<ScenarioList>('GET', '/scenarios')
    expect(res.status).toBe(200)
    expect(res.body.scenarios.map((x) => [x.key, x.label.nl])).toEqual([['basis', 'Basis'], ['groei', 'Groei'], ['tegenwind', 'Tegenwind']])
    expect(res.body.neutral).toEqual(NEUTRAL_LEVERS)
    expect(res.body.ranges.revenue_growth_bp).toEqual({ min: -5000, max: 5000, step: 100 })
    expect(res.body.labels.lose_largest_customer.nl).toBeTruthy()
    expect(res.body.categories.receivables.en).toBeTruthy()
  })

  it('GET /demand lists the stock items, GET /demand/:itemId one of them', async () => {
    const list = await call<ItemDemand[]>('GET', '/demand')
    expect(list.status).toBe(200)
    expect(list.body.map((d) => d.item.sku)).toEqual(['ESP-1KG', 'DEC-1KG', 'GRND-01'])
    const one = await call<ItemDemand>('GET', `/demand/${s.espresso}`)
    expect(one.status).toBe(200)
    expect(one.body).toEqual(list.body[0])
    expect(one.body.history).toHaveLength(52)
    expect(one.body.sold_milli).toBe(52 * 60_000)
    expect(one.body.demand.daily_milli).toBe(8571)
    expect(one.body.advice.explain.suggested.terms.length).toBeGreaterThan(0)
    expect((await call('GET', `/demand/${s.training}`)).status).toBe(404)
    expect((await call('GET', '/demand/9999')).status).toBe(404)
    expect((await call('GET', '/demand/espresso')).status).toBe(400)
  })
})

describe('/api/forecast/cash with little history', () => {
  it('a company with two months of history gets a forecast that says it is rough', async () => {
    const res = await client(wholesaler('2026-09-01').db)<CashView>('GET', '/cash')
    expect(res.status).toBe(200)
    expect(res.body.quality).toEqual({ level: 'rough', history_months: 2, note: {
      nl: 'Ruwe schatting: er is pas 2 maanden historie. Zie het als richtlijn.', en: 'Rough estimate: there is only 2 months of history. Treat it as a guide.' } })
    expect(res.body.months).toHaveLength(12)
    expect(res.body.backtest.months.map((m) => m.month)).toEqual(['2026-10'])
    expect(res.body.backtest.sentence.nl).toContain('voor vorige maand')
  })

  it('an empty company gets an empty forecast that says so', async () => {
    const call = client(testDb().db)
    const res = await call<CashView>('GET', '/cash')
    expect(res.status).toBe(200)
    expect(res.body.quality.level).toBe('rough')
    expect(res.body.quality.note.nl).toContain('nog geen volledige maand')
    expect(res.body.months.every((b) => b.closing_cents === 0 && b.drivers.length === 0)).toBe(true)
    expect(res.body.backtest).toMatchObject({ months: [], mean_abs_error_cents: null, sentence: { nl: expect.stringContaining('te weinig historie') } })
    expect((await call<CashView>('POST', '/cash', { levers: { hire_monthly_cents: 100_000 } })).body.zero_date).not.toBeNull()
    expect((await call<ItemDemand[]>('GET', '/demand')).body.every((d) => d.demand.class === 'none' && !d.reorder)).toBe(true)
  })
})
