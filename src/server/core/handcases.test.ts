// Six cases worked out by hand, for someone who wants to check Helder with a calculator. The same cases, with the same
// figures, are explained step by step in docs/test-report.html: change both together.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { get, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { importBankTransactions, reconcile } from './bank'
import { createInvoice, creditInvoice, postInvoice } from './documents'
import { verifyBooks } from './integrity'
import { getItem } from './masterdata'
import { computeTaxReturn, fileTaxReturn } from './taxreturn'

let f: ReturnType<typeof testDb>
let db: DB
beforeEach(() => {
  process.env.HELDER_TODAY = '2026-04-30'
  f = testDb()
  db = f.db
})
afterEach(() => {
  expect(verifyBooks(db).ok).toBe(true)
  delete process.env.HELDER_TODAY
})

/** Balance of an account: debits minus credits, in cents. */
const bal = (code: string) => get<{ n: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS n FROM gl WHERE account_id = ?', accountId(db, code))!.n
type L = { item?: number; account?: string; qty: number; price: number; discount?: number; vat: string }
const book = (kind: 'sale' | 'purchase', who: number, date: string, lines: L[], fx?: { currency: string; fx_rate_micro: number }) =>
  postInvoice(db, createInvoice(db, {
    kind, contact_id: who, issue_date: date, ...fx,
    lines: lines.map((l) => ({ item_id: l.item, description: 'x', qty_milli: l.qty, unit_price_fc: l.price, discount_bp: l.discount ?? 0, tax_code_id: taxCodeId(db, l.vat), account_id: l.account ? accountId(db, l.account) : null })),
  }).invoice.id).invoice
let line = 0
const bank = (date: string, cents: number, allocations: Parameters<typeof reconcile>[1]['allocations']) => {
  const external_id = `h${++line}`
  importBankTransactions(db, [{ bank_account_id: f.bank, date, amount_cents: cents, external_id }])
  return reconcile(db, { bank_tx_id: get<{ id: number }>(db, 'SELECT id FROM bank_transactions WHERE external_id = ?', external_id)!.id, allocations })
}

describe('worked out by hand', () => {
  it('1. VAT is calculated on the total per rate, not per line', () => {
    // 3 lines of 1 x 0.35 at 9%: per line 0.0315 -> 0.03, three times 0.09. On the total: 1.05 x 9% = 0.0945 -> 0.09
    // 3 lines of 1 x 0.50 at 21%: per line 0.105 -> 0.11, three times 0.33. On the total: 1.50 x 21% = 0.315 -> 0.32
    const inv = book('sale', f.customerNl, '2026-01-10', [...Array(3).fill({ account: '8000', qty: 1000, price: 35, vat: 'NL-S-9' }), ...Array(3).fill({ account: '8000', qty: 1000, price: 50, vat: 'NL-S-21' })])
    expect([inv.net_cents, inv.tax_cents, inv.gross_cents]).toEqual([2_55, 41, 2_96])
    expect([bal('1300'), bal('8000'), bal('1510'), bal('1500')]).toEqual([2_96, -2_55, -9, -32])
  })

  it('2. Stock at the average cost, sold out to exactly zero', () => {
    // buy 10 at 14.00 = 140.00 and 5 at 17.00 = 85.00: 15 for 225.00, average 15.00
    book('purchase', f.supplierNl, '2026-01-05', [{ item: f.espresso, qty: 10_000, price: 14_00, vat: 'NL-P-9' }])
    book('purchase', f.supplierNl, '2026-01-06', [{ item: f.espresso, qty: 5000, price: 17_00, vat: 'NL-P-9' }])
    // sell 4: cost 60.00, left 11 for 165.00
    book('sale', f.customerNl, '2026-01-07', [{ item: f.espresso, qty: 4000, price: 24_50, vat: 'NL-S-9' }])
    expect([bal('7000'), bal('3000'), getItem(db, f.espresso).stock_value_cents]).toEqual([60_00, 165_00, 165_00])
    // buy 2 at 16.99 = 33.98: 13 for 198.98. Sell 6: 198.98 x 6 / 13 = 91.8369 -> 91.84, left 7 for 107.14. Sell 7: all of it
    book('purchase', f.supplierNl, '2026-01-08', [{ item: f.espresso, qty: 2000, price: 16_99, vat: 'NL-P-9' }])
    book('sale', f.customerNl, '2026-01-09', [{ item: f.espresso, qty: 6000, price: 24_50, vat: 'NL-S-9' }])
    expect(bal('3000')).toBe(107_14)
    book('sale', f.customerNl, '2026-01-10', [{ item: f.espresso, qty: 7000, price: 24_50, vat: 'NL-S-9' }])
    expect([bal('3000'), getItem(db, f.espresso).on_hand_milli, bal('7000')]).toEqual([0, 0, 258_98]) // 140.00 + 85.00 + 33.98
  })

  it('3. A dollar invoice paid in two parts at other rates ends at exactly zero', () => {
    // 1,000.00 USD at 0.92 = 920.00 EUR
    const inv = book('sale', f.customerEu, '2026-01-10', [{ account: '8020', qty: 1000, price: 1000_00, vat: 'NL-S-EXP' }], { currency: 'USD', fx_rate_micro: 920_000 })
    // 333.33 USD arrives as 300.00 EUR. Taken off: 333.33 x 920 / 1000 = 306.6636 -> 306.66. Loss 6.66
    bank('2026-02-10', 300_00, [{ type: 'invoice', invoice_id: inv.id, amount_cents: 300_00, amount_fc: 333_33 }])
    expect([bal('1300'), bal('9020')]).toEqual([613_34, 6_66])
    // the last 666.67 USD arrives as 640.00 EUR. Taken off: all that is left, 613.34. Gain 26.66, so 20.00 gain in total
    bank('2026-03-10', 640_00, [{ type: 'invoice', invoice_id: inv.id, amount_cents: 640_00, amount_fc: 666_67 }])
    expect([bal('1300'), bal('9020'), bal('1100')]).toEqual([0, -20_00, 940_00])
  })

  it('4. Goods sent back to the supplier: the price difference is a separate amount', () => {
    // buy 10 at 14.00 = 140.00, then 10 at 16.00 = 160.00: 20 for 300.00, average 15.00
    book('purchase', f.supplierNl, '2026-01-05', [{ item: f.espresso, qty: 10_000, price: 14_00, vat: 'NL-P-9' }])
    const second = book('purchase', f.supplierNl, '2026-01-06', [{ item: f.espresso, qty: 10_000, price: 16_00, vat: 'NL-P-9' }])
    // the second lot goes back: credited 160.00, but it leaves stock at 10 x 15.00 = 150.00. Gain 10.00
    creditInvoice(db, second.id, '2026-01-20')
    expect([bal('3000'), bal('7310'), bal('1600'), bal('1530')]).toEqual([150_00, -10_00, -152_60, 12_60]) // 140.00 + 9% = 152.60
  })

  it('5. The VAT return: each box rounded on its own, in the favour of the company', () => {
    book('sale', f.customerNl, '2026-01-10', [{ account: '8000', qty: 1000, price: 1234_56, vat: 'NL-S-21' }]) // VAT 259.2576 -> 259.26
    book('sale', f.customerNl, '2026-02-10', [{ account: '8000', qty: 1000, price: 987_65, vat: 'NL-S-9' }]) // VAT 88.8885 -> 88.89
    book('sale', f.customerEu, '2026-02-11', [{ account: '8010', qty: 1000, price: 500_50, vat: 'NL-S-EU-G' }]) // no VAT, box 3b
    book('purchase', f.supplierEu, '2026-02-12', [{ account: '4599', qty: 1000, price: 333_33, vat: 'NL-P-EU-G' }]) // own VAT 69.9993 -> 70.00, due and deductible
    book('purchase', f.supplierNl, '2026-03-01', [{ account: '4599', qty: 1000, price: 400_10, vat: 'NL-P-21' }]) // VAT 84.021 -> 84.02
    const boxes = Object.fromEntries(computeTaxReturn(db, '2026-01-01', '2026-03-31').boxes.map((b) => [b.code, [b.base_cents / 100, b.tax_cents / 100]]))
    // due: 259.26 -> 259, 88.89 -> 88, 70.00 -> 70: together 417. Input: 70.00 + 84.02 = 154.02 -> 155. To pay 262
    expect(boxes).toMatchObject({ '1a': [1235, 259], '1b': [988, 88], '3b': [501, 0], '4b': [333, 70], '5a': [0, 417], '5b': [0, 155], total: [0, 262] })
    // in cents it was 259.26 + 88.89 + 70.00 - 154.02 = 264.13: the 2.13 lost by rounding is a gain
    fileTaxReturn(db, '2026-01-01', '2026-03-31')
    expect([bal('1500'), bal('1510'), bal('1520'), bal('1530'), bal('1590'), bal('4595')]).toEqual([0, 0, 0, 0, -262_00, -2_13])
  })

  it('6. A bank line from a closed quarter is booked on the first open day', () => {
    const inv = book('sale', f.customerNl, '2026-03-10', [{ account: '8000', qty: 1000, price: 100_00, vat: 'NL-S-21' }])
    fileTaxReturn(db, '2026-01-01', '2026-03-31')
    // 121.00 for the invoice and 10.90 other income including 9% VAT: 10.90 x 9 / 109 = 0.90
    const t = bank('2026-03-28', 131_90, [{ type: 'invoice', invoice_id: inv.id, amount_cents: 121_00 }, { type: 'account', account_id: accountId(db, '8000'), amount_cents: 10_90, tax_code_id: taxCodeId(db, 'NL-S-9') }])
    expect(get<{ date: string }>(db, 'SELECT date FROM journal_entries WHERE id = ?', t.journal_entry_id)!.date).toBe('2026-04-01')
    expect([bal('1300'), bal('1510'), bal('8000')]).toEqual([0, -90, -110_00])
  })
})
