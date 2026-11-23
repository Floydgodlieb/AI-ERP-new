import { beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import type { z } from 'zod'
import type { BankTransaction, InvoiceInput, Payment } from '../../shared/types'
import { all, get, run, tx, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { createInvoice, creditInvoice, getInvoice, listInvoices, postInvoice } from './documents'
import { accountBalance, postEntry, verifyChain } from './ledger'
import { createContact } from './masterdata'
import { debit, planSettlement, recordPayment, writePayment } from './payments'

type Line = z.input<typeof InvoiceInput>['lines'][number]

let db: DB
let f: ReturnType<typeof testDb>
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
const trace = () => ['journal_entries', 'journal_lines', 'payments', 'bank_transactions', 'audit_log'].map(count)
/** [account, debit, credit, currency, amount_fc] per line of an entry. */
const booked = (entryId: number | null) => all<{ a: string; d: number; c: number; cur: string | null; fc: number | null }>(db,
  `SELECT a.code AS a, l.debit_cents AS d, l.credit_cents AS c, l.currency AS cur, l.amount_fc AS fc
     FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY l.line_no`, entryId).map((r) => [r.a, r.d, r.c, r.cur, r.fc])
const booksAreSound = () => {
  expect(get<{ s: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gl')!.s).toBe(0)
  expect(verifyChain(db).ok).toBe(true)
}

const line = (description: string, price: number, tax: string): Line => ({ description, qty_milli: 1_000, unit_price_fc: price, tax_code_id: taxCodeId(db, tax) })
const posted = (kind: 'sale' | 'purchase', contact_id: number, lines: Line[]) =>
  postInvoice(db, createInvoice(db, { kind, contact_id, issue_date: '2026-04-10', lines }).invoice.id).invoice.id
/** A posted sale of 85.00 + 21% = 102.85. */
const sale = () => posted('sale', f.customerNl, [line('Training', 85_00, 'NL-S-21')])
const pay = (invoice_id: number, amount_fc: number, amount_cents?: number, date = '2026-04-25') =>
  recordPayment(db, { invoice_id, date, bank_account_id: f.bank, amount_fc, amount_cents })
const usdCustomer = () => createContact(db, { kind: 'customer', name: 'Blue Bottle Roasters Inc.', country: 'US', currency: 'USD' }).id
/** A posted sale of USD 100.01 at 0.92 = EUR 92.0092 -> 92.01. */
const usdSale = () => posted('sale', usdCustomer(), [line('Consultancy', 100_01, 'NL-S-OOS')])

describe('recordPayment', () => {
  it('a sale paid in full: manual reconciled bank line, entry and payment row', () => {
    const id = sale()
    const p = pay(id, 102_85)
    expect(p).toMatchObject({ invoice_id: id, date: '2026-04-25', amount_fc: 102_85, amount_cents: 102_85, method: 'bank' })
    expect(get<BankTransaction>(db, 'SELECT * FROM bank_transactions WHERE id = ?', p.bank_tx_id)).toMatchObject({
      bank_account_id: f.bank, date: '2026-04-25', amount_cents: 102_85, status: 'reconciled', manual: 1, journal_entry_id: p.journal_entry_id,
      counterparty_name: 'Café De Gouden Lepel', counterparty_iban: 'NL04BANK0417164300', description: '2026-0001',
    })
    expect(get(db, 'SELECT date, source_type, source_id, origin FROM journal_entries WHERE id = ?', p.journal_entry_id))
      .toEqual({ date: '2026-04-25', source_type: 'payment', source_id: p.id, origin: 'user' })
    expect(booked(p.journal_entry_id)).toEqual([['1100', 102_85, 0, null, null], ['1300', 0, 102_85, null, null]])
    expect(get(db, 'SELECT contact_id FROM journal_lines WHERE entry_id = ? AND line_no = 2', p.journal_entry_id)).toEqual({ contact_id: f.customerNl })
    expect([bal('1300'), bal('1100')]).toEqual([0, 102_85])
    const d = getInvoice(db, id)
    expect([d.invoice.paid_fc, d.open_fc, d.payments]).toEqual([102_85, 0, [p]])
    expect(listInvoices(db, { open: true })).toEqual([])
    expect(get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'payment.record'")!.n).toBe(1)
    booksAreSound()
  })

  it('partial payments; over-payment is refused and leaves no trace', () => {
    const id = sale()
    pay(id, 50_00)
    const draft = createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [line('Training', 85_00, 'NL-S-21')] }).invoice.id
    const before = trace()
    expect(code(() => pay(id, 60_00))).toBe('OVERPAYMENT') // 52.85 is open
    expect(code(() => pay(id, -10_00))).toBe('OVERPAYMENT') // wrong direction
    expect(code(() => pay(id, 10_00, 9_99))).toBe('PAYMENT_AMOUNT_INVALID') // euros are euros
    expect(code(() => pay(9999, 10_00))).toBe('NOT_FOUND')
    expect(code(() => recordPayment(db, { invoice_id: id, date: '2026-04-25', bank_account_id: 9999, amount_fc: 10_00 }))).toBe('NOT_FOUND')
    expect(code(() => pay(draft, 10_00))).toBe('PAYMENT_GUARD')
    expect(trace()).toEqual(before)
    expect(getInvoice(db, id).open_fc).toBe(52_85)

    pay(id, 52_85)
    expect(code(() => pay(id, 1))).toBe('OVERPAYMENT')
    expect([getInvoice(db, id).open_fc, bal('1300'), bal('1100')]).toEqual([0, 0, 102_85])
    // the database refuses it too, whoever asks
    expect(code(() => run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (?, '2026-04-26', 1, 1, 'bank')", id))).toBe('CONSTRAINT')
    expect(code(() => db.exec('UPDATE payments SET amount_fc = 1'))).toBe('PAYMENT_IMMUTABLE')
    booksAreSound()
  })

  it('paying a bill takes money out of the bank', () => {
    const id = posted('purchase', f.supplierNl, [line('Vracht', 25_00, 'NL-P-21')])
    const p = pay(id, 30_25)
    expect(get<BankTransaction>(db, 'SELECT * FROM bank_transactions WHERE id = ?', p.bank_tx_id)).toMatchObject({ amount_cents: -30_25, description: 'INK-2026-0001', counterparty_iban: 'NL94BANK0502030405' })
    expect(booked(p.journal_entry_id)).toEqual([['1100', 0, 30_25, null, null], ['1600', 30_25, 0, null, null]])
    expect([bal('1600'), bal('1100')]).toEqual([0, -30_25])
    booksAreSound()
  })
})

describe('foreign currency', () => {
  it('partial payments at different rates: pro rata carrying amount, the last takes the remainder, AR ends at exactly zero', () => {
    const id = usdSale()
    expect(getInvoice(db, id).invoice).toMatchObject({ gross_fc: 100_01, gross_cents: 92_01 })

    const p1 = pay(id, 33_33, 31_50) // 33.33/100.01 of 92.01 = 30.6639 -> 30.66; 31.50 received: 0.84 gain
    expect(p1).toMatchObject({ amount_fc: 33_33, amount_cents: 30_66 })
    expect(booked(p1.journal_entry_id)).toEqual([['1100', 31_50, 0, null, null], ['1300', 0, 30_66, 'USD', -33_33], ['9020', 0, 84, null, null]])

    const p2 = pay(id, 33_33) // no amount given: at the invoice rate, 33.33 x 0.92 = 30.66, no exchange result
    expect(p2).toMatchObject({ amount_fc: 33_33, amount_cents: 30_66 })
    expect(booked(p2.journal_entry_id)).toEqual([['1100', 30_66, 0, null, null], ['1300', 0, 30_66, 'USD', -33_33]])

    const p3 = pay(id, 33_35, 30_00) // the remainder: 92.01 - 61.32 = 30.69; 30.00 received: 0.69 loss
    expect(p3).toMatchObject({ amount_fc: 33_35, amount_cents: 30_69 })
    expect(booked(p3.journal_entry_id)).toEqual([['1100', 30_00, 0, null, null], ['1300', 0, 30_69, 'USD', -33_35], ['9020', 69, 0, null, null]])

    expect([bal('1300'), bal('9020'), bal('1100')]).toEqual([0, -15, 92_16])
    expect(get(db, 'SELECT SUM(amount_fc) AS fc, SUM(amount_cents) AS cents FROM payments WHERE invoice_id = ?', id)).toEqual({ fc: 100_01, cents: 92_01 })
    expect(get(db, "SELECT SUM(amount_fc) AS fc FROM gl WHERE account_code = '1300'")).toEqual({ fc: 0 })
    expect(getInvoice(db, id).open_fc).toBe(0)
    expect(code(() => pay(id, 1, 1))).toBe('OVERPAYMENT')
    booksAreSound()
  })

  it('a foreign bill paid at a worse rate books the loss', () => {
    const supplier = createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id
    const id = posted('purchase', supplier, [line('Groene koffie', 200_00, 'NL-P-0')]) // USD 200.00 = EUR 184.00
    const p = pay(id, 200_00, 190_00)
    expect(p.amount_cents).toBe(184_00)
    expect(booked(p.journal_entry_id)).toEqual([['1100', 0, 190_00, null, null], ['1600', 184_00, 0, 'USD', 200_00], ['9020', 6_00, 0, null, null]])
    expect([bal('1600'), bal('9020')]).toEqual([0, 6_00])
    expect(code(() => pay(usdSale(), 10_00, -9_20))).toBe('PAYMENT_AMOUNT_INVALID')
    booksAreSound()
  })
})

describe('credit notes and refunds', () => {
  it('crediting a paid invoice leaves a negative open amount that a refund clears', () => {
    const id = sale()
    pay(id, 102_85)
    const cn = creditInvoice(db, id, '2026-05-02')
    expect([cn.invoice.gross_fc, cn.invoice.paid_fc, cn.open_fc, cn.payments]).toEqual([-102_85, 0, -102_85, []]) // nothing was open: nothing to set off
    expect(bal('1300')).toBe(-102_85) // we owe the customer

    expect(code(() => pay(cn.invoice.id, 102_85))).toBe('OVERPAYMENT') // a refund is a negative payment
    expect(code(() => pay(cn.invoice.id, -102_86))).toBe('OVERPAYMENT')
    const refund = pay(cn.invoice.id, -102_85, undefined, '2026-05-03')
    expect(refund).toMatchObject({ amount_fc: -102_85, amount_cents: -102_85, method: 'bank' })
    expect(get<BankTransaction>(db, 'SELECT * FROM bank_transactions WHERE id = ?', refund.bank_tx_id)).toMatchObject({ amount_cents: -102_85, status: 'reconciled', manual: 1 })
    expect(booked(refund.journal_entry_id)).toEqual([['1100', 0, 102_85, null, null], ['1300', 102_85, 0, null, null]])
    expect([getInvoice(db, cn.invoice.id).open_fc, bal('1300'), bal('1100')]).toEqual([0, 0, 0])
    booksAreSound()
  })

  it('crediting a partly paid invoice sets off what was open; the rest is refunded', () => {
    const id = sale()
    pay(id, 40_00)
    const cn = creditInvoice(db, id, '2026-05-02')
    expect(getInvoice(db, id)).toMatchObject({ open_fc: 0, payments: [{ method: 'bank', amount_fc: 40_00 }, { method: 'credit_note', amount_fc: 62_85, amount_cents: 62_85, journal_entry_id: null }] })
    expect(cn).toMatchObject({ open_fc: -40_00, payments: [{ method: 'credit_note', amount_fc: -62_85, amount_cents: -62_85 }] })
    pay(cn.invoice.id, -40_00)
    expect([getInvoice(db, cn.invoice.id).open_fc, bal('1300'), bal('1100')]).toEqual([0, 0, 0])
    booksAreSound()
  })

  it('in a foreign currency the set-off and the refund still leave AR at exactly zero', () => {
    const id = usdSale()
    pay(id, 33_33, 31_50) // carrying 30.66
    const cn = creditInvoice(db, id, '2026-05-02') // same rate as the invoice: -92.01
    expect(cn.invoice).toMatchObject({ fx_rate_micro: 920_000, gross_fc: -100_01, gross_cents: -92_01, paid_fc: -66_68 })
    expect(all<Payment>(db, "SELECT * FROM payments WHERE method = 'credit_note' ORDER BY id").map((p) => [p.invoice_id, p.amount_fc, p.amount_cents]))
      .toEqual([[id, 66_68, 61_35], [cn.invoice.id, -66_68, -61_35]]) // the original's remainder, mirrored
    const refund = pay(cn.invoice.id, -33_33, -31_00) // carrying -(92.01 - 61.35) = -30.66; 31.00 paid back: 0.34 loss
    expect(refund.amount_cents).toBe(-30_66)
    expect(booked(refund.journal_entry_id)).toEqual([['1100', 0, 31_00, null, null], ['1300', 30_66, 0, 'USD', 33_33], ['9020', 34, 0, null, null]])
    expect([bal('1300'), bal('9020'), bal('1100')]).toEqual([0, -84 + 34, 31_50 - 31_00])
    expect(get(db, "SELECT SUM(amount_fc) AS fc FROM gl WHERE account_code = '1300'")).toEqual({ fc: 0 })
    booksAreSound()
  })
})

describe('building blocks for the bank module', () => {
  it('one bank line settles two invoices in a single entry', () => {
    const a = sale()
    const b = usdSale()
    const bankTx = run(db, "INSERT INTO bank_transactions(bank_account_id, date, amount_cents, description) VALUES (?, '2026-04-28', ?, 'verzamelbetaling')", f.bank, 102_85 + 93_00)
    const bankLedger = accountId(db, '1100')
    tx(db, () => {
      const plans = [planSettlement(db, a, 102_85), planSettlement(db, b, 100_01, 93_00)]
      expect(plans.map((s) => [s.amount_fc, s.carrying_cents, s.bank_cents, s.lines.length])).toEqual([[102_85, 102_85, 102_85, 1], [100_01, 92_01, 93_00, 2]])
      const entryId = postEntry(db, { date: '2026-04-28', description: 'verzamelbetaling', source_type: 'bank', source_id: bankTx,
        lines: [debit(bankLedger, plans[0].bank_cents + plans[1].bank_cents), ...plans.flatMap((s) => s.lines)] })
      run(db, "UPDATE bank_transactions SET status = 'reconciled', journal_entry_id = ? WHERE id = ?", entryId, bankTx)
      for (const s of plans) writePayment(db, s, '2026-04-28', bankTx, entryId)
      expect(booked(entryId)).toEqual([['1100', 195_85, 0, null, null], ['1300', 0, 102_85, null, null], ['1300', 0, 92_01, 'USD', -100_01], ['9020', 0, 99, null, null]])
    })
    expect([getInvoice(db, a).open_fc, getInvoice(db, b).open_fc, bal('1300'), bal('9020')]).toEqual([0, 0, 0, -99])
    expect(all<Payment>(db, 'SELECT * FROM payments ORDER BY id').map((p) => [p.invoice_id, p.amount_cents, p.method, p.bank_tx_id])).toEqual([[a, 102_85, 'bank', bankTx], [b, 92_01, 'bank', bankTx]])
    booksAreSound()
  })

  it('debit() turns a signed amount into a debit or a credit line', () => {
    expect(debit(7, 5_00, { memo: 'x' })).toEqual({ account_id: 7, debit_cents: 5_00, credit_cents: 0, memo: 'x' })
    expect(debit(7, -5_00)).toEqual({ account_id: 7, debit_cents: 0, credit_cents: 5_00 })
  })
})

describe('fuzz', () => {
  it('random documents, payments, credit notes and refunds: AR and AP always equal the open items, settled documents are relieved in full', () => {
    let seed = 20261116
    const rnd = (n: number) => { // mulberry32: the same sequence on every run
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const contacts = { sale: [f.customerNl, usdCustomer()], purchase: [f.supplierNl, createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id] }
    const taxes = { sale: ['NL-S-21', 'NL-S-9', 'NL-S-0', 'NL-S-OOS'], purchase: ['NL-P-21', 'NL-P-9', 'NL-P-0', 'NL-P-EU-S'] }
    const openItems = (kind: string) => get<{ open: number }>(db, `SELECT COALESCE(SUM(i.gross_cents - (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.invoice_id = i.id)), 0) AS open
      FROM invoices i WHERE i.status = 'posted' AND i.kind = ?`, kind)!.open
    /** Settle whatever is open in one to three payments, each at its own exchange rate. */
    const settle = (id: number) => {
      for (let parts = 1 + rnd(3); ; parts--) {
        const { invoice: inv, open_fc } = getInvoice(db, id)
        if (open_fc === 0) return
        const sign = Math.sign(open_fc)
        const part = parts > 1 && Math.abs(open_fc) > 2_00 ? sign * (50 + rnd(Math.abs(open_fc) - 1_00)) : open_fc
        pay(id, part, inv.currency === 'EUR' ? undefined : sign * Math.max(1, Math.round((Math.abs(part) * (500_000 + rnd(1_000_000))) / 1_000_000)))
      }
    }
    let posts = 0
    for (let n = 0; n < 150; n++) {
      const kind = rnd(2) ? 'sale' : 'purchase'
      const lines = Array.from({ length: 1 + rnd(4) }, (_, i): Line => ({
        description: `regel ${i + 1}`, qty_milli: (i > 0 && rnd(5) === 0 ? -1 : 1) * (1 + rnd(5_000)), unit_price_fc: 1_00 + rnd(500_00),
        discount_bp: rnd(3) ? 0 : rnd(5_000), tax_code_id: taxCodeId(db, taxes[kind][rnd(4)]),
      }))
      const draft = createInvoice(db, { kind, contact_id: contacts[kind][rnd(2)], issue_date: '2026-04-10', fx_rate_micro: 500_000 + rnd(1_000_000), lines })
      if (draft.invoice.gross_fc === 0) continue
      const id = postInvoice(db, draft.invoice.id).invoice.id
      posts++
      const scenario = rnd(4)
      if (scenario === 0) settle(id)
      if (scenario === 1) { // part payment, then a credit note and a refund of what was paid
        const { open_fc } = getInvoice(db, id)
        if (Math.abs(open_fc) > 2_00) pay(id, Math.sign(open_fc) * (50 + rnd(Math.abs(open_fc) - 1_00)), undefined)
        settle(creditInvoice(db, id, '2026-05-02').invoice.id)
      }
      if (scenario === 2) creditInvoice(db, id, '2026-05-02')
      expect([bal('1300'), bal('1600')], `after document ${n}`).toEqual([openItems('sale'), 0 - openItems('purchase')])
    }
    expect(posts).toBeGreaterThan(100)
    // a settled document has had exactly its carrying amount relieved
    expect(all(db, `SELECT i.id FROM invoices i WHERE i.status = 'posted' AND i.paid_fc = i.gross_fc
      AND i.gross_cents <> (SELECT COALESCE(SUM(p.amount_cents), 0) FROM payments p WHERE p.invoice_id = i.id)`)).toEqual([])
    // the run really exercised every path: settled documents, set-offs, refunds and exchange results
    const seen = get<Record<string, number>>(db, `SELECT (SELECT COUNT(*) FROM invoices WHERE status = 'posted' AND paid_fc = gross_fc) AS settled,
      (SELECT COUNT(*) FROM payments WHERE method = 'credit_note') AS setoffs, (SELECT COUNT(*) FROM payments WHERE method = 'bank' AND amount_fc < 0) AS negative,
      (SELECT COUNT(*) FROM gl WHERE account_code = '9020') AS fx`)!
    for (const [what, n] of Object.entries(seen)) expect(n, what).toBeGreaterThan(10)
    booksAreSound()
  })
})
