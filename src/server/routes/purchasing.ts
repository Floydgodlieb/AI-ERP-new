// Purchase orders over HTTP. Mounted at /api/purchase-orders. An order has no ledger effect; the bill made from it has.
import { Hono } from 'hono'
import { z } from 'zod'
import { PurchaseOrderInput, type Invoice, type Item } from '../../shared/types'
import type { Ctx } from '../app'
import { getInvoice } from '../core/documents'
import {
  billFromPurchaseOrder, createPurchaseOrder, getPurchaseOrder, listPurchaseOrders, setPurchaseOrderStatus, updatePurchaseOrder,
  type PurchaseOrderDetail,
} from '../core/purchasing'
import { all, type DB } from '../db'

export type { PurchaseOrderRow } from '../core/purchasing'

/** An order with the bill that was made from it (draft or posted), if any. */
export type PurchaseOrderView = PurchaseOrderDetail & { bill: Invoice | null }
/** What is ordered and not yet received, per item. */
export interface OnOrderRow {
  item_id: number; sku: string; name_nl: string; name_en: string; unit: Item['unit']
  qty_milli: number; orders: number; next_expected_date: string | null // the earliest expected date of its open orders
}

const Id = z.coerce.number().int().positive()
const ListQuery = z.strictObject({
  status: z.enum(['draft', 'ordered', 'received', 'cancelled']).optional(),
  supplier_id: Id.optional(),
  text: z.string().trim().toLowerCase().optional(), // in the order number, the supplier's name or the notes
})
const Status = z.strictObject({ status: z.enum(['ordered', 'received', 'cancelled']) })

function view(db: DB, po: PurchaseOrderDetail): PurchaseOrderView {
  return { ...po, bill: po.bills.length ? getInvoice(db, po.bills[0].id).invoice : null }
}

const onOrderRows = (db: DB): OnOrderRow[] => all<OnOrderRow>(db,
  `SELECT i.id AS item_id, i.sku, i.name_nl, i.name_en, i.unit, SUM(l.qty_milli) AS qty_milli, COUNT(DISTINCT o.id) AS orders, MIN(o.expected_date) AS next_expected_date
     FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id JOIN items i ON i.id = l.item_id
    WHERE o.status = 'ordered' GROUP BY i.id ORDER BY next_expected_date, i.sku`)

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/', (c) => {
    const q = ListQuery.parse(c.req.query())
    return c.json(listPurchaseOrders(ctx.db, q)
      .filter((o) => !q.text || [o.number, o.supplier_name, o.notes].some((t) => t?.toLowerCase().includes(q.text!))))
  })

  app.get('/on-order', (c) => c.json(onOrderRows(ctx.db)))

  app.get('/:id', (c) => c.json(view(ctx.db, getPurchaseOrder(ctx.db, Id.parse(c.req.param('id'))))))

  app.post('/', async (c) => c.json(view(ctx.db, createPurchaseOrder(ctx.db, PurchaseOrderInput.parse(await c.req.json()))), 201))

  // replaces a draft completely
  app.put('/:id', async (c) => c.json(view(ctx.db, updatePurchaseOrder(ctx.db, Id.parse(c.req.param('id')), PurchaseOrderInput.parse(await c.req.json())))))

  app.post('/:id/status', async (c) =>
    c.json(view(ctx.db, setPurchaseOrderStatus(ctx.db, Id.parse(c.req.param('id')), Status.parse(await c.req.json()).status))))

  // the draft bill is opened on the bills screen, so only its id comes back
  app.post('/:id/bill', (c) => c.json({ invoice_id: billFromPurchaseOrder(ctx.db, Id.parse(c.req.param('id'))).invoice.id }, 201))

  return app
}
