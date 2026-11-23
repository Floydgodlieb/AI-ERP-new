import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { addDays } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import { importBankTransactions, listBankTransactions, reconcile, unreconcile } from '../core/bank'
import { createInvoice, creditInvoice, postInvoice } from '../core/documents'
import { recordPayment } from '../core/payments'
import { all, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { accountHistory, knowledgeOf, openAmounts, usualAccount } from './knowledge'

const TODAY = '2026-11-16'
const OTHER_IBAN = 'NL94BANK0502030405' // fictional; here: a second account the customer pays from

beforeEach(() => void (process.env.HELDER_TODAY = TODAY))
afterEach(() => void delete process.env.HELDER_TODAY)

/** Rows per table: a read may not change any of them. */
const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((t) => [t.name, all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)[0].n]))

type Fixture = ReturnType<typeof testDb>

/** 10 hours of training: 850.00 + 21% = 1028.50, on 8100. */
function sale(f: Fixture, date: string): number {
  const { invoice } = createInvoice(f.db, {
    kind: 'sale', contact_id: f.customerNl, issue_date: date,
    lines: [{ item_id: f.training, description: 'Baristatraining', qty_milli: 10_000, unit_price_fc: 85_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }],
  })
  return postInvoice(f.db, invoice.id).invoice.id
}

/** Money on the bank statement, booked on the invoice. */
function paidByBank(f: Fixture, invoiceId: number, date: string, cents: number, iban: string): void {
  importBankTransactions(f.db, [{ bank_account_id: f.bank, date, amount_cents: cents, counterparty_name: 'Gouden Lepel', counterparty_iban: iban, description: `betaling ${invoiceId}` }])
  const line = listBankTransactions(f.db, { status: 'open' })[0]
  reconcile(f.db, { bank_tx_id: line.id, allocations: [{ type: 'invoice', invoice_id: invoiceId, amount_cents: Math.abs(cents) }] })
}

describe('knowledgeOf', () => {
  it('knows a customer from six paid invoices', () => {
    const f = testDb()
    const months = ['2026-05-01', '2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01']
    months.forEach((date, i) => {
      const id = sale(f, date)
      const paid = addDays(date, i < 3 ? 20 : 44) // terms are 30 days: first 10 days early, then 14 days late
      if (i === 0) recordPayment(f.db, { invoice_id: id, date: paid, bank_account_id: f.bank, amount_fc: 1028_50 })
      else paidByBank(f, id, paid, 1028_50, i === 1 ? OTHER_IBAN : 'NL04BANK0417164300')
    })
    const before = rowCounts(f.db)
    const k = knowledgeOf(f.db, f.customerNl)
    expect(rowCounts(f.db)).toEqual(before)

    expect(k.sale.account).toMatchObject({ account_id: accountId(f.db, '8100'), code: '8100', count: 6, total: 6, certainty: 'sure' })
    expect(k.sale.account!.text.nl).toBe('6 van de 6 eerdere boekingen van Café De Gouden Lepel staan op 8100 Omzet diensten')
    expect(k.sale.tax_code).toMatchObject({ tax_code_id: taxCodeId(f.db, 'NL-S-21'), code: 'NL-S-21', count: 6, total: 6 })
    expect(k.sale.amount).toMatchObject({ median_cents: 1028_50, count: 6 })
    expect(k.sale.amount!.text.nl).toContain('1.028,50')
    expect(k.sale.amount!.text.en).toContain('1,028.50')
    expect(k.sale.rhythm).toMatchObject({ every_days: 31, count: 6, last_date: '2026-10-01' })
    expect(k.sale.rhythm!.text).toEqual({ nl: 'Je factureert ongeveer elke maand', en: 'You invoice about every month' })
    expect(k.sale.payment).toMatchObject({ paid: 6, avg_days_to_pay: 32, avg_days_late: 2, trend: 'slower' })
    expect(k.sale.payment!.text.nl).toBe('Betaalt gemiddeld na 32 dagen, 2 dagen te laat (6 facturen); de laatste tijd later')
    expect(k.sale.payment!.text.en).toBe('Pays after 32 days on average, 2 days late (6 invoices); later than before recently')
    expect(k.purchase).toEqual({ account: null, tax_code: null, amount: null, rhythm: null, payment: null })

    // "mark as paid" proves no IBAN; four bank lines came from the account on the contact, one from another
    expect(k.ibans.map((i) => [i.iban, i.on_contact, i.payments])).toEqual([['NL04BANK0417164300', true, 4], [OTHER_IBAN, false, 1]])
    expect(k.ibans[1].text.nl).toBe('Gezien bij 1 betaling, staat nog niet bij dit contact')
    expect(k.open).toMatchObject({ receivable_cents: 0, payable_cents: 0, overdue_receivable_cents: 0, text: { nl: 'Er staat niets open', en: 'Nothing is open' } })
    expect(k.last_documents.map((d) => d.issue_date)).toEqual([...months].reverse())

    // an unpaid invoice that fell due on 2026-11-04
    sale(f, '2026-10-05')
    const open = knowledgeOf(f.db, f.customerNl).open
    expect(open).toMatchObject({ receivable_cents: 1028_50, overdue_receivable_cents: 1028_50, payable_cents: 0, overdue_payable_cents: 0 })
    expect(open.text.nl).toMatch(/^Nog te ontvangen .*1\.028,50, waarvan .*1\.028,50 te laat$/)
    expect(openAmounts(f.db, f.customerNl)).toEqual({ receivable_cents: 1028_50, payable_cents: 0, overdue_receivable_cents: 1028_50, overdue_payable_cents: 0 })
  })

  it('knows a supplier: stock lines and credit notes do not colour the picture', () => {
    const f = testDb()
    const p21 = taxCodeId(f.db, 'NL-P-21')
    const bill = (date: string, ref: string, account: string, withBeans = false) => postInvoice(f.db, createInvoice(f.db, {
      kind: 'purchase', contact_id: f.supplierNl, issue_date: date, external_ref: ref,
      lines: [
        { description: 'Advertentie', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: p21, account_id: accountId(f.db, account) },
        ...(withBeans ? [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 10_000, unit_price_fc: 14_00, tax_code_id: taxCodeId(f.db, 'NL-P-9') }] : []),
      ],
    }).invoice.id).invoice.id
    const first = bill('2026-08-03', 'F-1', '4400', true)
    bill('2026-09-01', 'F-2', '4400')
    const third = bill('2026-10-01', 'F-3', '4300')
    recordPayment(f.db, { invoice_id: first, date: '2026-08-17', bank_account_id: f.bank, amount_fc: 121_00 + 152_60 })
    creditInvoice(f.db, third, '2026-10-02')

    const k = knowledgeOf(f.db, f.supplierNl)
    // the credit note is a correction and the stock account is nobody's choice: neither counts
    expect(k.purchase.account).toMatchObject({ code: '4400', count: 2, total: 3, certainty: 'check' })
    expect(accountHistory(f.db, f.supplierNl, 'purchase').map((h) => [h.code, h.count])).toEqual([['4400', 2], ['4300', 1]])
    expect(accountHistory(f.db, f.supplierNl, 'sale')).toEqual([])
    expect(k.purchase.tax_code).toMatchObject({ code: 'NL-P-21', count: 3, total: 4 })
    expect(k.purchase.amount).toMatchObject({ median_cents: 121_00, count: 3 }) // 273.60, 121.00, 121.00; the credit note is no invoice
    expect(k.purchase.rhythm!.text).toEqual({ nl: 'Je krijgt ongeveer elke maand een factuur', en: 'You get a bill about every month' })
    // the credited bill was never paid with money
    expect(k.purchase.payment).toMatchObject({ paid: 1, avg_days_to_pay: 14, avg_days_late: -16, trend: null })
    expect(k.purchase.payment!.text.nl).toBe('Je betaalt gemiddeld na 14 dagen, 16 dagen voor de vervaldatum (1 factuur)')
    expect(k.sale.account).toBeNull()
    expect(k.ibans).toEqual([{ iban: 'NL94BANK0502030405', payments: 0, on_contact: true, text: { nl: 'Ingevuld bij dit contact, nog niet gezien op de bank', en: 'Entered on this contact, not yet seen at the bank' } }])
    expect(k.open).toMatchObject({ receivable_cents: 0, payable_cents: 121_00, overdue_payable_cents: 121_00 }) // the second bill, due 2026-10-01
    expect(k.open.text.en).toMatch(/^Still to pay .*121.00, of which .*121.00 overdue$/)
    expect(k.last_documents).toHaveLength(4)
  })

  it('forgets a bank booking that was undone', () => {
    const f = testDb()
    importBankTransactions(f.db, [{ bank_account_id: f.bank, date: '2026-10-12', amount_cents: -60_50, counterparty_name: 'Branderij Van Dijk', description: 'advertentie' }])
    const line = listBankTransactions(f.db, { status: 'open' })[0]
    reconcile(f.db, { bank_tx_id: line.id, allocations: [{ type: 'account', account_id: accountId(f.db, '4400'), amount_cents: 60_50, tax_code_id: taxCodeId(f.db, 'NL-P-21'), contact_id: f.supplierNl }] })
    expect(knowledgeOf(f.db, f.supplierNl).purchase).toMatchObject({ account: { code: '4400', count: 1, total: 1 }, tax_code: { code: 'NL-P-21', count: 1 } })
    unreconcile(f.db, line.id)
    expect(knowledgeOf(f.db, f.supplierNl).purchase).toMatchObject({ account: null, tax_code: null })

    // a payment booked on the wrong invoice and undone: only the payment that stands says when the customer paid
    const id = sale(f, '2026-09-01')
    paidByBank(f, id, '2026-10-20', 1028_50, OTHER_IBAN)
    expect(knowledgeOf(f.db, f.customerNl).sale.payment).toMatchObject({ paid: 1, avg_days_to_pay: 49 })
    unreconcile(f.db, listBankTransactions(f.db, { status: 'reconciled' }).find((t) => t.counterparty_iban === OTHER_IBAN)!.id)
    expect(knowledgeOf(f.db, f.customerNl).sale.payment).toBeNull()
    recordPayment(f.db, { invoice_id: id, date: '2026-09-11', bank_account_id: f.bank, amount_fc: 1028_50 })
    const k = knowledgeOf(f.db, f.customerNl)
    expect(k.sale.payment).toMatchObject({ paid: 1, avg_days_to_pay: 10, avg_days_late: -20 })
    expect(k.ibans.map((i) => [i.iban, i.payments])).toEqual([['NL04BANK0417164300', 0]]) // the undone line proves no IBAN
  })

  it('says nothing about a contact without history, and refuses an unknown one', () => {
    const f = testDb()
    const k = knowledgeOf(f.db, f.customerEu)
    expect(k.sale).toEqual({ account: null, tax_code: null, amount: null, rhythm: null, payment: null })
    expect(k.ibans.map((i) => i.iban)).toEqual(['BE44999012345645'])
    expect(k.open.text.en).toBe('Nothing is open')
    expect(k.last_documents).toEqual([])
    expect(usualAccount(f.db, f.customerEu, 'sale')).toBeNull()
    expect(() => knowledgeOf(f.db, 999)).toThrowError(DomainError)
  })
})
