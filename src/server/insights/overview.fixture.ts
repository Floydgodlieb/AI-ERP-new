// Test support for Overzicht (counts, insights, the overview route): the fixture company from January to Monday 19 October 2026.
//
//   every week    60 kg espresso to the café (1470.00 + 9%), paid 20 days later (terms: 30 days)
//   every month   the 1st: rent 1200.00, no VAT          the 2nd: 280 kg espresso bought at 14.00 (3920.00 + 9%)
//                 the 12th: energy, about 190.00 + 21%   the 25th: phone 60.50 by direct debit
//                 the 15th: 4 h training for the brasserie (340.00), paid after 25 days
//                 the 20th: one grinder to the café (349.00 + 21%), paid after 20 days
//   once          20,000.00 share capital; 12 grinders bought on 15 January; a printer's bill of 6 October, not due yet
//   tax           Q1, Q2 and Q3 filed and paid; the tax on this year's profit is provided for
//   waiting       one draft invoice, two unexplained bank lines, one proposal
//
// Nothing in that year deserves an insight. shopYear(true) is the same year with one case per detector:
//   stock-out     300 kg espresso written off on 16 October: 40 kg left, less than a week of sales
//   slow stock    60 kg decaf in stock since 10 January, never sold
//   tax           Q2 filed but not paid, Q3 not filed; nothing provided for the tax on profit
//   overdue       the brasserie did not pay the training of 15 August
//   slow payer    the café pays everything invoiced from 17 August 45 days after the invoice
//   margin        the September espresso went out at 17.50 instead of 24.50
//   price         the espresso of 2 October cost 15.40 instead of 14.00
//   duplicate     the printer's bill came again on 9 October, as F-2041A
//   missing       no rent bill for October
//   unusual       the energy bill of 12 October is 800.00 + 21%
import type { z } from 'zod'
import { addDays, addMonths } from '../../shared/dates'
import type { BankReconcileInput, InvoiceInput } from '../../shared/types'
import { importBankTransactions, reconcile } from '../core/bank'
import { packOf } from '../core/company'
import { createInvoice, postInvoice } from '../core/documents'
import { adjustStock } from '../core/inventory'
import { postManualEntry } from '../core/ledger'
import { createContact } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { createProposal } from '../core/proposals'
import { profitAndLoss } from '../core/reports'
import { fileTaxReturn } from '../core/taxreturn'
import { get, tx, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'

export const TODAY = '2026-10-19'

/** Pins today() to TODAY (process.env.HELDER_TODAY): the caller's test file removes it afterwards. */
export function shopYear(planted = false) {
  process.env.HELDER_TODAY = TODAY
  const f = testDb()
  const { db } = f
  const tc = (code: string) => taxCodeId(db, code)
  const acc = (code: string) => accountId(db, code)
  const supplier = (name: string) => createContact(db, { kind: 'supplier', name }).id
  const [landlord, energy, printer] = [supplier('Pakhuis Zeven Verhuur B.V.'), supplier('Windkracht Elf Energie B.V.'), supplier('Drukkerij Inktvis')]

  // everything is booked in the order it happened: stock must be in before it goes out, and a filed quarter is closed
  const events: { date: string; run: () => void }[] = []
  const on = (date: string, run: () => void) => void (date <= TODAY && events.push({ date, run }))
  /** A posted document, paid in full `paidAfter` days later once that day has come. */
  const doc = (date: string, input: Omit<z.input<typeof InvoiceInput>, 'issue_date'>, paidAfter?: number) => {
    let inv: { id: number; gross_fc: number }
    on(date, () => void (inv = postInvoice(db, createInvoice(db, { ...input, issue_date: date }).invoice.id).invoice))
    if (paidAfter != null) {
      const paid = addDays(date, paidAfter)
      on(paid, () => void recordPayment(db, { invoice_id: inv.id, date: paid, bank_account_id: f.bank, amount_fc: inv.gross_fc }))
    }
  }
  /** An imported bank line; without allocations it stays unexplained. */
  const bank = (date: string, amount_cents: number, counterparty_name: string, allocations?: z.input<typeof BankReconcileInput>['allocations']) => {
    importBankTransactions(db, [{ bank_account_id: f.bank, date, amount_cents, counterparty_name, description: counterparty_name }])
    if (allocations) reconcile(db, { bank_tx_id: get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id, allocations })
  }
  const cafePays = (date: string) => (planted && date >= '2026-08-17' ? 45 : 20)
  const cost = (contact_id: number, external_ref: string, description: string, euros: number, tax: string, account: string) => ({
    kind: 'purchase' as const, contact_id, external_ref,
    lines: [{ description, qty_milli: 1000, unit_price_fc: euros * 100, tax_code_id: tc(tax), account_id: acc(account) }],
  })

  on('2026-01-02', () => bank('2026-01-02', 20_000_00, 'Storting aandelenkapitaal', [{ type: 'account', account_id: acc('0800'), amount_cents: 20_000_00 }]))
  doc('2026-01-15', { kind: 'purchase', contact_id: f.supplierEu, external_ref: 'RE-2601',
    lines: [{ item_id: f.grinder, description: 'Koffiemolen', qty_milli: 12_000, unit_price_fc: 210_00, tax_code_id: tc('NL-P-EU-G') }] }, 14)

  const ENERGY = [210, 205, 198, 190, 185, 180, 182, 188, 195, 200]
  for (let m = 0; m < 10; m++) {
    const day = (d: number) => addDays(addMonths('2026-01-01', m), d - 1)
    const october = planted && m === 9
    if (!october) doc(day(1), cost(landlord, `HUUR-${m + 1}`, 'Huur bedrijfsruimte', 1200, 'NL-P-0', '4100'), 7)
    doc(day(2), { kind: 'purchase', contact_id: f.supplierNl, external_ref: `VD-${2601 + m}`,
      lines: [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 280_000, unit_price_fc: october ? 15_40 : 14_00, tax_code_id: tc('NL-P-9') }] }, 14)
    doc(day(12), cost(energy, `EN-${m + 1}`, 'Stroom en gas', october ? 800 : ENERGY[m], 'NL-P-21', '4120'), 14)
    on(day(25), () => bank(day(25), -60_50, 'Belkabel Telecom', [{ type: 'account', account_id: acc('4510'), amount_cents: 60_50, tax_code_id: tc('NL-P-21') }]))
    doc(day(15), { kind: 'sale', contact_id: f.customerEu,
      lines: [{ item_id: f.training, description: 'Baristatraining', qty_milli: 4000, unit_price_fc: 85_00, tax_code_id: tc('NL-S-EU-S') }] }, planted && m === 7 ? undefined : 25)
    doc(day(20), { kind: 'sale', contact_id: f.customerNl,
      lines: [{ item_id: f.grinder, description: 'Koffiemolen', qty_milli: 1000, unit_price_fc: 349_00, tax_code_id: tc('NL-S-21') }] }, cafePays(day(20)))
  }
  for (let d = '2026-01-05'; d < TODAY; d = addDays(d, 7)) {
    doc(d, { kind: 'sale', contact_id: f.customerNl, lines: [{
      item_id: f.espresso, description: 'Espressobonen', qty_milli: 60_000, unit_price_fc: planted && d.startsWith('2026-09') ? 17_50 : 24_50, tax_code_id: tc('NL-S-9'),
    }] }, cafePays(d))
  }
  doc('2026-10-06', cost(printer, 'F-2041', 'Flyers', 300, 'NL-P-21', '4400'))
  if (planted) {
    doc('2026-10-09', cost(printer, 'F-2041A', 'Flyers', 300, 'NL-P-21', '4400'))
    on('2026-01-10', () => void adjustStock(db, { item_id: f.decaf, date: '2026-01-10', qty_milli: 60_000, unit_cost_cents: 15_50, memo: 'Beginvoorraad' }))
    on('2026-10-16', () => void adjustStock(db, { item_id: f.espresso, date: '2026-10-16', qty_milli: -300_000, memo: 'Waterschade' }))
  }

  const vat = (from: string, to: string, date: string, pay = true) => on(date, () => {
    const { payable_cents } = fileTaxReturn(db, from, to)
    if (pay) bank(date, -payable_cents, 'Belastingdienst', [{ type: 'account', account_id: acc('1590'), amount_cents: Math.abs(payable_cents) }])
  })
  vat('2026-01-01', '2026-03-31', '2026-04-20')
  vat('2026-04-01', '2026-06-30', '2026-07-20', !planted)
  if (!planted) vat('2026-07-01', '2026-09-30', '2026-10-16')

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)) // stable: same day in the order written above
  for (const e of events) e.run()

  if (!planted) {
    const tax = packOf(db).corporateTax!(profitAndLoss(db, '2026-01-01', TODAY).net_result_cents, 'bv')
    postManualEntry(db, { date: TODAY, description: 'Reservering vennootschapsbelasting', lines: [{ account_id: acc('9700'), debit_cents: tax }, { account_id: acc('1790'), credit_cents: tax }] })
  }

  createInvoice(db, { kind: 'sale', contact_id: f.customerEu, issue_date: TODAY,
    lines: [{ item_id: f.training, description: 'Baristatraining', qty_milli: 2000, unit_price_fc: 85_00, tax_code_id: tc('NL-S-EU-S') }] })
  bank('2026-10-15', 250_00, 'Onbekende afzender')
  bank('2026-10-16', -89_95, 'Kantoorhandel De Punt')
  createProposal(db, {
    kind: 'contact', engine: 'rules', title: { nl: 'Nieuwe leverancier: Kantoorhandel De Punt', en: 'New supplier: Kantoorhandel De Punt' },
    payload: { kind: 'supplier', name: 'Kantoorhandel De Punt' },
  })

  return { ...f, landlord, energy, printer }
}

const ROLLBACK = Symbol('rollback')
/** Run `fn` and take back everything it wrote, so one scenario serves many tests. */
export function undone(db: DB, fn: () => void): void {
  try {
    tx(db, () => {
      fn()
      throw ROLLBACK
    })
  } catch (e) {
    if (e !== ROLLBACK) throw e
  }
}
