// A worked example for the tax return, report and integrity tests: the fixture company from June to September 2026.
// Nothing is filed. Every figure those tests assert is worked out by hand here (amounts in euros).
//
//   Q2  P0 06-10  bill, NL supplier: 100 kg espresso x 14.00, 9%            net 1400.00  tax 126.00  gross 1526.00
//       S0 06-20  sale, NL customer: 10 kg espresso x 24.50, 9%             net  245.00  tax  22.05  gross  267.05   cost 140.00
//   Q3  P1 07-03  bill, DE supplier: 4 grinders x 210.00 (EU goods, 21%) + maintenance 200.00 (EU service, 21%)
//                                                                           net 1040.00  self-assessed 176.40 + 42.00
//       P2 07-10  bill, NL supplier: office supplies 99.99, 21%, on 4530    tax 21.00    gross 120.99
//       S1 07-15  sale, NL customer: 20 kg espresso (490.00, 9% = 44.10) + 2 h training (170.00, 21% = 35.70)   gross 739.80   cost 280.00
//       07-28     bank -1526.00 pays P0;  07-30 S1 paid in full
//       S2 08-05  sale, BE customer: 1 grinder 349.00 (EU goods) + 3 h training 255.00 (EU service)           gross 604.00   cost 210.00
//       S3 08-12  sale, NL customer: advice 1000.55 (21% = 210.12) + book 50.00 (0%)                          gross 1260.67
//       C0 09-01  credit note for S0: -245.00, -22.05; 10 kg back in stock at 140.00
//       09-05     bank -60.50 phone bill on 4510 with 21% included: net 50.00, tax 10.50
//       S4 09-12  sale, US customer: 2 grinders x 400.00 USD (export) at 0.92 = 736.00                        cost 420.00
//       09-15     stock count: 2 kg espresso short = 28.00 on 7300
//       09-20     S3 part paid 500.00;  09-25 S4 paid: 800.00 USD came in as 750.00 = 14.00 exchange gain
//
//   Return Q2: 1b 245.00 / 22.05, 5b 126.00                                   -> filed 22 - 126 = -104.00 (exact -103.95)
//   Return Q3: 1a 1170.55 / 245.82   1b 245.00 / 22.05   1e 50.00   3a 736.00   3b 604.00   4b 1040.00 / 218.40
//              5b 21.00 + 176.40 + 42.00 + 10.50 = 249.90                     -> filed 245 + 22 + 218 - 250 = 235.00 (exact 236.37)
//   Books at 09-30, nothing filed: revenue 8000 2625.55 + 8100 425.00 = 3050.55; cost of sales 910.00 + 28.00 = 938.00;
//     costs 99.99 + 200.00 + 50.00 = 349.99; exchange gain 14.00; result 1776.56
//     bank 403.30, receivables 604.00 (S2) + 760.67 (S3) = 1364.67, stock 1092.00 + 210.00 = 1302.00, input tax 375.90
//     payables 1040.00 + 120.99 = 1160.99, output tax 245.82 + 44.10 + 218.40
import type { z } from 'zod'
import type { BankReconcileInput, InvoiceInput } from '../../shared/types'
import { get, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { importBankTransactions, reconcile } from './bank'
import { createInvoice, creditInvoice, postInvoice } from './documents'
import { adjustStock } from './inventory'
import { createContact } from './masterdata'
import { recordPayment } from './payments'

/** Import one bank line and explain it; returns the bank line id. */
export function bankLine(db: DB, bank: number, date: string, amount_cents: number, allocations: z.input<typeof BankReconcileInput>['allocations']): number {
  importBankTransactions(db, [{ bank_account_id: bank, date, amount_cents, description: `test ${date} ${amount_cents}` }])
  return reconcile(db, { bank_tx_id: get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id, allocations }).id
}

export function quarterScenario() {
  const f = testDb()
  const { db } = f
  const tc = (code: string) => taxCodeId(db, code)
  const post = (input: z.input<typeof InvoiceInput>) => postInvoice(db, createInvoice(db, input).invoice.id).invoice.id
  const customerUs = createContact(db, { kind: 'customer', name: 'Roastery Supply Inc.', country: 'US', currency: 'USD', city: 'Portland' }).id

  const p0 = post({ kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-06-10', external_ref: 'VD-1001',
    lines: [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 100_000, unit_price_fc: 14_00, tax_code_id: tc('NL-P-9') }] })
  const s0 = post({ kind: 'sale', contact_id: f.customerNl, issue_date: '2026-06-20',
    lines: [{ item_id: f.espresso, description: 'Espressobonen', qty_milli: 10_000, unit_price_fc: 24_50, tax_code_id: tc('NL-S-9') }] })

  const p1 = post({ kind: 'purchase', contact_id: f.supplierEu, issue_date: '2026-07-03', external_ref: 'RE-778', lines: [
    { item_id: f.grinder, description: 'Koffiemolen', qty_milli: 4_000, unit_price_fc: 210_00, tax_code_id: tc('NL-P-EU-G') },
    { description: 'Onderhoudscontract', qty_milli: 1_000, unit_price_fc: 200_00, tax_code_id: tc('NL-P-EU-S') },
  ] })
  const p2 = post({ kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-07-10', external_ref: 'VD-1002',
    lines: [{ description: 'Kantoorartikelen', qty_milli: 1_000, unit_price_fc: 99_99, tax_code_id: tc('NL-P-21'), account_id: accountId(db, '4530') }] })
  const s1 = post({ kind: 'sale', contact_id: f.customerNl, issue_date: '2026-07-15', lines: [
    { item_id: f.espresso, description: 'Espressobonen', qty_milli: 20_000, unit_price_fc: 24_50, tax_code_id: tc('NL-S-9') },
    { item_id: f.training, description: 'Baristatraining', qty_milli: 2_000, unit_price_fc: 85_00, tax_code_id: tc('NL-S-21') },
  ] })
  bankLine(db, f.bank, '2026-07-28', -1526_00, [{ type: 'invoice', invoice_id: p0, amount_cents: 1526_00 }])
  recordPayment(db, { invoice_id: s1, date: '2026-07-30', bank_account_id: f.bank, amount_fc: 739_80 })
  const s2 = post({ kind: 'sale', contact_id: f.customerEu, issue_date: '2026-08-05', lines: [
    { item_id: f.grinder, description: 'Koffiemolen', qty_milli: 1_000, unit_price_fc: 349_00, tax_code_id: tc('NL-S-EU-G') },
    { item_id: f.training, description: 'Baristatraining', qty_milli: 3_000, unit_price_fc: 85_00, tax_code_id: tc('NL-S-EU-S') },
  ] })
  const s3 = post({ kind: 'sale', contact_id: f.customerNl, issue_date: '2026-08-12', lines: [
    { description: 'Advies', qty_milli: 1_000, unit_price_fc: 1000_55, tax_code_id: tc('NL-S-21') },
    { description: 'Koffieboek', qty_milli: 1_000, unit_price_fc: 50_00, tax_code_id: tc('NL-S-0') },
  ] })
  const c0 = creditInvoice(db, s0, '2026-09-01').invoice.id
  bankLine(db, f.bank, '2026-09-05', -60_50, [{ type: 'account', account_id: accountId(db, '4510'), amount_cents: 60_50, tax_code_id: tc('NL-P-21') }])
  const s4 = post({ kind: 'sale', contact_id: customerUs, issue_date: '2026-09-12',
    lines: [{ item_id: f.grinder, description: 'Coffee grinder', qty_milli: 2_000, unit_price_fc: 400_00, tax_code_id: tc('NL-S-EXP') }] })
  adjustStock(db, { item_id: f.espresso, date: '2026-09-15', qty_milli: -2_000, memo: 'Telling' })
  recordPayment(db, { invoice_id: s3, date: '2026-09-20', bank_account_id: f.bank, amount_fc: 500_00 })
  recordPayment(db, { invoice_id: s4, date: '2026-09-25', bank_account_id: f.bank, amount_fc: 800_00, amount_cents: 750_00 })

  return { ...f, customerUs, p0, p1, p2, s0, s1, s2, s3, s4, c0 }
}
