// The core must work for a country it has never heard of. This registers a made-up one (letter-coded chart, its own
// currency, one 10% tax, a one-box return rounded to 5 cents, monthly filing) and runs purchase -> sale -> payment ->
// tax return -> payment of the tax, then lets verifyBooks and the reports judge the result.
import { afterAll, beforeAll, expect, it } from 'vitest'
import { addDays } from '../../shared/dates'
import { mulDiv } from '../../shared/money'
import type { AccountGroup, AccountRole, AccountType, CompanyProfile } from '../../shared/types'
import { importBankTransactions, reconcile } from '../core/bank'
import { createBankAccount, initCompany } from '../core/company'
import { createInvoice, getInvoice, postInvoice } from '../core/documents'
import { setRate } from '../core/fx'
import { verifyBooks } from '../core/integrity'
import { accountBalance, verifyChain } from '../core/ledger'
import { createContact, createItem } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { agedItems, balanceSheet, entryDetail, glLines, profitAndLoss, trialBalance } from '../core/reports'
import { computeTaxReturn, ecSalesList, fileTaxReturn, taxPeriod, upcomingTaxObligations } from '../core/taxreturn'
import { all, get, getSetting, openDb, type DB } from '../db'
import { registerPack, type AccountSeed, type JurisdictionPack } from './index'

const a = (code: string, name: string, type: AccountType, grp: AccountGroup, role?: AccountRole): AccountSeed => ({ code, name: { nl: name, en: name }, type, grp, role })
const TAX = { nl: 'Omzetheffing', en: 'Turnover levy' }

const xx: JurisdictionPack = {
  code: 'XX', name: { nl: 'Xanadu', en: 'Xanadu' }, baseCurrency: 'XXD', locale: 'en-XX',
  legalForms: [{ code: 'ltd', name: { nl: 'Ltd', en: 'Ltd' } }],
  accounts: [
    a('A10', 'Bank', 'asset', 'cash'), a('A20', 'Receivables', 'asset', 'receivables', 'ar'), a('A30', 'Stock', 'asset', 'inventory', 'inventory'),
    a('L10', 'Payables', 'liability', 'payables', 'ap'), a('L20', 'Levy collected', 'liability', 'tax_liabilities'),
    a('L30', 'Levy office', 'liability', 'tax_liabilities', 'vat_settlement'), a('L40', 'Suspense', 'liability', 'other_liabilities', 'suspense'),
    a('E10', 'Retained earnings', 'equity', 'equity', 'retained_earnings'), a('I10', 'Sales', 'revenue', 'revenue', 'revenue_default'),
    a('X10', 'Cost of sales', 'expense', 'cogs', 'cogs'), a('X20', 'Stock differences', 'expense', 'cogs', 'stock_adjustment'),
    a('X30', 'Price differences', 'expense', 'cogs', 'price_variance'), a('X40', 'General costs', 'expense', 'opex', 'expense_default'),
    a('X50', 'Rounding', 'expense', 'opex', 'rounding'), a('X60', 'Payment differences', 'expense', 'opex', 'payment_difference'),
    a('X70', 'Exchange differences', 'expense', 'financial', 'fx_result'),
  ],
  bankAccountCode: 'A10',
  taxCodes: [
    { code: 'XX-S-10', direction: 'sale', name: TAX, rate_bp: 1000, treatment: 'standard', tax_account: 'L20', box_base: 'T', box_tax: 'T' },
    { code: 'XX-P-0', direction: 'purchase', name: { nl: 'Geen heffing', en: 'No levy' }, rate_bp: 0, treatment: 'out_of_scope' },
  ],
  taxReturn: {
    boxes: [{ code: 'T', label: TAX, section: TAX, hasBase: true, hasTax: true }],
    finalize(raw) {
      const tax = mulDiv(raw.T?.tax_cents ?? 0, 1, 5) * 5 // Xanadu has no coin under 5 cents
      return { boxes: { T: { base_cents: raw.T?.base_cents ?? 0, tax_cents: tax } }, payable_cents: tax }
    },
    dueDate: (periodEnd) => addDays(periodEnd, 10),
    period: 'month',
  },
  validate: { vatId: (v) => /^XX\d{6}$/.test(v), companyNo: (v) => /^\d{4}$/.test(v) },
  invoiceIssues: () => [],
  suggestTaxCode: (ctx) => (ctx.direction === 'sale' ? 'XX-S-10' : 'XX-P-0'),
  einvoice: { customizationId: 'urn:xx', profileId: 'urn:xx:profile', companyScheme: '9999', vatScheme: '9998' },
}

const COMPANY: CompanyProfile = {
  name: 'Xanadu Trading Ltd', legal_form: 'ltd', jurisdiction: 'XX', base_currency: 'XXD', company_no: '1234', vat_id: 'XX123456',
  iban: 'DE37999999990123456789', email: 'books@xanadu.example', phone: '555 0100', street: 'Dome Road 1', postal_code: 'X1', city: 'Xanadu', country: 'XX', vat_period: 'month',
}

beforeAll(() => {
  process.env.HELDER_TODAY = '2026-04-15'
})
afterAll(() => {
  delete process.env.HELDER_TODAY
})

it('runs invoice, payment, tax return and integrity checks on a pack that is nothing like the Dutch one', () => {
  registerPack(xx)
  const db: DB = openDb(':memory:')
  initCompany(db, COMPANY)
  const acc = (code: string) => get<{ id: number }>(db, 'SELECT id FROM accounts WHERE code = ?', code)!.id
  const bal = (code: string) => accountBalance(db, acc(code))
  const tc = (code: string) => get<{ id: number }>(db, 'SELECT id FROM tax_codes WHERE code = ?', code)!.id
  expect(all(db, "SELECT 1 FROM accounts WHERE code GLOB '[0-9]*'")).toEqual([])
  expect(all<{ jurisdiction: string }>(db, 'SELECT DISTINCT jurisdiction FROM tax_codes')).toEqual([{ jurisdiction: 'XX' }])

  const bank = createBankAccount(db, { name: 'Main account', iban: COMPANY.iban }).id
  const local = { country: 'XX', currency: 'XXD' }
  const customer = createContact(db, { kind: 'customer', name: 'Kubla Stores', vat_id: 'XX654321', company_no: '4321', ...local }).id
  const supplier = createContact(db, { kind: 'supplier', name: 'Alph Works', ...local }).id
  const abroad = createContact(db, { kind: 'customer', name: 'Porlock GmbH', country: 'DE', currency: 'EUR' }).id
  setRate(db, 'EUR', '2026-01-01', 2_000_000) // the euro is a foreign currency here: 1 EUR = 2 XXD
  const widget = createItem(db, { sku: 'W-1', name_nl: 'Widget', name_en: 'Widget', kind: 'stock', sales_price_cents: 30_33, purchase_price_cents: 12_00,
    sales_tax_code_id: tc('XX-S-10'), purchase_tax_code_id: tc('XX-P-0') }).id
  const line = (qty: number, price: number, tax: string) => ({ item_id: widget, description: 'Widget', qty_milli: qty * 1000, unit_price_fc: price, tax_code_id: tc(tax) })
  const post = (kind: 'sale' | 'purchase', contact_id: number, issue_date: string, qty: number, price: number, tax: string) =>
    postInvoice(db, createInvoice(db, { kind, contact_id, issue_date, lines: [line(qty, price, tax)] }).invoice.id).invoice
  const payFromBank = (date: string, amount_cents: number, allocation: Parameters<typeof reconcile>[1]['allocations'][number]) => {
    importBankTransactions(db, [{ bank_account_id: bank, date, amount_cents, description: 'transfer' }])
    reconcile(db, { bank_tx_id: get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id, allocations: [allocation] })
  }

  // 50 widgets in at 12.00; 7 out at 30.33 (+10% = 21.23); 3 out at 20.00 EUR (+10%), booked at 2 XXD per EUR
  const bill = post('purchase', supplier, '2026-03-02', 50, 12_00, 'XX-P-0')
  const sale = post('sale', customer, '2026-03-05', 7, 30_33, 'XX-S-10')
  const euro = post('sale', abroad, '2026-03-10', 3, 20_00, 'XX-S-10')
  expect([sale.net_cents, sale.tax_cents, sale.gross_cents, sale.currency]).toEqual([212_31, 21_23, 233_54, 'XXD'])
  expect([euro.gross_fc, euro.net_cents, euro.tax_cents, euro.gross_cents, euro.currency]).toEqual([66_00, 120_00, 12_00, 132_00, 'EUR'])
  expect([bal('A20'), bal('L10'), bal('A30'), bal('L20'), bal('X10')]).toEqual([365_54, -600_00, 480_00, -33_23, 120_00])

  recordPayment(db, { invoice_id: sale.id, date: '2026-03-20', bank_account_id: bank, amount_fc: 233_54 })
  recordPayment(db, { invoice_id: euro.id, date: '2026-03-22', bank_account_id: bank, amount_fc: 66_00, amount_cents: 135_00 }) // the euro rose: 3.00 gain
  payFromBank('2026-03-25', -600_00, { type: 'invoice', invoice_id: bill.id, amount_cents: 600_00 })
  expect([bal('A20'), bal('L10'), bal('X70'), bal('A10')]).toEqual([0, 0, -3_00, -231_46])
  expect(getInvoice(db, euro.id).open_fc).toBe(0)

  // the return: one box, monthly, due 10 days after the month, tax rounded to 5 cents (33.23 -> 33.25)
  expect(taxPeriod(db, '2026-03-15')).toEqual({ from: '2026-03-01', to: '2026-03-31', due_date: '2026-04-10' })
  const computed = computeTaxReturn(db, '2026-03-01', '2026-03-31')
  expect(computed).toMatchObject({ jurisdiction: 'XX', payable_cents: 33_25, raw_payable_cents: 33_23, unmapped_lines: 0, due_date: '2026-04-10' })
  expect(computed.boxes).toEqual([{ code: 'T', label: TAX, section: TAX, hasBase: true, hasTax: true, base_cents: 332_31, tax_cents: 33_25, raw_base_cents: 332_31, raw_tax_cents: 33_23, lines: 4 }])
  expect(glLines(db, { box: 'T' })).toMatchObject({ count: 4, total_cents: -(332_31 + 33_23) })
  expect(upcomingTaxObligations(db).map((o) => [o.from, o.amount_cents, o.status])).toEqual([['2026-03-01', 33_25, 'open'], ['2026-04-01', 0, 'current']])

  const filed = fileTaxReturn(db, '2026-03-01', '2026-03-31')
  expect(filed).toMatchObject({ jurisdiction: 'XX', payable_cents: 33_25, warnings: [] })
  expect(entryDetail(db, filed.journal_entry_id!).lines.map((l) => [l.account_code, l.debit_cents, l.credit_cents])).toEqual([['L20', 33_23, 0], ['L30', 0, 33_25], ['X50', 2, 0]])
  expect([bal('L20'), bal('L30'), bal('X50'), getSetting(db, 'lock_date', '')]).toEqual([0, -33_25, 2, '2026-03-31'])
  payFromBank('2026-04-08', -33_25, { type: 'account', account_id: acc('L30'), amount_cents: 33_25 })
  expect(bal('L30')).toBe(0)
  expect(upcomingTaxObligations(db).map((o) => [o.from, o.status])).toEqual([['2026-04-01', 'current']])
  expect(ecSalesList(db, '2026-03-01', '2026-03-31').rows).toEqual([])

  // the books are sound and the statements agree with each other
  const report = verifyBooks(db)
  expect(report.checks.filter((c) => !c.ok)).toEqual([])
  expect(report.ok).toBe(true)
  expect(verifyChain(db).ok).toBe(true)
  const pl = profitAndLoss(db, '2026-01-01', '2026-12-31')
  expect(pl).toMatchObject({ revenue_cents: 332_31, cost_of_sales_cents: 120_00, operating_costs_cents: 2, net_result_cents: 215_29 })
  const bs = balanceSheet(db, '2026-12-31')
  expect(bs).toMatchObject({ assets_cents: 215_29, liabilities_cents: 0, equity_cents: 215_29, current_result_cents: 215_29 })
  expect(bs.accounts.map((r) => [r.code, r.amount_cents])).toEqual([['A10', -264_71], ['A30', 480_00]])
  expect(trialBalance(db, { to: '2026-12-31' }).rows.reduce((sum, r) => sum + r.closing_cents, 0)).toBe(0)
  expect([agedItems(db, 'sale', '2026-12-31').total.total_cents, agedItems(db, 'purchase', '2026-12-31').total.total_cents]).toEqual([0, 0])
})
