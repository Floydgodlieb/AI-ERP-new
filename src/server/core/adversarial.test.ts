// Independent review of the kernel: every test here tries to corrupt the books through the public core API,
// or to get a figure that does not tie out. Amounts are worked out by hand in the comments.
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { DomainError, toDomainError } from '../../shared/errors'
import type { BankTransaction, Invoice, JournalEntry, JournalLine } from '../../shared/types'
import { all, get, type DB } from '../db'
import { accountId, taxCodeId, TEST_COMPANY, testDb } from '../testing'
import { importBankTransactions, linkToManual, reconcile, unreconcile } from './bank'
import { createBankAccount, initCompany } from './company'
import { createInvoice, creditInvoice, deleteInvoice, getInvoice, postInvoice, updateInvoice } from './documents'
import { setRate } from './fx'
import { verifyBooks } from './integrity'
import { adjustStock, stockMoves } from './inventory'
import { accountBalance, accountByRole, postManualEntry, reverseEntry, verifyChain } from './ledger'
import { createContact, createItem, getItem, updateContact, updateItem } from './masterdata'
import { recordPayment } from './payments'
import { approveProposal, createProposal, getProposal, rejectProposal, supersede } from './proposals'
import { billFromPurchaseOrder, createPurchaseOrder, getPurchaseOrder, setPurchaseOrderStatus, updatePurchaseOrder } from './purchasing'
import { agedItems, balanceSheet, profitAndLoss, trialBalance } from './reports'
import { computeTaxReturn, ecSalesList, fileTaxReturn, listTaxReturns, taxPeriod } from './taxreturn'

type World = ReturnType<typeof testDb>
let w: World
let db: DB
beforeAll(() => {
  process.env.HELDER_TODAY = '2026-11-16'
})
afterAll(() => {
  delete process.env.HELDER_TODAY
})
beforeEach(() => {
  w = testDb()
  db = w.db
})

// ------------------------------------------------------------------ helpers

const tc = (code: string) => taxCodeId(db, code)
const acc = (code: string) => accountId(db, code)
const bal = (code: string, asOf?: string) => accountBalance(db, acc(code), asOf)
const role = (r: Parameters<typeof accountByRole>[1]) => accountBalance(db, accountByRole(db, r).id)
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n

/** Every row of every table: two equal dumps mean nothing at all was written. */
const dump = (d: DB = db) => JSON.stringify(all<{ name: string }>(d, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .map(({ name }) => [name, all(d, `SELECT * FROM ${name} ORDER BY rowid`)]))

/**
 * The call must be refused with an error the API can show to a person (a DomainError, also one raised by a trigger
 * or constraint, or a ZodError) and must leave every table exactly as it was. Returns the error code.
 */
function refused(fn: () => unknown, d: DB = db): string {
  const before = dump(d)
  let code = 'no error'
  try {
    fn()
  } catch (e) {
    const err = toDomainError(e)
    code = err instanceof DomainError ? err.code : e instanceof ZodError ? 'ZodError' : `unexpected ${e}`
  }
  expect(dump(d) === before, `a call refused with ${code} left something behind`).toBe(true)
  return code
}

const sound = () => {
  const report = verifyBooks(db)
  expect(report.checks.filter((c) => !c.ok).map((c) => `${c.key}: ${c.detail}`)).toEqual([])
  expect(report.ok).toBe(true)
}

type Line = { description: string; qty_milli: number; unit_price_fc: number; tax_code_id: number; item_id?: number; discount_bp?: number; account_id?: number }
const line = (qty_milli: number, unit_price_fc: number, tax: string, rest: Partial<Line> = {}): Line => ({ description: 'regel', qty_milli, unit_price_fc, tax_code_id: tc(tax), ...rest })
const draft = (kind: 'sale' | 'purchase', contact_id: number, issue_date: string, lines: Line[], rest: object = {}): Invoice =>
  createInvoice(db, { kind, contact_id, issue_date, lines, ...rest }).invoice
const post = (...args: Parameters<typeof draft>): Invoice => postInvoice(db, draft(...args).id).invoice
const pay = (invoice_id: number, date: string, amount_fc: number, amount_cents?: number) => recordPayment(db, { invoice_id, date, bank_account_id: w.bank, amount_fc, amount_cents })
const bankLine = (date: string, amount_cents: number, description = 'bankregel'): number => {
  importBankTransactions(db, [{ bank_account_id: w.bank, date, amount_cents, description }])
  return get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
}
const entryLines = (entryId: number | null) => all<JournalLine>(db, 'SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no', entryId)
const stock = (itemId: number) => {
  const i = getItem(db, itemId)
  return [i.on_hand_milli, i.stock_value_cents]
}
const usCustomer = () => createContact(db, { kind: 'customer', name: 'Roastery Inc', country: 'US', currency: 'USD' }).id
const usSupplier = () => createContact(db, { kind: 'supplier', name: 'Bean Traders LLC', country: 'US', currency: 'USD' }).id
/** 10 kg espresso for 140.00 on 5 January. */
const buyEspresso = (qty_milli = 10_000, price = 14_00, date = '2026-01-05') => post('purchase', w.supplierNl, date, [line(qty_milli, price, 'NL-P-9', { item_id: w.espresso })])

// ------------------------------------------------------------------ rounding

describe('rounding', () => {
  it('taxes tiny bases half away from zero and still posts balanced entries', () => {
    // base x rate: 1 x 21% = 0.21 -> 0 | 3 x 21% = 0.63 -> 1 | 50 x 21% = 10.5 -> 11 | 5 x 9% = 0.45 -> 0 | 6 x 9% = 0.54 -> 1 | 50 x 9% = 4.5 -> 5
    const cases: [number, string, number][] = [[1, 'NL-S-21', 0], [2, 'NL-S-21', 0], [3, 'NL-S-21', 1], [50, 'NL-S-21', 11], [1, 'NL-S-9', 0], [5, 'NL-S-9', 0], [6, 'NL-S-9', 1], [50, 'NL-S-9', 5]]
    let receivable = 0
    for (const [base, code, tax] of cases) {
      const inv = post('sale', w.customerNl, '2026-03-01', [line(1000, base, code, { item_id: w.training })])
      expect([inv.net_fc, inv.tax_fc, inv.gross_fc, inv.gross_cents], `${base} at ${code}`).toEqual([base, tax, base + tax, base + tax])
      receivable += base + tax
    }
    expect(bal('1300')).toBe(receivable)
    expect([bal('1500'), bal('1510')]).toEqual([-12, -6])
    const q1 = computeTaxReturn(db, '2026-01-01', '2026-03-31')
    const box = (code: string) => q1.boxes.find((b) => b.code === code)!
    expect([box('1a').raw_base_cents, box('1a').raw_tax_cents, box('1b').raw_base_cents, box('1b').raw_tax_cents]).toEqual([56, 12, 62, 6])
    sound()
  })

  it('computes tax per tax code on the summed base, never per line', () => {
    // 200 lines of 0.01 at 21%: per line 0.0021 -> 0 each, on the sum 2.00 x 21% = 0.42
    const many = post('sale', w.customerNl, '2026-03-01', Array.from({ length: 200 }, () => line(1000, 1, 'NL-S-21', { item_id: w.training })))
    const one = post('sale', w.customerNl, '2026-03-01', [line(1000, 200, 'NL-S-21', { item_id: w.training })])
    expect([many.net_fc, many.tax_fc, many.gross_fc]).toEqual([200, 42, 242])
    expect([one.net_fc, one.tax_fc, one.gross_fc]).toEqual([200, 42, 242])
    // 3 lines of 0.05 at 9%: per line 0.0045 -> 0, on the sum 0.15 x 9% = 0.0135 -> 0.01
    expect(post('sale', w.customerNl, '2026-03-01', [1, 2, 3].map(() => line(1000, 5, 'NL-S-9', { item_id: w.training }))).tax_fc).toBe(1)
    expect(entryLines(many.journal_entry_id)).toHaveLength(202) // receivable + 200 revenue lines + one tax line
    expect(bal('1500')).toBe(-84)
    sound()
  })

  it('makes a credit note the exact mirror of its invoice, line by line and in stock', () => {
    buyEspresso()
    const before = stock(w.espresso)
    const inv = post('sale', w.customerNl, '2026-02-01', [
      line(3500, 24_50, 'NL-S-9', { item_id: w.espresso, discount_bp: 1500 }), // 3.5 x 24.50 x 0.85 = 72.8875 -> 72.89
      line(1250, 85_00, 'NL-S-21', { item_id: w.training }), // 106.25
      line(-1000, 10_00, 'NL-S-21', { description: 'korting' }), // -10.00
    ])
    expect([inv.net_fc, inv.tax_fc]).toEqual([72_89 + 106_25 - 10_00, 6_56 + 20_21]) // 9% of 72.89 = 6.5601; 21% of 96.25 = 20.2125
    const cn = creditInvoice(db, inv.id, '2026-02-20').invoice
    for (const k of ['net_fc', 'tax_fc', 'gross_fc', 'net_cents', 'tax_cents', 'gross_cents'] as const) expect(cn[k], k).toBe(-inv[k])
    const [orig, mirror] = [entryLines(inv.journal_entry_id), entryLines(cn.journal_entry_id)]
    expect(mirror.map((l) => [l.account_id, l.debit_cents, l.credit_cents, l.tax_code_id, l.tax_kind, l.item_id]))
      .toEqual(orig.map((l) => [l.account_id, l.credit_cents, l.debit_cents, l.tax_code_id, l.tax_kind, l.item_id]))
    expect(stock(w.espresso)).toEqual(before)
    expect([bal('1300'), bal('8000'), bal('8100'), bal('7000'), bal('1500'), bal('1510')]).toEqual([0, 0, 0, 0, 0, 0])
    expect([getInvoice(db, inv.id).open_fc, getInvoice(db, cn.id).open_fc]).toEqual([0, 0])
    sound()
  })

  it('books the largest amounts exactly or refuses them: no overflow, no float', () => {
    // 1,000,000 units x 100,000,000.00 = 1e16 cents: more than a JS number holds exactly
    const huge = { kind: 'sale' as const, contact_id: w.customerNl, issue_date: '2026-03-01', lines: [line(1_000_000_000, 100_000_000_00, 'NL-S-0')] }
    expect(refused(() => createInvoice(db, huge))).toBe('AMOUNT_TOO_LARGE')
    // each line fits, the total does not
    expect(refused(() => createInvoice(db, { ...huge, lines: Array.from({ length: 200 }, () => line(900_000_001, 9_999_999_999, 'NL-S-0')) }))).toBe('AMOUNT_TOO_LARGE')
    // the net fits, net + 21% tax does not
    expect(refused(() => createInvoice(db, { ...huge, lines: [line(1_000_000_000, 9_007_199_254, 'NL-S-21')] }))).toBe('AMOUNT_TOO_LARGE')
    expect(refused(() => adjustStock(db, { item_id: w.espresso, date: '2026-03-01', qty_milli: 1_000_000_000, unit_cost_cents: 100_000_000_00 }))).toBe('AMOUNT_TOO_LARGE')
    expect(refused(() => createPurchaseOrder(db, { supplier_id: w.supplierNl, order_date: '2026-03-01', lines: [{ item_id: w.espresso, qty_milli: 1_000_000_000, unit_price_fc: 100_000_000_00 }] }))).toBe('AMOUNT_TOO_LARGE')

    // the largest document that fits: 1,000,000 x 90,071,992.54 = 9,007,199,254,000,000 cents, booked to the cent
    const big = post('sale', w.customerNl, '2026-03-01', [line(1_000_000_000, 9_007_199_254, 'NL-S-0')])
    expect(big.gross_cents).toBe(9_007_199_254_000_000)
    expect(bal('1300')).toBe(9_007_199_254_000_000)
    expect(all(db, 'SELECT DISTINCT typeof(debit_cents) AS d, typeof(credit_cents) AS c FROM journal_lines')).toEqual([{ d: 'integer', c: 'integer' }])
    sound()

    // stock value adds up over receipts: the second one would push the item past what can be read back
    const other = testDb()
    const receive = () => adjustStock(other.db, { item_id: other.espresso, date: '2026-03-01', qty_milli: 1_000_000_000, unit_cost_cents: 6_000_000_000 })
    receive()
    expect(refused(receive, other.db)).toBe('AMOUNT_TOO_LARGE')
    expect(getItem(other.db, other.espresso).stock_value_cents).toBe(6_000_000_000_000_000)
    expect(verifyBooks(other.db).ok).toBe(true)
  })

  // Every amount is capped at 10 billion (shared/types.ts), so account totals cannot pass 2^53 and reports stay readable.
  it('refuses an amount above the cap, so account totals stay exact', () => {
    const big = (cents: number) => () =>
      postManualEntry(db, { date: '2026-03-01', description: 'te groot', lines: [{ account_id: acc('4599'), debit_cents: cents }, { account_id: acc('8000'), credit_cents: cents }] })
    expect(big(1e12 + 1)).toThrow()
    big(1e12)()
    expect(verifyBooks(db).ok).toBe(true)
  })

  it('handles a 100% discount: nothing to book alone, a free line next to a paid one', () => {
    const free = draft('sale', w.customerNl, '2026-03-01', [line(2000, 85_00, 'NL-S-21', { item_id: w.training, discount_bp: 10_000 })])
    expect([free.net_fc, free.tax_fc, free.gross_fc]).toEqual([0, 0, 0])
    expect(refused(() => postInvoice(db, free.id))).toBe('LEDGER_EMPTY')
    buyEspresso()
    const inv = post('sale', w.customerNl, '2026-03-01', [
      line(2000, 24_50, 'NL-S-9', { item_id: w.espresso, discount_bp: 10_000 }), // given away: no revenue, but 2 kg at 14.00 leave the stock
      line(1000, 85_00, 'NL-S-21', { item_id: w.training }),
    ])
    expect(inv.number).toBe('2026-0001') // the refused document did not use a number
    expect([inv.net_fc, inv.tax_fc, bal('8000'), bal('8100'), bal('7000'), bal('3000')]).toEqual([85_00, 17_85, 0, -85_00, 28_00, 112_00])
    expect(stock(w.espresso)).toEqual([8000, 112_00])
    sound()
  })

  it('handles a quantity of 0.001', () => {
    buyEspresso() // 10 kg for 140.00
    // 0.001 x 24.50 = 0.0245 -> 0.02; 9% of 0.02 = 0.0018 -> 0.00; cost 0.001 / 10 x 140.00 = 0.014 -> 0.01
    const tiny = post('sale', w.customerNl, '2026-03-01', [line(1, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect([tiny.net_fc, tiny.tax_fc, tiny.gross_fc]).toEqual([2, 0, 2])
    expect(stock(w.espresso)).toEqual([9999, 139_99])
    // the rest leaves with all the value that is left, so nothing stays behind without quantity
    post('sale', w.customerNl, '2026-03-02', [line(9999, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect(stock(w.espresso)).toEqual([0, 0])
    expect([bal('3000'), bal('7000')]).toEqual([0, 140_00])
    sound()
  })
})

// ------------------------------------------------------------------ foreign currency

describe('foreign currency', () => {
  it('leaves receivables at exactly zero after partial payments at different rates', () => {
    // 1,000.01 USD at 0.92 = 920.0092 -> 920.01
    const inv = post('sale', usCustomer(), '2026-03-01', [line(1000, 1000_01, 'NL-S-EXP', { item_id: w.training })])
    expect([inv.gross_fc, inv.gross_cents, bal('1300')]).toEqual([1000_01, 920_01, 920_01])
    const cash = [300_00, 315_00, 306_68] // what the bank received for 333.33 + 333.33 + 333.35 USD
    ;[333_33, 333_33, 333_35].forEach((usd, i) => {
      pay(inv.id, `2026-03-1${i}`, usd, cash[i])
      sound()
    })
    // received 921.68 for a receivable of 920.01: 1.67 exchange gain
    expect([bal('1300'), bal('1100'), role('fx_result')]).toEqual([0, 921_68, -1_67])
    expect(get<{ c: number; f: number }>(db, 'SELECT SUM(amount_cents) AS c, SUM(amount_fc) AS f FROM payments WHERE invoice_id = ?', inv.id)).toEqual({ c: 920_01, f: 1000_01 })
    expect(refused(() => pay(inv.id, '2026-03-20', 1, 1))).toBe('OVERPAYMENT')
  })

  it('leaves payables at exactly zero after partial payments at different rates', () => {
    // 777.77 USD at 0.92 = 715.5484 -> 715.55
    const bill = post('purchase', usSupplier(), '2026-03-01', [line(1000, 777_77, 'NL-P-0')])
    expect([bill.gross_cents, bal('1600')]).toEqual([715_55, -715_55])
    pay(bill.id, '2026-03-10', 200_00, 190_00)
    pay(bill.id, '2026-03-11', 277_77, 250_00)
    sound()
    // by bank line: the last 300.00 USD cost 281.11
    reconcile(db, { bank_tx_id: bankLine('2026-03-12', -281_11), allocations: [{ type: 'invoice', invoice_id: bill.id, amount_cents: 281_11 }] })
    // paid 721.11 for a payable of 715.55: 5.56 exchange loss
    expect([bal('1600'), bal('1100'), role('fx_result')]).toEqual([0, -721_11, 5_56])
    sound()
  })

  it('stays tied out when rounded pro-rata amounts overshoot the receivable', () => {
    // 0.05 USD at 0.5 = 0.025 -> 0.03. Five payments of 0.01 USD each relieve 0.006 -> 0.01: four of them already
    // add up to 0.04, so the closing payment gives 0.01 back and the receivable still ends at zero.
    const inv = post('sale', usCustomer(), '2026-03-01', [line(1000, 5, 'NL-S-EXP', { item_id: w.training })], { fx_rate_micro: 500_000 })
    expect(inv.gross_cents).toBe(3)
    for (let i = 0; i < 5; i++) {
      pay(inv.id, '2026-03-02', 1, 1)
      sound()
    }
    expect(all<{ amount_cents: number }>(db, 'SELECT amount_cents FROM payments ORDER BY id').map((p) => p.amount_cents)).toEqual([1, 1, 1, 1, -1])
    expect([bal('1300'), bal('1100'), role('fx_result')]).toEqual([0, 5, -2])
  })

  it('credits a foreign-currency invoice at its own rate, also after a part was paid', () => {
    const inv = post('sale', usCustomer(), '2026-03-01', [line(1000, 1000_01, 'NL-S-EXP', { item_id: w.training })])
    pay(inv.id, '2026-03-15', 400_00, 350_00) // relieves 400.00 / 1000.01 x 920.01 = 367.9963 -> 368.00; 18.00 loss
    setRate(db, 'USD', '2026-06-01', 800_000)
    const cn = creditInvoice(db, inv.id, '2026-06-10').invoice
    expect([cn.fx_rate_micro, cn.gross_fc, cn.gross_cents]).toEqual([920_000, -1000_01, -920_01])
    // the 600.01 USD still open is set off; the 400.00 USD already received is owed back
    expect([getInvoice(db, inv.id).open_fc, getInvoice(db, cn.id).open_fc, bal('1300'), role('fx_result')]).toEqual([0, -400_00, -368_00, 18_00])
    sound()
    pay(cn.id, '2026-06-20', -400_00, -330_00) // refund at the new rate: 38.00 gain
    expect([getInvoice(db, cn.id).open_fc, bal('1300'), bal('1100'), role('fx_result')]).toEqual([0, 0, 20_00, -20_00])
    sound()
  })
})

// ------------------------------------------------------------------ inventory

describe('inventory', () => {
  const tied = () => {
    const [qty, value] = stock(w.espresso)
    if (qty === 0) expect(value).toBe(0)
    expect(bal('3000')).toBe(value)
    expect(stockMoves(db, w.espresso).reduce((s, m) => s + m.value_cents, 0)).toBe(value)
    sound()
  }

  it('never leaves value without quantity through interleaved receipts, issues and returns', () => {
    const p1 = buyEspresso(10_000, 14_00) // 10 @ 14.00 = 140.00
    tied()
    const s1 = post('sale', w.customerNl, '2026-01-10', [line(3000, 24_50, 'NL-S-9', { item_id: w.espresso })]) // cost 42.00 -> 7 @ 98.00
    tied()
    buyEspresso(5000, 16_10, '2026-01-12') // + 80.50 -> 12 @ 178.50
    tied()
    const s2 = post('sale', w.customerNl, '2026-01-15', [line(12_000, 24_50, 'NL-S-9', { item_id: w.espresso })]) // everything: cost 178.50
    expect(stock(w.espresso)).toEqual([0, 0])
    tied()
    creditInvoice(db, s1.id, '2026-01-20') // 3 come back at the 42.00 they left for
    expect(stock(w.espresso)).toEqual([3000, 42_00])
    tied()
    buyEspresso(333, 16_01, '2026-01-21') // 0.333 x 16.01 = 5.33133 -> 5.33
    expect(stock(w.espresso)).toEqual([3333, 47_33])
    adjustStock(db, { item_id: w.espresso, date: '2026-01-22', qty_milli: -1111 }) // 1111 / 3333 x 47.33 = 15.7767 -> 15.78
    expect(stock(w.espresso)).toEqual([2222, 31_55])
    tied()
    expect(refused(() => creditInvoice(db, p1.id, '2026-01-23'))).toBe('INSUFFICIENT_STOCK') // 10 kg are no longer there to send back
    creditInvoice(db, s2.id, '2026-01-24') // 12 come back at 178.50
    expect(stock(w.espresso)).toEqual([14_222, 210_05])
    creditInvoice(db, p1.id, '2026-01-25') // 10 leave at the average: 10 / 14.222 x 210.05 = 147.6937 -> 147.69; credited 140.00
    expect(stock(w.espresso)).toEqual([4222, 62_36])
    expect(role('price_variance')).toBe(7_69)
    tied()
    adjustStock(db, { item_id: w.espresso, date: '2026-01-26', qty_milli: -4222 })
    expect(stock(w.espresso)).toEqual([0, 0])
    tied()
  })

  it('takes a sale back at its own cost after the item sold out', () => {
    buyEspresso() // 10 for 140.00
    const a = post('sale', w.customerNl, '2026-02-01', [line(4000, 24_50, 'NL-S-9', { item_id: w.espresso })]) // cost 56.00
    const b = post('sale', w.customerNl, '2026-02-02', [line(6000, 24_50, 'NL-S-9', { item_id: w.espresso })]) // cost 84.00
    expect([stock(w.espresso), bal('7000')]).toEqual([[0, 0], 140_00])
    creditInvoice(db, a.id, '2026-02-10')
    expect([stock(w.espresso), bal('7000'), bal('3000')]).toEqual([[4000, 56_00], 84_00, 56_00])
    buyEspresso(2000, 20_00, '2026-02-11') // 6 @ 96.00
    creditInvoice(db, b.id, '2026-02-12')
    expect([stock(w.espresso), bal('7000'), bal('3000')]).toEqual([[12_000, 180_00], 0, 180_00])
    expect(refused(() => creditInvoice(db, b.id, '2026-02-13'))).toBe('ALREADY_CREDITED')
    // a return outside a credit note has no cost to come back at
    const loose = draft('sale', w.customerNl, '2026-02-14', [line(-1000, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect(refused(() => postInvoice(db, loose.id))).toBe('STOCK_RETURN_NEEDS_INVOICE')
    sound()
  })

  it('refuses a purchase credit when the stock is gone and books the price difference when the average moved', () => {
    const p = buyEspresso()
    post('sale', w.customerNl, '2026-02-01', [line(10_000, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect(refused(() => creditInvoice(db, p.id, '2026-02-05'))).toBe('INSUFFICIENT_STOCK')
    expect(count('invoices')).toBe(2)

    const p1 = buyEspresso(10_000, 14_00, '2026-03-01') // 140.00
    buyEspresso(10_000, 16_00, '2026-03-02') // 160.00 -> 20 @ 300.00
    const cn = creditInvoice(db, p1.id, '2026-03-05').invoice // 10 leave at 150.00, the supplier credits 140.00: 10.00 loss
    expect([stock(w.espresso), bal('3000'), role('price_variance')]).toEqual([[10_000, 150_00], 150_00, 10_00])
    expect([cn.gross_cents, getInvoice(db, p1.id).open_fc, getInvoice(db, cn.id).open_fc]).toEqual([-152_60, 0, 0])
    sound()
  })

  it('does not let a service that was already invoiced become a stock item', () => {
    // otherwise crediting its old bill would take goods out of stock that the bill never brought in
    const service = createItem(db, { sku: 'SVC-9', name_nl: 'Onderhoud', name_en: 'Maintenance', kind: 'service' }).id
    const bill = post('purchase', w.supplierNl, '2026-02-01', [line(1000, 100_00, 'NL-P-21', { item_id: service })])
    expect(refused(() => updateItem(db, service, { kind: 'stock' }))).toBe('ITEM_LOCKED')
    const cn = creditInvoice(db, bill.id, '2026-02-05').invoice
    expect([cn.gross_cents, bal('4599') + bal('4400'), count('stock_moves'), bal('1600')]).toEqual([-121_00, 0, 0, 0])
    sound()
  })

  it('refuses stock below zero by any path and changes nothing', () => {
    buyEspresso()
    expect(refused(() => adjustStock(db, { item_id: w.espresso, date: '2026-02-01', qty_milli: -10_001 }))).toBe('INSUFFICIENT_STOCK')
    // two lines that each fit, together one gram too many
    const d = draft('sale', w.customerNl, '2026-02-01', [line(6000, 24_50, 'NL-S-9', { item_id: w.espresso }), line(4001, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect(refused(() => postInvoice(db, d.id))).toBe('INSUFFICIENT_STOCK')
    expect(refused(() => db.exec(`INSERT INTO stock_moves(item_id, date, qty_milli, value_cents, reason, journal_entry_id) VALUES (${w.espresso}, '2026-02-01', -10001, -14000, 'adjustment', 1)`))).toBe('CONSTRAINT')
    sound()
  })
})

// ------------------------------------------------------------------ numbering

describe('numbering', () => {
  it('stays gapless when postings fail in between', () => {
    const service = (date = '2026-03-01') => draft('sale', w.customerNl, date, [line(1000, 85_00, 'NL-S-21', { item_id: w.training })])
    const numbers: (string | null)[] = []
    const ok = (d: Invoice) => numbers.push(postInvoice(db, d.id).invoice.number)
    const consumer = createContact(db, { kind: 'customer', name: 'Particulier in Gent', country: 'BE' }).id

    ok(service())
    const noStock = draft('sale', w.customerNl, '2026-03-02', [line(1000, 24_50, 'NL-S-9', { item_id: w.espresso })])
    expect(refused(() => postInvoice(db, noStock.id))).toBe('INSUFFICIENT_STOCK')
    const noVatId = draft('sale', consumer, '2026-03-02', [line(1000, 85_00, 'NL-S-EU-S', { item_id: w.training })])
    expect(refused(() => postInvoice(db, noVatId.id))).toBe('CUSTOMER_VAT_ID_REQUIRED')
    const nothing = draft('sale', w.customerNl, '2026-03-02', [line(1000, 85_00, 'NL-S-21', { discount_bp: 10_000 })])
    expect(refused(() => postInvoice(db, nothing.id))).toBe('LEDGER_EMPTY')
    ok(service('2026-03-03'))
    ok(service('2025-12-31')) // numbered per year of the invoice date
    const first = getInvoice(db, 1).invoice
    expect(refused(() => postInvoice(db, first.id))).toBe('DOCUMENT_IMMUTABLE')
    numbers.push(creditInvoice(db, first.id, '2026-03-05').invoice.number)
    expect(refused(() => creditInvoice(db, first.id, '2026-03-06'))).toBe('ALREADY_CREDITED')
    ok(service('2026-03-07'))
    expect(numbers).toEqual(['2026-0001', '2026-0002', '2025-0001', '2026-0003', '2026-0004'])

    numbers.length = 0
    const bill = (ref: string) => draft('purchase', w.supplierNl, '2026-03-01', [line(1000, 50_00, 'NL-P-21')], { external_ref: ref })
    ok(bill('F-1'))
    expect(refused(() => bill('F-1'))).toBe('DUPLICATE_SUPPLIER_REF')
    const returned = draft('purchase', w.supplierNl, '2026-03-02', [line(-1000, 14_00, 'NL-P-9', { item_id: w.espresso })])
    expect(refused(() => postInvoice(db, returned.id))).toBe('INSUFFICIENT_STOCK')
    ok(bill('F-2'))
    expect(numbers).toEqual(['INK-2026-0001', 'INK-2026-0002'])

    expect(all(db, "SELECT name, next FROM sequences WHERE name LIKE 'sale:%' OR name LIKE 'purchase:%' ORDER BY name"))
      .toEqual([{ name: 'purchase:2026', next: 3 }, { name: 'sale:2025', next: 2 }, { name: 'sale:2026', next: 5 }])
    const entries = all<JournalEntry>(db, 'SELECT * FROM journal_entries ORDER BY id')
    expect(entries.map((e) => e.entry_no)).toEqual(entries.map((_, i) => i + 1))
    expect(entries.every((e) => e.status === 'posted')).toBe(true)
    sound()
  })

  it('numbers purchase orders only when they are placed', () => {
    const po = () => createPurchaseOrder(db, { supplier_id: w.supplierNl, order_date: '2026-03-01', lines: [{ item_id: w.espresso, qty_milli: 5000 }] }).order.id
    const [a, b, c] = [po(), po(), po()]
    expect(setPurchaseOrderStatus(db, a, 'ordered').order.number).toBe('PO-2026-0001')
    expect(setPurchaseOrderStatus(db, b, 'cancelled').order.number).toBeNull()
    expect(refused(() => setPurchaseOrderStatus(db, b, 'ordered'))).toBe('PO_STATUS_INVALID')
    expect(refused(() => setPurchaseOrderStatus(db, a, 'ordered'))).toBe('PO_STATUS_INVALID')
    expect(setPurchaseOrderStatus(db, c, 'ordered').order.number).toBe('PO-2026-0002')
    // a sales invoice cannot name the order: posting it would mark the order received
    expect(refused(() => draft('sale', w.customerNl, '2026-03-02', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })], { po_id: c }))).toBe('PO_LINK_INVALID')
    expect(refused(() => draft('purchase', w.supplierEu, '2026-03-02', [line(1000, 14_00, 'NL-P-EU-G', { item_id: w.espresso })], { po_id: c }))).toBe('PO_LINK_INVALID') // another supplier's bill
    expect(refused(() => draft('purchase', w.supplierNl, '2026-03-02', [line(1000, 14_00, 'NL-P-9', { item_id: w.espresso })], { po_id: 999_999 }))).toBe('PO_LINK_INVALID')
    postInvoice(db, billFromPurchaseOrder(db, c).invoice.id)
    expect([getPurchaseOrder(db, c).order.status, stock(w.espresso)]).toEqual(['received', [5000, 70_00]])
    expect(refused(() => billFromPurchaseOrder(db, c))).toBe('PO_STATUS_INVALID')
    sound()
  })
})

// ------------------------------------------------------------------ hash chain

describe('hash chain', () => {
  const dir = mkdtempSync(join(tmpdir(), 'helder-adversarial-'))
  const copies: DatabaseSync[] = []
  afterAll(() => {
    for (const c of copies) c.close()
    rmSync(dir, { recursive: true, force: true })
  })

  /** A copy of the books in a scratch file with the immutability triggers dropped: what someone with a SQLite editor could do. */
  const unguardedCopy = (): DatabaseSync => {
    const path = join(dir, `copy-${copies.length}.db`)
    db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`)
    const copy = new DatabaseSync(path)
    copies.push(copy)
    copy.exec('PRAGMA foreign_keys = OFF; DROP TRIGGER jl_immutable_update; DROP TRIGGER jl_immutable_insert; DROP TRIGGER jl_immutable_delete; DROP TRIGGER je_immutable_update; DROP TRIGGER je_immutable_delete')
    return copy
  }
  const books = () => {
    buyEspresso()
    const inv = post('sale', w.customerNl, '2026-02-01', [line(2000, 24_50, 'NL-S-9', { item_id: w.espresso }), line(1000, 85_00, 'NL-S-21', { item_id: w.training })])
    pay(inv.id, '2026-02-10', inv.gross_fc)
    postManualEntry(db, { date: '2026-02-11', description: 'Huur', lines: [{ account_id: acc('4100'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 900_00 }] })
    expect(verifyChain(db)).toEqual({ ok: true, entries: 4, broken: [] })
  }
  /** The hash as ledger.ts documents it: sha256(previous hash + canonical JSON of the stored header and lines). */
  const rehash = (d: DB, entryId: number): string => {
    const e = get<JournalEntry>(d, 'SELECT * FROM journal_entries WHERE id = ?', entryId)!
    const lines = all<JournalLine>(d, 'SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no', entryId)
    return createHash('sha256').update((e.prev_hash ?? '') + JSON.stringify([e.entry_no, e.date, e.description, e.source_type, e.reverses_id, e.origin, e.posted_at,
      lines.map((l) => [l.line_no, l.account_id, l.debit_cents, l.credit_cents, l.currency, l.amount_fc, l.contact_id, l.item_id, l.tax_code_id, l.tax_kind, l.memo])])).digest('hex')
  }

  it.each<[string, string, number[]]>([
    ['an amount, kept in balance', 'UPDATE journal_lines SET debit_cents = debit_cents + (debit_cents > 0) * 100, credit_cents = credit_cents + (credit_cents > 0) * 100 WHERE entry_id = 2 AND line_no <= 2', [2]],
    ['a description', "UPDATE journal_entries SET description = 'iets anders' WHERE id = 1", [1]],
    ['a date', "UPDATE journal_entries SET date = '2026-02-02' WHERE id = 2", [2]],
    ['the account of a line', "UPDATE journal_lines SET account_id = (SELECT id FROM accounts WHERE code = '4599') WHERE entry_id = 4 AND line_no = 1", [4]],
    ['a tax tag', 'UPDATE journal_lines SET tax_code_id = NULL, tax_kind = NULL WHERE entry_id = 2 AND tax_kind IS NOT NULL', [2]],
    ['the customer on a line', 'UPDATE journal_lines SET contact_id = 2 WHERE entry_id = 2 AND line_no = 1', [2]],
    ['who posted it', "UPDATE journal_entries SET origin = 'ai_approved' WHERE id = 3", [3]],
    ['an added pair of lines', 'INSERT INTO journal_lines(entry_id, line_no, account_id, debit_cents, credit_cents) VALUES (3, 8, 1, 500, 0), (3, 9, 2, 0, 500)', [3]],
    ['a removed entry in the middle', 'DELETE FROM journal_lines WHERE entry_id = 2; DELETE FROM journal_entries WHERE id = 2', [3, 4]],
    ['a stored hash', "UPDATE journal_entries SET hash = 'ffff' WHERE id = 2", [2, 3]],
  ])('detects in a copy without triggers: %s', (_, tamper, broken) => {
    books()
    const copy = unguardedCopy()
    expect(verifyChain(copy).ok).toBe(true)
    copy.exec(tamper)
    expect(verifyChain(copy)).toMatchObject({ ok: false, broken })
    expect(verifyBooks(copy).checks.find((c) => c.key === 'chain')!.ok).toBe(false)
    // the real database: the same statement is refused and the chain is whole
    expect(refused(() => db.exec(tamper))).toMatch(/^(LEDGER_IMMUTABLE|CONSTRAINT)$/)
    expect(verifyChain(db).ok).toBe(true)
  })

  it('detects an entry that was changed and given a fresh, valid hash: the next link no longer fits', () => {
    books()
    const copy = unguardedCopy()
    copy.exec('UPDATE journal_lines SET debit_cents = debit_cents * 2, credit_cents = credit_cents * 2 WHERE entry_id = 2')
    copy.prepare('UPDATE journal_entries SET hash = ? WHERE id = 2').run(rehash(copy, 2))
    expect(rehash(db, 2)).toBe(get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = 2')!.hash) // the test hashes the way the ledger does
    expect(verifyChain(copy)).toMatchObject({ ok: false, broken: [3] })
  })

  // Open finding (minor, not fixed): the chain has no anchor outside itself, so cutting off its newest entries leaves
  // a shorter chain that is still valid. audit_log ('journal.post' rows) or a stored head hash could anchor it.
  it.fails('detects that the newest entry was cut off', () => {
    books()
    const copy = unguardedCopy()
    copy.exec('DELETE FROM journal_lines WHERE entry_id = 4; DELETE FROM journal_entries WHERE id = 4')
    expect(verifyBooks(copy).ok).toBe(false)
  })
})

// ------------------------------------------------------------------ tax

describe('tax return', () => {
  const Q1 = ['2026-01-01', '2026-03-31'] as const
  const Q2 = ['2026-04-01', '2026-06-30'] as const
  const closed = () => JSON.stringify(all(db, "SELECT * FROM gl WHERE date <= '2026-03-31' ORDER BY line_id"))

  it('cannot change a filed period by any path; what comes later lands in the open period', () => {
    buyEspresso(20_000, 14_00, '2026-01-10') // 280.00 + 25.20
    // 2 h training 170.00 + 35.70; 5 kg espresso 122.50 + 11.03 (11.025): 339.23
    const sale = post('sale', w.customerNl, '2026-02-10', [line(2000, 85_00, 'NL-S-21', { item_id: w.training }), line(5000, 24_50, 'NL-S-9', { item_id: w.espresso })])
    const manual = postManualEntry(db, { date: '2026-02-15', description: 'Huur', lines: [{ account_id: acc('4100'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 900_00 }] })
    const paid = bankLine('2026-03-20', 339_23, 'factuur 2026-0001')
    const costs = bankLine('2026-03-25', -60_50, 'bankkosten')
    const early = bankLine('2026-03-05', -100_00, 'kantoorartikelen')
    reconcile(db, { bank_tx_id: early, allocations: [{ type: 'account', account_id: acc('4599'), amount_cents: 100_00 }] })
    const inQ1 = draft('sale', w.customerNl, '2026-03-30', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })])

    // due 35.70 -> 35 and 11.03 -> 11; deductible 25.20 -> 26: 46 - 26 = 20.00
    const filed = fileTaxReturn(db, ...Q1)
    expect([filed.payable_cents, filed.raw_payable_cents]).toEqual([20_00, 21_53])
    const before = computeTaxReturn(db, ...Q1)
    const ledger = closed()

    // every path that would write into the closed quarter
    expect(refused(() => postInvoice(db, inQ1.id))).toBe('PERIOD_LOCKED')
    expect(refused(() => creditInvoice(db, sale.id, '2026-03-15'))).toBe('PERIOD_LOCKED')
    expect(refused(() => pay(sale.id, '2026-03-30', 100_00))).toBe('PERIOD_LOCKED')
    expect(refused(() => postManualEntry(db, { date: '2026-03-31', description: 'x', lines: [{ account_id: acc('4100'), debit_cents: 1 }, { account_id: acc('1650'), credit_cents: 1 }] }))).toBe('PERIOD_LOCKED')
    expect(refused(() => reverseEntry(db, manual, '2026-02-20'))).toBe('PERIOD_LOCKED')
    expect(refused(() => adjustStock(db, { item_id: w.espresso, date: '2026-03-01', qty_milli: -1000 }))).toBe('PERIOD_LOCKED')
    expect(refused(() => fileTaxReturn(db, ...Q1))).toBe('TAX_PERIOD_NOT_CONTIGUOUS')
    expect(refused(() => fileTaxReturn(db, '2026-03-01', '2026-06-30'))).toBe('TAX_PERIOD_NOT_CONTIGUOUS')
    expect(refused(() => db.exec('UPDATE tax_returns SET payable_cents = 0'))).toBe('TAX_RETURN_IMMUTABLE')
    expect(refused(() => db.exec('DELETE FROM tax_returns'))).toBe('TAX_RETURN_IMMUTABLE')
    expect(refused(() => db.exec("UPDATE journal_entries SET date = '2026-04-01' WHERE date <= '2026-03-31'"))).toBe('LEDGER_IMMUTABLE')
    expect(refused(() => db.exec("UPDATE journal_lines SET tax_kind = NULL, tax_code_id = NULL WHERE tax_kind = 'tax'"))).toBe('LEDGER_IMMUTABLE')

    // paths that are allowed after closing: they book on the first open day, or on the date given
    const dateOf = (t: BankTransaction) => get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', t.journal_entry_id)!.date
    expect(dateOf(reconcile(db, { bank_tx_id: paid, allocations: [{ type: 'invoice', invoice_id: sale.id, amount_cents: 339_23 }] }))).toBe('2026-04-01')
    expect(dateOf(reconcile(db, { bank_tx_id: costs, allocations: [{ type: 'account', account_id: acc('4599'), amount_cents: 60_50, tax_code_id: tc('NL-P-21') }] }))).toBe('2026-04-01')
    unreconcile(db, early)
    expect(get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE reverses_id IS NOT NULL')!.date).toBe('2026-04-01')
    expect(creditInvoice(db, sale.id).invoice.issue_date).toBe('2026-11-16')
    const moved = updateInvoice(db, inQ1.id, { kind: 'sale', contact_id: w.customerNl, issue_date: '2026-04-02', lines: [line(1000, 85_00, 'NL-S-21', { item_id: w.training })] })
    expect(postInvoice(db, moved.invoice.id).invoice.number).toBe('2026-0003')

    expect(computeTaxReturn(db, ...Q1)).toEqual(before)
    expect(closed()).toBe(ledger)
    expect(listTaxReturns(db)).toHaveLength(1)
    expect(listTaxReturns(db)[0]).toMatchObject({ from: Q1[0], to: Q1[1], payable_cents: 20_00, sha256: filed.sha256 })
    // the bank costs of March are in the second quarter's input tax: 60.50 x 21 / 121 = 10.50
    expect(computeTaxReturn(db, ...Q2).boxes.find((b) => b.code === '5b')!.raw_tax_cents).toBe(10_50)
    sound()
  })

  it('puts a later credit note in the open period and leaves the filed one alone', () => {
    const sale = post('sale', w.customerNl, '2026-02-10', [line(1000, 1000_00, 'NL-S-21', { item_id: w.training })])
    const q1 = fileTaxReturn(db, ...Q1)
    expect([q1.payable_cents, bal('1500'), bal('1590')]).toEqual([210_00, 0, -210_00])
    creditInvoice(db, sale.id, '2026-04-10')
    const box = (r: ReturnType<typeof computeTaxReturn>) => r.boxes.find((b) => b.code === '1a')!
    expect([box(computeTaxReturn(db, ...Q1)).raw_base_cents, box(computeTaxReturn(db, ...Q1)).raw_tax_cents]).toEqual([1000_00, 210_00])
    const q2 = computeTaxReturn(db, ...Q2)
    expect([box(q2).raw_base_cents, box(q2).raw_tax_cents, box(q2).tax_cents, q2.payable_cents]).toEqual([-1000_00, -210_00, -210_00, -210_00])
    fileTaxReturn(db, ...Q2)
    expect([bal('1500'), bal('1590')]).toEqual([0, 0])
    sound()
  })

  it('adds up over consecutive periods before rounding, and settles each period to its rounded figure', () => {
    // Q1: 1.333 h x 85.00 = 113.305 -> 113.31, tax 23.80 | 0.777 x 33.33 = 25.90 at 9%, tax 2.33
    const first = post('sale', w.customerNl, '2026-01-15', [line(1333, 85_00, 'NL-S-21', { item_id: w.training })])
    post('sale', w.customerNl, '2026-02-20', [line(777, 33_33, 'NL-S-9', { item_id: w.training })])
    post('purchase', w.supplierEu, '2026-03-03', [line(1000, 123_45, 'NL-P-EU-S')]) // self-assessed 25.92 in 4b and 5b
    post('purchase', w.supplierNl, '2026-03-10', [line(1000, 99_99, 'NL-P-21')]) // 21.00
    // Q2
    post('sale', w.customerNl, '2026-04-11', [line(1000, 199_99, 'NL-S-21', { item_id: w.training })]) // 42.00
    creditInvoice(db, first.id, '2026-05-05')
    post('purchase', w.supplierNl, '2026-06-01', [line(1000, 45_55, 'NL-P-9')]) // 4.10

    const [q1, q2, h1] = [computeTaxReturn(db, ...Q1), computeTaxReturn(db, ...Q2), computeTaxReturn(db, Q1[0], Q2[1])]
    for (const b of h1.boxes) {
      const [a, c] = [q1.boxes.find((x) => x.code === b.code)!, q2.boxes.find((x) => x.code === b.code)!]
      expect([b.raw_base_cents, b.raw_tax_cents, b.lines], b.code).toEqual([a.raw_base_cents + c.raw_base_cents, a.raw_tax_cents + c.raw_tax_cents, a.lines + c.lines])
    }
    // Q1: due 23.80 + 2.33 + 25.92 = 52.05, deductible 25.92 + 21.00 = 46.92 -> exactly 5.13; filed 23 + 2 + 25 - 47 = 3.00
    expect([q1.raw_payable_cents, q1.payable_cents]).toEqual([5_13, 3_00])
    // Q2: due 42.00 - 23.80 = 18.20, deductible 4.10 -> exactly 14.10; filed 18 - 5 = 13.00
    expect([q2.raw_payable_cents, q2.payable_cents]).toEqual([14_10, 13_00])
    // rounding is per box and per return, so the half year is not the sum of its quarters: 1a 42.00, 1b 2.33 -> 2, 4b 25.92 -> 25, 5b 51.02 -> 52: 17.00
    expect([h1.raw_payable_cents, h1.payable_cents]).toEqual([19_23, 17_00])

    fileTaxReturn(db, ...Q1)
    fileTaxReturn(db, ...Q2)
    expect([bal('1500'), bal('1510'), bal('1520'), bal('1530')]).toEqual([0, 0, 0, 0])
    expect([bal('1590'), role('rounding')]).toEqual([-16_00, -3_23]) // owed 3.00 + 13.00; 2.13 + 1.10 rounded away in the company's favour
    sound()
  })

  it('refuses a period that has not begun, which would lock the books for good', () => {
    post('sale', w.customerNl, '2026-02-10', [line(1000, 100_00, 'NL-S-21', { item_id: w.training })])
    expect(refused(() => fileTaxReturn(db, '2026-01-01', '9999-12-31'))).toBe('TAX_PERIOD_IN_FUTURE')
    expect(refused(() => fileTaxReturn(db, '2026-01-01', '2027-03-31'))).toBe('TAX_PERIOD_IN_FUTURE')
    expect(refused(() => fileTaxReturn(db, '2026-01-01', '2027-01-01'))).toBe('TAX_PERIOD_IN_FUTURE')
    expect(fileTaxReturn(db, '2026-01-01', '2026-12-31').warnings.map((x) => x.code)).toEqual(['PERIOD_NOT_ELAPSED']) // the running quarter may be closed early
  })
})

// ------------------------------------------------------------------ proposals

describe('proposals', () => {
  const title = { nl: 'Voorstel', en: 'Proposal' }
  const propose = (kind: Parameters<typeof createProposal>[1]['kind'], payload: unknown, rest: object = {}) => createProposal(db, { kind, title, payload, engine: 'rules', ...rest })
  const billOf = (patch: object = {}) => ({ invoice: { kind: 'purchase', contact_id: w.supplierNl, issue_date: '2026-03-01', external_ref: 'F-77', lines: [line(1000, 100_00, 'NL-P-21')], ...patch } })
  const rent = (patch: object = {}) => ({ date: '2026-03-01', description: 'Huur maart', lines: [{ account_id: acc('4100'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 900_00 }], ...patch })

  it('applies an approval exactly once', () => {
    const p = propose('bill', billOf())
    const done = approveProposal(db, p.id)
    expect([done.status, done.result_type, count('invoices')]).toEqual(['approved', 'invoice', 1])
    expect(refused(() => approveProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect(refused(() => approveProposal(db, p.id, billOf({ external_ref: 'F-78' })))).toBe('PROPOSAL_DECIDED')
    expect(refused(() => rejectProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    // approval makes a draft: nothing is in the books until a person posts it
    expect([getInvoice(db, done.result_id!).invoice.status, count('journal_entries')]).toEqual(['draft', 0])

    // two suggestions for one bank line: the second approval finds the line already explained and stays undecided
    const sale = post('sale', w.customerNl, '2026-03-02', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })])
    const match = { bank_tx_id: bankLine('2026-03-10', sale.gross_cents), allocations: [{ type: 'invoice', invoice_id: sale.id, amount_cents: sale.gross_cents }] }
    const [m1, m2] = [propose('bank_match', match), propose('bank_match', match)]
    approveProposal(db, m1.id)
    expect(refused(() => approveProposal(db, m2.id))).toBe('ALREADY_RECONCILED')
    expect([getProposal(db, m2.id).status, count('payments'), getInvoice(db, sale.id).open_fc]).toEqual(['pending', 1, 0])
    sound()
  })

  it('never approves a rejected, withdrawn or unknown proposal', () => {
    const p = propose('journal', rent())
    rejectProposal(db, p.id)
    expect(refused(() => approveProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect(refused(() => approveProposal(db, p.id, rent()))).toBe('PROPOSAL_DECIDED')
    expect(refused(() => rejectProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    const s = propose('journal', rent(), { dedupe_key: 'rent:2026-03' })
    expect(supersede(db, 'rent:')).toBe(1)
    expect(refused(() => approveProposal(db, s.id))).toBe('PROPOSAL_DECIDED')
    for (const id of [0, -1, 1.5, NaN, 999_999]) expect(refused(() => approveProposal(db, id)), String(id)).toBe('NOT_FOUND')
    expect(count('journal_entries')).toBe(0)
  })

  it('checks an edited or tampered payload again before anything is written', () => {
    const p = propose('bill', billOf())
    const cases: [unknown, string][] = [
      [billOf({ gross_fc: 1 }), 'UNKNOWN_FIELD'], // totals are computed, never taken from a payload
      [billOf({ lines: [{ ...line(1000, 100_00, 'NL-P-21'), net_fc: 1 }] }), 'UNKNOWN_FIELD'],
      [billOf({ status: 'posted', number: 'INK-2026-9999' }), 'UNKNOWN_FIELD'],
      [billOf({ kind: 'sale' }), 'PROPOSAL_KIND_MISMATCH'],
      [billOf({ lines: [line(1.5, 100_00, 'NL-P-21')] }), 'ZodError'],
      [billOf({ lines: [line(1000, NaN, 'NL-P-21')] }), 'ZodError'],
      [billOf({ issue_date: '2026-02-30' }), 'ZodError'],
      [billOf({ contact_id: 999_999 }), 'NOT_FOUND'],
      [billOf({ lines: [line(1000, 100_00, 'NL-S-21')] }), 'TAX_CODE_MISMATCH'],
      [billOf({ lines: [line(1000, 100_00, 'NL-P-21', { account_id: acc('1600') })] }), 'CONTROL_ACCOUNT'],
      [billOf({ lines: [line(1_000_000_000, 100_000_000_00, 'NL-P-21')] }), 'AMOUNT_TOO_LARGE'],
      ['geen object', 'ZodError'],
    ]
    for (const [payload, code] of cases) expect(refused(() => approveProposal(db, p.id, payload)), JSON.stringify(payload)).toBe(code)
    // the same through the stored row, as if another program wrote to the proposals table
    db.prepare('UPDATE proposals SET payload = ? WHERE id = ?').run(JSON.stringify(billOf({ gross_fc: 1, paid_fc: 121_00 })), p.id)
    expect(refused(() => approveProposal(db, p.id))).toBe('UNKNOWN_FIELD')
    expect([getProposal(db, p.id).status, count('invoices'), count('contacts')]).toEqual(['pending', 0, 4])

    const j = propose('journal', rent())
    const journals: [unknown, string][] = [
      [rent({ lines: [{ account_id: acc('4100'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 899_99 }] }), 'LEDGER_UNBALANCED'],
      [rent({ lines: [{ account_id: acc('1300'), debit_cents: 900_00 }, { account_id: acc('8000'), credit_cents: 900_00 }] }), 'CONTROL_ACCOUNT'],
      [rent({ lines: [{ account_id: acc('1500'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 900_00 }] }), 'TAX_CODE_REQUIRED'],
      [rent({ entry_no: 1, hash: 'x', status: 'posted' }), 'UNKNOWN_FIELD'],
      [rent({ lines: [{ account_id: acc('4100'), debit_cents: 0.5 }, { account_id: acc('1650'), credit_cents: 0.5 }] }), 'ZodError'],
    ]
    for (const [payload, code] of journals) expect(refused(() => approveProposal(db, j.id, payload)), JSON.stringify(payload)).toBe(code)
    expect(count('journal_entries')).toBe(0)
    expect(approveProposal(db, j.id).status).toBe('approved')
    expect(get<JournalEntry>(db, 'SELECT * FROM journal_entries')).toMatchObject({ origin: 'ai_approved', entry_no: 1 })
  })
})

// ------------------------------------------------------------------ control accounts

describe('control accounts', () => {
  // receivables, payables, bank, stock, output and input tax: each is proven against a sub-ledger by verifyBooks
  it.each(['1300', '1600', '1100', '3000', '1500', '1530'])('%s takes no invoice line and no loose bank amount', (code) => {
    expect(refused(() => createInvoice(db, { kind: 'sale', contact_id: w.customerNl, issue_date: '2026-03-01', lines: [line(1000, 100_00, 'NL-S-21', { account_id: acc(code) })] }))).toBe('CONTROL_ACCOUNT')
    expect(refused(() => createInvoice(db, { kind: 'purchase', contact_id: w.supplierNl, issue_date: '2026-03-01', lines: [line(1000, 100_00, 'NL-P-21', { account_id: acc(code) })] }))).toBe('CONTROL_ACCOUNT')
    const tx = bankLine('2026-03-02', -50_00)
    expect(refused(() => reconcile(db, { bank_tx_id: tx, allocations: [{ type: 'account', account_id: acc(code), amount_cents: 50_00 }] }))).toBe('CONTROL_ACCOUNT')
  })

  it('take no manual entry, except a tagged line on a tax account', () => {
    for (const code of ['1300', '1600', '1100', '3000'])
      expect(refused(() => postManualEntry(db, { date: '2026-03-01', description: 'los', lines: [{ account_id: acc(code), debit_cents: 5_00 }, { account_id: acc('4599'), credit_cents: 5_00 }] })), code).toBe('CONTROL_ACCOUNT')
    postManualEntry(db, { date: '2026-03-01', description: 'Bon tankstation', lines: [
      { account_id: acc('4599'), debit_cents: 100_00, tax_code_id: tc('NL-P-21'), tax_kind: 'base' },
      { account_id: acc('1530'), debit_cents: 21_00, tax_code_id: tc('NL-P-21'), tax_kind: 'deduct' },
      { account_id: acc('1650'), credit_cents: 121_00 },
    ] })
    expect(computeTaxReturn(db, '2026-01-01', '2026-03-31').boxes.find((b) => b.code === '5b')!.raw_tax_cents).toBe(21_00)
    sound()
  })

  it('cannot be reached through a contact default, an item, a new bank account or a draft that went stale', () => {
    const bill = (lines: Line[]) => ({ kind: 'purchase' as const, contact_id: w.supplierNl, issue_date: '2026-03-01', lines })
    const item = (sku: string, rest: object = {}) => ({ sku, name_nl: sku, name_en: sku, kind: 'stock' as const, ...rest })

    updateContact(db, w.supplierNl, { default_account_id: acc('1600') })
    expect(refused(() => createInvoice(db, bill([line(1000, 100_00, 'NL-P-21')])))).toBe('CONTROL_ACCOUNT')
    updateContact(db, w.supplierNl, { default_account_id: null })

    expect(refused(() => createItem(db, item('X-1', { revenue_account_id: acc('1300') })))).toBe('CONTROL_ACCOUNT')
    expect(refused(() => createItem(db, item('X-1', { cogs_account_id: acc('3000') })))).toBe('CONTROL_ACCOUNT')
    expect(refused(() => createItem(db, item('X-1', { inventory_account_id: acc('1100') })))).toBe('CONTROL_ACCOUNT')
    expect(refused(() => updateItem(db, w.espresso, { cogs_account_id: acc('1530') }))).toBe('CONTROL_ACCOUNT')
    // an account that already carries amounts cannot become a stock account: they would never tie to stock movements
    postManualEntry(db, { date: '2026-03-01', description: 'Kosten', lines: [{ account_id: acc('4599'), debit_cents: 5_00 }, { account_id: acc('1650'), credit_cents: 5_00 }] })
    expect(refused(() => createItem(db, item('X-1', { inventory_account_id: acc('4599') })))).toBe('CONTROL_ACCOUNT')
    // a second, still empty stock account is fine and is proven like the first
    const tools = createItem(db, item('TOOL-1', { inventory_account_id: acc('2300') })).id
    post('purchase', w.supplierNl, '2026-03-01', [line(2000, 50_00, 'NL-P-21', { item_id: tools })])
    expect([bal('2300'), bal('3000')]).toEqual([100_00, 0])
    sound()

    // a draft bill for a service that becomes a stock item before posting: the goods land on the stock account
    const service = createItem(db, { sku: 'SVC-1', name_nl: 'x', name_en: 'x', kind: 'service' }).id
    const d1 = draft('purchase', w.supplierNl, '2026-03-02', [line(3000, 10_00, 'NL-P-21', { item_id: service })])
    updateItem(db, service, { kind: 'stock' })
    postInvoice(db, d1.id)
    expect([stock(service), bal('3000')]).toEqual([[3000, 30_00], 30_00])
    // a draft bill for a stock item whose stock account changes before posting
    const moved = createItem(db, item('MOVE-1')).id
    const d2 = draft('purchase', w.supplierNl, '2026-03-03', [line(1000, 40_00, 'NL-P-21', { item_id: moved })])
    updateItem(db, moved, { inventory_account_id: acc('2300') })
    expect(getInvoice(db, postInvoice(db, d2.id).invoice.id).lines[0].account_id).toBe(acc('2300'))
    expect([bal('2300'), bal('3000')]).toEqual([140_00, 30_00])
    sound()

    // a draft on the cash account, which then becomes the ledger account of a bank account
    const d3 = draft('purchase', w.supplierNl, '2026-03-04', [line(1000, 10_00, 'NL-P-0', { account_id: acc('1000') })])
    createBankAccount(db, { name: 'Kas', iban: 'NL91ABNA0417164300', account_code: '1000' })
    expect(refused(() => postInvoice(db, d3.id))).toBe('CONTROL_ACCOUNT')
    // and a ledger account with amounts on it cannot become a bank account
    expect(refused(() => createBankAccount(db, { name: 'Kruisposten', iban: 'NL20INGB0001234567', account_code: '2300' }))).toBe('ACCOUNT_NOT_AVAILABLE')
    sound()
  })
})

// ------------------------------------------------------------------ reports

describe('reports', () => {
  it('tie the ageing to receivables and payables on every date, also when money moved before the invoice date', () => {
    const inv = post('sale', w.customerNl, '2026-03-10', [line(1000, 100_00, 'NL-S-21', { item_id: w.training })]) // 121.00
    pay(inv.id, '2026-03-01', 50_00) // a deposit, received before the invoice date
    const bill = post('purchase', w.supplierNl, '2026-03-12', [line(1000, 200_00, 'NL-P-21')]) // 242.00
    pay(bill.id, '2026-03-05', 42_00)
    creditInvoice(db, inv.id, '2026-03-20')
    for (const day of ['2026-02-28', '2026-03-01', '2026-03-09', '2026-03-10', '2026-03-12', '2026-03-19', '2026-03-20', '2026-12-31']) {
      expect(agedItems(db, 'sale', day).total.total_cents, `receivables ${day}`).toBe(bal('1300', day))
      expect(agedItems(db, 'purchase', day).total.total_cents, `payables ${day}`).toBe(0 - bal('1600', day))
    }
    expect([agedItems(db, 'sale', '2026-03-05').total.total_cents, agedItems(db, 'sale', '2026-03-10').total.total_cents, agedItems(db, 'sale', '2026-03-20').total.total_cents]).toEqual([-50_00, 71_00, -50_00])
    const tb = trialBalance(db, { to: '2026-12-31' })
    const bs = balanceSheet(db, '2026-12-31')
    expect([tb.debit_cents - tb.credit_cents, tb.rows.reduce((s, r) => s + r.closing_cents, 0)]).toEqual([0, 0])
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)
    expect(profitAndLoss(db, '2026-01-01', '2026-12-31').net_result_cents).toBe(bs.current_result_cents)
    sound()
  })
})

// ------------------------------------------------------------------ input validation

describe('input validation', () => {
  const BAD_IDS = [NaN, 1.5, -1, 0, 999_999, Infinity, 2 ** 53]
  const BAD_DATES = ['2026-02-30', '2026-13-01', '2026-1-1', '26-01-01', '', 'gisteren', 20260101, null]
  const BAD_AMOUNTS = [NaN, 0.5, Infinity, -Infinity, 2 ** 53, '5', null]
  const defined = (values: unknown[]) => values.filter((v) => v !== null) // for optional fields, where null means "use the default"

  it('refuses nonsense at every entry point and changes nothing', () => {
    buyEspresso()
    const bill = getInvoice(db, 1).invoice
    const sale = post('sale', w.customerNl, '2026-02-01', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })])
    const d = draft('sale', w.customerNl, '2026-02-02', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })])
    const cn = creditInvoice(db, post('sale', w.customerNl, '2026-02-03', [line(1000, 85_00, 'NL-S-21', { item_id: w.training })]).id, '2026-02-04').invoice
    const journal = { date: '2026-02-05', description: 'Huur', lines: [{ account_id: acc('4100'), debit_cents: 900_00 }, { account_id: acc('1650'), credit_cents: 900_00 }] }
    const manual = postManualEntry(db, journal)
    const reversed = postManualEntry(db, journal)
    reverseEntry(db, reversed, '2026-02-06')
    const moneyIn = bankLine('2026-02-07', sale.gross_cents)
    const order = { supplier_id: w.supplierNl, order_date: '2026-02-08', lines: [{ item_id: w.espresso, qty_milli: 5000 }] }
    const po = createPurchaseOrder(db, order).order.id
    const proposal = createProposal(db, { kind: 'journal', title: { nl: 'x', en: 'x' }, payload: journal, engine: 'rules' }).id

    const problems: string[] = []
    const no = (label: string, fn: () => unknown, expected?: string) => {
      const code = refused(fn)
      if (code === 'no error' || code.startsWith('unexpected') || (expected && code !== expected)) problems.push(`${label}: ${code}`)
    }
    const invoice = (patch: object = {}, linePatch: object = {}) => ({ kind: 'sale', contact_id: w.customerNl, issue_date: '2026-02-10', ...patch, lines: [{ ...line(1000, 85_00, 'NL-S-21'), ...linePatch }] }) as never
    const payment = (patch: object) => ({ invoice_id: sale.id, date: '2026-02-10', bank_account_id: w.bank, amount_fc: 10_00, ...patch }) as never
    const adjust = (patch: object) => ({ item_id: w.espresso, date: '2026-02-10', qty_milli: 1000, unit_cost_cents: 14_00, ...patch }) as never
    const entry = (patch: object = {}, linePatch: object = {}) => ({ ...journal, ...patch, lines: [{ ...journal.lines[0], ...linePatch }, journal.lines[1]] }) as never
    const bankTx = (patch: object) => [{ bank_account_id: w.bank, date: '2026-02-10', amount_cents: 10_00, description: 'ok' }, { bank_account_id: w.bank, date: '2026-02-10', amount_cents: 10_00, ...patch }] as never
    const alloc = (allocations: unknown, bank_tx_id: unknown = moneyIn) => ({ bank_tx_id, allocations }) as never
    const forInvoice = (patch: object = {}) => [{ type: 'invoice', invoice_id: sale.id, amount_cents: sale.gross_cents, ...patch }]
    const forAccount = (patch: object = {}) => [{ type: 'account', account_id: acc('8000'), amount_cents: sale.gross_cents, ...patch }]
    const purchaseOrder = (patch: object = {}, linePatch: object = {}) => ({ ...order, ...patch, lines: [{ ...order.lines[0], ...linePatch }] }) as never
    const contact = (patch: object) => ({ kind: 'customer', name: 'Nieuw', ...patch }) as never
    const item = (patch: object) => ({ sku: 'NEW-1', name_nl: 'Nieuw', name_en: 'New', kind: 'service', ...patch }) as never

    for (const id of BAD_IDS as never[]) {
      for (const [name, fn] of Object.entries({
        postInvoice: () => postInvoice(db, id), deleteInvoice: () => deleteInvoice(db, id), getInvoice: () => getInvoice(db, id), creditInvoice: () => creditInvoice(db, id),
        updateInvoice: () => updateInvoice(db, id, invoice()), reverseEntry: () => reverseEntry(db, id), unreconcile: () => unreconcile(db, id),
        linkToManual: () => linkToManual(db, id, id), approveProposal: () => approveProposal(db, id), rejectProposal: () => rejectProposal(db, id),
        setPurchaseOrderStatus: () => setPurchaseOrderStatus(db, id, 'ordered'), billFromPurchaseOrder: () => billFromPurchaseOrder(db, id),
        getPurchaseOrder: () => getPurchaseOrder(db, id), updatePurchaseOrder: () => updatePurchaseOrder(db, id, purchaseOrder()),
        updateContact: () => updateContact(db, id, { name: 'x' }), updateItem: () => updateItem(db, id, { name_nl: 'x' }),
        'createInvoice contact': () => createInvoice(db, invoice({ contact_id: id })), 'createInvoice item': () => createInvoice(db, invoice({}, { item_id: id })),
        'createInvoice tax code': () => createInvoice(db, invoice({}, { tax_code_id: id })), 'createInvoice account': () => createInvoice(db, invoice({}, { account_id: id })),
        'createInvoice document': () => createInvoice(db, invoice({ document_id: id })), 'createInvoice order': () => createInvoice(db, invoice({ kind: 'purchase', po_id: id }, { tax_code_id: tc('NL-P-21') })),
        'recordPayment invoice': () => recordPayment(db, payment({ invoice_id: id })), 'recordPayment bank': () => recordPayment(db, payment({ bank_account_id: id })),
        'adjustStock item': () => adjustStock(db, adjust({ item_id: id })),
        'postManualEntry account': () => postManualEntry(db, entry({}, { account_id: id })), 'postManualEntry contact': () => postManualEntry(db, entry({}, { contact_id: id })),
        'import bank account': () => importBankTransactions(db, bankTx({ bank_account_id: id })),
        'reconcile line': () => reconcile(db, alloc(forInvoice(), id)), 'reconcile invoice': () => reconcile(db, alloc(forInvoice({ invoice_id: id }))),
        'reconcile account': () => reconcile(db, alloc(forAccount({ account_id: id }))), 'reconcile tax code': () => reconcile(db, alloc(forAccount({ tax_code_id: id }))),
        'reconcile contact': () => reconcile(db, alloc(forAccount({ contact_id: id }))),
        'createPurchaseOrder supplier': () => createPurchaseOrder(db, purchaseOrder({ supplier_id: id })), 'createPurchaseOrder item': () => createPurchaseOrder(db, purchaseOrder({}, { item_id: id })),
        'createContact tax code': () => createContact(db, contact({ default_tax_code_id: id })), 'createContact account': () => createContact(db, contact({ default_account_id: id })),
        'createItem account': () => createItem(db, item({ revenue_account_id: id })), 'createItem supplier': () => createItem(db, item({ supplier_id: id })),
        'createProposal bank line': () => createProposal(db, { kind: 'journal', title: { nl: 'x', en: 'x' }, payload: journal, engine: 'rules', bank_tx_id: id }),
      })) no(`${name} with id ${id}`, fn)
    }

    for (const date of BAD_DATES as never[]) {
      for (const [name, fn] of Object.entries({
        'createInvoice issue': () => createInvoice(db, invoice({ issue_date: date })), 'updateInvoice issue': () => updateInvoice(db, d.id, invoice({ issue_date: date })),
        creditInvoice: () => creditInvoice(db, sale.id, date), recordPayment: () => recordPayment(db, payment({ date })), adjustStock: () => adjustStock(db, adjust({ date })),
        postManualEntry: () => postManualEntry(db, entry({ date })), reverseEntry: () => reverseEntry(db, manual, date), import: () => importBankTransactions(db, bankTx({ date })),
        createPurchaseOrder: () => createPurchaseOrder(db, purchaseOrder({ order_date: date })),
        'fileTaxReturn from': () => fileTaxReturn(db, date, '2026-03-31'), 'fileTaxReturn to': () => fileTaxReturn(db, '2026-01-01', date),
        'computeTaxReturn from': () => computeTaxReturn(db, date, '2026-03-31'), 'computeTaxReturn to': () => computeTaxReturn(db, '2026-01-01', date),
        ecSalesList: () => ecSalesList(db, '2026-01-01', date), taxPeriod: () => taxPeriod(db, date), profitAndLoss: () => profitAndLoss(db, date, '2026-12-31'),
        setRate: () => setRate(db, 'USD', date, 900_000),
      })) no(`${name} with date ${JSON.stringify(date)}`, fn)
      if (date !== null) {
        no(`createInvoice due date ${date}`, () => createInvoice(db, invoice({ due_date: date })))
        no(`createPurchaseOrder expected date ${date}`, () => createPurchaseOrder(db, purchaseOrder({ expected_date: date })))
      }
    }

    for (const n of BAD_AMOUNTS as never[]) {
      for (const [name, fn] of Object.entries({
        'invoice quantity': () => createInvoice(db, invoice({}, { qty_milli: n })), 'invoice price': () => createInvoice(db, invoice({}, { unit_price_fc: n })),
        'payment amount': () => recordPayment(db, payment({ amount_fc: n })), 'stock quantity': () => adjustStock(db, adjust({ qty_milli: n })),
        'bank amount': () => importBankTransactions(db, bankTx({ amount_cents: n })), 'allocation amount': () => reconcile(db, alloc(forInvoice({ amount_cents: n }))),
        'order quantity': () => createPurchaseOrder(db, purchaseOrder({}, { qty_milli: n })), 'exchange rate': () => setRate(db, 'USD', '2026-02-01', n),
      })) no(`${name} ${n}`, fn)
    }
    for (const n of defined(BAD_AMOUNTS) as never[]) {
      for (const [name, fn] of Object.entries({
        'invoice discount': () => createInvoice(db, invoice({}, { discount_bp: n })), 'invoice rate': () => createInvoice(db, invoice({ currency: 'USD', fx_rate_micro: n })),
        'payment cash': () => recordPayment(db, payment({ amount_cents: n })), 'stock cost': () => adjustStock(db, adjust({ unit_cost_cents: n })),
        'journal debit': () => postManualEntry(db, entry({}, { debit_cents: n })), 'allocation fc': () => reconcile(db, alloc(forInvoice({ amount_fc: n }))),
        'order price': () => createPurchaseOrder(db, purchaseOrder({}, { unit_price_fc: n })), 'item price': () => createItem(db, item({ sales_price_cents: n })),
        'payment terms': () => createContact(db, contact({ payment_terms_days: n })), 'proposal confidence': () => createProposal(db, { kind: 'journal', title: { nl: 'x', en: 'x' }, payload: journal, engine: 'rules', confidence: n }),
      })) no(`${name} ${n}`, fn)
    }

    // out of range, wrong kind, wrong state
    const cases: [string, () => unknown, string][] = [
      ['quantity 0', () => createInvoice(db, invoice({}, { qty_milli: 0 })), 'ZodError'],
      ['quantity above the maximum', () => createInvoice(db, invoice({}, { qty_milli: 1_000_000_001 })), 'ZodError'],
      ['negative price', () => createInvoice(db, invoice({}, { unit_price_fc: -1 })), 'ZodError'],
      ['price above the maximum', () => createInvoice(db, invoice({}, { unit_price_fc: 100_000_000_01 })), 'ZodError'],
      ['discount above 100%', () => createInvoice(db, invoice({}, { discount_bp: 10_001 })), 'ZodError'],
      ['no lines', () => createInvoice(db, { ...(invoice() as object), lines: [] } as never), 'ZodError'],
      ['201 lines', () => createInvoice(db, { ...(invoice() as object), lines: Array.from({ length: 201 }, () => line(1000, 1, 'NL-S-21')) } as never), 'ZodError'],
      ['unknown kind of document', () => createInvoice(db, invoice({ kind: 'credit' })), 'ZodError'],
      ['purchase tax code on a sale', () => createInvoice(db, invoice({}, { tax_code_id: tc('NL-P-21') })), 'TAX_CODE_MISMATCH'],
      ['sales tax code on a bill', () => createInvoice(db, invoice({ kind: 'purchase', contact_id: w.supplierNl })), 'TAX_CODE_MISMATCH'],
      ['lower-case currency', () => createInvoice(db, invoice({ currency: 'usd' })), 'ZodError'],
      ['currency without a rate', () => createInvoice(db, invoice({ currency: 'GBP' })), 'FX_RATE_MISSING'],
      ['due before issue', () => createInvoice(db, invoice({ due_date: '2026-02-09' })), 'INVALID_DUE_DATE'],
      ['update a posted invoice', () => updateInvoice(db, sale.id, invoice()), 'DOCUMENT_IMMUTABLE'],
      ['delete a posted invoice', () => deleteInvoice(db, sale.id), 'DOCUMENT_IMMUTABLE'],
      ['post a posted invoice', () => postInvoice(db, sale.id), 'DOCUMENT_IMMUTABLE'],
      ['raw update of a posted invoice', () => db.exec(`UPDATE invoices SET gross_fc = gross_fc + 1, net_fc = net_fc + 1 WHERE id = ${sale.id}`), 'DOCUMENT_IMMUTABLE'],
      ['raw delete of a posted invoice line', () => db.exec(`DELETE FROM invoice_lines WHERE invoice_id = ${sale.id}`), 'DOCUMENT_IMMUTABLE'],
      ['credit a draft', () => creditInvoice(db, d.id), 'NOT_CREDITABLE'],
      ['credit a credit note', () => creditInvoice(db, cn.id), 'NOT_CREDITABLE'],
      ['pay a draft', () => recordPayment(db, payment({ invoice_id: d.id })), 'PAYMENT_GUARD'],
      ['pay too much', () => recordPayment(db, payment({ amount_fc: sale.gross_fc + 1 })), 'OVERPAYMENT'],
      ['pay a negative amount', () => recordPayment(db, payment({ amount_fc: -10_00 })), 'OVERPAYMENT'],
      ['pay nothing', () => recordPayment(db, payment({ amount_fc: 0 })), 'ZodError'],
      ['pay a bill with a refund sign', () => recordPayment(db, payment({ invoice_id: bill.id, amount_fc: -10_00 })), 'OVERPAYMENT'],
      ['cash that differs from a euro amount', () => recordPayment(db, payment({ amount_cents: 9_99 })), 'PAYMENT_AMOUNT_INVALID'],
      ['raw payment beyond the open amount', () => db.exec(`INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (${sale.id}, '2026-02-10', ${sale.gross_fc + 1}, 1, 'bank')`), 'CONSTRAINT'],
      ['allocations that do not add up', () => reconcile(db, alloc(forInvoice({ amount_cents: sale.gross_cents - 1 }))), 'ALLOCATION_MISMATCH'],
      ['money in for a bill', () => reconcile(db, alloc(forInvoice({ invoice_id: bill.id }))), 'WRONG_DIRECTION'],
      ['the same invoice twice', () => reconcile(db, alloc([...forInvoice({ amount_cents: 1 }), ...forInvoice({ amount_cents: sale.gross_cents - 1 })])), 'DUPLICATE_ALLOCATION'],
      ['a draft on a bank line', () => reconcile(db, alloc(forInvoice({ invoice_id: d.id }))), 'PAYMENT_GUARD'],
      ['no allocations', () => reconcile(db, alloc([])), 'ZodError'],
      ['51 allocations', () => reconcile(db, alloc(Array.from({ length: 51 }, () => forAccount({ amount_cents: 1 })[0]))), 'ZodError'],
      ['negative allocation', () => reconcile(db, alloc([...forAccount({ amount_cents: sale.gross_cents + 5 }), ...forAccount({ amount_cents: -5 })])), 'ZodError'],
      ['undo an open bank line', () => unreconcile(db, moneyIn), 'NOT_RECONCILED'],
      ['link two imported lines', () => linkToManual(db, moneyIn, moneyIn), 'LINK_MISMATCH'],
      ['bank amount 0', () => importBankTransactions(db, bankTx({ amount_cents: 0 })), 'ZodError'],
      ['reverse an invoice entry', () => reverseEntry(db, sale.journal_entry_id!), 'NOT_REVERSIBLE'],
      ['reverse twice', () => reverseEntry(db, reversed), 'ALREADY_REVERSED'],
      ['unbalanced journal', () => postManualEntry(db, entry({}, { debit_cents: 900_01 })), 'LEDGER_UNBALANCED'],
      ['journal of one line', () => postManualEntry(db, { ...journal, lines: [journal.lines[0]] }), 'ZodError'],
      ['journal of 201 lines', () => postManualEntry(db, { ...journal, lines: Array.from({ length: 201 }, (_, i) => journal.lines[i % 2]) }), 'ZodError'],
      ['debit and credit on one line', () => postManualEntry(db, entry({}, { credit_cents: 900_00 })), 'LEDGER_LINE_INVALID'],
      ['negative journal amount', () => postManualEntry(db, entry({}, { debit_cents: -900_00 })), 'ZodError'],
      ['tax kind without a tax code', () => postManualEntry(db, entry({}, { tax_kind: 'base' })), 'TAX_KIND_INVALID'],
      ['stock of a service', () => adjustStock(db, adjust({ item_id: w.training })), 'NOT_STOCK_ITEM'],
      ['more stock out than there is', () => adjustStock(db, adjust({ qty_milli: -10_001, unit_cost_cents: null })), 'INSUFFICIENT_STOCK'],
      ['stock in without a cost on an empty item', () => adjustStock(db, adjust({ item_id: w.decaf, unit_cost_cents: null })), 'UNIT_COST_REQUIRED'],
      ['stock quantity 0', () => adjustStock(db, adjust({ qty_milli: 0 })), 'ZodError'],
      ['negative unit cost', () => adjustStock(db, adjust({ unit_cost_cents: -1 })), 'ZodError'],
      ['order quantity 0', () => createPurchaseOrder(db, purchaseOrder({}, { qty_milli: 0 })), 'ZodError'],
      ['order expected before it is placed', () => createPurchaseOrder(db, purchaseOrder({ expected_date: '2026-02-07' })), 'INVALID_EXPECTED_DATE'],
      ['receive a draft order', () => setPurchaseOrderStatus(db, po, 'received'), 'PO_STATUS_INVALID'],
      ['unknown order status', () => setPurchaseOrderStatus(db, po, 'bogus' as never), 'PO_STATUS_INVALID'],
      ['bill a draft order', () => billFromPurchaseOrder(db, po), 'PO_STATUS_INVALID'],
      ['contact without a name', () => createContact(db, contact({ name: ' ' })), 'ZodError'],
      ['unknown kind of contact', () => createContact(db, contact({ kind: 'both ways' })), 'ZodError'],
      ['lower-case country', () => createContact(db, contact({ country: 'nl' })), 'ZodError'],
      ['three-letter country', () => createContact(db, contact({ country: 'NLD' })), 'ZodError'],
      ['payment terms above a year', () => createContact(db, contact({ payment_terms_days: 366 })), 'ZodError'],
      ['wrong IBAN', () => createContact(db, contact({ iban: 'NL00BANK0123456789' })), 'INVALID_IBAN'],
      ['wrong VAT id', () => createContact(db, contact({ vat_id: 'NL12345B01' })), 'INVALID_VAT_ID'],
      ['wrong company number', () => createContact(db, contact({ company_no: '123' })), 'INVALID_COMPANY_NO'],
      ['wrong VAT id on update', () => updateContact(db, w.customerNl, { vat_id: 'NL000000000B00' }), 'INVALID_VAT_ID'],
      ['item code twice', () => createItem(db, item({ sku: 'ESP-1KG' })), 'SKU_EXISTS'],
      ['unknown kind of item', () => createItem(db, item({ kind: 'bundle' })), 'ZodError'],
      ['unknown unit', () => createItem(db, item({ unit: 'liter' })), 'ZodError'],
      ['negative price on an item', () => createItem(db, item({ sales_price_cents: -1 })), 'ZodError'],
      ['stock item turned into a service', () => updateItem(db, w.espresso, { kind: 'service' }), 'ITEM_LOCKED'],
      ['raw change of stock', () => db.exec('UPDATE stock_moves SET qty_milli = qty_milli + 1'), 'STOCK_IMMUTABLE'],
      ['bank account with a wrong IBAN', () => createBankAccount(db, { name: 'Spaar', iban: 'NL00BANK0123456789' }), 'INVALID_IBAN'],
      ['bank account twice', () => createBankAccount(db, { name: 'Spaar', iban: TEST_COMPANY.iban }), 'IBAN_EXISTS'],
      ['bank account on a revenue account', () => createBankAccount(db, { name: 'Spaar', iban: 'NL91ABNA0417164300', account_code: '8000' }), 'ACCOUNT_NOT_AVAILABLE'],
      ['bank account without a name', () => createBankAccount(db, { name: ' ', iban: 'NL91ABNA0417164300' }), 'INVALID_INPUT'],
      ['a second company', () => initCompany(db, TEST_COMPANY), 'COMPANY_EXISTS'],
      ['company in the wrong currency', () => initCompany(db, { ...TEST_COMPANY, base_currency: 'USD' }), 'INVALID_COMPANY'],
      ['company in an unknown country', () => initCompany(db, { ...TEST_COMPANY, jurisdiction: 'ZZ' }), 'UNKNOWN_JURISDICTION'],
      ['rate for the base currency', () => setRate(db, 'EUR', '2026-02-01', 1_000_000), 'INVALID_FX_RATE'],
      ['rate of zero', () => setRate(db, 'USD', '2026-02-01', 0), 'INVALID_FX_RATE'],
      ['unknown kind of proposal', () => createProposal(db, { kind: 'payment' as never, title: { nl: 'x', en: 'x' }, payload: journal, engine: 'rules' }), 'ZodError'],
      ['proposal payload of another kind', () => createProposal(db, { kind: 'contact', title: { nl: 'x', en: 'x' }, payload: journal, engine: 'rules' }), 'ZodError'],
      ['proposal without an engine', () => createProposal(db, { kind: 'journal', title: { nl: 'x', en: 'x' }, payload: journal, engine: ' ' }), 'ZodError'],
      ['approve with a broken payload', () => approveProposal(db, proposal, { ...journal, lines: 'geen' }), 'ZodError'],
      ['raw change of the audit log', () => db.exec("UPDATE audit_log SET actor = 'niemand'"), 'AUDIT_IMMUTABLE'],
      ['raw insert of a posted entry', () => db.exec("INSERT INTO journal_entries(date, description, source_type, status, entry_no, hash) VALUES ('2026-02-10', 'x', 'manual', 'posted', 99, 'x')"), 'LEDGER_GUARD'],
    ]
    for (const [label, fn, expected] of cases) no(label, fn, expected)
    expect(problems).toEqual([])
    sound()
  })

  it('refuses a second copy of a supplier invoice and any change to a payment', () => {
    const first = draft('purchase', w.supplierNl, '2026-02-10', [line(1000, 50_00, 'NL-P-21')], { external_ref: 'DUP' })
    expect(refused(() => draft('purchase', w.supplierNl, '2026-02-11', [line(1000, 50_00, 'NL-P-21')], { external_ref: 'DUP' }))).toBe('DUPLICATE_SUPPLIER_REF')
    const bill = postInvoice(db, first.id).invoice
    pay(bill.id, '2026-02-12', 10_00)
    expect(refused(() => db.exec('UPDATE payments SET amount_fc = 2'))).toBe('PAYMENT_IMMUTABLE')
    expect(refused(() => db.exec('DELETE FROM payments'))).toBe('PAYMENT_IMMUTABLE')
    expect(refused(() => db.exec(`UPDATE invoices SET paid_fc = ${bill.gross_fc + 1} WHERE id = ${bill.id}`))).toBe('CONSTRAINT')
    sound()
  })
})
