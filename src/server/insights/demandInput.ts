// Demand and reorder advice per stock item, from the books at the end of `asOf`: weekly units sold (stock moves),
// stock on hand, open purchase orders with their arrival dates -> forecastDemand + replenishment + stockStatus.
// Reads only.
import { addDays, startOfWeek, type ISODate } from '../../shared/dates'
import { notFound } from '../../shared/errors'
import { forecastDemand, replenishment, stockStatus, type DemandForecast, type Replenishment, type StockStatus } from '../../shared/forecast'
import type { Item } from '../../shared/types'
import { today } from '../clock'
import { getItem, listItems } from '../core/masterdata'
import { all, type DB } from '../db'

export interface ItemDemand {
  item: Item
  supplier: { id: number; name: string } | null
  on_hand_milli: number
  /** Purchase orders placed and not yet received. date null = no expected date: taken as a full lead time from asOf. */
  on_order: { po_id: number; number: string | null; date: ISODate | null; qty_milli: number }[]
  on_order_milli: number
  /** Units sold (returns taken off) in each of the 52 complete weeks before asOf's week; period = the Monday. */
  history: { period: ISODate; qty_milli: number }[]
  sold_milli: number
  /** daily_milli, class, confidence, method and the one-off orders left out. */
  demand: DemandForecast
  /** days_of_cover, stockout_date, order_by_date, suggested_qty_milli; `explain` holds the arithmetic as terms. */
  advice: Replenishment
  status: StockStatus
  /** It sells, and stock plus open orders is at or below the reorder point. */
  reorder: boolean
}

const WEEKS = 52

/** One stock item (throws NOT_FOUND for an unknown id or a service) or every active stock item, worst first: earliest stock-out, then least cover. */
export function demandFor(db: DB, asOf: ISODate = today(), itemId?: number): ItemDemand[] {
  let items: Item[]
  if (itemId === undefined) items = listItems(db, 'stock').filter((i) => i.active)
  else {
    items = [getItem(db, itemId)]
    if (items[0].kind !== 'stock') throw notFound('Stock item')
  }
  const only = itemId ?? null
  const thisWeek = startOfWeek(asOf) // the running week is not history yet
  const first = addDays(thisWeek, -7 * WEEKS)

  const sold = new Map<string, number>()
  for (const r of all<{ item_id: number; date: ISODate; qty: number }>(db,
    `SELECT item_id, date, -SUM(qty_milli) AS qty FROM stock_moves
      WHERE reason IN ('sale', 'sale_return') AND date >= ?1 AND date < ?2 AND (?3 IS NULL OR item_id = ?3) GROUP BY item_id, date`, first, thisWeek, only)) {
    const k = `${r.item_id}|${startOfWeek(r.date)}`
    sold.set(k, (sold.get(k) ?? 0) + r.qty)
  }
  const stock = new Map(all<{ item_id: number; on_hand: number; first_receipt: ISODate | null; last_sale: ISODate | null }>(db,
    `SELECT item_id, SUM(qty_milli) AS on_hand, MIN(CASE WHEN qty_milli > 0 THEN date END) AS first_receipt, MAX(CASE WHEN reason = 'sale' THEN date END) AS last_sale
       FROM stock_moves WHERE date <= ?1 AND (?2 IS NULL OR item_id = ?2) GROUP BY item_id`, asOf, only).map((r) => [r.item_id, r]))
  const orders = all<{ item_id: number; po_id: number; number: string | null; date: ISODate | null; qty_milli: number }>(db,
    `SELECT l.item_id, o.id AS po_id, o.number, o.expected_date AS date, SUM(l.qty_milli) AS qty_milli
       FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id
      WHERE o.status = 'ordered' AND (?1 IS NULL OR l.item_id = ?1) GROUP BY l.item_id, o.id ORDER BY o.expected_date, o.id`, only)
  const suppliers = new Map(all<{ id: number; name: string }>(db, 'SELECT id, name FROM contacts WHERE id IN (SELECT supplier_id FROM items)').map((s) => [s.id, s]))

  const rows = items.map((item): ItemDemand => {
    const history = Array.from({ length: WEEKS }, (_, i) => addDays(first, 7 * i)).map((period) => ({ period, qty_milli: sold.get(`${item.id}|${period}`) ?? 0 }))
    const demand = forecastDemand(history)
    const s = stock.get(item.id)
    const on_hand_milli = s?.on_hand ?? 0
    const on_order = orders.filter((o) => o.item_id === item.id).map(({ item_id: _, ...o }) => o)
    const advice = replenishment({
      today: asOf, on_hand_milli, on_order, demand, lead_time_days: item.lead_time_days, min_order_qty_milli: item.min_order_qty_milli, service_level_bp: 9500,
    })
    return {
      item, supplier: (item.supplier_id && suppliers.get(item.supplier_id)) || null,
      on_hand_milli, on_order, on_order_milli: on_order.reduce((n, o) => n + o.qty_milli, 0),
      history, sold_milli: history.reduce((n, h) => n + h.qty_milli, 0), demand, advice,
      status: stockStatus({ today: asOf, on_hand_milli, first_receipt_date: s?.first_receipt ?? asOf, last_sale_date: s?.last_sale ?? null, days_of_cover: advice.days_of_cover }),
      reorder: demand.daily_milli > 0 && advice.suggested_qty_milli > 0,
    }
  })
  const LAST = '9999-12-31'
  return rows.sort((a, b) => (a.advice.stockout_date ?? LAST).localeCompare(b.advice.stockout_date ?? LAST)
    || (a.advice.days_of_cover ?? Infinity) - (b.advice.days_of_cover ?? Infinity) || a.item.sku.localeCompare(b.item.sku))
}
