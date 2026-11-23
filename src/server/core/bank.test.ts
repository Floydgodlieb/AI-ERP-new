import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { DomainError, toDomainError } from '../../shared/errors'
import type { BankReconcileInput, InvoiceInput, JournalEntry, Payment } from '../../shared/types'
import { all, get, run, setSetting, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { getBankTransaction, importBankTransactions, linkToManual, listBankTransactions, reconcile, unreconcile } from './bank'
import { createBankAccount } from './company'
import { createInvoice, creditInvoice, getInvoice, postInvoice } from './documents'
import { accountBalance, verifyChain } from './ledger'
import { createContact } from './masterdata'
import { recordPayment } from './payments'

type Line = z.input<typeof InvoiceInput>['lines'][number]
type Allocation = z.input<typeof BankReconcileInput>['allocations'][number]

let db: DB
let f: ReturnType<typeof testDb>
let ref = 0
beforeEach(() => {
  f = testDb()
  db = f.db
})

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : `not a DomainError: ${e}`
  }
  return 'no error'
}
const bal = (account: string) => accountBalance(db, accountId(db, account))
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
/** What a refused reconcile must leave alone (the helpers below import bank lines, which is audited too). */
const trace = () => ['journal_entries', 'journal_lines', 'payments', "audit_log WHERE action <> 'bank.import'"].map(count)
const balances = () => all<{ code: string; cents: number }>(db, 'SELECT account_code AS code, SUM(amount_cents) AS cents FROM gl GROUP BY account_code HAVING SUM(amount_cents) <> 0 ORDER BY 1')
const entry = (id: number | null) => get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', id)!
const payments = (invoiceId: number) => all<Payment>(db, 'SELECT * FROM payments WHERE invoice_id = ? ORDER BY id', invoiceId)
/** [account, debit, credit, tag] per line of an entry; tag = 'tax code:kind', else 'currency:foreign amount', else null. */
const booked = (entryId: number | null) => all<{ a: string; d: number; c: number; tax: string | null; kind: string | null; cur: string | null; fc: number | null }>(db,
  `SELECT a.code AS a, l.debit_cents AS d, l.credit_cents AS c, t.code AS tax, l.tax_kind AS kind, l.currency AS cur, l.amount_fc AS fc
     FROM journal_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN tax_codes t ON t.id = l.tax_code_id WHERE l.entry_id = ? ORDER BY l.line_no`, entryId)
  .map((r) => [r.a, r.d, r.c, r.tax ? `${r.tax}:${r.kind}` : r.cur ? `${r.cur}:${r.fc}` : null])
const openItems = (kind: string) => get<{ open: number }>(db, `SELECT COALESCE(SUM(i.gross_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.invoice_id = i.id)), 0) AS open
  FROM invoices i WHERE i.status = 'posted' AND i.kind = ?`, kind)!.open
/** The ledger balances, the chain holds, and bank, receivables and payables equal what the sub-ledgers say. */
const booksAreSound = () => {
  expect(get<{ s: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gl')!.s).toBe(0)
  expect(verifyChain(db).ok).toBe(true)
  expect(bal('1100')).toBe(get<{ s: number }>(db, "SELECT COALESCE(SUM(amount_cents), 0) AS s FROM bank_transactions WHERE status = 'reconciled'")!.s)
  expect([bal('1300') - openItems('sale'), bal('1600') + openItems('purchase')]).toEqual([0, 0])
}

const line = (description: string, price: number, tax: string): Line => ({ description, qty_milli: 1_000, unit_price_fc: price, tax_code_id: taxCodeId(db, tax) })
const posted = (kind: 'sale' | 'purchase', contact_id: number, lines: Line[]) =>
  postInvoice(db, createInvoice(db, { kind, contact_id, issue_date: '2026-04-10', lines }).invoice.id).invoice.id
/** A posted sale of 85.00 + 21% = 102.85. */
const sale = () => posted('sale', f.customerNl, [line('Training', 85_00, 'NL-S-21')])
/** A posted bill of 200.00 + 21% = 242.00 on 4599. */
const bill = () => posted('purchase', f.supplierNl, [line('Verpakking', 200_00, 'NL-P-21')])
/** A posted sale of USD 100.01 at 0.92 = EUR 92.01. */
const usdSale = () => posted('sale', createContact(db, { kind: 'customer', name: 'Blue Bottle Roasters Inc.', country: 'US', currency: 'USD' }).id, [line('Consultancy', 100_01, 'NL-S-OOS')])
/** An imported, open bank line; + money in, - money out. */
const bankLine = (amount_cents: number, date = '2026-04-28', description = 'Omschrijving van de bank') => {
  importBankTransactions(db, [{ bank_account_id: f.bank, date, amount_cents, description, external_id: `REF-${++ref}` }])
  return get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
}
const onInvoice = (invoice_id: number, amount_cents: number, amount_fc?: number): Allocation => ({ type: 'invoice', invoice_id, amount_cents, amount_fc })
const onAccount = (account: string, amount_cents: number, tax?: string, rest: { contact_id?: number; memo?: string } = {}): Allocation =>
  ({ type: 'account', account_id: accountId(db, account), amount_cents, tax_code_id: tax ? taxCodeId(db, tax) : null, ...rest })
/** Reconcile a new bank line and return the lines of its entry. */
const explain = (amount_cents: number, ...allocations: Allocation[]) =>
  booked(reconcile(db, { bank_tx_id: bankLine(amount_cents), allocations }).journal_entry_id)

describe('importBankTransactions', () => {
  const rows = () => [
    { bank_account_id: f.bank, date: '2026-04-01', amount_cents: 102_85, counterparty_name: 'Café De Gouden Lepel', counterparty_iban: 'nl04 bank 0417 1643 00', description: 'Factuur 2026-0001', external_id: 'BANKREF-1' },
    { bank_account_id: f.bank, date: '2026-04-02', amount_cents: -3_50, description: 'Koffie onderweg' },
    { bank_account_id: f.bank, date: '2026-04-02', amount_cents: -3_50, description: 'Koffie onderweg' },
  ]

  it('inserts open lines and skips them on a second import, by bank reference or by content', () => {
    expect(importBankTransactions(db, rows())).toEqual({ inserted: 3, duplicates: 0 })
    expect(importBankTransactions(db, rows())).toEqual({ inserted: 0, duplicates: 3 })
    expect(listBankTransactions(db).map((t) => [t.date, t.amount_cents, t.counterparty_iban, t.status, t.manual, t.journal_entry_id])).toEqual([
      ['2026-04-02', -3_50, null, 'open', 0, null], ['2026-04-02', -3_50, null, 'open', 0, null], ['2026-04-01', 102_85, 'NL04BANK0417164300', 'open', 0, null],
    ])
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'bank.import'")).toHaveLength(1)
  })

  it('an overlapping file adds only what is new: the same reference with other text and one of two identical lines are known', () => {
    importBankTransactions(db, rows())
    const overlap = [{ ...rows()[0], description: 'andere tekst, zelfde referentie' }, rows()[1], { ...rows()[1], date: '2026-04-03' }]
    expect(importBankTransactions(db, overlap)).toEqual({ inserted: 1, duplicates: 2 })
    expect(count('bank_transactions')).toBe(4)
  })

  it('three identical lines after two: the third is new', () => {
    importBankTransactions(db, rows())
    expect(importBankTransactions(db, [rows()[1], rows()[1], rows()[1]])).toEqual({ inserted: 1, duplicates: 2 })
  })

  it('refuses the whole file when a line is wrong', () => {
    expect(code(() => importBankTransactions(db, [...rows(), { ...rows()[1], bank_account_id: 99 }]))).toBe('NOT_FOUND')
    expect(() => importBankTransactions(db, [...rows(), { ...rows()[1], amount_cents: 0 }])).toThrow()
    expect(() => importBankTransactions(db, [...rows(), { ...rows()[1], amount_cents: 1.5 }])).toThrow()
    expect(count('bank_transactions')).toBe(0)
  })

  it('the same reference on another bank account is another line', () => {
    const savings = createBankAccount(db, { name: 'Spaarrekening', iban: 'NL91ABNA0417164300' }).id
    importBankTransactions(db, rows())
    expect(importBankTransactions(db, rows().map((r) => ({ ...r, bank_account_id: savings })))).toEqual({ inserted: 3, duplicates: 0 })
    expect(listBankTransactions(db, { bank_account_id: savings })).toHaveLength(3)
  })
})

describe('listBankTransactions', () => {
  it('filters on status, dates and text, newest first', () => {
    const a = bankLine(102_85, '2026-04-01', 'Factuur 2026-0001')
    const b = bankLine(-12_50, '2026-04-15', 'Kosten betalingsverkeer')
    const c = bankLine(-99_00, '2026-05-02', 'Huur mei')
    reconcile(db, { bank_tx_id: b, allocations: [onAccount('4580', 12_50)] })
    const ids = (filter?: Parameters<typeof listBankTransactions>[1]) => listBankTransactions(db, filter).map((t) => t.id)
    expect(ids()).toEqual([c, b, a])
    expect(ids({ status: 'open' })).toEqual([c, a])
    expect(ids({ status: 'reconciled' })).toEqual([b])
    expect(ids({ from: '2026-04-15', to: '2026-05-02' })).toEqual([c, b])
    expect(ids({ to: '2026-04-14' })).toEqual([a])
    expect(ids({ text: 'huur' })).toEqual([c])
    expect(ids({ status: 'open', text: 'factuur' })).toEqual([a])
  })
})

describe('reconcile with invoices', () => {
  it('money in settles a sales invoice: one entry, a payment row, the line reconciled', () => {
    const inv = sale()
    const t = bankLine(102_85)
    const done = reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85)] })
    expect(done).toMatchObject({ id: t, status: 'reconciled', manual: 0 })
    expect(booked(done.journal_entry_id)).toEqual([['1100', 102_85, 0, null], ['1300', 0, 102_85, null]])
    expect(entry(done.journal_entry_id)).toMatchObject({ date: '2026-04-28', source_type: 'bank', source_id: t, origin: 'user', description: 'Omschrijving van de bank' })
    expect(payments(inv)).toMatchObject([{ date: '2026-04-28', amount_fc: 102_85, amount_cents: 102_85, method: 'bank', bank_tx_id: t, journal_entry_id: done.journal_entry_id }])
    expect(getInvoice(db, inv).open_fc).toBe(0)
    expect(get(db, "SELECT actor, entity_id FROM audit_log WHERE action = 'bank.reconcile'")).toEqual({ actor: 'user', entity_id: t })
    booksAreSound()
  })

  it('money out settles a bill', () => {
    const inv = bill()
    expect(explain(-242_00, onInvoice(inv, 242_00))).toEqual([['1100', 0, 242_00, null], ['1600', 242_00, 0, null]])
    expect(payments(inv)).toMatchObject([{ amount_fc: 242_00, amount_cents: 242_00 }])
    expect([getInvoice(db, inv).open_fc, bal('1600')]).toEqual([0, 0])
    booksAreSound()
  })

  it('money out refunds a sales credit note, money in is the refund of a purchase credit note', () => {
    const inv = sale()
    explain(102_85, onInvoice(inv, 102_85))
    const credit = creditInvoice(db, inv, '2026-04-20').invoice.id
    expect(getInvoice(db, credit).open_fc).toBe(-102_85)
    expect(explain(-102_85, onInvoice(credit, 102_85))).toEqual([['1100', 0, 102_85, null], ['1300', 102_85, 0, null]])
    expect(payments(credit)).toMatchObject([{ amount_fc: -102_85, amount_cents: -102_85, method: 'bank' }])

    const b = bill()
    explain(-242_00, onInvoice(b, 242_00))
    const bCredit = creditInvoice(db, b, '2026-04-20').invoice.id
    expect(explain(242_00, onInvoice(bCredit, 242_00))).toEqual([['1100', 242_00, 0, null], ['1600', 0, 242_00, null]])
    expect([getInvoice(db, credit).open_fc, getInvoice(db, bCredit).open_fc, bal('1100'), bal('1300'), bal('1600')]).toEqual([0, 0, 0, 0, 0])
    booksAreSound()
  })

  it('one line split over two invoices and what the customer paid too much', () => {
    const a = sale()
    const b = posted('sale', f.customerNl, [line('Workshop', 100_00, 'NL-S-21')])
    expect(explain(224_00, onInvoice(a, 102_85), onInvoice(b, 121_00), onAccount('4590', 15, undefined, { contact_id: f.customerNl, memo: 'te veel betaald' })))
      .toEqual([['1100', 224_00, 0, null], ['1300', 0, 102_85, null], ['1300', 0, 121_00, null], ['4590', 0, 15, null]])
    expect(get(db, "SELECT l.contact_id, l.memo FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE a.code = '4590'")).toEqual({ contact_id: f.customerNl, memo: 'te veel betaald' })
    expect([getInvoice(db, a).open_fc, getInvoice(db, b).open_fc, count('journal_entries')]).toEqual([0, 0, 3])
    booksAreSound()
  })

  it('a partial payment leaves the rest open; the next line closes the invoice; more is refused', () => {
    const inv = sale()
    expect(explain(50_00, onInvoice(inv, 50_00))).toEqual([['1100', 50_00, 0, null], ['1300', 0, 50_00, null]])
    expect([getInvoice(db, inv).open_fc, bal('1300')]).toEqual([52_85, 52_85])
    booksAreSound()
    expect(code(() => explain(52_86, onInvoice(inv, 52_86)))).toBe('OVERPAYMENT')
    explain(52_85, onInvoice(inv, 52_85))
    expect([getInvoice(db, inv).open_fc, bal('1300')]).toEqual([0, 0])
    expect(code(() => explain(1_00, onInvoice(inv, 1_00)))).toBe('OVERPAYMENT')
    booksAreSound()
  })

  it('a foreign invoice paid in full: the difference with its carrying amount is the realised exchange result', () => {
    const inv = usdSale()
    expect(explain(93_00, onInvoice(inv, 93_00))).toEqual([['1100', 93_00, 0, null], ['1300', 0, 92_01, 'USD:-10001'], ['9020', 0, 99, null]])
    expect(payments(inv)).toMatchObject([{ amount_fc: 100_01, amount_cents: 92_01 }])
    expect([getInvoice(db, inv).open_fc, bal('1300'), bal('9020')]).toEqual([0, 0, -99])
    booksAreSound()
  })

  it('a foreign invoice paid in two parts, each at its own rate; the last part takes what is left of the carrying amount', () => {
    const inv = usdSale()
    expect(explain(46_50, onInvoice(inv, 46_50, 50_00))).toEqual([['1100', 46_50, 0, null], ['1300', 0, 46_00, 'USD:-5000'], ['9020', 0, 50, null]])
    expect(getInvoice(db, inv).open_fc).toBe(50_01)
    booksAreSound()
    expect(explain(45_00, onInvoice(inv, 45_00))).toEqual([['1100', 45_00, 0, null], ['1300', 0, 46_01, 'USD:-5001'], ['9020', 1_01, 0, null]])
    expect([getInvoice(db, inv).open_fc, bal('1300'), bal('9020')]).toEqual([0, 0, 51])
    booksAreSound()
  })

  it('a foreign bill: paying more euros than it was booked for is an exchange loss', () => {
    const supplier = createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id
    const inv = posted('purchase', supplier, [line('Green coffee', 200_00, 'NL-P-0')])
    expect(explain(-190_00, onInvoice(inv, 190_00))).toEqual([['1100', 0, 190_00, null], ['1600', 184_00, 0, 'USD:20000'], ['9020', 6_00, 0, null]])
    expect([getInvoice(db, inv).open_fc, bal('1600')]).toEqual([0, 0])
    booksAreSound()
  })
})

describe('reconcile with accounts', () => {
  it('a bank fee without tax', () => {
    expect(explain(-12_50, onAccount('4580', 12_50))).toEqual([['1100', 0, 12_50, null], ['4580', 12_50, 0, null]])
    booksAreSound()
  })

  it('a cost paid by card, tax included: 21% and 9% are split off and tagged for the return', () => {
    expect(explain(-121_00, onAccount('4400', 121_00, 'NL-P-21'))).toEqual([['1100', 0, 121_00, null], ['4400', 100_00, 0, 'NL-P-21:base'], ['1530', 21_00, 0, 'NL-P-21:deduct']])
    expect(explain(-109_00, onAccount('4450', 109_00, 'NL-P-9'))).toEqual([['1100', 0, 109_00, null], ['4450', 100_00, 0, 'NL-P-9:base'], ['1530', 9_00, 0, 'NL-P-9:deduct']])
    // 100.00 incl. 21%: tax = 100.00 x 21 / 121 = 17.3554 -> 17.36, and the rest is the cost
    expect(explain(-100_00, onAccount('4400', 100_00, 'NL-P-21'))).toEqual([['1100', 0, 100_00, null], ['4400', 82_64, 0, 'NL-P-21:base'], ['1530', 17_36, 0, 'NL-P-21:deduct']])
    booksAreSound()
  })

  it('money received without an invoice, tax included: revenue and tax due at 21% and 9%', () => {
    expect(explain(121_00, onAccount('8100', 121_00, 'NL-S-21'))).toEqual([['1100', 121_00, 0, null], ['8100', 0, 100_00, 'NL-S-21:base'], ['1500', 0, 21_00, 'NL-S-21:tax']])
    expect(explain(10_90, onAccount('8000', 10_90, 'NL-S-9'))).toEqual([['1100', 10_90, 0, null], ['8000', 0, 10_00, 'NL-S-9:base'], ['1510', 0, 90, 'NL-S-9:tax']])
    booksAreSound()
  })

  it('money back from a supplier lowers the cost and the deductible tax', () => {
    expect(explain(60_50, onAccount('4400', 60_50, 'NL-P-21'))).toEqual([['1100', 60_50, 0, null], ['4400', 0, 50_00, 'NL-P-21:base'], ['1530', 0, 10_50, 'NL-P-21:deduct']])
    booksAreSound()
  })

  it('a code without tax only tags the base', () => {
    expect(explain(-50_00, onAccount('4540', 50_00, 'NL-P-0'))).toEqual([['1100', 0, 50_00, null], ['4540', 50_00, 0, 'NL-P-0:base']])
    expect(explain(75_00, onAccount('8010', 75_00, 'NL-S-EU-S'))).toEqual([['1100', 75_00, 0, null], ['8010', 0, 75_00, 'NL-S-EU-S:base']])
  })

  it('a reverse-charge code is self-assessed like a bill: owed and deductible, on top of what was paid', () => {
    expect(explain(-100_00, onAccount('4535', 100_00, 'NL-P-EU-S')))
      .toEqual([['1100', 0, 100_00, null], ['4535', 100_00, 0, 'NL-P-EU-S:base'], ['1530', 21_00, 0, 'NL-P-EU-S:deduct'], ['1520', 0, 21_00, 'NL-P-EU-S:tax']])
    expect([bal('1530'), bal('1520')]).toEqual([21_00, -21_00])
    booksAreSound()
  })

  it('accounts that are proven against invoices, stock, bank lines or the tax return cannot be booked to directly', () => {
    for (const account of ['1300', '1600', '1100', '3000', '1500', '1520', '1530'])
      expect([account, code(() => explain(-10_00, onAccount(account, 10_00)))]).toEqual([account, 'CONTROL_ACCOUNT'])
    expect(count('journal_entries')).toBe(0)
  })
})

describe('reconcile refuses', () => {
  it('allocations that do not add up to the bank amount', () => {
    const inv = sale()
    const t = bankLine(102_85)
    const before = trace()
    expect(code(() => reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 100_00)] }))).toBe('ALLOCATION_MISMATCH')
    expect(code(() => reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85), onAccount('4590', 1)] }))).toBe('ALLOCATION_MISMATCH')
    expect(code(() => reconcile(db, { bank_tx_id: bankLine(-12_50), allocations: [onAccount('4580', 12_49)] }))).toBe('ALLOCATION_MISMATCH')
    expect(trace()).toEqual(before)
    expect([getBankTransaction(db, t).status, getInvoice(db, inv).open_fc]).toEqual(['open', 102_85])
  })

  it('a document that does not fit the direction of the money', () => {
    const s = sale()
    const b = bill()
    expect(code(() => explain(-102_85, onInvoice(s, 102_85)))).toBe('WRONG_DIRECTION')
    expect(code(() => explain(242_00, onInvoice(b, 242_00)))).toBe('WRONG_DIRECTION')
    explain(102_85, onInvoice(s, 102_85))
    const credit = creditInvoice(db, s, '2026-04-20').invoice.id
    expect(code(() => explain(102_85, onInvoice(credit, 102_85)))).toBe('WRONG_DIRECTION')
    // a bill and a sale cannot be netted on one line
    expect(code(() => explain(-139_15, onInvoice(b, 242_00), onInvoice(credit, 102_85)))).toBe('ALLOCATION_MISMATCH')
    expect([getInvoice(db, b).open_fc, getInvoice(db, credit).open_fc]).toEqual([242_00, -102_85])
    booksAreSound()
  })

  it('a line that is already reconciled', () => {
    const inv = sale()
    const t = bankLine(102_85)
    reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85)] })
    const before = trace()
    expect(code(() => reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85)] }))).toBe('ALREADY_RECONCILED')
    expect(code(() => reconcile(db, { bank_tx_id: t, allocations: [onAccount('4590', 102_85)] }))).toBe('ALREADY_RECONCILED')
    expect(trace()).toEqual(before)
  })

  it('the same invoice twice, a draft, unknown ids and amounts that are not positive whole cents', () => {
    const inv = sale()
    const draft = createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [line('Training', 85_00, 'NL-S-21')] }).invoice.id
    const before = trace()
    expect(code(() => explain(102_85, onInvoice(inv, 50_00), onInvoice(inv, 52_85)))).toBe('DUPLICATE_ALLOCATION')
    expect(code(() => explain(102_85, onInvoice(draft, 102_85)))).toBe('PAYMENT_GUARD')
    expect(code(() => explain(102_85, onInvoice(999, 102_85)))).toBe('NOT_FOUND')
    expect(code(() => reconcile(db, { bank_tx_id: 999, allocations: [onInvoice(inv, 102_85)] }))).toBe('NOT_FOUND')
    expect(code(() => explain(-10_00, { type: 'account', account_id: 999, amount_cents: 10_00 }))).toBe('NOT_FOUND')
    expect(code(() => explain(-10_00, { type: 'account', account_id: accountId(db, '4400'), amount_cents: 10_00, tax_code_id: 999 }))).toBe('NOT_FOUND')
    expect(code(() => explain(-10_00, onAccount('4400', 10_00, undefined, { contact_id: 999 })))).toBe('NOT_FOUND')
    // a euro invoice is settled for exactly the euros that moved
    expect(code(() => explain(102_85, onInvoice(inv, 102_85, 100_00)))).toBe('PAYMENT_AMOUNT_INVALID')
    expect(() => explain(102_85, onInvoice(inv, -102_85))).toThrow()
    expect(() => explain(102_85, onInvoice(inv, 102_85), onAccount('4590', 0))).toThrow()
    expect(() => reconcile(db, { bank_tx_id: bankLine(1_00), allocations: [] })).toThrow()
    expect(trace()).toEqual(before)
    expect(getInvoice(db, inv).open_fc).toBe(102_85)
  })
})

describe('unreconcile', () => {
  it('restores the books and the open amounts exactly, and the line can be reconciled again', () => {
    const a = sale()
    const b = usdSale()
    const t = bankLine(216_85)
    const allocations = [onInvoice(a, 102_85), onInvoice(b, 93_00), onAccount('8100', 21_00, 'NL-S-21')]
    const before = balances()
    const first = reconcile(db, { bank_tx_id: t, allocations })
    expect(booked(first.journal_entry_id)).toEqual([
      ['1100', 216_85, 0, null], ['1300', 0, 102_85, null], ['1300', 0, 92_01, 'USD:-10001'], ['9020', 0, 99, null], ['8100', 0, 17_36, 'NL-S-21:base'], ['1500', 0, 3_64, 'NL-S-21:tax'],
    ])
    booksAreSound()

    const undone = unreconcile(db, t)
    expect(undone).toMatchObject({ id: t, status: 'open', journal_entry_id: null })
    expect(balances()).toEqual(before)
    expect([getInvoice(db, a).open_fc, getInvoice(db, b).open_fc, bal('1100'), bal('1300'), bal('9020')]).toEqual([102_85, 100_01, 0, 194_86, 0])
    const reversal = get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE reverses_id = ?', first.journal_entry_id)!
    expect(reversal).toMatchObject({ date: '2026-04-28', source_type: 'reversal', origin: 'user' })
    expect(booked(reversal.id)).toEqual([
      ['1100', 0, 216_85, null], ['1300', 102_85, 0, null], ['1300', 92_01, 0, 'USD:10001'], ['9020', 99, 0, null], ['8100', 17_36, 0, 'NL-S-21:base'], ['1500', 3_64, 0, 'NL-S-21:tax'],
    ])
    expect(payments(b).map((p) => [p.amount_fc, p.amount_cents, p.method, p.bank_tx_id, p.journal_entry_id]))
      .toEqual([[100_01, 92_01, 'bank', t, first.journal_entry_id], [-100_01, -92_01, 'bank', t, reversal.id]])
    expect(get(db, "SELECT actor, entity_id FROM audit_log WHERE action = 'bank.unreconcile'")).toEqual({ actor: 'user', entity_id: t })
    booksAreSound()
    expect(code(() => unreconcile(db, t))).toBe('NOT_RECONCILED')

    const second = reconcile(db, { bank_tx_id: t, allocations })
    expect(second.journal_entry_id).not.toBe(first.journal_entry_id)
    expect([getInvoice(db, a).open_fc, getInvoice(db, b).open_fc, bal('1100'), bal('1300'), bal('9020')]).toEqual([0, 0, 216_85, 0, -99])
    unreconcile(db, t)
    expect(balances()).toEqual(before)
    booksAreSound()
  })

  it('undoing the first of two partial payments leaves the invoice open for exactly that part', () => {
    const inv = usdSale()
    const first = bankLine(46_50)
    reconcile(db, { bank_tx_id: first, allocations: [onInvoice(inv, 46_50, 50_00)] })
    explain(45_00, onInvoice(inv, 45_00))
    unreconcile(db, first)
    expect([getInvoice(db, inv).open_fc, bal('1300'), bal('9020')]).toEqual([50_00, 46_00, 1_01])
    booksAreSound()
    expect(explain(46_00, onInvoice(inv, 46_00))).toEqual([['1100', 46_00, 0, null], ['1300', 0, 46_00, 'USD:-5000']])
    expect([getInvoice(db, inv).open_fc, bal('1300')]).toEqual([0, 0])
    booksAreSound()
  })

  it('a bill and a refund in every direction come back open', () => {
    const b = bill()
    const out = bankLine(-242_00)
    reconcile(db, { bank_tx_id: out, allocations: [onInvoice(b, 242_00)] })
    const credit = creditInvoice(db, b, '2026-04-20').invoice.id
    const back = bankLine(242_00)
    reconcile(db, { bank_tx_id: back, allocations: [onInvoice(credit, 242_00)] })
    unreconcile(db, back)
    expect([getInvoice(db, credit).open_fc, bal('1600'), bal('1100')]).toEqual([-242_00, 242_00, -242_00])
    unreconcile(db, out)
    expect([getInvoice(db, b).open_fc, getInvoice(db, credit).open_fc, bal('1600'), bal('1100')]).toEqual([242_00, -242_00, 0, 0])
    booksAreSound()
  })

  it('in a closed period the mirror entry and the payment rows land on the first open day; so does a late bank line', () => {
    const inv = sale()
    const t = bankLine(102_85)
    const first = reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85)] })
    const late = bankLine(-12_50, '2026-05-15')
    setSetting(db, 'lock_date', '2026-06-30')
    unreconcile(db, t)
    expect(entry(get<{ id: number }>(db, 'SELECT id FROM journal_entries WHERE reverses_id = ?', first.journal_entry_id)!.id).date).toBe('2026-07-01')
    expect(payments(inv).map((p) => [p.date, p.amount_fc])).toEqual([['2026-04-28', 102_85], ['2026-07-01', -102_85]])
    expect(getInvoice(db, inv).open_fc).toBe(102_85)
    expect(entry(reconcile(db, { bank_tx_id: late, allocations: [onAccount('4580', 12_50)] }).journal_entry_id).date).toBe('2026-07-01')
    expect(entry(reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv, 102_85)] }).journal_entry_id).date).toBe('2026-07-01')
    expect(payments(inv).at(-1)).toMatchObject({ date: '2026-07-01', amount_fc: 102_85 })
    booksAreSound()
  })

  it('a payment recorded by hand can be undone; its line is then no longer a bank line to explain', () => {
    const inv = sale()
    const p = recordPayment(db, { invoice_id: inv, date: '2026-04-25', bank_account_id: f.bank, amount_fc: 102_85 })
    expect(listBankTransactions(db).map((t) => [t.id, t.manual, t.status])).toEqual([[p.bank_tx_id, 1, 'reconciled']])
    unreconcile(db, p.bank_tx_id!)
    expect([getInvoice(db, inv).open_fc, bal('1100'), bal('1300')]).toEqual([102_85, 0, 102_85])
    expect(listBankTransactions(db)).toEqual([])
    expect(code(() => reconcile(db, { bank_tx_id: p.bank_tx_id!, allocations: [onInvoice(inv, 102_85)] }))).toBe('BANK_LINE_VOID')
    expect(code(() => unreconcile(db, p.bank_tx_id!))).toBe('NOT_RECONCILED')
    booksAreSound()
  })

  it('refuses an open line and an unknown one', () => {
    expect(code(() => unreconcile(db, bankLine(5_00)))).toBe('NOT_RECONCILED')
    expect(code(() => unreconcile(db, 999))).toBe('NOT_FOUND')
  })
})

describe('linkToManual', () => {
  const paidByHand = () => {
    const inv = sale()
    return { inv, pay: recordPayment(db, { invoice_id: inv, date: '2026-04-25', bank_account_id: f.bank, amount_fc: 102_85 }) }
  }
  const fromBank = (amount_cents = 102_85) => {
    importBankTransactions(db, [{ bank_account_id: f.bank, date: '2026-04-27', amount_cents, counterparty_name: 'CAFE DE GOUDEN LEPEL', counterparty_iban: 'NL04BANK0417164300', description: 'Betaling factuur 2026-0001', external_id: 'BANKREF-9' }])
    return get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
  }

  it('merges the imported line into the hand-made one: one line, no second entry, and a re-import still knows it', () => {
    const { inv, pay } = paidByHand()
    const imported = fromBank()
    run(db, "INSERT INTO proposals(kind, title_nl, title_en, payload, engine, bank_tx_id) VALUES ('bank_match', 'x', 'x', '{}', 'rules', ?)", imported)
    const before = [count('journal_entries'), count('payments')]

    const linked = linkToManual(db, imported, pay.bank_tx_id!)
    expect(linked).toMatchObject({
      id: pay.bank_tx_id, manual: 0, status: 'reconciled', journal_entry_id: pay.journal_entry_id, amount_cents: 102_85,
      date: '2026-04-27', counterparty_name: 'CAFE DE GOUDEN LEPEL', description: 'Betaling factuur 2026-0001', external_id: 'BANKREF-9',
    })
    expect([count('journal_entries'), count('payments')]).toEqual(before)
    expect(listBankTransactions(db).map((t) => t.id)).toEqual([pay.bank_tx_id])
    expect(code(() => getBankTransaction(db, imported))).toBe('NOT_FOUND')
    expect(get(db, 'SELECT status, bank_tx_id FROM proposals')).toEqual({ status: 'superseded', bank_tx_id: pay.bank_tx_id })
    expect(get(db, "SELECT entity_id FROM audit_log WHERE action = 'bank.link'")).toEqual({ entity_id: pay.bank_tx_id })
    expect([getInvoice(db, inv).open_fc, bal('1100')]).toEqual([0, 102_85])
    fromBank()
    expect(count('bank_transactions')).toBe(1)
    booksAreSound()

    // from here on it is an ordinary bank line
    expect(unreconcile(db, linked.id)).toMatchObject({ status: 'open', manual: 0 })
    expect(listBankTransactions(db, { status: 'open' }).map((t) => t.id)).toEqual([linked.id])
    reconcile(db, { bank_tx_id: linked.id, allocations: [onInvoice(inv, 102_85)] })
    expect(getInvoice(db, inv).open_fc).toBe(0)
    booksAreSound()
  })

  it('refuses an imported line that was explained before: entries and payments still point at it', () => {
    const { inv, pay } = paidByHand()
    const manual = pay.bank_tx_id!
    const onOtherInvoice = fromBank()
    reconcile(db, { bank_tx_id: onOtherInvoice, allocations: [onInvoice(sale(), 102_85)] })
    unreconcile(db, onOtherInvoice)
    const onRevenue = bankLine(102_85)
    const first = reconcile(db, { bank_tx_id: onRevenue, allocations: [onAccount('8100', 102_85)] }).journal_entry_id
    unreconcile(db, onRevenue)
    const before = [...trace(), count('bank_transactions')]
    expect(code(() => linkToManual(db, onOtherInvoice, manual))).toBe('BANK_LINE_HAS_HISTORY')
    // without payments the row could be removed, but its id is given out again: the old entry would then lead to another bank line
    expect(code(() => linkToManual(db, onRevenue, manual))).toBe('BANK_LINE_HAS_HISTORY')
    expect([...trace(), count('bank_transactions')]).toEqual(before)
    expect([entry(first).source_id, getBankTransaction(db, onRevenue).status]).toEqual([onRevenue, 'open'])
    // the way out: undo the payment recorded by hand and explain the bank line itself
    unreconcile(db, manual)
    reconcile(db, { bank_tx_id: onOtherInvoice, allocations: [onInvoice(inv, 102_85)] })
    expect(getInvoice(db, inv).open_fc).toBe(0)
    booksAreSound()
  })

  it('refuses lines that do not belong together', () => {
    const { pay } = paidByHand()
    const manual = pay.bank_tx_id!
    expect(code(() => linkToManual(db, fromBank(102_84), manual))).toBe('LINK_MISMATCH')
    const other = bankLine(102_85)
    expect(code(() => linkToManual(db, other, other))).toBe('LINK_MISMATCH')
    expect(code(() => linkToManual(db, manual, manual))).toBe('LINK_MISMATCH')
    expect(code(() => linkToManual(db, 999, manual))).toBe('NOT_FOUND')
    const savings = createBankAccount(db, { name: 'Spaarrekening', iban: 'NL91ABNA0417164300' }).id
    importBankTransactions(db, [{ bank_account_id: savings, date: '2026-04-27', amount_cents: 102_85 }])
    expect(code(() => linkToManual(db, get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id, manual))).toBe('LINK_MISMATCH')
    reconcile(db, { bank_tx_id: other, allocations: [onAccount('4590', 102_85)] })
    expect(code(() => linkToManual(db, other, manual))).toBe('LINK_MISMATCH')
    unreconcile(db, manual)
    expect(code(() => linkToManual(db, bankLine(102_85), manual))).toBe('LINK_MISMATCH')
    expect(getBankTransaction(db, manual)).toMatchObject({ manual: 1, status: 'open' })
  })
})

describe('fuzz', () => {
  it('random invoices paid in parts at random rates, undone and paid again: bank, receivables and payables always tie', () => {
    let seed = 20261116
    const rnd = (n: number) => { // mulberry32: the same sequence on every run
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const contacts = {
      sale: [f.customerNl, createContact(db, { kind: 'customer', name: 'Blue Bottle Roasters Inc.', country: 'US', currency: 'USD' }).id],
      purchase: [f.supplierNl, createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id],
    }
    const reconciled: number[] = []
    let undone = 0
    for (let step = 0; step < 150; step++) {
      const open = all<{ id: number; kind: 'sale' | 'purchase'; currency: string; open_fc: number }>(db, "SELECT id, kind, currency, gross_fc - paid_fc AS open_fc FROM invoices WHERE status = 'posted' AND gross_fc <> paid_fc")
      const roll = rnd(10)
      if (roll < 3 || !open.length) {
        const kind = rnd(2) ? 'sale' : 'purchase'
        posted(kind, contacts[kind][rnd(2)], [line('Levering', 1_00 + rnd(900_00), kind === 'sale' ? 'NL-S-OOS' : 'NL-P-0')])
      } else if (roll < 8) {
        const inv = open[rnd(open.length)]
        const part = rnd(3) ? inv.open_fc : 1 + rnd(inv.open_fc)
        const foreign = inv.currency !== 'EUR'
        const cash = foreign ? Math.max(1, Math.round((part * (80 + rnd(30))) / 100)) : part
        const extra = rnd(4) ? 0 : 1 + rnd(20_00) // a cost or a receipt on the same line, tax included
        const dir = inv.kind === 'sale' ? 1 : -1
        const t = bankLine(dir * (cash + extra))
        reconcile(db, { bank_tx_id: t, allocations: [onInvoice(inv.id, cash, foreign ? part : undefined), ...(extra ? [onAccount('4450', extra, dir > 0 ? 'NL-S-21' : 'NL-P-21')] : [])] })
        reconciled.push(t)
      } else if (reconciled.length) {
        unreconcile(db, reconciled.splice(rnd(reconciled.length), 1)[0])
        undone++
      }
      booksAreSound()
    }
    expect([reconciled.length > 30, undone > 10]).toEqual([true, true])
    // a document that is settled in full is off the books in full, whatever happened on the way
    expect(all(db, `SELECT i.id FROM invoices i WHERE i.status = 'posted' AND i.paid_fc = i.gross_fc
                     AND i.gross_cents <> (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.invoice_id = i.id)`)).toEqual([])
    for (const t of reconciled.splice(0)) unreconcile(db, t)
    expect([bal('1100'), bal('9020'), bal('4450'), bal('1500'), bal('1530')]).toEqual([0, 0, 0, 0, 0])
    expect(get(db, 'SELECT COALESCE(SUM(paid_fc), 0) AS paid FROM invoices')).toEqual({ paid: 0 })
    booksAreSound()
  })
})
