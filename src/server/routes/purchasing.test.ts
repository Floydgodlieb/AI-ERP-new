import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { postInvoice } from '../core/documents'
import { verifyBooks } from '../core/integrity'
import { all, get } from '../db'
import { testDb } from '../testing'
import type { OnOrderRow, PurchaseOrderRow, PurchaseOrderView } from './purchasing'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function setup() {
  const f = testDb()
  const app = createApp({ db: f.db })
  const call = async <T = any>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/purchase-orders${path}`, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as T }
  }
  /** 20 kg espresso at the item's price (14.00) and 10 kg decaf at 15.00: 430.00. */
  const beans = { supplier_id: f.supplierNl, order_date: '2026-11-10', lines: [{ item_id: f.espresso, qty_milli: 20_000 }, { item_id: f.decaf, qty_milli: 10_000, unit_price_fc: 15_00 }] }
  const grinders = { supplier_id: f.supplierEu, order_date: '2026-11-12', expected_date: '2026-12-01', notes: 'Spoed voor de kerst', lines: [{ item_id: f.grinder, qty_milli: 2_000 }] }
  return { ...f, call, beans, grinders }
}

describe('/api/purchase-orders', () => {
  it('takes an order from draft to a draft bill, and to received when the bill is posted', async () => {
    const { db, call, beans, supplierNl, espresso, decaf } = setup()

    const created = await call<PurchaseOrderView>('POST', '', beans)
    expect(created.status).toBe(201)
    const id = created.body.order.id
    expect(created.body).toMatchObject({
      order: { status: 'draft', number: null, supplier_id: supplierNl, order_date: '2026-11-10', expected_date: '2026-11-17', currency: 'EUR' },
      supplier: { name: 'Branderij Van Dijk B.V.' }, total_fc: 430_00, bills: [], bill: null,
    })
    expect(created.body.lines.map((l) => [l.sku, l.unit, l.description, l.qty_milli, l.unit_price_fc])).toEqual([['ESP-1KG', 'pc', 'Espressobonen 1 kg', 20_000, 14_00], ['DEC-1KG', 'pc', 'Decafbonen 1 kg', 10_000, 15_00]])
    expect((await call('GET', '/on-order')).body).toEqual([]) // a draft is not on its way

    // a draft is replaced as a whole
    const replaced = await call<PurchaseOrderView>('PUT', `/${id}`, { ...beans, lines: [{ item_id: espresso, qty_milli: 30_000 }, { item_id: decaf, qty_milli: 10_000, unit_price_fc: 15_00 }] })
    expect([replaced.status, replaced.body.order.id, replaced.body.total_fc, replaced.body.lines[0].qty_milli]).toEqual([200, id, 570_00, 30_000])

    const ordered = await call<PurchaseOrderView>('POST', `/${id}/status`, { status: 'ordered' })
    expect([ordered.status, ordered.body.order.status, ordered.body.order.number]).toEqual([200, 'ordered', 'PO-2026-0001'])
    expect((await call<OnOrderRow[]>('GET', '/on-order')).body).toEqual([
      { item_id: decaf, sku: 'DEC-1KG', name_nl: 'Decafbonen 1 kg', name_en: 'Decaf beans 1 kg', unit: 'pc', qty_milli: 10_000, orders: 1, next_expected_date: '2026-11-17' },
      { item_id: espresso, sku: 'ESP-1KG', name_nl: 'Espressobonen 1 kg', name_en: 'Espresso beans 1 kg', unit: 'pc', qty_milli: 30_000, orders: 1, next_expected_date: '2026-11-17' },
    ])

    const billed = await call<{ invoice_id: number }>('POST', `/${id}/bill`)
    expect(billed.status).toBe(201)
    const bill = billed.body.invoice_id
    expect(get(db, 'SELECT kind, status, po_id, contact_id, issue_date, net_fc FROM invoices WHERE id = ?', bill))
      .toEqual({ kind: 'purchase', status: 'draft', po_id: id, contact_id: supplierNl, issue_date: '2026-11-16', net_fc: 570_00 })
    expect((await call<PurchaseOrderView>('GET', `/${id}`)).body).toMatchObject({
      order: { status: 'ordered' }, bills: [{ id: bill, number: null, status: 'draft' }], bill: { id: bill, status: 'draft', kind: 'purchase', gross_fc: 621_30 },
    })
    const again = await call('POST', `/${id}/bill`)
    expect([again.status, again.body.error.code, again.body.error.details]).toEqual([409, 'PO_ALREADY_BILLED', { invoice_id: bill }])
    expect(all(db, 'SELECT id FROM journal_entries')).toHaveLength(0) // nothing is booked until a person posts the bill

    postInvoice(db, bill)
    expect((await call<PurchaseOrderView>('GET', `/${id}`)).body).toMatchObject({ order: { status: 'received', number: 'PO-2026-0001' }, bill: { status: 'posted', number: 'INK-2026-0001' } })
    expect((await call('GET', '/on-order')).body).toEqual([])
    expect((await call<PurchaseOrderRow[]>('GET', '?status=received')).body.map((o) => o.id)).toEqual([id])
    expect(verifyBooks(db).ok).toBe(true)
  })

  it('lists newest first with supplier name and total, by status, supplier and text', async () => {
    const { call, beans, grinders, supplierNl, supplierEu } = setup()
    const a = (await call<PurchaseOrderView>('POST', '', beans)).body.order.id
    const b = (await call<PurchaseOrderView>('POST', '', grinders)).body.order.id
    const c = (await call<PurchaseOrderView>('POST', '', { ...beans, order_date: '2026-11-14' })).body.order.id
    await call('POST', `/${a}/status`, { status: 'ordered' })
    await call('POST', `/${c}/status`, { status: 'cancelled' })

    const list = async (query = '') => (await call<PurchaseOrderRow[]>('GET', query)).body.map((o) => o.id)
    const all3 = (await call<PurchaseOrderRow[]>('GET', '')).body
    expect(all3.map((o) => [o.id, o.status, o.number, o.supplier_name, o.total_fc, o.currency])).toEqual([
      [c, 'cancelled', null, 'Branderij Van Dijk B.V.', 430_00, 'EUR'],
      [b, 'draft', null, 'Kaffeemaschinen Müller GmbH', 420_00, 'EUR'],
      [a, 'ordered', 'PO-2026-0001', 'Branderij Van Dijk B.V.', 430_00, 'EUR'],
    ])
    expect(await list('?status=draft')).toEqual([b])
    expect(await list('?status=ordered')).toEqual([a])
    expect(await list(`?supplier_id=${supplierNl}`)).toEqual([c, a])
    expect(await list(`?supplier_id=${supplierEu}&status=cancelled`)).toEqual([])
    expect(await list('?text=po-2026')).toEqual([a])
    expect(await list('?text=M%C3%9CLLER')).toEqual([b])
    expect(await list('?text=kerst')).toEqual([b])
    expect(await list('?text=van%20dijk&status=cancelled')).toEqual([c])
    for (const bad of ['?status=open', '?supplier_id=abc', '?supplier_id=0', '?page=2'])
      expect([(await call('GET', bad)).status, bad]).toEqual([400, bad])
  })

  it('follows the rules of the core for every step', async () => {
    const { db, call, beans, grinders, grinder } = setup()
    const draft = (await call<PurchaseOrderView>('POST', '', beans)).body.order.id
    const step = async (method: string, path: string, body?: unknown) => {
      const r = await call(method, path, body)
      return [r.status, r.body.error?.code]
    }

    expect(await step('GET', '/999')).toEqual([404, 'NOT_FOUND'])
    expect(await step('GET', '/abc')).toEqual([400, 'INVALID_INPUT'])
    expect(await step('PUT', '/999', beans)).toEqual([404, 'NOT_FOUND'])
    expect(await step('POST', '/999/status', { status: 'ordered' })).toEqual([404, 'NOT_FOUND'])
    expect(await step('POST', '/999/bill')).toEqual([404, 'NOT_FOUND'])

    expect(await step('POST', '', { ...beans, supplier_id: 999 })).toEqual([404, 'NOT_FOUND'])
    expect(await step('POST', '', { ...beans, lines: [] })).toEqual([400, 'INVALID_INPUT'])
    expect(await step('POST', '', { ...beans, lines: [{ item_id: grinder, qty_milli: 0 }] })).toEqual([400, 'INVALID_INPUT'])
    expect(await step('POST', '', { ...beans, lines: [{ item_id: grinder, qty_milli: 1.5 }] })).toEqual([400, 'INVALID_INPUT'])
    expect(await step('POST', '', { ...beans, expected_date: '2026-11-01' })).toEqual([422, 'INVALID_EXPECTED_DATE'])

    expect(await step('POST', `/${draft}/status`, { status: 'draft' })).toEqual([400, 'INVALID_INPUT'])
    expect(await step('POST', `/${draft}/status`, { status: 'received' })).toEqual([409, 'PO_STATUS_INVALID'])
    expect(await step('POST', `/${draft}/bill`)).toEqual([409, 'PO_STATUS_INVALID'])

    expect(await step('POST', `/${draft}/status`, { status: 'ordered' })).toEqual([200, undefined])
    expect(await step('PUT', `/${draft}`, grinders)).toEqual([409, 'PO_NOT_DRAFT'])
    // goods that came in without a bill yet: received by hand, after which nothing else moves
    expect(await step('POST', `/${draft}/status`, { status: 'received' })).toEqual([200, undefined])
    expect(await step('POST', `/${draft}/status`, { status: 'cancelled' })).toEqual([409, 'PO_STATUS_INVALID'])
    expect(await step('POST', `/${draft}/bill`)).toEqual([409, 'PO_STATUS_INVALID'])

    // a draft that is cancelled never takes a number
    const other = (await call<PurchaseOrderView>('POST', '', grinders)).body.order.id
    expect((await call<PurchaseOrderView>('POST', `/${other}/status`, { status: 'cancelled' })).body.order).toMatchObject({ status: 'cancelled', number: null })
    expect(all(db, 'SELECT id FROM purchase_orders')).toHaveLength(2)
    expect(all(db, 'SELECT id FROM invoices')).toHaveLength(0)
  })

  it('refuses a change without the header of the app itself', async () => {
    const { db, beans } = setup()
    const res = await createApp({ db }).request('/api/purchase-orders', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(beans) })
    expect(res.status).toBe(403)
    expect(all(db, 'SELECT id FROM purchase_orders')).toHaveLength(0)
  })
})
