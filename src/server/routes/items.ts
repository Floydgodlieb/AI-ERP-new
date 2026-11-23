// Products and services over HTTP, with their stock. Mounted at /api/items.
import { Hono } from 'hono'
import { z } from 'zod'
import { addMonths, monthsBetween, startOfMonth } from '../../shared/dates'
import { mulDiv, QTY_SCALE } from '../../shared/money'
import { ItemInput, type Item, type StockMove } from '../../shared/types'
import type { Ctx } from '../app'
import { notAfterToday, today } from '../clock'
import { adjustStock } from '../core/inventory'
import { createItem, getItem, listContacts, listItems, updateItem } from '../core/masterdata'
import { onOrder } from '../core/purchasing'
import { all, type DB } from '../db'

export type ItemRow = Item & {
  avg_cost_cents: number | null // per unit; null when nothing is on hand
  on_order_milli: number // on purchase orders that are ordered and not yet received
  supplier_name: string | null
}
/** A stock movement with the entry that booked it: `description` names the document, `source_id` is the invoice when `source_type` is 'invoice'. */
export type ItemMove = StockMove & { description: string; source_type: string; source_id: number | null }
export interface ItemDetail {
  item: ItemRow
  moves: ItemMove[] // newest first, at most 200
  moves_total: number
  sold: { month: string; qty_milli: number }[] // 12 months up to this one, oldest first; credit notes taken off
}

const Id = z.coerce.number().int().positive()
const ListQuery = z.object({
  text: z.string().trim().toLowerCase().optional(),
  kind: z.enum(['stock', 'service']).optional(),
  active: z.enum(['true', 'false']).optional(),
})
// the fields themselves are checked by updateItem, against the item as it is now
const Patch = z.looseObject({ active: z.boolean().optional() })
const Adjust = z.object({
  date: z.iso.date().optional(), // default: today
  qty_milli: z.int().optional(), // the change: + found, - lost or broken
  counted_milli: z.int().min(0).optional(), // or what was counted today: the difference with the books of this moment is booked
  unit_cost_cents: z.int().nullish(),
  memo: z.string().nullish(),
}).refine((a) => (a.qty_milli == null) !== (a.counted_milli == null), 'give qty_milli or counted_milli')
  // the books of an earlier day are not the books of this moment: an old count sheet would book stock that is not there
  .refine((a) => a.counted_milli == null || a.date == null || a.date === today(), 'a count is of today')
const SEARCHED = ['sku', 'name_nl', 'name_en', 'category'] as const

function rows(db: DB, items: Item[]): ItemRow[] {
  const ordered = onOrder(db)
  const suppliers = new Map(listContacts(db).map((k) => [k.id, k.name]))
  return items.map((i) => ({
    ...i,
    avg_cost_cents: i.on_hand_milli > 0 ? mulDiv(i.stock_value_cents, QTY_SCALE, i.on_hand_milli) : null,
    on_order_milli: ordered[i.id] ?? 0,
    supplier_name: suppliers.get(i.supplier_id ?? 0) ?? null,
  }))
}

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()
  const row = (item: Item) => rows(ctx.db, [item])[0]

  app.get('/', (c) => {
    const q = ListQuery.parse(c.req.query())
    return c.json(rows(ctx.db, listItems(ctx.db, q.kind)
      .filter((i) => (!q.active || !!i.active === (q.active === 'true')) && (!q.text || SEARCHED.some((f) => i[f].toLowerCase().includes(q.text!))))))
  })

  app.get('/:id', (c) => {
    const id = Id.parse(c.req.param('id'))
    const item = row(getItem(ctx.db, id))
    const from = addMonths(startOfMonth(today()), -11)
    const sold = new Map(all<{ month: string; qty_milli: number }>(ctx.db,
      `SELECT substr(v.issue_date, 1, 7) AS month, SUM(l.qty_milli) AS qty_milli FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
        WHERE l.item_id = ? AND v.kind = 'sale' AND v.status = 'posted' AND v.issue_date >= ? GROUP BY month`, id, from).map((s) => [s.month, s.qty_milli]))
    return c.json<ItemDetail>({
      item,
      // shortcut: the newest 200 movements; add paging when someone has to look further back
      moves: all<ItemMove>(ctx.db,
        `SELECT m.*, e.description, e.source_type, e.source_id FROM stock_moves m JOIN journal_entries e ON e.id = m.journal_entry_id
          WHERE m.item_id = ? ORDER BY m.id DESC LIMIT 200`, id),
      moves_total: all<{ n: number }>(ctx.db, 'SELECT COUNT(*) AS n FROM stock_moves WHERE item_id = ?', id)[0].n,
      sold: monthsBetween(from, today()).map((month) => ({ month, qty_milli: sold.get(month) ?? 0 })),
    })
  })

  app.post('/', async (c) => c.json(row(createItem(ctx.db, ItemInput.parse(await c.req.json()))), 201))

  // only the fields that are sent change; { active: false } archives
  app.put('/:id', async (c) => c.json(row(updateItem(ctx.db, Id.parse(c.req.param('id')), Patch.parse(await c.req.json())))))

  app.post('/:id/adjust', async (c) => {
    const id = Id.parse(c.req.param('id'))
    const { counted_milli, ...a } = Adjust.parse(await c.req.json())
    const item = getItem(ctx.db, id)
    const qty_milli = a.qty_milli ?? counted_milli! - item.on_hand_milli
    // a count that agrees with the books needs no booking
    if (counted_milli != null && qty_milli === 0) return c.json(row(item))
    return c.json(row(adjustStock(ctx.db, { ...a, item_id: id, date: notAfterToday(a.date ?? today()), qty_milli })))
  })

  return app
}
