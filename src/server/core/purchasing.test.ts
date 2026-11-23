import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import { all, get, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { deleteInvoice, postInvoice } from './documents'
import { accountBalance } from './ledger'
import { createContact, getItem } from './masterdata'
import { billFromPurchaseOrder, createPurchaseOrder, getPurchaseOrder, listPurchaseOrders, onOrder, setPurchaseOrderStatus, updatePurchaseOrder } from './purchasing'

let db: DB
let f: ReturnType<typeof testDb>
beforeEach(() => {
  f = testDb()
  db = f.db
  process.env.HELDER_TODAY = '2026-11-16'
})
afterEach(() => {
  delete process.env.HELDER_TODAY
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
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
/** 20 kg espresso at the item's price (14.00) and 10 kg decaf at 15.00: 430.00. */
const beans = (order_date = '2026-04-01') => createPurchaseOrder(db, {
  supplier_id: f.supplierNl, order_date,
  lines: [{ item_id: f.espresso, qty_milli: 20_000 }, { item_id: f.decaf, qty_milli: 10_000, unit_price_fc: 15_00, description: 'Decaf, actieprijs' }],
})
const ordered = (order_date?: string) => setPurchaseOrderStatus(db, beans(order_date).order.id, 'ordered')

describe('createPurchaseOrder and updatePurchaseOrder', () => {
  it('a draft with defaults from the items and the supplier, and no number yet', () => {
    const po = beans()
    expect(po.order).toMatchObject({ status: 'draft', number: null, supplier_id: f.supplierNl, order_date: '2026-04-01', expected_date: '2026-04-08', currency: 'EUR', origin: 'user' })
    expect(po.lines.map((l) => [l.line_no, l.sku, l.unit, l.description, l.qty_milli, l.unit_price_fc])).toEqual([
      [1, 'ESP-1KG', 'pc', 'Espressobonen 1 kg', 20_000, 14_00], [2, 'DEC-1KG', 'pc', 'Decaf, actieprijs', 10_000, 15_00],
    ])
    expect([po.total_fc, po.supplier.name, po.bills]).toEqual([430_00, 'Branderij Van Dijk B.V.', []])
    expect(get(db, "SELECT actor, entity_id FROM audit_log WHERE action = 'purchase_order.create'")).toEqual({ actor: 'user', entity_id: po.order.id })
    expect([count('journal_entries'), count('stock_moves'), count('sequences')]).toEqual([0, 0, 0])
  })

  it('the order is in the currency of the supplier and keeps a given expected date', () => {
    const us = createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id
    const po = createPurchaseOrder(db, { supplier_id: us, order_date: '2026-04-01', expected_date: '2026-05-15', lines: [{ item_id: f.espresso, qty_milli: 1_500, unit_price_fc: 9_99 }] }, 'seed')
    expect(po.order).toMatchObject({ currency: 'USD', expected_date: '2026-05-15', origin: 'seed' })
    expect(po.total_fc).toBe(14_99) // 1.5 x 9.99 = 14.985
  })

  it('refuses unknown suppliers and items, an expected date before the order date and quantities that are not positive', () => {
    const line = { item_id: f.espresso, qty_milli: 1_000 }
    expect(code(() => createPurchaseOrder(db, { supplier_id: 999, order_date: '2026-04-01', lines: [line] }))).toBe('NOT_FOUND')
    expect(code(() => createPurchaseOrder(db, { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ ...line, item_id: 999 }] }))).toBe('NOT_FOUND')
    expect(code(() => createPurchaseOrder(db, { supplier_id: f.supplierNl, order_date: '2026-04-01', expected_date: '2026-03-31', lines: [line] }))).toBe('INVALID_EXPECTED_DATE')
    expect(() => createPurchaseOrder(db, { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ ...line, qty_milli: 0 }] })).toThrow()
    expect(() => createPurchaseOrder(db, { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ ...line, unit_price_fc: -1 }] })).toThrow()
    expect(() => createPurchaseOrder(db, { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [] })).toThrow()
    expect(count('purchase_orders')).toBe(0)
  })

  it('a draft can be replaced, an order that is placed cannot', () => {
    const id = beans().order.id
    const changed = updatePurchaseOrder(db, id, { supplier_id: f.supplierEu, order_date: '2026-04-02', lines: [{ item_id: f.grinder, qty_milli: 2_000 }] })
    expect(changed.order).toMatchObject({ id, status: 'draft', supplier_id: f.supplierEu, order_date: '2026-04-02', expected_date: '2026-04-09' })
    expect(changed.lines.map((l) => [l.line_no, l.sku, l.qty_milli, l.unit_price_fc])).toEqual([[1, 'GRND-01', 2_000, 210_00]])
    expect(changed.total_fc).toBe(420_00)
    setPurchaseOrderStatus(db, id, 'ordered')
    expect(code(() => updatePurchaseOrder(db, id, { supplier_id: f.supplierEu, order_date: '2026-04-02', lines: [{ item_id: f.grinder, qty_milli: 3_000 }] }))).toBe('PO_NOT_DRAFT')
    expect(code(() => updatePurchaseOrder(db, 999, { supplier_id: f.supplierEu, order_date: '2026-04-02', lines: [{ item_id: f.grinder, qty_milli: 3_000 }] }))).toBe('NOT_FOUND')
    expect(getPurchaseOrder(db, id).lines[0].qty_milli).toBe(2_000)
  })
})

describe('setPurchaseOrderStatus', () => {
  it('draft -> ordered -> received; the number is given out when the order is placed, per year, without gaps', () => {
    const a = beans()
    const dropped = beans()
    expect(setPurchaseOrderStatus(db, dropped.order.id, 'cancelled').order).toMatchObject({ status: 'cancelled', number: null })
    expect(setPurchaseOrderStatus(db, a.order.id, 'ordered').order).toMatchObject({ status: 'ordered', number: 'PO-2026-0001' })
    expect(ordered().order.number).toBe('PO-2026-0002')
    expect(ordered('2027-01-05').order.number).toBe('PO-2027-0001')
    expect(setPurchaseOrderStatus(db, a.order.id, 'received').order).toMatchObject({ status: 'received', number: 'PO-2026-0001' })
    expect(all<{ action: string }>(db, "SELECT action FROM audit_log WHERE entity = 'purchase_order' AND entity_id = ? ORDER BY id", a.order.id).map((r) => r.action))
      .toEqual(['purchase_order.create', 'purchase_order.ordered', 'purchase_order.received'])
  })

  it('an order that is placed can still be cancelled and keeps its number', () => {
    const po = ordered()
    expect(setPurchaseOrderStatus(db, po.order.id, 'cancelled').order).toMatchObject({ status: 'cancelled', number: 'PO-2026-0001' })
  })

  it('refuses every other step', () => {
    const draft = beans().order.id
    expect(code(() => setPurchaseOrderStatus(db, draft, 'received'))).toBe('PO_STATUS_INVALID')
    expect(code(() => setPurchaseOrderStatus(db, draft, 'draft' as 'ordered'))).toBe('PO_STATUS_INVALID')
    const placed = ordered().order.id
    expect(code(() => setPurchaseOrderStatus(db, placed, 'ordered'))).toBe('PO_STATUS_INVALID')
    setPurchaseOrderStatus(db, placed, 'received')
    const cancelled = setPurchaseOrderStatus(db, beans().order.id, 'cancelled').order.id
    for (const id of [placed, cancelled])
      for (const status of ['ordered', 'received', 'cancelled'] as const) expect(code(() => setPurchaseOrderStatus(db, id, status))).toBe('PO_STATUS_INVALID')
    expect(code(() => setPurchaseOrderStatus(db, 999, 'ordered'))).toBe('NOT_FOUND')
    expect(get(db, "SELECT next FROM sequences WHERE name = 'po:2026'")).toEqual({ next: 2 })
  })
})

describe('listPurchaseOrders and onOrder', () => {
  it('lists newest first with supplier and total, filtered on status and supplier', () => {
    const a = beans('2026-04-01').order.id
    const b = ordered('2026-04-03').order.id
    const c = createPurchaseOrder(db, { supplier_id: f.supplierEu, order_date: '2026-04-02', lines: [{ item_id: f.grinder, qty_milli: 1_000 }] }).order.id
    expect(listPurchaseOrders(db).map((o) => [o.id, o.supplier_name, o.total_fc, o.status])).toEqual([
      [b, 'Branderij Van Dijk B.V.', 430_00, 'ordered'], [c, 'Kaffeemaschinen Müller GmbH', 210_00, 'draft'], [a, 'Branderij Van Dijk B.V.', 430_00, 'draft'],
    ])
    expect(listPurchaseOrders(db, { status: 'draft' }).map((o) => o.id)).toEqual([c, a])
    expect(listPurchaseOrders(db, { supplier_id: f.supplierNl }).map((o) => o.id)).toEqual([b, a])
    expect(listPurchaseOrders(db, { status: 'ordered', supplier_id: f.supplierEu })).toEqual([])
  })

  it('on order = the lines of orders that are placed and not yet received or cancelled', () => {
    beans()
    expect(onOrder(db)).toEqual({})
    const a = ordered().order.id
    const b = ordered().order.id
    const c = ordered().order.id
    expect(onOrder(db)).toEqual({ [f.espresso]: 60_000, [f.decaf]: 30_000 })
    setPurchaseOrderStatus(db, a, 'received')
    setPurchaseOrderStatus(db, b, 'cancelled')
    expect(onOrder(db)).toEqual({ [f.espresso]: 20_000, [f.decaf]: 10_000 })
    setPurchaseOrderStatus(db, c, 'received')
    expect(onOrder(db)).toEqual({})
  })
})

describe('billFromPurchaseOrder', () => {
  it('makes a draft bill with the lines of the order; posting it receives the goods and the order', () => {
    const po = ordered()
    const draft = billFromPurchaseOrder(db, po.order.id)
    expect(draft.invoice).toMatchObject({ kind: 'purchase', status: 'draft', number: null, contact_id: f.supplierNl, po_id: po.order.id, issue_date: '2026-11-16', due_date: '2026-12-16', currency: 'EUR', origin: 'user' })
    expect(draft.lines.map((l) => [l.sku, l.description, l.qty_milli, l.unit_price_fc, l.tax_code_id, l.net_fc])).toEqual([
      ['ESP-1KG', 'Espressobonen 1 kg', 20_000, 14_00, taxCodeId(db, 'NL-P-9'), 280_00], ['DEC-1KG', 'Decaf, actieprijs', 10_000, 15_00, taxCodeId(db, 'NL-P-9'), 150_00],
    ])
    expect([draft.invoice.net_fc, draft.invoice.tax_fc, draft.invoice.gross_fc]).toEqual([430_00, 38_70, 468_70])
    // nothing has happened yet: the order is still on its way
    expect([getPurchaseOrder(db, po.order.id).order.status, count('journal_entries'), onOrder(db)[f.espresso]]).toEqual(['ordered', 0, 20_000])
    expect(getPurchaseOrder(db, po.order.id).bills).toEqual([{ id: draft.invoice.id, number: null, status: 'draft' }])
    expect(code(() => billFromPurchaseOrder(db, po.order.id))).toBe('PO_ALREADY_BILLED')

    postInvoice(db, draft.invoice.id)
    expect(getPurchaseOrder(db, po.order.id)).toMatchObject({ order: { status: 'received' }, bills: [{ id: draft.invoice.id, number: 'INK-2026-0001', status: 'posted' }] })
    expect([getItem(db, f.espresso).on_hand_milli, getItem(db, f.espresso).stock_value_cents, getItem(db, f.decaf).on_hand_milli]).toEqual([20_000, 280_00, 10_000])
    expect([accountBalance(db, accountId(db, '3000')), accountBalance(db, accountId(db, '1600')), onOrder(db)]).toEqual([430_00, -468_70, {}])
    expect(code(() => billFromPurchaseOrder(db, po.order.id))).toBe('PO_STATUS_INVALID')
  })

  it('after the draft bill is thrown away a new one can be made', () => {
    const po = ordered().order.id
    deleteInvoice(db, billFromPurchaseOrder(db, po).invoice.id)
    expect(billFromPurchaseOrder(db, po, 'ai_approved').invoice).toMatchObject({ po_id: po, status: 'draft', origin: 'ai_approved' })
  })

  it('the tax situation of a line: the item, else the supplier, else what the country pack suggests', () => {
    const lines = [{ item_id: f.grinder, qty_milli: 1_000 }, { item_id: f.training, qty_milli: 2_000, unit_price_fc: 60_00 }]
    const bill = (supplier_id: number) => {
      const po = createPurchaseOrder(db, { supplier_id, order_date: '2026-04-01', lines }).order.id
      return billFromPurchaseOrder(db, setPurchaseOrderStatus(db, po, 'ordered').order.id).lines.map((l) => l.tax_code_id)
    }
    const fixed = createContact(db, { kind: 'supplier', name: 'Opleidingen Zonder Btw', default_tax_code_id: taxCodeId(db, 'NL-P-0') }).id
    expect(bill(f.supplierNl)).toEqual([taxCodeId(db, 'NL-P-EU-G'), taxCodeId(db, 'NL-P-21')])
    expect(bill(f.supplierEu)).toEqual([taxCodeId(db, 'NL-P-EU-G'), taxCodeId(db, 'NL-P-EU-S')])
    expect(bill(fixed)).toEqual([taxCodeId(db, 'NL-P-EU-G'), taxCodeId(db, 'NL-P-0')])
  })

  it('a foreign order gives a bill in that currency at the rate of today', () => {
    const us = createContact(db, { kind: 'supplier', name: 'Pacific Green Coffee LLC', country: 'US', currency: 'USD' }).id
    const po = createPurchaseOrder(db, { supplier_id: us, order_date: '2026-04-01', lines: [{ item_id: f.training, qty_milli: 1_000, unit_price_fc: 100_00 }] }).order.id
    expect(billFromPurchaseOrder(db, setPurchaseOrderStatus(db, po, 'ordered').order.id).invoice).toMatchObject({ currency: 'USD', fx_rate_micro: 920_000, gross_fc: 100_00 })
  })

  it('refuses an order that is not placed, and an unknown one', () => {
    const draft = beans().order.id
    expect(code(() => billFromPurchaseOrder(db, draft))).toBe('PO_STATUS_INVALID')
    expect(code(() => billFromPurchaseOrder(db, setPurchaseOrderStatus(db, draft, 'cancelled').order.id))).toBe('PO_STATUS_INVALID')
    expect(code(() => billFromPurchaseOrder(db, 999))).toBe('NOT_FOUND')
    expect(count('invoices')).toBe(0)
  })
})
