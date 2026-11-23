import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { createInvoice, creditInvoice, postInvoice } from '../core/documents'
import { createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { all, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function client(db: DB, headers: Record<string, string> = HEADERS) {
  const app = createApp({ db })
  return async (method: string, path: string, body?: unknown) => {
    // '/' is the collection itself: /api/items
    const res = await app.request(`/api/items${path.replace(/^\/(?=\?|$)/, '')}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
}

const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((t) => [t.name, all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)[0].n]))

type Fixture = ReturnType<typeof testDb>

/** A posted bill for espresso beans at 14.00 a kilo. */
const buy = (f: Fixture, date: string, kilos: number, ref: string) => postInvoice(f.db, createInvoice(f.db, {
  kind: 'purchase', contact_id: f.supplierNl, issue_date: date, external_ref: ref,
  lines: [{ item_id: f.espresso, description: 'Espressobonen 1 kg', qty_milli: kilos * 1000, unit_price_fc: 14_00, tax_code_id: taxCodeId(f.db, 'NL-P-9') }],
}).invoice.id).invoice

/** A posted sales invoice for espresso beans. */
const sell = (f: Fixture, date: string, kilos: number) => postInvoice(f.db, createInvoice(f.db, {
  kind: 'sale', contact_id: f.customerNl, issue_date: date,
  lines: [{ item_id: f.espresso, description: 'Espressobonen 1 kg', qty_milli: kilos * 1000, unit_price_fc: 24_50, tax_code_id: taxCodeId(f.db, 'NL-S-9') }],
}).invoice.id).invoice

describe('/api/items', () => {
  it('lists by text, kind and active, with stock, average cost and what is on order', async () => {
    const f = testDb()
    const call = client(f.db)
    buy(f, '2026-10-01', 10, 'F-1')
    const po = createPurchaseOrder(f.db, { supplier_id: f.supplierNl, order_date: '2026-11-02', lines: [{ item_id: f.espresso, qty_milli: 20_000 }, { item_id: f.decaf, qty_milli: 5_000 }] })
    createPurchaseOrder(f.db, { supplier_id: f.supplierNl, order_date: '2026-11-03', lines: [{ item_id: f.decaf, qty_milli: 7_000 }] }) // a draft is not on order
    setPurchaseOrderStatus(f.db, po.order.id, 'ordered')
    const skus = async (query: string) => ((await call('GET', query)).body as { sku: string }[]).map((i) => i.sku)

    const everything = await call('GET', '/')
    expect(everything.status).toBe(200)
    expect(everything.body.map((i: { sku: string }) => i.sku)).toEqual(['DEC-1KG', 'ESP-1KG', 'GRND-01', 'TRAIN-HR'])
    expect(everything.body[1]).toMatchObject({
      id: f.espresso, name_nl: 'Espressobonen 1 kg', on_hand_milli: 10_000, stock_value_cents: 140_00, avg_cost_cents: 14_00, on_order_milli: 20_000, supplier_name: 'Branderij Van Dijk B.V.',
    })
    expect(everything.body[0]).toMatchObject({ on_hand_milli: 0, stock_value_cents: 0, avg_cost_cents: null, on_order_milli: 5_000 })
    expect(everything.body[3]).toMatchObject({ kind: 'service', avg_cost_cents: null, on_order_milli: 0, supplier_name: null })

    expect(await skus('?kind=stock')).toEqual(['DEC-1KG', 'ESP-1KG', 'GRND-01'])
    expect(await skus('?kind=service')).toEqual(['TRAIN-HR'])
    expect(await skus('?text=KOFFIE')).toEqual(['DEC-1KG', 'ESP-1KG', 'GRND-01']) // category and Dutch name
    expect(await skus('?text=barista')).toEqual(['TRAIN-HR'])
    expect(await skus('?text=grnd&kind=service')).toEqual([])
    expect(await skus('?active=false')).toEqual([])
    expect((await call('PUT', `/${f.grinder}`, { active: false })).body).toMatchObject({ sku: 'GRND-01', active: 0 })
    expect(await skus('?active=false')).toEqual(['GRND-01'])
    expect(await skus('?kind=stock&active=true')).toEqual(['DEC-1KG', 'ESP-1KG'])

    for (const bad of ['?kind=goods', '?active=1']) expect(await call('GET', bad)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
  })

  it('shows one item with its stock movements and the units sold per month', async () => {
    const f = testDb()
    const call = client(f.db)
    const bill = buy(f, '2025-11-20', 30, 'F-1')
    sell(f, '2025-11-25', 4) // before the twelve months
    sell(f, '2025-12-03', 2)
    sell(f, '2026-10-05', 3)
    const credited = sell(f, '2026-10-20', 5)
    creditInvoice(f.db, credited.id, '2026-11-02')

    const { status, body } = await call('GET', `/${f.espresso}`)
    expect(status).toBe(200)
    expect(body.item).toMatchObject({ sku: 'ESP-1KG', on_hand_milli: 21_000, stock_value_cents: 294_00, avg_cost_cents: 14_00, on_order_milli: 0 })
    expect(body.moves_total).toBe(6)
    expect(body.moves.map((m: { reason: string; qty_milli: number }) => [m.reason, m.qty_milli])).toEqual([
      ['sale_return', 5_000], ['sale', -5_000], ['sale', -3_000], ['sale', -2_000], ['sale', -4_000], ['purchase', 30_000],
    ])
    expect(body.moves[5]).toMatchObject({ date: '2025-11-20', value_cents: 420_00, description: 'INK-2025-0001 Branderij Van Dijk B.V.', source_type: 'invoice', source_id: bill.id })
    expect(body.sold).toHaveLength(12)
    expect(body.sold[0]).toEqual({ month: '2025-12', qty_milli: 2_000 })
    expect(body.sold[10]).toEqual({ month: '2026-10', qty_milli: 8_000 })
    expect(body.sold[11]).toEqual({ month: '2026-11', qty_milli: -5_000 }) // the credit note
    expect(body.sold.slice(1, 10).every((s: { qty_milli: number }) => s.qty_milli === 0)).toBe(true)

    expect((await call('GET', `/${f.training}`)).body).toMatchObject({ item: { sku: 'TRAIN-HR' }, moves: [], moves_total: 0 })
    expect(await call('GET', '/999')).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(await call('GET', '/0')).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
  })

  it('creates an item with defaults and refuses bad input', async () => {
    const f = testDb()
    const call = client(f.db)
    const made = await call('POST', '/', { sku: 'FLT-100', name_nl: 'Filters (100 st.)', name_en: 'Filters (100 pcs)', kind: 'stock', sales_price_cents: 6_95 })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({
      sku: 'FLT-100', unit: 'pc', category: '', purchase_price_cents: 0, lead_time_days: 7, min_order_qty_milli: 1000, active: 1,
      revenue_account_id: accountId(f.db, '8000'), cogs_account_id: accountId(f.db, '7000'), inventory_account_id: accountId(f.db, '3000'),
      on_hand_milli: 0, avg_cost_cents: null, on_order_milli: 0, supplier_name: null,
    })

    const before = rowCounts(f.db)
    const invalid = await call('POST', '/', { sku: 'X-1', name_nl: 'X', name_en: 'X', kind: 'bundle' })
    expect(invalid).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(invalid.body.error.details[0].path).toEqual(['kind'])
    expect(await call('POST', '/', { sku: 'X-1', name_nl: 'X', name_en: 'X', kind: 'stock', sales_price_cents: -1 })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('POST', '/', { sku: 'ESP-1KG', name_nl: 'X', name_en: 'X', kind: 'stock' })).toMatchObject({ status: 409, body: { error: { code: 'SKU_EXISTS' } } })
    expect(await call('POST', '/', { sku: 'X-1', name_nl: 'X', name_en: 'X', kind: 'service', revenue_account_id: accountId(f.db, '1300') }))
      .toMatchObject({ status: 422, body: { error: { code: 'CONTROL_ACCOUNT' } } })
    expect(rowCounts(f.db)).toEqual(before)
  })

  it('changes only the fields that are sent', async () => {
    const f = testDb()
    const call = client(f.db)
    const changed = await call('PUT', `/${f.training}`, { sales_price_cents: 90_00 })
    expect(changed.status).toBe(200)
    expect(changed.body).toMatchObject({
      id: f.training, sales_price_cents: 90_00, unit: 'hr', category: 'Diensten', kind: 'service', name_en: 'Barista training (per hour)',
      revenue_account_id: accountId(f.db, '8100'), sales_tax_code_id: taxCodeId(f.db, 'NL-S-21'),
    })

    buy(f, '2026-10-01', 10, 'F-1')
    const before = rowCounts(f.db)
    expect(await call('PUT', `/${f.espresso}`, { kind: 'service' })).toMatchObject({ status: 409, body: { error: { code: 'ITEM_LOCKED' } } })
    expect(await call('PUT', `/${f.espresso}`, { sku: 'DEC-1KG' })).toMatchObject({ status: 409, body: { error: { code: 'SKU_EXISTS' } } })
    expect(await call('PUT', `/${f.espresso}`, { unit: 'litre' })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('PUT', `/${f.espresso}`, { active: 0 })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('PUT', '/999', { name_nl: 'X' })).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(rowCounts(f.db)).toEqual(before)
  })

  it('books a stock count or a correction through the ledger', async () => {
    const f = testDb()
    const call = client(f.db)
    buy(f, '2026-10-01', 10, 'F-1')

    // counted 8.5 kg where the books say 10: 1.5 kg leaves at the average of 14.00
    const counted = await call('POST', `/${f.espresso}/adjust`, { counted_milli: 8_500, memo: 'Telling november' })
    expect(counted.status).toBe(200)
    expect(counted.body).toMatchObject({ id: f.espresso, on_hand_milli: 8_500, stock_value_cents: 119_00, avg_cost_cents: 14_00 })
    const move = (await call('GET', `/${f.espresso}`)).body.moves[0]
    expect(move).toMatchObject({ reason: 'adjustment', qty_milli: -1_500, value_cents: -21_00, date: '2026-11-16', source_type: 'stock' })

    // the same count again agrees with the books: nothing is booked
    const before = rowCounts(f.db)
    expect(await call('POST', `/${f.espresso}/adjust`, { counted_milli: 8_500 })).toMatchObject({ status: 200, body: { on_hand_milli: 8_500 } })
    expect(rowCounts(f.db)).toEqual(before)

    // 2 kg found, valued at 15.00
    const found = await call('POST', `/${f.espresso}/adjust`, { qty_milli: 2_000, unit_cost_cents: 15_00, date: '2026-11-10' })
    expect(found.body).toMatchObject({ on_hand_milli: 10_500, stock_value_cents: 149_00, avg_cost_cents: 14_19 })
    expect((await call('GET', `/${f.espresso}`)).body.moves[0]).toMatchObject({ qty_milli: 2_000, value_cents: 30_00, date: '2026-11-10' })

    const after = rowCounts(f.db)
    for (const bad of [{}, { qty_milli: 1000, counted_milli: 1000 }, { qty_milli: 0 }, { counted_milli: -1 }, { qty_milli: 1.5 }, { qty_milli: 1000, date: '16-11-2026' }])
      expect(await call('POST', `/${f.espresso}/adjust`, bad)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('POST', `/${f.espresso}/adjust`, { qty_milli: -11_000 })).toMatchObject({ status: 409, body: { error: { code: 'INSUFFICIENT_STOCK' } } })
    expect(await call('POST', `/${f.decaf}/adjust`, { counted_milli: 3_000 })).toMatchObject({ status: 422, body: { error: { code: 'UNIT_COST_REQUIRED' } } })
    expect(await call('POST', `/${f.training}/adjust`, { qty_milli: 1_000, unit_cost_cents: 1_00 })).toMatchObject({ status: 422, body: { error: { code: 'NOT_STOCK_ITEM' } } })
    expect(await call('POST', '/999/adjust', { qty_milli: 1_000 })).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(rowCounts(f.db)).toEqual(after)
  })

  it('reads write nothing, and a change without the X-Helder header is refused', async () => {
    const f = testDb()
    buy(f, '2026-10-01', 10, 'F-1')
    const before = rowCounts(f.db)
    const call = client(f.db)
    for (const path of ['/', '/?kind=stock&text=esp&active=true', `/${f.espresso}`]) expect((await call('GET', path)).status).toBe(200)

    const stranger = client(f.db, { host: 'localhost', 'content-type': 'application/json' })
    expect(await stranger('POST', '/', { sku: 'X-1', name_nl: 'X', name_en: 'X', kind: 'stock' })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(await stranger('PUT', `/${f.espresso}`, { name_nl: 'X' })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(await stranger('POST', `/${f.espresso}/adjust`, { qty_milli: -1_000 })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(rowCounts(f.db)).toEqual(before)
  })
})
