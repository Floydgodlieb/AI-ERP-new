import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { createInvoice, postInvoice } from '../core/documents'
import { adjustStock } from '../core/inventory'
import { createContact } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { approveProposal, createProposal } from '../core/proposals'
import { createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { all, run, setSetting, type DB } from '../db'
import { parseUbl, validateUbl } from '../einvoice/ubl'
import { accountId, taxCodeId, testDb } from '../testing'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

/** Calls under /api; an XML answer comes back as text. */
function client(db: DB, headers: Record<string, string> = HEADERS) {
  const app = createApp({ db })
  return async (method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    const xml = res.headers.get('content-type')?.includes('xml')
    return { status: res.status, headers: res.headers, body: xml ? await res.text() : await res.json() }
  }
}

const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((t) => [t.name, all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)[0].n]))

const refused = (status: number, code: string) => ({ status, body: { error: { code } } })

describe('/api/invoices: a sales invoice from first idea to credit note', () => {
  it('defaults -> preview -> create -> replace -> post -> ubl -> payment -> credit', async () => {
    const f = testDb()
    const call = client(f.db)
    const tc = (code: string) => taxCodeId(f.db, code)
    adjustStock(f.db, { item_id: f.espresso, date: '2026-11-01', qty_milli: 20_000, unit_cost_cents: 14_00 })
    const before = rowCounts(f.db)

    // what a new invoice for this customer starts with
    const defaults = await call('GET', `/invoices/defaults?kind=sale&contact_id=${f.customerNl}`)
    expect(defaults.status).toBe(200)
    expect(defaults.body).toMatchObject({
      kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16', due_date: '2026-12-16', payment_terms_days: 30, currency: 'EUR', fx_rate_micro: 1_000_000,
      tax_code_goods_id: tc('NL-S-21'), tax_code_services_id: tc('NL-S-21'), account_id: accountId(f.db, '8000'), usual_account: null,
    })
    expect(defaults.body.tax_codes.map((t: { code: string }) => t.code)).toEqual(['NL-S-21', 'NL-S-9', 'NL-S-0', 'NL-S-RC', 'NL-S-EU-G', 'NL-S-EU-S', 'NL-S-EXP', 'NL-S-OOS', 'NL-S-EX'])
    expect(defaults.body.accounts.map((a: { code: string }) => a.code)).toEqual(['8000', '8010', '8020', '8100', '8900', '9000'])

    // the editor asks for the totals while the user types
    const input = {
      kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16',
      lines: [
        { item_id: f.training, description: 'Baristatraining', qty_milli: 10_000, unit_price_fc: 85_00, tax_code_id: tc('NL-S-21') },
        { item_id: f.espresso, description: 'Espressobonen 1 kg', qty_milli: 4_000, unit_price_fc: 24_50, discount_bp: 1000, tax_code_id: tc('NL-S-9') },
      ],
    }
    const preview = await call('POST', '/invoices/preview', input)
    expect(preview.status).toBe(200)
    expect(preview.body).toMatchObject({ net_fc: 938_20, tax_fc: 186_44, gross_fc: 1124_64, currency: 'EUR', due_date: '2026-12-16', issues: [] })
    expect(preview.body.taxLines).toEqual([
      { tax_code_id: tc('NL-S-21'), code: 'NL-S-21', rate_bp: 2100, base_fc: 850_00, tax_fc: 178_50 },
      { tax_code_id: tc('NL-S-9'), code: 'NL-S-9', rate_bp: 900, base_fc: 88_20, tax_fc: 7_94 },
    ])
    expect(preview.body.lines.map((l: { account_id: number; net_fc: number }) => [l.account_id, l.net_fc])).toEqual([[accountId(f.db, '8100'), 850_00], [accountId(f.db, '8000'), 88_20]])
    expect(rowCounts(f.db)).toEqual(before) // defaults and preview wrote nothing

    // draft
    const draft = await call('POST', '/invoices', { ...input, lines: [input.lines[0]] })
    expect(draft.status).toBe(201)
    const id = draft.body.invoice.id
    expect(draft.body).toMatchObject({
      invoice: { status: 'draft', number: null, gross_fc: 1028_50, due_date: '2026-12-16', origin: 'user' }, contact: { name: 'Café De Gouden Lepel' },
      open_fc: 1028_50, issues: [], journal_entry_id: null, source_document: null, prepared_by: null, purchase_order: null, payments: [],
    })

    // replace the draft with the full input
    const replaced = await call('PUT', `/invoices/${id}`, { ...input, notes: 'Levering week 47' })
    expect(replaced.status).toBe(200)
    expect(replaced.body).toMatchObject({ invoice: { id, status: 'draft', gross_fc: 1124_64, notes: 'Levering week 47' } })
    expect(replaced.body.lines.map((l: { sku: string; unit: string }) => [l.sku, l.unit])).toEqual([['TRAIN-HR', 'hr'], ['ESP-1KG', 'pc']])

    // post: number, journal entry, stock
    const posted = await call('POST', `/invoices/${id}/post`, {})
    expect(posted.status).toBe(200)
    expect(posted.body).toMatchObject({ invoice: { status: 'posted', number: '2026-0001', gross_cents: 1124_64 }, open_fc: 1124_64, issues: [] })
    expect(posted.body.journal_entry_id).toBe(posted.body.invoice.journal_entry_id)
    expect(posted.body.journal_entry_id).toBeGreaterThan(0)
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 16_000, stock_value_cents: 224_00 })
    expect((await call('GET', `/invoices/${id}`)).body).toEqual(posted.body)

    // e-invoice
    const ubl = await call('GET', `/invoices/${id}/ubl`)
    expect(ubl.status).toBe(200)
    expect(ubl.headers.get('content-type')).toBe('application/xml; charset=utf-8')
    expect(ubl.headers.get('content-disposition')).toBe('attachment; filename="2026-0001.xml"')
    expect(ubl.body).toContain('<cbc:ID>2026-0001</cbc:ID>')
    expect(ubl.body).toContain('urn:fdc:peppol.eu:2017:poacc:billing:3.0')
    expect(ubl.body).toContain('Baristatraining (per uur)') // the product's own name, the line text as description
    expect(validateUbl(ubl.body)).toEqual([])
    expect(parseUbl(ubl.body)).toMatchObject({ doc_type: 'purchase_invoice', number: '2026-0001', net_cents: 938_20, vat_cents: 186_44, gross_cents: 1124_64 })
    expect((await call('GET', `/invoices/${id}/ubl?profile=nlcius`)).body).toContain('urn:fdc:nen.nl:nlcius:v1.0')
    expect(await call('GET', `/invoices/${id}/ubl?profile=zugferd`)).toMatchObject(refused(400, 'INVALID_INPUT'))

    // mark as paid: first a part, then "the rest, today, on the business account"
    const part = await call('POST', `/invoices/${id}/payments`, { amount_fc: 500_00, date: '2026-11-16', bank_account_id: f.bank }) // not after today: DATE_IN_FUTURE (review.test.ts)
    expect(part.status).toBe(201)
    expect(part.body).toMatchObject({ open_fc: 624_64, payments: [{ amount_fc: 500_00, amount_cents: 500_00, date: '2026-11-16', method: 'bank' }] })
    const paid = await call('POST', `/invoices/${id}/payments`)
    expect(paid.status).toBe(201)
    expect(paid.body).toMatchObject({ open_fc: 0, invoice: { paid_fc: 1124_64 } })
    expect(paid.body.payments[1]).toMatchObject({ amount_fc: 624_64, date: '2026-11-16' })
    expect(await call('POST', `/invoices/${id}/payments`, {})).toMatchObject({ status: 422, body: { error: { code: 'OVERPAYMENT', details: { open_fc: 0 } } } })
    expect(await call('POST', `/invoices/${id}/payments`, { amount_fc: 0 })).toMatchObject(refused(400, 'INVALID_INPUT'))

    // credit: a credit note with its own number, here still to be refunded
    const credit = await call('POST', `/invoices/${id}/credit`, { date: '2026-11-25' })
    expect(credit.status).toBe(201)
    expect(credit.body).toMatchObject({
      invoice: { status: 'posted', number: '2026-0002', credit_of_id: id, issue_date: '2026-11-25', gross_fc: -1124_64 },
      credit_of: { id, number: '2026-0001' }, open_fc: -1124_64,
    })
    expect((await call('GET', `/invoices/${id}`)).body.credit_notes).toEqual([{ id: credit.body.invoice.id, number: '2026-0002', issue_date: '2026-11-25' }])
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 20_000, stock_value_cents: 280_00 })
    const creditUbl = await call('GET', `/invoices/${credit.body.invoice.id}/ubl`)
    expect(creditUbl.status).toBe(200)
    expect(creditUbl.headers.get('content-disposition')).toBe('attachment; filename="2026-0002.xml"')
    expect(parseUbl(creditUbl.body)).toMatchObject({ doc_type: 'credit_note', number: '2026-0002', gross_cents: 1124_64 })
    expect(await call('POST', `/invoices/${id}/credit`)).toMatchObject(refused(409, 'ALREADY_CREDITED'))
    expect(await call('POST', `/invoices/${credit.body.invoice.id}/credit`, {})).toMatchObject(refused(409, 'NOT_CREDITABLE'))
    // the refund: "mark as paid" on the credit note
    expect((await call('POST', `/invoices/${credit.body.invoice.id}/payments`, {})).body).toMatchObject({ open_fc: 0, payments: [{ amount_fc: -1124_64 }] })

    // posted documents stay as they are
    expect(await call('PUT', `/invoices/${id}`, input)).toMatchObject(refused(409, 'DOCUMENT_IMMUTABLE'))
    expect(await call('DELETE', `/invoices/${id}`)).toMatchObject(refused(409, 'DOCUMENT_IMMUTABLE'))
    expect(await call('POST', `/invoices/${id}/post`, {})).toMatchObject(refused(409, 'DOCUMENT_IMMUTABLE'))
  })

  it('throws a draft away', async () => {
    const f = testDb()
    const call = client(f.db)
    const draft = await call('POST', '/invoices', {
      kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16', lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }],
    })
    const id = draft.body.invoice.id
    expect(await call('GET', `/invoices/${id}/ubl`)).toMatchObject(refused(422, 'EINVOICE_INVALID')) // no number yet
    expect(await call('POST', `/invoices/${id}/credit`, {})).toMatchObject(refused(409, 'NOT_CREDITABLE'))
    expect(await call('POST', `/invoices/${id}/payments`, {})).toMatchObject(refused(409, 'PAYMENT_GUARD'))
    expect(await call('DELETE', `/invoices/${id}`)).toEqual(expect.objectContaining({ status: 200, body: { ok: true } }))
    expect(await call('GET', `/invoices/${id}`)).toMatchObject(refused(404, 'NOT_FOUND'))
    expect(await call('DELETE', `/invoices/${id}`)).toMatchObject(refused(404, 'NOT_FOUND'))
    expect((await call('GET', '/invoices')).body).toEqual({ rows: [], totals: { count: 0, gross_cents: 0, open_cents: 0, overdue_cents: 0 } })
  })
})

describe('/api/invoices: a bill with stock', () => {
  it('defaults -> preview -> create against a purchase order -> post -> payment -> credit', async () => {
    const f = testDb()
    const call = client(f.db)
    const tc = (code: string) => taxCodeId(f.db, code)
    const po = createPurchaseOrder(f.db, { supplier_id: f.supplierNl, order_date: '2026-11-02', lines: [{ item_id: f.espresso, qty_milli: 20_000 }] })
    setPurchaseOrderStatus(f.db, po.order.id, 'ordered')
    const before = rowCounts(f.db)

    const defaults = await call('GET', `/invoices/defaults?kind=purchase&contact_id=${f.supplierNl}`)
    expect(defaults.body).toMatchObject({
      kind: 'purchase', due_date: '2026-12-16', currency: 'EUR', tax_code_goods_id: tc('NL-P-21'), tax_code_services_id: tc('NL-P-21'),
      account_id: accountId(f.db, '4599'), usual_account: null,
    })
    expect(defaults.body.tax_codes.every((t: { direction: string }) => t.direction === 'purchase')).toBe(true)
    const codes = defaults.body.accounts.map((a: { code: string }) => a.code)
    expect(codes).toEqual(expect.arrayContaining(['0230', '1390', '4300', '4400', '4599', '7000', '9010']))
    // no receivables, payables, bank, stock or VAT accounts, and nothing that is revenue, cash or debt
    for (const code of ['1300', '1600', '1100', '3000', '1500', '1520', '1530', '1000', '0711', '8000']) expect(codes).not.toContain(code)

    const input = {
      kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-11-12', external_ref: 'VD-2026-118', po_id: po.order.id,
      lines: [
        { item_id: f.espresso, description: 'Espressobonen 1 kg', qty_milli: 20_000, unit_price_fc: 14_00, tax_code_id: tc('NL-P-9') },
        { description: 'Vrachtkosten', qty_milli: 1000, unit_price_fc: 25_00, tax_code_id: tc('NL-P-21'), account_id: accountId(f.db, '4300') },
      ],
    }
    const preview = await call('POST', '/invoices/preview', input)
    expect(preview.body).toMatchObject({ net_fc: 305_00, tax_fc: 30_45, gross_fc: 335_45, due_date: '2026-12-12', issues: [] })
    expect(preview.body.lines[0].account_id).toBe(accountId(f.db, '3000')) // stock goes to the stock account, whatever is asked
    expect(rowCounts(f.db)).toEqual(before)

    const draft = await call('POST', '/invoices', input)
    expect(draft.status).toBe(201)
    const id = draft.body.invoice.id
    expect(draft.body).toMatchObject({ invoice: { kind: 'purchase', status: 'draft', external_ref: 'VD-2026-118' }, purchase_order: { id: po.order.id, number: 'PO-2026-0001', status: 'ordered' } })
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 0, on_order_milli: 20_000 })
    expect(await call('POST', '/invoices', { ...input, po_id: null })).toMatchObject(refused(409, 'DUPLICATE_SUPPLIER_REF'))

    const posted = await call('POST', `/invoices/${id}/post`, {})
    expect(posted.body).toMatchObject({ invoice: { status: 'posted', number: 'INK-2026-0001', gross_cents: 335_45 }, purchase_order: { status: 'received' }, open_fc: 335_45 })
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 20_000, stock_value_cents: 280_00, avg_cost_cents: 14_00, on_order_milli: 0 })
    expect(await call('GET', `/invoices/${id}/ubl`)).toMatchObject(refused(422, 'EINVOICE_INVALID')) // a bill is not ours to send

    expect((await call('POST', `/invoices/${id}/payments`, { amount_fc: 100_00 })).body).toMatchObject({ open_fc: 235_45 })
    expect(await call('POST', `/invoices/${id}/payments`, { amount_fc: 235_46 })).toMatchObject(refused(422, 'OVERPAYMENT'))
    expect((await call('POST', `/invoices/${id}/payments`, {})).body).toMatchObject({ open_fc: 0 })
    expect((await call('GET', `/contacts/${f.supplierNl}/knowledge`)).body.purchase).toMatchObject({
      account: { code: '4300', count: 1 }, payment: { paid: 1, avg_days_to_pay: 4 }, amount: { median_cents: 335_45 },
    })
    // the next bill for this supplier starts on the account the last one was booked on
    expect((await call('GET', `/invoices/defaults?kind=purchase&contact_id=${f.supplierNl}`)).body).toMatchObject({ account_id: accountId(f.db, '4300'), usual_account: { code: '4300', certainty: 'check' } })

    const credit = await call('POST', `/invoices/${id}/credit`)
    expect(credit.status).toBe(201)
    // the core links the order to the bill only: the credit note points at the bill (credit_of), not at the order
    expect(credit.body).toMatchObject({ invoice: { number: 'INK-2026-0002', credit_of_id: id, po_id: null, issue_date: '2026-11-16', gross_fc: -335_45 }, credit_of: { id }, purchase_order: null })
    expect((await call('GET', `/invoices/${id}`)).body.purchase_order).toMatchObject({ id: po.order.id, status: 'received' })
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 0, stock_value_cents: 0 })
  })

  it('shows the file and the proposal a bill came from', async () => {
    const f = testDb()
    const call = client(f.db)
    const documentId = run(f.db, "INSERT INTO documents(filename, mime, size, sha256) VALUES ('factuur-vd-118.pdf', 'application/pdf', 1024, 'demo-sha')")
    const proposal = createProposal(f.db, {
      kind: 'bill', title: { nl: 'Inkoopfactuur Branderij Van Dijk', en: 'Bill Branderij Van Dijk' }, engine: 'rules', document_id: documentId,
      payload: { invoice: { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-11-12', lines: [{ description: 'Advertentie', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-P-21') }] } },
    })
    const approved = approveProposal(f.db, proposal.id)
    const { status, body } = await call('GET', `/invoices/${approved.result_id}`)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      invoice: { status: 'draft', origin: 'ai_approved', document_id: documentId },
      source_document: { id: documentId, filename: 'factuur-vd-118.pdf' },
      prepared_by: { proposal_id: proposal.id, engine: 'rules' },
    })
    expect(body.prepared_by.decided_at).toBeTruthy()
  })
})

describe('/api/invoices: defaults for other contacts', () => {
  it('follows the country rules, the contact and the exchange rate of today', async () => {
    const f = testDb()
    const call = client(f.db)
    const tc = (code: string) => taxCodeId(f.db, code)
    const before = rowCounts(f.db)

    expect((await call('GET', `/invoices/defaults?kind=sale&contact_id=${f.customerEu}`)).body).toMatchObject({ tax_code_goods_id: tc('NL-S-EU-G'), tax_code_services_id: tc('NL-S-EU-S') })
    expect((await call('GET', `/invoices/defaults?kind=purchase&contact_id=${f.supplierEu}`)).body).toMatchObject({ tax_code_goods_id: tc('NL-P-EU-G'), tax_code_services_id: tc('NL-P-EU-S') })
    // no contact yet: as for a new customer at home
    expect((await call('GET', '/invoices/defaults?kind=sale')).body).toMatchObject({
      contact_id: null, currency: 'EUR', fx_rate_micro: 1_000_000, payment_terms_days: 30, due_date: '2026-12-16', tax_code_goods_id: tc('NL-S-21'), usual_account: null,
    })
    expect(rowCounts(f.db)).toEqual(before)

    const us = createContact(f.db, { kind: 'both', name: 'Portland Roasters Inc.', country: 'US', currency: 'USD', payment_terms_days: 14, default_tax_code_id: tc('NL-P-0'), default_account_id: accountId(f.db, '4400') })
    expect((await call('GET', `/invoices/defaults?kind=sale&contact_id=${us.id}`)).body).toMatchObject({
      currency: 'USD', fx_rate_micro: 920_000, due_date: '2026-11-30', payment_terms_days: 14,
      tax_code_goods_id: tc('NL-S-EXP'), tax_code_services_id: tc('NL-S-OOS'), account_id: accountId(f.db, '8000'), // the purchase defaults on the contact say nothing about a sale
    })
    expect((await call('GET', `/invoices/defaults?kind=purchase&contact_id=${us.id}`)).body).toMatchObject({
      tax_code_goods_id: tc('NL-P-0'), tax_code_services_id: tc('NL-P-0'), account_id: accountId(f.db, '4400'),
    })
    const uk = createContact(f.db, { kind: 'customer', name: 'Leeds Coffee Ltd', country: 'GB', currency: 'GBP' })
    expect((await call('GET', `/invoices/defaults?kind=sale&contact_id=${uk.id}`)).body).toMatchObject({ currency: 'GBP', fx_rate_micro: null })

    expect(await call('GET', '/invoices/defaults')).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(await call('GET', '/invoices/defaults?kind=sale&contact_id=x')).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(await call('GET', '/invoices/defaults?kind=sale&contact_id=999')).toMatchObject(refused(404, 'NOT_FOUND'))
  })

  it('previews the warnings and errors of the country rules without refusing', async () => {
    const f = testDb()
    const call = client(f.db)
    const line = (code: string) => ({ description: 'Koffiemolen', qty_milli: 1000, unit_price_fc: 349_00, tax_code_id: taxCodeId(f.db, code) })
    const domestic = await call('POST', '/invoices/preview', { kind: 'sale', contact_id: f.customerEu, issue_date: '2026-11-16', lines: [line('NL-S-21')] })
    expect(domestic.body).toMatchObject({ gross_fc: 422_29, issues: [{ severity: 'warning', code: 'EU_CUSTOMER_DOMESTIC_RATE' }] })
    const noVatId = createContact(f.db, { kind: 'customer', name: 'Bar Soleil', country: 'FR' })
    const reverse = await call('POST', '/invoices/preview', { kind: 'sale', contact_id: noVatId.id, issue_date: '2026-11-16', due_date: '2026-11-30', lines: [line('NL-S-EU-G')] })
    expect(reverse.status).toBe(200)
    expect(reverse.body).toMatchObject({ tax_fc: 0, gross_fc: 349_00, due_date: '2026-11-30', issues: [{ severity: 'error', code: 'CUSTOMER_VAT_ID_REQUIRED' }] })
  })
})

describe('/api/invoices: the list', () => {
  /** Seven documents: sales (overdue, open, paid, draft, part-paid in dollars) and bills (overdue, draft). */
  function books() {
    const f = testDb()
    const tc = (code: string) => taxCodeId(f.db, code)
    const us = createContact(f.db, { kind: 'customer', name: 'Portland Roasters Inc.', country: 'US', currency: 'USD' }).id
    const make = (kind: 'sale' | 'purchase', contact_id: number, issue_date: string, code: string, post = true, external_ref?: string) => {
      const { invoice } = createInvoice(f.db, { kind, contact_id, issue_date, external_ref, lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: tc(code) }] })
      return post ? postInvoice(f.db, invoice.id).invoice.id : invoice.id
    }
    const ids = {
      overdue: make('sale', f.customerNl, '2026-09-01', 'NL-S-21'), // 121.00, due 2026-10-01
      open: make('sale', f.customerNl, '2026-11-10', 'NL-S-21'), // 121.00
      paid: make('sale', f.customerEu, '2026-10-15', 'NL-S-EU-S'), // 100.00
      draft: make('sale', f.customerEu, '2026-11-12', 'NL-S-EU-S', false), // 100.00
      dollars: make('sale', us, '2026-11-05', 'NL-S-OOS'), // USD 100.00 = 92.00
      bill: make('purchase', f.supplierNl, '2026-10-01', 'NL-P-21', true, 'VD-77'), // 121.00, due 2026-10-31
      billDraft: make('purchase', f.supplierNl, '2026-11-14', 'NL-P-21', false, 'VD-91'),
    }
    recordPayment(f.db, { invoice_id: ids.paid, date: '2026-10-30', bank_account_id: f.bank, amount_fc: 100_00 })
    recordPayment(f.db, { invoice_id: ids.dollars, date: '2026-11-12', bank_account_id: f.bank, amount_fc: 40_00, amount_cents: 37_00 }) // carries 36.80
    return { f, ids, us }
  }

  it('applies every filter and adds up exactly the rows it returns', async () => {
    const { f, ids, us } = books()
    const call = client(f.db)
    const before = rowCounts(f.db)
    const found = async (query: string) => {
      const { status, body } = await call('GET', `/invoices${query}`)
      expect(status).toBe(200)
      expect(body.totals.count).toBe(body.rows.length)
      return (body.rows as { id: number }[]).map((r) => r.id)
    }

    const everything = await call('GET', '/invoices')
    expect(everything.body.rows.map((r: { id: number }) => r.id)).toEqual([ids.billDraft, ids.draft, ids.open, ids.dollars, ids.paid, ids.bill, ids.overdue]) // newest first
    expect(everything.body.rows[6]).toMatchObject({ number: '2026-0001', contact_name: 'Café De Gouden Lepel', open_fc: 121_00, open_cents: 121_00, overdue: true })
    expect(everything.body.rows[3]).toMatchObject({ currency: 'USD', gross_fc: 100_00, gross_cents: 92_00, open_fc: 60_00, open_cents: 55_20, overdue: false })
    expect(everything.body.rows[1]).toMatchObject({ status: 'draft', number: null, open_fc: 100_00, open_cents: 0, overdue: false })

    expect(await found('?kind=sale')).toEqual([ids.draft, ids.open, ids.dollars, ids.paid, ids.overdue])
    expect(await found('?kind=purchase')).toEqual([ids.billDraft, ids.bill])
    expect(await found('?status=draft')).toEqual([ids.billDraft, ids.draft])
    expect(await found('?status=posted&kind=purchase')).toEqual([ids.bill])
    expect(await found('?open=true')).toEqual([ids.open, ids.dollars, ids.bill, ids.overdue])
    expect(await found('?open=false')).toHaveLength(7) // false = no filter, as in listInvoices
    expect(await found('?overdue=true')).toEqual([ids.bill, ids.overdue])
    expect(await found('?overdue=true&kind=sale')).toEqual([ids.overdue])
    expect(await found(`?contact_id=${f.customerNl}`)).toEqual([ids.open, ids.overdue])
    expect(await found(`?contact_id=${us}&open=true`)).toEqual([ids.dollars])
    expect(await found('?text=lumi')).toEqual([ids.draft, ids.paid]) // contact name
    expect(await found('?text=VD-7')).toEqual([ids.bill]) // the supplier's own number
    expect(await found('?text=2026-0004')).toEqual([ids.dollars]) // our number: the fourth sale posted (the draft has none)
    expect(await found('?from=2026-11-01')).toEqual([ids.billDraft, ids.draft, ids.open, ids.dollars])
    expect(await found('?to=2026-10-01')).toEqual([ids.bill, ids.overdue])
    expect(await found('?from=2026-10-01&to=2026-10-31&kind=sale')).toEqual([ids.paid])
    expect(await found('?text=niemand')).toEqual([])

    // 121 + 121 + 100 + 92 posted, and the draft of 100
    expect((await call('GET', '/invoices?kind=sale')).body.totals).toEqual({ count: 5, gross_cents: 534_00, open_cents: 121_00 + 121_00 + 55_20, overdue_cents: 121_00 })
    expect((await call('GET', '/invoices?kind=purchase')).body.totals).toEqual({ count: 2, gross_cents: 242_00, open_cents: 121_00, overdue_cents: 121_00 })
    expect((await call('GET', '/invoices?kind=sale&open=true')).body.totals).toEqual({ count: 3, gross_cents: 334_00, open_cents: 297_20, overdue_cents: 121_00 })
    expect((await call('GET', `/invoices?contact_id=${f.customerEu}`)).body.totals).toEqual({ count: 2, gross_cents: 200_00, open_cents: 0, overdue_cents: 0 })

    for (const bad of ['?kind=quote', '?status=sent', '?open=maybe', '?overdue=1', '?contact_id=abc', '?from=2026-13-01', '?to=1-11-2026'])
      expect(await call('GET', `/invoices${bad}`)).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(rowCounts(f.db)).toEqual(before)
  })
})

describe('/api/invoices: refusals', () => {
  it('answers 400 INVALID_INPUT for input that is not an invoice, and writes nothing', async () => {
    const f = testDb()
    const call = client(f.db)
    const line = { description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }
    const good = { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16', lines: [line] }
    const draft = (await call('POST', '/invoices', good)).body.invoice.id
    const before = rowCounts(f.db)
    const bad = [
      {}, { ...good, lines: [] }, { ...good, kind: 'quote' }, { ...good, issue_date: '16-11-2026' }, { ...good, contact_id: 'x' },
      { ...good, lines: [{ ...line, qty_milli: 0 }] }, { ...good, lines: [{ ...line, unit_price_fc: 10.5 }] }, { ...good, lines: [{ ...line, description: '' }] },
      { ...good, currency: 'euro' }, { ...good, lines: [{ ...line, discount_bp: 10_001 }] },
    ]
    for (const input of bad) {
      for (const [method, path] of [['POST', '/invoices'], ['POST', '/invoices/preview'], ['PUT', `/invoices/${draft}`]]) {
        const res = await call(method, path, input)
        expect(res).toMatchObject(refused(400, 'INVALID_INPUT'))
        expect(res.body.error.message).toEqual({ nl: 'De invoer klopt niet', en: 'The input is not valid' })
        expect(Array.isArray(res.body.error.details)).toBe(true)
      }
    }
    const res = await createApp({ db: f.db }).request('/api/invoices', { method: 'POST', headers: HEADERS, body: '{"kind":' })
    expect([res.status, (await res.json()).error.code]).toEqual([400, 'INVALID_INPUT'])
    for (const path of ['/invoices/abc', '/invoices/0', '/invoices/1.5']) expect(await call('GET', path)).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(await call('POST', `/invoices/${draft}/credit`, { date: 'morgen' })).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(await call('POST', `/invoices/${draft}/payments`, { bank_account_id: 'bank' })).toMatchObject(refused(400, 'INVALID_INPUT'))
    expect(rowCounts(f.db)).toEqual(before)
  })

  it('passes on what the books refuse, with their own code and status', async () => {
    const f = testDb()
    const call = client(f.db)
    const tc = (code: string) => taxCodeId(f.db, code)
    const line = { description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: tc('NL-S-21') }
    const good = { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16', lines: [line] }
    const before = rowCounts(f.db)

    for (const path of ['/invoices', '/invoices/preview']) {
      expect(await call('POST', path, { ...good, contact_id: 999 })).toMatchObject(refused(404, 'NOT_FOUND'))
      expect(await call('POST', path, { ...good, lines: [{ ...line, tax_code_id: tc('NL-P-21') }] })).toMatchObject(refused(422, 'TAX_CODE_MISMATCH'))
      expect(await call('POST', path, { ...good, lines: [{ ...line, account_id: accountId(f.db, '1300') }] })).toMatchObject(refused(422, 'CONTROL_ACCOUNT'))
    }
    expect(await call('POST', '/invoices', { ...good, due_date: '2026-11-01' })).toMatchObject(refused(422, 'INVALID_DUE_DATE'))
    expect(await call('POST', '/invoices', { ...good, contact_id: createContact(f.db, { kind: 'customer', name: 'Leeds Coffee Ltd', country: 'GB', currency: 'GBP' }).id }))
      .toMatchObject(refused(422, 'FX_RATE_MISSING'))
    for (const [method, path] of [['GET', '/invoices/999'], ['PUT', '/invoices/999'], ['DELETE', '/invoices/999'], ['POST', '/invoices/999/post'], ['POST', '/invoices/999/credit'],
      ['POST', '/invoices/999/payments'], ['GET', '/invoices/999/ubl']])
      expect(await call(method, path, method === 'GET' || method === 'DELETE' ? undefined : good)).toMatchObject(refused(404, 'NOT_FOUND'))

    // posting: no stock, a missing VAT id, a closed period
    const noStock = (await call('POST', '/invoices', { ...good, lines: [{ ...line, item_id: f.espresso, tax_code_id: tc('NL-S-9') }] })).body.invoice.id
    expect(await call('POST', `/invoices/${noStock}/post`, {})).toMatchObject({ status: 409, body: { error: { code: 'INSUFFICIENT_STOCK', details: { on_hand_milli: 0, needed_milli: 1000 } } } })
    const noVatId = createContact(f.db, { kind: 'customer', name: 'Bar Soleil', country: 'FR' }).id
    const reverse = await call('POST', '/invoices', { ...good, contact_id: noVatId, lines: [{ ...line, tax_code_id: tc('NL-S-EU-S') }] })
    expect(reverse.body.issues).toMatchObject([{ severity: 'error', code: 'CUSTOMER_VAT_ID_REQUIRED' }]) // the draft already says so
    const blocked = await call('POST', `/invoices/${reverse.body.invoice.id}/post`, {})
    expect(blocked).toMatchObject(refused(422, 'CUSTOMER_VAT_ID_REQUIRED'))
    expect(blocked.body.error.message.nl).toBeTruthy()
    expect(blocked.body.error.details).toMatchObject([{ code: 'CUSTOMER_VAT_ID_REQUIRED' }])
    const locked = (await call('POST', '/invoices', good)).body.invoice.id
    setSetting(f.db, 'lock_date', '2026-12-31')
    expect(await call('POST', `/invoices/${locked}/post`, {})).toMatchObject(refused(409, 'PERIOD_LOCKED'))

    // three drafts and nothing else (the lock date above is this test's own setting): no number given out, no entry, no stock movement
    const after = rowCounts(f.db)
    expect(after).toEqual({ ...before, invoices: 3, invoice_lines: 3, contacts: before.contacts + 2, settings: before.settings + 1, audit_log: after.audit_log })
    expect((await call('GET', '/invoices?status=posted')).body.totals.count).toBe(0)
  })

  it('refuses every change without the X-Helder header', async () => {
    const f = testDb()
    const good = { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-16', lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }] }
    const draft = (await client(f.db)('POST', '/invoices', good)).body.invoice.id
    const posted = (await client(f.db)('POST', '/invoices', good)).body.invoice.id
    await client(f.db)('POST', `/invoices/${posted}/post`, {})
    const before = rowCounts(f.db)

    const stranger = client(f.db, { host: 'localhost', 'content-type': 'application/json' })
    for (const [method, path] of [['POST', '/invoices'], ['POST', '/invoices/preview'], ['PUT', `/invoices/${draft}`], ['DELETE', `/invoices/${draft}`], ['POST', `/invoices/${draft}/post`],
      ['POST', `/invoices/${posted}/credit`], ['POST', `/invoices/${posted}/payments`]])
      expect(await stranger(method, path, good)).toMatchObject(refused(403, 'FORBIDDEN'))
    // another website, or another machine
    expect(await client(f.db, { ...HEADERS, origin: 'https://evil.example' })('POST', '/invoices', good)).toMatchObject(refused(403, 'FORBIDDEN'))
    expect(await client(f.db, { ...HEADERS, host: 'helder.evil.example' })('GET', '/invoices')).toMatchObject(refused(403, 'FORBIDDEN'))
    expect(rowCounts(f.db)).toEqual(before)
    expect((await stranger('GET', `/invoices/${posted}`)).status).toBe(200) // reading needs no header
  })
})
