import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import type { z } from 'zod'
import type { InvoiceInput } from '../../shared/types'
import { all, get, setSetting, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { computeTotals, createInvoice, creditInvoice, deleteInvoice, getInvoice, invoiceIssues, listInvoices, postInvoice, previewTotals, updateInvoice } from './documents'
import { adjustStock, stockMoves } from './inventory'
import { accountBalance, verifyChain } from './ledger'
import { createContact, getItem, updateContact } from './masterdata'

type Line = z.input<typeof InvoiceInput>['lines'][number]

let db: DB
let f: ReturnType<typeof testDb>
beforeEach(() => {
  f = testDb()
  db = f.db
})
afterEach(() => {
  delete process.env.HELDER_TODAY
})

const error = (fn: () => unknown): DomainError | string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d : `not a DomainError: ${e}`
  }
  return 'no error'
}
const code = (fn: () => unknown): string => {
  const e = error(fn)
  return typeof e === 'string' ? e : e.code
}
const tc = (c: string) => taxCodeId(db, c)
const bal = (account: string) => accountBalance(db, accountId(db, account))
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
const trace = () => ['journal_entries', 'journal_lines', 'stock_moves', 'payments', 'sequences'].map(count)
const stock = (id: number) => {
  const i = getItem(db, id)
  return [i.on_hand_milli, i.stock_value_cents]
}
/** [account, debit, credit, tax code, tax kind] per line of the entry of an invoice. */
const booked = (invoiceId: number) => all<{ a: string; d: number; c: number; t: string | null; k: string | null }>(db,
  `SELECT a.code AS a, l.debit_cents AS d, l.credit_cents AS c, t.code AS t, l.tax_kind AS k
     FROM invoices i JOIN journal_lines l ON l.entry_id = i.journal_entry_id JOIN accounts a ON a.id = l.account_id
     LEFT JOIN tax_codes t ON t.id = l.tax_code_id WHERE i.id = ? ORDER BY l.line_no`, invoiceId).map((r) => [r.a, r.d, r.c, r.t, r.k])
const booksAreSound = () => {
  expect(get<{ s: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS s FROM gl')!.s).toBe(0)
  expect(verifyChain(db).ok).toBe(true)
}

const item = (id: number, qty: number, price: number, tax: string, extra: Partial<Line> = {}): Line =>
  ({ item_id: id, description: 'Artikel', qty_milli: qty, unit_price_fc: price, tax_code_id: tc(tax), ...extra })
const free = (description: string, qty: number, price: number, tax: string, extra: Partial<Line> = {}): Line =>
  ({ description, qty_milli: qty, unit_price_fc: price, tax_code_id: tc(tax), ...extra })
const sale = (lines: Line[], extra: Partial<z.input<typeof InvoiceInput>> = {}) =>
  createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines, ...extra }).invoice.id
const bill = (lines: Line[], extra: Partial<z.input<typeof InvoiceInput>> = {}) =>
  createInvoice(db, { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-04-05', lines, ...extra }).invoice.id
const receive = (id: number, qty: number, cost: number) => adjustStock(db, { item_id: id, date: '2026-04-01', qty_milli: qty, unit_cost_cents: cost })
const service = () => sale([item(f.training, 1_000, 85_00, 'NL-S-21')])

describe('totals', () => {
  it('tax is computed per tax code on the summed base, not per line', () => {
    const t = computeTotals(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [
      free('a', 1_000, 50, 'NL-S-9'), free('b', 1_000, 50, 'NL-S-9'), // 9% of 0.50 would round to 0.05 twice
    ] })
    expect(t.taxLines).toEqual([{ tax_code_id: tc('NL-S-9'), code: 'NL-S-9', rate_bp: 900, base_fc: 1_00, tax_fc: 9 }])
    expect([t.net_fc, t.tax_fc, t.gross_fc]).toEqual([1_00, 9, 1_09])
  })

  it('fills in accounts: item revenue account, stock account on a bill, supplier default, role default', () => {
    const s = computeTotals(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [
      item(f.training, 1_000, 85_00, 'NL-S-21'), free('Los', 1_000, 10_00, 'NL-S-21'), free('Eigen keuze', 1_000, 10_00, 'NL-S-21', { account_id: accountId(db, '8100') }),
    ] })
    expect(s.lines.map((l) => l.account_id)).toEqual(['8100', '8000', '8100'].map((c) => accountId(db, c)))
    expect(s.lines.map((l) => l.line_no)).toEqual([1, 2, 3])

    updateContact(db, f.supplierNl, { default_account_id: accountId(db, '4300') })
    const p = computeTotals(db, { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-04-10', lines: [
      item(f.espresso, 1_000, 14_00, 'NL-P-9', { account_id: accountId(db, '4599') }), // a stock item cannot be booked as a cost
      free('Vracht', 1_000, 25_00, 'NL-P-21'), free('Reclame', 1_000, 25_00, 'NL-P-21', { account_id: accountId(db, '4400') }),
    ] })
    expect(p.lines.map((l) => l.account_id)).toEqual(['3000', '4300', '4400'].map((c) => accountId(db, c)))
    expect(computeTotals(db, { kind: 'purchase', contact_id: f.supplierEu, issue_date: '2026-04-10', lines: [free('Vracht', 1_000, 25_00, 'NL-P-21')] }).lines[0].account_id)
      .toBe(accountId(db, '4599'))
  })

  it('refuses a tax code of the other direction, unknown contacts, items and tax codes', () => {
    const totals = (lines: Line[], contact_id = f.customerNl) => () => computeTotals(db, { kind: 'sale', contact_id, issue_date: '2026-04-10', lines })
    expect(code(totals([free('x', 1_000, 1_00, 'NL-P-21')]))).toBe('TAX_CODE_MISMATCH')
    expect(code(totals([free('x', 1_000, 1_00, 'NL-S-21')], 9999))).toBe('NOT_FOUND')
    expect(code(totals([{ ...free('x', 1_000, 1_00, 'NL-S-21'), item_id: 9999 }]))).toBe('NOT_FOUND')
    expect(code(totals([{ ...free('x', 1_000, 1_00, 'NL-S-21'), tax_code_id: 9999 }]))).toBe('NOT_FOUND')
  })
})

describe('drafts', () => {
  it('takes currency, due date and exchange rate from the contact and the rate table', () => {
    const d = createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [item(f.training, 2_000, 85_00, 'NL-S-21')] })
    expect(d.invoice).toMatchObject({ status: 'draft', number: null, currency: 'EUR', fx_rate_micro: 1_000_000, due_date: '2026-05-10',
      net_fc: 170_00, tax_fc: 35_70, gross_fc: 205_70, net_cents: 0, gross_cents: 0, paid_fc: 0, journal_entry_id: null, origin: 'user' })
    expect(d.lines).toMatchObject([{ line_no: 1, item_id: f.training, sku: 'TRAIN-HR', unit: 'hr', net_fc: 170_00 }])
    expect(d.contact.id).toBe(f.customerNl)
    expect([d.open_fc, d.credit_of, d.credit_notes, d.payments]).toEqual([205_70, null, [], []])
    expect(trace()).toEqual([0, 0, 0, 0, 0]) // a draft touches neither the ledger nor the numbering

    const usd = (extra = {}) => createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', currency: 'USD', lines: [free('x', 1_000, 1_00, 'NL-S-21')], ...extra }).invoice
    expect(usd().fx_rate_micro).toBe(920_000)
    expect(usd({ fx_rate_micro: 950_000 }).fx_rate_micro).toBe(950_000)
    expect(createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', fx_rate_micro: 950_000, lines: [free('x', 1_000, 1_00, 'NL-S-21')] }).invoice.fx_rate_micro)
      .toBe(1_000_000) // the base currency is always 1
    expect(code(() => usd({ currency: 'GBP' }))).toBe('FX_RATE_MISSING')
    expect(code(() => usd({ due_date: '2026-04-09' }))).toBe('INVALID_DUE_DATE')
    expect(code(() => getInvoice(db, 9999))).toBe('NOT_FOUND')
  })

  it('can be replaced and deleted', () => {
    const id = service()
    const d = updateInvoice(db, id, { kind: 'sale', contact_id: f.customerEu, issue_date: '2026-04-11', notes: 'Spoed',
      lines: [free('Advies', 3_000, 100_00, 'NL-S-EU-S'), free('Reiskosten', 1_000, 45_00, 'NL-S-EU-S')] })
    expect(d.invoice).toMatchObject({ id, contact_id: f.customerEu, issue_date: '2026-04-11', due_date: '2026-05-11', notes: 'Spoed', net_fc: 345_00, tax_fc: 0, gross_fc: 345_00 })
    expect(d.lines.map((l) => [l.line_no, l.description, l.net_fc])).toEqual([[1, 'Advies', 300_00], [2, 'Reiskosten', 45_00]])
    deleteInvoice(db, id)
    expect([count('invoices'), count('invoice_lines')]).toEqual([0, 0])
    expect(code(() => deleteInvoice(db, id))).toBe('NOT_FOUND')
    expect(all<{ action: string }>(db, "SELECT action FROM audit_log WHERE entity = 'invoice' ORDER BY id").map((a) => a.action)).toEqual(['invoice.create', 'invoice.update', 'invoice.delete'])
  })

  it('a supplier invoice number can be entered only once per supplier', () => {
    const lines = [free('Vracht', 1_000, 25_00, 'NL-P-21')]
    const id = bill(lines, { external_ref: 'VD-2026-118' })
    expect(code(() => bill(lines, { external_ref: 'VD-2026-118' }))).toBe('DUPLICATE_SUPPLIER_REF')
    expect(bill(lines, { external_ref: 'VD-2026-118', contact_id: f.supplierEu })).toBeGreaterThan(id)
    expect(updateInvoice(db, id, { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-04-05', external_ref: 'VD-2026-118', lines }).invoice.external_ref).toBe('VD-2026-118')
  })
})

describe('posting a sale', () => {
  it('mixed 9% and 21% with stock: revenue per line, tax per code, cost of sales at the average', () => {
    receive(f.espresso, 10_000, 14_00)
    receive(f.decaf, 10_000, 15_50)
    const id = sale([item(f.espresso, 3_000, 24_50, 'NL-S-9'), item(f.decaf, 1_000, 26_50, 'NL-S-9'), item(f.training, 1_500, 85_00, 'NL-S-21')])
    const d = postInvoice(db, id)
    // 9%: 73.50 + 26.50 = 100.00 -> 9.00; 21%: 127.50 -> 26.775 -> 26.78
    expect(d.invoice).toMatchObject({ status: 'posted', number: '2026-0001', net_fc: 227_50, tax_fc: 35_78, gross_fc: 263_28, net_cents: 227_50, tax_cents: 35_78, gross_cents: 263_28, paid_fc: 0 })
    expect(d.taxLines.map((t) => [t.code, t.base_fc, t.tax_fc])).toEqual([['NL-S-9', 100_00, 9_00], ['NL-S-21', 127_50, 26_78]])
    expect(booked(id)).toEqual([
      ['1300', 263_28, 0, null, null],
      ['8000', 0, 73_50, 'NL-S-9', 'base'],
      ['8000', 0, 26_50, 'NL-S-9', 'base'],
      ['8100', 0, 127_50, 'NL-S-21', 'base'],
      ['1510', 0, 9_00, 'NL-S-9', 'tax'],
      ['1500', 0, 26_78, 'NL-S-21', 'tax'],
      ['7000', 42_00, 0, null, null], ['3000', 0, 42_00, null, null], // 3 x 14.00
      ['7000', 15_50, 0, null, null], ['3000', 0, 15_50, null, null],
    ])
    const lines = all<{ contact_id: number | null; item_id: number | null; memo: string | null }>(db, 'SELECT contact_id, item_id, memo FROM journal_lines WHERE entry_id = ? ORDER BY line_no', d.invoice.journal_entry_id)
    expect(lines[0]).toEqual({ contact_id: f.customerNl, item_id: null, memo: null })
    expect(lines[1]).toEqual({ contact_id: f.customerNl, item_id: f.espresso, memo: 'Artikel' })
    expect(get(db, 'SELECT date, source_type, source_id, description FROM journal_entries WHERE id = ?', d.invoice.journal_entry_id))
      .toEqual({ date: '2026-04-10', source_type: 'invoice', source_id: id, description: '2026-0001 Café De Gouden Lepel' })
    expect([stock(f.espresso), stock(f.decaf)]).toEqual([[7_000, 98_00], [9_000, 139_50]])
    expect(stockMoves(db, f.espresso).at(-1)).toMatchObject({ qty_milli: -3_000, value_cents: -42_00, reason: 'sale', invoice_line_id: d.lines[0].id, journal_entry_id: d.invoice.journal_entry_id, date: '2026-04-10' })
    expect(bal('3000')).toBe(98_00 + 139_50)
    booksAreSound()
  })

  it('discount percentages and a discount line', () => {
    const id = sale([free('Koffiemolen', 2_000, 349_00, 'NL-S-21', { discount_bp: 1500 }), free('Korting', -1_000, 10_00, 'NL-S-21')])
    const d = postInvoice(db, id)
    // 2 x 349.00 less 15% = 593.30; less 10.00 = 583.30; 21% = 122.493 -> 122.49
    expect(d.lines.map((l) => l.net_fc)).toEqual([593_30, -10_00])
    expect(d.invoice).toMatchObject({ net_fc: 583_30, tax_fc: 122_49, gross_fc: 705_79, gross_cents: 705_79 })
    expect(booked(id)).toEqual([
      ['1300', 705_79, 0, null, null],
      ['8000', 0, 593_30, 'NL-S-21', 'base'],
      ['8000', 10_00, 0, 'NL-S-21', 'base'],
      ['1500', 0, 122_49, 'NL-S-21', 'tax'],
    ])
    // 0.333 x 9.99 less 12.5% = 2.9108 -> 2.91: rounded once, after the discount
    expect(computeTotals(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [free('x', 333, 9_99, 'NL-S-21', { discount_bp: 1250 })] }).net_fc).toBe(2_91)
    booksAreSound()
  })

  it('a sale within the EU at 0% needs the VAT id of the customer', () => {
    const noVatId = createContact(db, { kind: 'customer', name: 'Koffiebar Zonder Nummer', country: 'BE' }).id
    const lines = [free('Koffiebonen', 10_000, 20_00, 'NL-S-EU-G')]
    const refused = sale(lines, { contact_id: noVatId })
    expect(invoiceIssues(db, refused).map((i) => [i.severity, i.code])).toEqual([['error', 'CUSTOMER_VAT_ID_REQUIRED']])
    const e = error(() => postInvoice(db, refused)) as DomainError
    expect([e.code, e.status, e.text.nl]).toEqual(['CUSTOMER_VAT_ID_REQUIRED', 422, 'Bij verlegde btw of een levering binnen de EU is het btw-nummer van de klant verplicht'])
    expect(e.details).toHaveLength(1)
    expect(getInvoice(db, refused).invoice).toMatchObject({ status: 'draft', number: null })
    expect(trace()).toEqual([0, 0, 0, 0, 0])

    const id = sale(lines, { contact_id: f.customerEu })
    expect(invoiceIssues(db, id)).toEqual([])
    expect(postInvoice(db, id).invoice).toMatchObject({ number: '2026-0001', tax_fc: 0, gross_cents: 200_00 })
    expect(booked(id)).toEqual([['1300', 200_00, 0, null, null], ['8000', 0, 200_00, 'NL-S-EU-G', 'base']])

    const warned = sale([free('Koffiebonen', 1_000, 20_00, 'NL-S-21')], { contact_id: f.customerEu })
    expect(invoiceIssues(db, warned).map((i) => [i.severity, i.code])).toEqual([['warning', 'EU_CUSTOMER_DOMESTIC_RATE']])
    expect(postInvoice(db, warned).invoice.number).toBe('2026-0002') // a warning does not block
  })

  it('a foreign-currency sale is converted so that the entry balances to the cent', () => {
    const id = sale([item(f.training, 1_000, 33_33, 'NL-S-21'), item(f.training, 1_000, 66_67, 'NL-S-21')], { currency: 'USD' })
    const d = postInvoice(db, id)
    // USD 121.00 x 0.92 = 111.32; tax 21.00 x 0.92 = 19.32; 92.00 left for the lines: 30.6636 and 61.3364
    expect(d.invoice).toMatchObject({ currency: 'USD', fx_rate_micro: 920_000, net_fc: 100_00, tax_fc: 21_00, gross_fc: 121_00, net_cents: 92_00, tax_cents: 19_32, gross_cents: 111_32 })
    expect(booked(id)).toEqual([
      ['1300', 111_32, 0, null, null],
      ['8100', 0, 30_66, 'NL-S-21', 'base'],
      ['8100', 0, 61_34, 'NL-S-21', 'base'],
      ['1500', 0, 19_32, 'NL-S-21', 'tax'],
    ])
    expect(all(db, 'SELECT currency, amount_fc FROM journal_lines WHERE entry_id = ? ORDER BY line_no', d.invoice.journal_entry_id))
      .toEqual([{ currency: 'USD', amount_fc: 121_00 }, { currency: null, amount_fc: null }, { currency: null, amount_fc: null }, { currency: null, amount_fc: null }])

    // a discount line in a foreign currency: 100.01 - 0.33 = 99.68 -> 91.71; the discount is 0.30, the line takes the rest
    const mixed = sale([free('Advies', 1_000, 100_01, 'NL-S-OOS'), free('Korting', -1_000, 33, 'NL-S-OOS')], { currency: 'USD' })
    expect(postInvoice(db, mixed).invoice.gross_cents).toBe(91_71)
    expect(booked(mixed)).toEqual([['1300', 91_71, 0, null, null], ['8000', 0, 92_01, 'NL-S-OOS', 'base'], ['8000', 30, 0, 'NL-S-OOS', 'base']])
    booksAreSound()
  })
})

describe('posting a bill', () => {
  it('reverse charge: base, tax due and deductible tax are tagged, and the tax is not owed to the supplier', () => {
    const id = bill([item(f.grinder, 2_000, 210_00, 'NL-P-EU-G')], { contact_id: f.supplierEu })
    const d = postInvoice(db, id)
    expect(d.invoice).toMatchObject({ number: 'INK-2026-0001', net_fc: 420_00, tax_fc: 0, gross_fc: 420_00, gross_cents: 420_00 })
    expect(d.taxLines).toMatchObject([{ code: 'NL-P-EU-G', rate_bp: 2100, base_fc: 420_00, tax_fc: 0 }])
    expect(booked(id)).toEqual([
      ['1600', 0, 420_00, null, null],
      ['3000', 420_00, 0, 'NL-P-EU-G', 'base'],
      ['1530', 88_20, 0, 'NL-P-EU-G', 'deduct'],
      ['1520', 0, 88_20, 'NL-P-EU-G', 'tax'],
    ])
    expect(stock(f.grinder)).toEqual([2_000, 420_00])
    booksAreSound()
  })

  it('stock and expense lines: stock comes in at the net value of its line', () => {
    const po = Number(db.prepare("INSERT INTO purchase_orders(supplier_id, status, order_date) VALUES (?, 'ordered', '2026-04-01')").run(f.supplierNl).lastInsertRowid)
    const id = bill([item(f.espresso, 20_000, 14_00, 'NL-P-9'), free('Verzendkosten', 1_000, 25_00, 'NL-P-21')], { external_ref: 'VD-2026-118', po_id: po })
    const d = postInvoice(db, id)
    // 280.00 + 9% = 25.20; 25.00 + 21% = 5.25
    expect(d.invoice).toMatchObject({ number: 'INK-2026-0001', external_ref: 'VD-2026-118', net_fc: 305_00, tax_fc: 30_45, gross_fc: 335_45, gross_cents: 335_45 })
    expect(booked(id)).toEqual([
      ['1600', 0, 335_45, null, null],
      ['3000', 280_00, 0, 'NL-P-9', 'base'],
      ['4599', 25_00, 0, 'NL-P-21', 'base'],
      ['1530', 25_20, 0, 'NL-P-9', 'deduct'],
      ['1530', 5_25, 0, 'NL-P-21', 'deduct'],
    ])
    expect(stock(f.espresso)).toEqual([20_000, 280_00])
    expect(stockMoves(db, f.espresso)).toMatchObject([{ qty_milli: 20_000, value_cents: 280_00, reason: 'purchase', invoice_line_id: d.lines[0].id }])
    expect(get(db, 'SELECT status FROM purchase_orders WHERE id = ?', po)).toEqual({ status: 'received' })
    booksAreSound()
  })
})

describe('numbering', () => {
  it('stays gapless after a failed post, per kind and per year', () => {
    expect(postInvoice(db, service()).invoice.number).toBe('2026-0001')

    const noStock = sale([item(f.espresso, 5_000, 24_50, 'NL-S-9')])
    const before = trace()
    expect(code(() => postInvoice(db, noStock))).toBe('INSUFFICIENT_STOCK')
    expect(trace()).toEqual(before)
    expect(getInvoice(db, noStock).invoice).toMatchObject({ status: 'draft', number: null, journal_entry_id: null, posted_at: null })
    expect(get(db, "SELECT next FROM sequences WHERE name = 'sale:2026'")).toEqual({ next: 2 })
    expect(stock(f.espresso)).toEqual([0, 0])

    expect(postInvoice(db, service()).invoice.number).toBe('2026-0002')
    expect(postInvoice(db, bill([free('Vracht', 1_000, 25_00, 'NL-P-21')])).invoice.number).toBe('INK-2026-0001')
    expect(postInvoice(db, sale([item(f.training, 1_000, 85_00, 'NL-S-21')], { issue_date: '2027-01-05' })).invoice.number).toBe('2027-0001')
    receive(f.espresso, 5_000, 14_00)
    expect(postInvoice(db, noStock).invoice.number).toBe('2026-0003')
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM audit_log WHERE action = ?', 'invoice.post')!.n).toBe(5)
    booksAreSound()
  })
})

describe('closed periods', () => {
  it('a document dated in a closed period cannot be posted and keeps no number', () => {
    const id = service()
    setSetting(db, 'lock_date', '2026-04-30')
    expect(code(() => postInvoice(db, id))).toBe('PERIOD_LOCKED')
    expect(getInvoice(db, id).invoice).toMatchObject({ status: 'draft', number: null })
    expect(trace()).toEqual([0, 0, 0, 0, 0])
    expect(postInvoice(db, updateInvoice(db, id, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-05-01', lines: [item(f.training, 1_000, 85_00, 'NL-S-21')] }).invoice.id).invoice.number).toBe('2026-0001')
  })
})

describe('posted documents', () => {
  it('cannot be changed, deleted or posted again: not by the core and not by SQL', () => {
    const id = service()
    const posted = postInvoice(db, id)
    const input = { kind: 'sale' as const, contact_id: f.customerNl, issue_date: '2026-04-10', lines: [free('x', 1_000, 1_00, 'NL-S-21')] }
    expect(code(() => updateInvoice(db, id, input))).toBe('DOCUMENT_IMMUTABLE')
    expect(code(() => deleteInvoice(db, id))).toBe('DOCUMENT_IMMUTABLE')
    expect(code(() => postInvoice(db, id))).toBe('DOCUMENT_IMMUTABLE')
    for (const sql of [
      'UPDATE invoices SET gross_fc = gross_fc + 1, net_fc = net_fc + 1', "UPDATE invoices SET number = '2026-0009'", "UPDATE invoices SET status = 'draft'",
      'DELETE FROM invoices', 'UPDATE invoice_lines SET net_fc = 1', 'DELETE FROM invoice_lines',
      `INSERT INTO invoice_lines(invoice_id, line_no, description, qty_milli, unit_price_fc, tax_code_id, account_id, net_fc) SELECT invoice_id, 2, description, qty_milli, unit_price_fc, tax_code_id, account_id, net_fc FROM invoice_lines`,
    ]) expect(code(() => db.exec(sql)), sql).toBe('DOCUMENT_IMMUTABLE')
    expect(code(() => db.exec('UPDATE journal_lines SET debit_cents = 1 WHERE debit_cents > 0'))).toBe('LEDGER_IMMUTABLE')
    expect(getInvoice(db, id)).toEqual(posted)
  })
})

describe('credit notes', () => {
  it('reverse revenue, tax, stock and cost of sales, and set off the open amount', () => {
    receive(f.espresso, 10_000, 14_00)
    const id = sale([item(f.espresso, 3_000, 24_50, 'NL-S-9'), item(f.training, 2_000, 85_00, 'NL-S-21')])
    postInvoice(db, id) // 73.50 + 6.615 -> 6.62; 170.00 + 35.70; gross 285.82
    receive(f.espresso, 5_000, 20_00) // the average moves to 16.50; the return must still come back at 14.00
    const cn = creditInvoice(db, id, '2026-04-20')

    expect(cn.invoice).toMatchObject({ kind: 'sale', status: 'posted', number: '2026-0002', credit_of_id: id, issue_date: '2026-04-20', due_date: '2026-04-20',
      net_fc: -243_50, tax_fc: -42_32, gross_fc: -285_82, gross_cents: -285_82, paid_fc: -285_82 })
    expect(cn.lines.map((l) => [l.qty_milli, l.net_fc])).toEqual([[-3_000, -73_50], [-2_000, -170_00]])
    expect(booked(cn.invoice.id)).toEqual([
      ['1300', 0, 285_82, null, null],
      ['8000', 73_50, 0, 'NL-S-9', 'base'],
      ['8100', 170_00, 0, 'NL-S-21', 'base'],
      ['1510', 6_62, 0, 'NL-S-9', 'tax'],
      ['1500', 35_70, 0, 'NL-S-21', 'tax'],
      ['7000', 0, 42_00, null, null], ['3000', 42_00, 0, null, null],
    ])
    for (const account of ['1300', '8000', '8100', '1510', '1500', '7000']) expect(bal(account), account).toBe(0)
    expect(stock(f.espresso)).toEqual([15_000, 240_00])
    expect(bal('3000')).toBe(240_00)
    expect(stockMoves(db, f.espresso).map((m) => [m.reason, m.qty_milli, m.value_cents])).toEqual([
      ['adjustment', 10_000, 140_00], ['sale', -3_000, -42_00], ['adjustment', 5_000, 100_00], ['sale_return', 3_000, 42_00]])

    // set-off: two payment rows that cancel out, no ledger entry
    const original = getInvoice(db, id)
    expect([original.invoice.paid_fc, original.open_fc, cn.open_fc]).toEqual([285_82, 0, 0])
    expect(original.payments).toMatchObject([{ amount_fc: 285_82, amount_cents: 285_82, method: 'credit_note', journal_entry_id: null, bank_tx_id: null, date: '2026-04-20' }])
    expect(cn.payments).toMatchObject([{ amount_fc: -285_82, amount_cents: -285_82, method: 'credit_note', journal_entry_id: null }])
    expect(original.credit_notes).toEqual([{ id: cn.invoice.id, number: '2026-0002', issue_date: '2026-04-20' }])
    expect(cn.credit_of).toEqual({ id, number: '2026-0001', issue_date: '2026-04-10' })
    expect(get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'invoice.credit'")!.n).toBe(1)
    booksAreSound()
  })

  it('crediting twice, crediting a credit note or a draft is refused', () => {
    const id = postInvoice(db, service()).invoice.id
    const cn = creditInvoice(db, id, '2026-04-20').invoice.id
    const before = trace()
    expect(code(() => creditInvoice(db, id, '2026-04-21'))).toBe('ALREADY_CREDITED')
    expect(code(() => creditInvoice(db, cn, '2026-04-21'))).toBe('NOT_CREDITABLE')
    expect(code(() => creditInvoice(db, service(), '2026-04-21'))).toBe('NOT_CREDITABLE')
    expect(code(() => creditInvoice(db, 9999))).toBe('NOT_FOUND')
    expect(trace()).toEqual(before)
  })

  it('a credited bill takes stock out at the average; the difference is a price variance', () => {
    const first = postInvoice(db, bill([item(f.espresso, 10_000, 14_00, 'NL-P-9')])).invoice.id
    postInvoice(db, bill([item(f.espresso, 10_000, 16_00, 'NL-P-9')])) // 20 units, average 15.00
    const cn = creditInvoice(db, first, '2026-04-20')
    expect(cn.invoice).toMatchObject({ number: 'INK-2026-0003', gross_fc: -152_60, paid_fc: -152_60 })
    expect(booked(cn.invoice.id)).toEqual([
      ['1600', 152_60, 0, null, null],
      ['3000', 0, 140_00, 'NL-P-9', 'base'],
      ['1530', 0, 12_60, 'NL-P-9', 'deduct'],
      ['3000', 0, 10_00, null, null], ['7310', 10_00, 0, null, null], // 150.00 leaves stock, 140.00 is credited
    ])
    expect(stock(f.espresso)).toEqual([10_000, 150_00])
    expect([bal('3000'), bal('7310'), bal('1600'), bal('1530')]).toEqual([150_00, 10_00, -174_40, 14_40])
    expect(stockMoves(db, f.espresso).at(-1)).toMatchObject({ reason: 'purchase_return', qty_milli: -10_000, value_cents: -150_00 })
    booksAreSound()
  })

  it('a bill cannot be credited once its goods are gone; a reverse-charge credit undoes both tax sides', () => {
    const goods = postInvoice(db, bill([item(f.espresso, 10_000, 14_00, 'NL-P-9')])).invoice.id
    adjustStock(db, { item_id: f.espresso, date: '2026-04-06', qty_milli: -10_000 })
    const before = trace()
    expect(code(() => creditInvoice(db, goods, '2026-04-20'))).toBe('INSUFFICIENT_STOCK')
    expect(trace()).toEqual(before)

    const rc = postInvoice(db, bill([free('Advies', 1_000, 500_00, 'NL-P-EU-S')], { contact_id: f.supplierEu })).invoice.id
    expect([bal('1530'), bal('1520')]).toEqual([12_60 + 105_00, -105_00])
    creditInvoice(db, rc, '2026-04-20')
    expect([bal('1530'), bal('1520')]).toEqual([12_60, 0])
    booksAreSound()
  })

  it('stock can only come back on a credit note of the invoice that sold it', () => {
    receive(f.espresso, 10_000, 14_00)
    expect(code(() => postInvoice(db, sale([item(f.espresso, -1_000, 24_50, 'NL-S-9')])))).toBe('STOCK_RETURN_NEEDS_INVOICE')
  })
})

describe('listInvoices', () => {
  it('filters on kind, status, open, overdue, contact, text and date range', () => {
    process.env.HELDER_TODAY = '2026-06-15'
    const s1 = postInvoice(db, service()).invoice.id // due 2026-05-10
    const s2 = postInvoice(db, sale([free('Advies', 1_000, 100_00, 'NL-S-EU-S')], { contact_id: f.customerEu, issue_date: '2026-06-01' })).invoice.id
    const s3 = sale([item(f.training, 1_000, 85_00, 'NL-S-21')], { issue_date: '2026-06-10' })
    const p1 = postInvoice(db, bill([free('Vracht', 1_000, 25_00, 'NL-P-21')], { issue_date: '2026-05-05', external_ref: 'VD-77' })).invoice.id // due 2026-06-04
    const ids = (filter: Parameters<typeof listInvoices>[1]) => listInvoices(db, filter).map((r) => r.id)

    expect(ids({})).toEqual([s3, s2, p1, s1]) // newest first
    expect(ids({ kind: 'sale' })).toEqual([s3, s2, s1])
    expect(ids({ status: 'draft' })).toEqual([s3])
    expect(ids({ open: true })).toEqual([s2, p1, s1])
    expect(ids({ overdue: true })).toEqual([p1, s1])
    expect(ids({ overdue: true, kind: 'sale' })).toEqual([s1])
    expect(ids({ contact_id: f.customerEu })).toEqual([s2])
    expect(ids({ text: 'lumi' })).toEqual([s2])
    expect(ids({ text: 'VD-77' })).toEqual([p1])
    expect(ids({ text: '2026-0002' })).toEqual([s2])
    expect(ids({ from: '2026-05-01', to: '2026-06-05' })).toEqual([s2, p1])
    expect(listInvoices(db, { kind: 'purchase' })).toMatchObject([{ id: p1, contact_name: 'Branderij Van Dijk B.V.', open_fc: 30_25, number: 'INK-2026-0001' }])

    creditInvoice(db, s1, '2026-06-15') // settled by its credit note: neither open nor overdue any more
    expect(ids({ open: true })).toEqual([s2, p1])
    expect(ids({ overdue: true, kind: 'sale' })).toEqual([])
  })
})

describe('previewTotals', () => {
  it('equals computeTotals for a known contact and works for a proposal whose contact does not exist yet', () => {
    const lines = [item(f.espresso, 10_000, 14_00, 'NL-P-9'), free('Vracht', 1_000, 25_00, 'NL-P-21')]
    const known = { kind: 'purchase' as const, contact_id: f.supplierNl, issue_date: '2026-04-05', lines }
    expect(previewTotals(db, known)).toEqual(computeTotals(db, known))

    updateContact(db, f.supplierNl, { default_account_id: accountId(db, '4400') })
    const unknown = previewTotals(db, { ...known, contact_id: null })
    expect(unknown).toMatchObject({ net_fc: 165_00, tax_fc: 12_60 + 5_25, gross_fc: 182_85 })
    // no contact, so no contact default: the free line falls back to the default cost account
    expect(unknown.lines.map((l) => l.account_id)).toEqual([accountId(db, '3000'), accountId(db, '4599')])
    expect(computeTotals(db, known).lines[1].account_id).toBe(accountId(db, '4400'))
    expect(code(() => previewTotals(db, { ...known, contact_id: 999_999 }))).toBe('NOT_FOUND')
    expect(count('invoices')).toBe(0)
  })
})
