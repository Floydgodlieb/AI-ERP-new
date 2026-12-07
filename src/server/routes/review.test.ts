// Findings of the financial-integrity and security review, each as the scenario that showed it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { importBankTransactions } from '../core/bank'
import { createInvoice, postInvoice } from '../core/documents'
import { adjustStock } from '../core/inventory'
import { recordPayment } from '../core/payments'
import { get, type DB } from '../db'
import { taxCodeId, testDb } from '../testing'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function client(db: DB) {
  const app = createApp({ db })
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(`/api${path}`, { method, headers: { ...HEADERS, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, headers: res.headers, body: await res.json() }
  }
}

/** A posted sales invoice of 121.00 for the Dutch test customer. */
function sale(f: ReturnType<typeof testDb>, date = '2026-11-10'): number {
  const { invoice } = createInvoice(f.db, {
    kind: 'sale', contact_id: f.customerNl, issue_date: date,
    lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }],
  })
  return postInvoice(f.db, invoice.id).invoice.id
}

describe('money-FIN-1: nothing is booked after today from a screen that shows today', () => {
  it('refuses a payment and a stock correction dated after today', async () => {
    const f = testDb()
    const call = client(f.db)
    const id = sale(f)
    expect(await call('POST', `/invoices/${id}/payments`, { date: '2027-06-30' })).toMatchObject({ status: 422, body: { error: { code: 'DATE_IN_FUTURE' } } })
    expect(await call('POST', `/items/${f.espresso}/adjust`, { qty_milli: 5000, unit_cost_cents: 1000, date: '2030-01-01' })).toMatchObject({ status: 422, body: { error: { code: 'DATE_IN_FUTURE' } } })
    expect((await call('GET', `/invoices/${id}`)).body.open_fc).toBe(121_00)
    expect(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM stock_moves')!.n).toBe(0)
    // today itself is fine
    expect((await call('POST', `/invoices/${id}/payments`, { date: '2026-11-16' })).status).toBe(201)
    expect((await call('POST', `/items/${f.espresso}/adjust`, { qty_milli: 5000, unit_cost_cents: 1000, date: '2026-11-16' })).status).toBe(200)
  })

  it('the bank page uses the same cut-off as the cash tile', async () => {
    const f = testDb()
    const call = client(f.db)
    recordPayment(f.db, { invoice_id: sale(f), date: '2026-12-31', bank_account_id: f.bank, amount_fc: 121_00 }) // the core still takes a later date
    const cash = (await call('GET', '/insights/kpis')).body.cash.value_cents
    expect(cash).toBe(0)
    expect((await call('GET', '/bank/accounts')).body[0].balance_cents).toBe(cash)
  })
})

describe('money-FIN-2: a bank line is not booked on a day that has not come yet', () => {
  it('after the running period is filed, reconciling waits for the first open day', async () => {
    const f = testDb()
    const call = client(f.db)
    const id = sale(f)
    expect((await call('POST', '/tax/file', { from: '2026-10-01', to: '2026-12-31' })).status).toBe(201)
    importBankTransactions(f.db, [{ bank_account_id: f.bank, date: '2026-11-12', amount_cents: 121_00, counterparty_name: 'Gouden Lepel', description: 'factuur' }])
    const line = get<{ id: number }>(f.db, 'SELECT id FROM bank_transactions')!.id
    const r = await call('POST', `/bank/transactions/${line}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: id, amount_cents: 121_00 }] })
    expect(r).toMatchObject({ status: 409, body: { error: { code: 'PERIOD_LOCKED' } } })
    expect(r.body.error.message.en).toContain('2027-01-01')
    // every screen still says the same thing
    const k = (await call('GET', '/insights/kpis')).body
    expect([k.cash.value_cents, k.receivables.value_cents]).toEqual([0, 121_00])
    expect((await call('GET', `/invoices/${id}`)).body.open_fc).toBe(121_00)
    expect((await call('GET', '/bank/accounts')).body[0].balance_cents).toBe(0)
    expect(get<{ n: number }>(f.db, "SELECT COUNT(*) AS n FROM journal_entries WHERE date > '2026-11-16' AND source_type = 'bank'")!.n).toBe(0)
  })

  it('a line in a period that was closed in the past is still booked on the first open day', async () => {
    const f = testDb()
    const call = client(f.db)
    const id = sale(f, '2026-09-10')
    expect((await call('POST', '/tax/file', { from: '2026-07-01', to: '2026-09-30' })).status).toBe(201)
    importBankTransactions(f.db, [{ bank_account_id: f.bank, date: '2026-09-20', amount_cents: 121_00, description: 'factuur' }])
    const line = get<{ id: number }>(f.db, 'SELECT id FROM bank_transactions')!.id
    expect((await call('POST', `/bank/transactions/${line}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: id, amount_cents: 121_00 }] })).status).toBe(200)
    expect(get<{ date: string }>(f.db, "SELECT date FROM journal_entries WHERE source_type = 'bank'")!.date).toBe('2026-10-01')
  })
})

describe('money-FIN-4: "overdue" means the same on the tile, the list and the badge', () => {
  it('an open credit note does not hide an overdue invoice', async () => {
    const f = testDb()
    const call = client(f.db)
    sale(f, '2026-09-01') // A: unpaid
    const b = sale(f, '2026-09-01') // B: paid, then credited: its credit note stays open at -121.00
    expect((await call('POST', `/invoices/${b}/payments`, { date: '2026-09-05' })).status).toBe(201)
    expect((await call('POST', `/invoices/${b}/credit`, { date: '2026-09-15' })).status).toBe(201)
    const list = (await call('GET', '/invoices?kind=sale&overdue=true')).body.totals
    expect(list).toMatchObject({ count: 1, overdue_cents: 121_00 })
    const k = (await call('GET', '/insights/kpis')).body
    expect(k.receivables.overdue_cents).toBe(list.overdue_cents)
    expect(k.receivables.value_cents).toBe(0) // the balance itself still nets the credit note
    expect((await call('GET', '/insights/counts')).body.overdue_receivables).toBe(1)
  })
})

describe('money-FIN-5: the filing checklist counts what the bank page shows', () => {
  it('an undone hand-recorded payment is not an open bank line', async () => {
    const f = testDb()
    const call = client(f.db)
    const id = sale(f)
    expect((await call('POST', `/invoices/${id}/payments`, {})).status).toBe(201)
    const line = get<{ id: number }>(f.db, 'SELECT id FROM bank_transactions')!.id
    expect((await call('POST', `/bank/transactions/${line}/unreconcile`)).status).toBe(200)
    const item = (await call('GET', '/tax/current')).body.checklist.find((i: { key: string }) => i.key === 'bank_open')
    expect(item).toMatchObject({ count: 0, ok: true })
    expect((await call('GET', '/bank/transactions?status=open')).body.header.open).toBe(0)
    // a real open bank line still counts
    importBankTransactions(f.db, [{ bank_account_id: f.bank, date: '2026-11-12', amount_cents: 5_00, description: 'x' }])
    expect((await call('GET', '/tax/current')).body.checklist.find((i: { key: string }) => i.key === 'bank_open').count).toBe(1)
  })
})

describe('money-FIN-6: a count is of today', () => {
  it('refuses a count with a past date instead of booking phantom stock', async () => {
    const f = testDb()
    const call = client(f.db)
    adjustStock(f.db, { item_id: f.espresso, date: '2026-10-01', qty_milli: 10_000, unit_cost_cents: 14_00 })
    adjustStock(f.db, { item_id: f.espresso, date: '2026-11-01', qty_milli: -8_000 })
    expect((await call('POST', `/items/${f.espresso}/adjust`, { counted_milli: 10_000, date: '2026-10-15' })).status).toBe(400)
    expect((await call('GET', `/items/${f.espresso}`)).body.item).toMatchObject({ on_hand_milli: 2_000, stock_value_cents: 28_00 })
    // without a date, and with today's, the count is booked against today's stock
    expect((await call('POST', `/items/${f.espresso}/adjust`, { counted_milli: 3_000, date: '2026-11-16' })).body).toMatchObject({ on_hand_milli: 3_000 })
    expect((await call('POST', `/items/${f.espresso}/adjust`, { counted_milli: 2_000 })).body).toMatchObject({ on_hand_milli: 2_000 })
    // a plain correction may still be dated in the past
    expect((await call('POST', `/items/${f.espresso}/adjust`, { qty_milli: 1_000, date: '2026-10-15' })).status).toBe(200)
  })
})

describe("money-FIN-8: a supplier's invoice number compares without case", () => {
  it("refuses 'x1' when 'X1' of the same supplier is in", async () => {
    const f = testDb()
    const call = client(f.db)
    const bill = (external_ref: string, contact_id = f.supplierNl) => call('POST', '/invoices', {
      kind: 'purchase', contact_id, issue_date: '2026-11-10', external_ref,
      lines: [{ description: 'Koffie', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: taxCodeId(f.db, 'NL-P-9') }],
    })
    const first = await bill('X1')
    expect(first.status).toBe(201)
    expect(await bill('x1')).toMatchObject({ status: 409, body: { error: { code: 'DUPLICATE_SUPPLIER_REF' } } })
    expect((await bill('X2')).status).toBe(201)
    expect((await bill('x1', f.supplierEu)).status).toBe(201) // another supplier may use the same number
    // saving the first one again under its own number in other capitals is not a duplicate of itself
    expect((await call('PUT', `/invoices/${first.body.invoice.id}`, {
      kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-11-10', external_ref: 'x1',
      lines: [{ description: 'Koffie', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: taxCodeId(f.db, 'NL-P-9') }],
    })).status).toBe(200)
  })
})

describe('sec-SEC-4 and sec-SEC-5: other websites cannot frame the app or load its data', () => {
  it('every answer forbids framing by another origin', async () => {
    const app = createApp({ db: testDb().db })
    for (const path of ['/api/health', '/api/nothing', '/']) {
      const res = await app.request(path, { headers: { host: 'localhost:4680' } })
      expect(res.headers.get('x-frame-options'), path).toBe('SAMEORIGIN')
      expect(res.headers.get('content-security-policy'), path).toContain("frame-ancestors 'self'")
    }
  })

  it('a cross-site GET is refused; the app itself and a typed address are not', async () => {
    const f = testDb()
    const call = client(f.db)
    const cross = await call('GET', '/contacts', undefined, { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'image', referer: 'http://evil.example/' })
    expect(cross).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(cross.headers.get('cross-origin-resource-policy')).toBe('same-origin')
    expect((await call('GET', '/contacts', undefined, { 'sec-fetch-site': 'same-origin' })).status).toBe(200)
    expect((await call('GET', '/contacts', undefined, { 'sec-fetch-site': 'none' })).status).toBe(200)
    expect((await call('GET', '/contacts')).status).toBe(200)
  })
})
