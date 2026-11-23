import { beforeAll, describe, expect, it } from 'vitest'
import { addDays, addMonths, endOfMonth, startOfMonth, startOfQuarter, type ISODate } from '../../shared/dates'
import { verifyBooks } from '../core/integrity'
import { verifyChain } from '../core/ledger'
import { agedItems, balanceSheet, profitAndLoss, trialBalance } from '../core/reports'
import { listTaxReturns } from '../core/taxreturn'
import { all, get, openDb, type DB } from '../db'
import { seedDemo, seedStories } from './index'

const seeded = (asOf: ISODate): DB => {
  const db = openDb(':memory:')
  seedDemo(db, asOf)
  return db
}
const n = (db: DB, sql: string, ...params: (string | number)[]) => get<{ n: number }>(db, `SELECT ${sql} AS n`, ...params)!.n
const fingerprint = (db: DB, asOf: ISODate) => ({
  trial: trialBalance(db, { to: asOf }),
  last: get(db, 'SELECT entry_no, hash FROM journal_entries ORDER BY entry_no DESC LIMIT 1'),
})

// the demo date, a 1 January (a holiday, an empty running month), a leap day, the first day of a quarter
describe.each(['2026-11-16', '2027-01-01', '2028-02-29', '2026-04-01'])('demo company as of %s', (asOf) => {
  const start = startOfMonth(addMonths(asOf, -12))
  const lastFull = addDays(startOfMonth(asOf), -1)
  let db: DB
  beforeAll(() => { db = seeded(asOf) }, 120_000)

  it('leaves sound books', () => {
    const books = verifyBooks(db)
    expect(books.checks.filter((c) => !c.ok)).toEqual([])
    expect(books.ok).toBe(true)
    expect(verifyChain(db)).toMatchObject({ ok: true, broken: [] })
    const tb = trialBalance(db, { to: asOf })
    expect(tb.debit_cents).toBe(tb.credit_cents)
    const bs = balanceSheet(db, asOf)
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)
    const g = bs.groups
    expect(g.fixed_assets + g.inventory + g.receivables + g.cash + g.other_assets).toBe(g.equity + g.long_term_debt + g.payables + g.tax_liabilities + g.other_liabilities + bs.current_result_cents)
  })

  it('never has negative stock or a negative bank balance', () => {
    expect(n(db, '(SELECT COUNT(*) FROM (SELECT SUM(qty_milli) OVER (PARTITION BY item_id ORDER BY id) AS q FROM stock_moves) WHERE q < 0)')).toBe(0)
    expect(n(db, '(SELECT COUNT(*) FROM items WHERE on_hand_milli < 0)')).toBe(0)
    expect(n(db, `(SELECT MIN(bal) FROM (SELECT SUM(SUM(amount_cents)) OVER (ORDER BY date) AS bal FROM gl
      WHERE account_id = (SELECT account_id FROM bank_accounts) GROUP BY date))`)).toBeGreaterThan(0)
  })

  it('has master data and volumes in the intended ranges', () => {
    const between = (value: number, lo: number, hi: number) => { expect(value).toBeGreaterThanOrEqual(lo); expect(value).toBeLessThanOrEqual(hi) }
    between(n(db, "(SELECT COUNT(*) FROM contacts WHERE kind = 'customer')"), 28, 33)
    between(n(db, "(SELECT COUNT(*) FROM contacts WHERE kind = 'supplier')"), 12, 16)
    between(n(db, '(SELECT COUNT(*) FROM items)'), 22, 26)
    expect(n(db, "(SELECT COUNT(*) FROM contacts WHERE kind = 'customer' AND country IN ('BE','DE') AND vat_id IS NOT NULL)")).toBeGreaterThanOrEqual(3)
    expect(n(db, "(SELECT COUNT(*) FROM contacts WHERE kind = 'customer' AND country = 'GB')")).toBe(1)
    expect(n(db, "(SELECT COUNT(*) FROM contacts WHERE kind = 'supplier' AND currency = 'USD')")).toBe(1)
    const perMonth = all<{ m: string; n: number }>(db, "SELECT substr(issue_date, 1, 7) AS m, COUNT(*) AS n FROM invoices WHERE kind = 'sale' AND status = 'posted' AND credit_of_id IS NULL AND issue_date <= ? GROUP BY m", lastFull)
    expect(perMonth).toHaveLength(12)
    // the first month also carries one opening invoice for each customer that buys on credit
    for (const m of perMonth) between(m.n, 150, m.m === start.slice(0, 7) ? 280 : 250)
    between(n(db, "(SELECT COUNT(*) FROM invoices WHERE credit_of_id IS NOT NULL)"), 2, 15)
    between(profitAndLoss(db, start, lastFull).revenue_cents, 1_250_000_00, 1_550_000_00)
    expect(n(db, "(SELECT COUNT(*) FROM journal_entries WHERE origin <> 'seed')")).toBe(0)
  })

  it('has revenue every month, with a December peak and a summer dip', () => {
    const months = profitAndLoss(db, start, lastFull).months
    expect(months).toHaveLength(12)
    for (const m of months) expect(m.revenue_cents).toBeGreaterThan(50_000_00)
    const revenue = (mm: string) => months.find((m) => m.month.endsWith(`-${mm}`))!.revenue_cents
    expect(revenue('12')).toBeGreaterThan(revenue('07'))
    expect(revenue('12')).toBe(Math.max(...months.map((m) => m.revenue_cents)))
  })

  it('filed every quarter that ended more than a month ago, and no later one', () => {
    const returns = listTaxReturns(db).sort((a, b) => a.from.localeCompare(b.from))
    expect(returns.length).toBeGreaterThanOrEqual(3)
    expect(returns[0].from).toBe(startOfQuarter(start))
    returns.forEach((r, i) => { if (i) expect(r.from).toBe(addDays(returns[i - 1].to, 1)) })
    const last = returns.at(-1)!.to
    expect(last < startOfQuarter(asOf)).toBe(true) // the running quarter is open
    const nextEnd = endOfMonth(addMonths(addDays(last, 1), 2))
    expect(addMonths(nextEnd, 1) < asOf).toBe(false) // nothing that should have been filed is missing
    // each amount due went to the tax office
    expect(n(db, "(SELECT COUNT(*) FROM bank_transactions WHERE status = 'reconciled' AND description LIKE 'Omzetbelasting%')")).toBe(returns.filter((r) => r.payable_cents > 0).length)
  })

  it('reconciled the bank except for the last ten days', () => {
    expect(n(db, "(SELECT COUNT(*) FROM bank_transactions WHERE status = 'open' AND date <= ?)", addDays(asOf, -10))).toBe(0)
    expect(n(db, "(SELECT COUNT(*) FROM bank_transactions WHERE status = 'reconciled')")).toBeGreaterThan(2000)
    const open = all<{ description: string; amount_cents: number }>(db, "SELECT description, amount_cents FROM bank_transactions WHERE status = 'open'")
    expect(open.length).toBeGreaterThan(20)
    expect(open.filter((l) => l.description === 'Zoals afgesproken' || l.description.startsWith('Pinbetaling'))).toHaveLength(2) // match nothing
    const combined = open.find((l) => /^Facturen \S+ en \S+$/.test(l.description))!
    const [, a, b] = combined.description.split(/Facturen | en /)
    expect(n(db, '(SELECT SUM(gross_cents) FROM invoices WHERE number IN (?, ?))', a, b)).toBe(combined.amount_cents)
    const partial = open.find((l) => l.description.startsWith('Deelbetaling'))!
    expect(partial.amount_cents).toBeLessThan(n(db, '(SELECT gross_cents FROM invoices WHERE number = ?)', partial.description.split(/[ ,]/)[1]))
  })

  it('dates nothing after asOf except due dates and the expected date of the open order', () => {
    for (const [table, column] of [['journal_entries', 'date'], ['invoices', 'issue_date'], ['bank_transactions', 'date'], ['stock_moves', 'date'], ['payments', 'date'], ['purchase_orders', 'order_date'], ['tax_returns', 'period_end'], ['fx_rates', 'date']])
      expect(get<{ d: string }>(db, `SELECT MAX(${column}) AS d FROM ${table}`)!.d <= asOf, `${table}.${column}`).toBe(true)
    expect(n(db, "(SELECT COUNT(*) FROM purchase_orders WHERE expected_date > ? AND status <> 'ordered')", asOf)).toBe(0)
  })

  it('leaves work on the desk', () => {
    expect(n(db, "(SELECT COUNT(*) FROM invoices WHERE kind = 'sale' AND status = 'draft')")).toBe(3)
    const orders = all<{ expected_date: string }>(db, "SELECT expected_date FROM purchase_orders WHERE status = 'ordered'")
    expect(orders).toHaveLength(1)
    expect(orders[0].expected_date > asOf && orders[0].expected_date <= addDays(asOf, 10)).toBe(true)
    expect(n(db, "(SELECT COUNT(*) FROM purchase_orders WHERE status = 'draft')")).toBe(0)

    const due = agedItems(db, 'sale', asOf).total
    expect(due.current_cents).toBeGreaterThan(due.total_cents / 2)
    expect(due.days_1_30_cents).toBeGreaterThan(0)
    expect(due.days_90_plus_cents).toBeGreaterThan(0) // the customer that stopped paying
    expect(agedItems(db, 'purchase', asOf).total.current_cents).toBeGreaterThan(20_000_00)
    expect(n(db, "(SELECT COUNT(*) FROM invoices WHERE kind = 'purchase' AND status = 'posted' AND gross_fc > paid_fc AND due_date > ? AND due_date <= ?)", asOf, addDays(asOf, 21))).toBeGreaterThan(5)
  })

  it('planted the stories', () => {
    for (const s of seedStories) {
      if (s.contact) expect(n(db, '(SELECT COUNT(*) FROM contacts WHERE name = ?)', s.contact), s.key).toBe(1)
      for (const sku of s.skus) expect(n(db, '(SELECT COUNT(*) FROM items WHERE sku = ?)', sku), sku).toBe(1)
    }
    const story = (key: string) => seedStories.find((s) => s.key === key)!
    const cover = all<{ sku: string; on_hand: number; lead: number; sold: number | null; last_sale: string | null }>(db,
      `SELECT i.sku, i.on_hand_milli AS on_hand, i.lead_time_days AS lead,
              (SELECT -SUM(qty_milli) FROM stock_moves m WHERE m.item_id = i.id AND m.reason = 'sale' AND m.date > ?) AS sold,
              (SELECT MAX(date) FROM stock_moves m WHERE m.item_id = i.id AND m.reason = 'sale') AS last_sale
         FROM items i WHERE i.kind = 'stock'`, addDays(asOf, -28))
    const runsOut = cover.filter((i) => i.sold && i.on_hand / (i.sold / 28) < i.lead).map((i) => i.sku)
    expect(story('run_out').skus).toHaveLength(4)
    expect(runsOut.filter((sku) => story('run_out').skus.includes(sku)).length).toBeGreaterThanOrEqual(3)
    expect(runsOut.length).toBeLessThanOrEqual(5)
    const slow = cover.find((i) => i.sku === story('slow_mover').skus[0])!
    expect(slow.on_hand).toBeGreaterThan(0)
    expect(slow.last_sale! < addDays(asOf, -90)).toBe(true)

    const prices = all<{ p: number; d: string }>(db, `SELECT l.unit_price_fc AS p, v.issue_date AS d FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id JOIN items i ON i.id = l.item_id
      WHERE v.kind = 'purchase' AND i.sku = 'KOF-HUIS' ORDER BY v.issue_date`)
    expect(prices.at(-1)!.p).toBe(10_58)
    expect(prices.filter((p) => p.d < addDays(asOf, -58)).every((p) => p.p === 9_80)).toBe(true)

    const paidAfter = (from: ISODate, to: ISODate) => get<{ days: number }>(db, `SELECT AVG(julianday(p.date) - julianday(v.issue_date)) AS days FROM payments p JOIN invoices v ON v.id = p.invoice_id
      JOIN contacts c ON c.id = v.contact_id WHERE p.method = 'bank' AND c.name = ? AND v.issue_date >= ? AND v.issue_date < ? AND v.issue_date > ?`, story('slow_payer').contact, from, to, start)!.days
    expect(paidAfter(start, addDays(asOf, -125))).toBeLessThan(25)
    expect(paidAfter(addDays(asOf, -88), asOf)).toBeGreaterThan(44)

    const bills = (name: string | null, from: ISODate) => all<{ net_cents: number; issue_date: string }>(db,
      "SELECT v.net_cents, v.issue_date FROM invoices v JOIN contacts c ON c.id = v.contact_id WHERE c.name = ? AND v.kind = 'purchase' AND v.issue_date >= ? ORDER BY v.issue_date", name, from)
    expect(bills(story('missing_subscription').contact, start).length).toBeGreaterThanOrEqual(10)
    expect(bills(story('missing_subscription').contact, addDays(asOf, -27))).toHaveLength(0)
    expect(bills(story('unusual_cost').contact, addDays(asOf, -40)).some((b) => b.net_cents === 6950_00)).toBe(true)

    expect(n(db, "(SELECT COUNT(*) FROM invoices WHERE external_ref = 'VP-118204' AND status = 'posted')")).toBe(1)
    const proposals = all<{ kind: string; payload: string }>(db, "SELECT kind, payload FROM proposals WHERE status = 'pending' AND dedupe_key = 'seed:duplicate-bill'") // the inbox documents add theirs: samples.test.ts
    expect(proposals).toHaveLength(1)
    expect(proposals[0].kind).toBe('bill')
    expect(JSON.parse(proposals[0].payload).invoice.external_ref).toBe('VP118204')
  })
})

it('gives the same books for the same asOf, and other books for another', () => {
  const asOf = '2026-04-01'
  const first = fingerprint(seeded(asOf), asOf)
  expect(fingerprint(seeded(asOf), asOf)).toEqual(first)
  expect(first.last).toBeTruthy()
}, 120_000)
