// Purchase orders: what is on its way. An order has no ledger effect; the bill that is made from it has (documents.ts).
import type { z } from 'zod'
import { addDays } from '../../shared/dates'
import { DomainError, notFound } from '../../shared/errors'
import { lineNet } from '../../shared/money'
import { PurchaseOrderInput, type Contact, type Invoice, type Item, type Origin, type PurchaseOrder, type PurchaseOrderLine } from '../../shared/types'
import { today } from '../clock'
import { all, get, run, tx, type DB } from '../db'
import { audit } from './audit'
import { packOf } from './company'
import { createInvoice, type InvoiceDetail } from './documents'
import { exact, nextNumber } from './ledger'
import { getContact, getItem } from './masterdata'

export interface PurchaseOrderDetail {
  order: PurchaseOrder
  lines: (PurchaseOrderLine & { sku: string; unit: Item['unit'] })[]
  supplier: Contact
  total_fc: number // excl. tax
  bills: Pick<Invoice, 'id' | 'number' | 'status'>[] // bills made from this order
}
export type PurchaseOrderRow = PurchaseOrder & { supplier_name: string; total_fc: number }
export interface PurchaseOrderFilter { status?: PurchaseOrder['status']; supplier_id?: number }

const err = (code: string, nl: string, en: string, details?: unknown) => new DomainError(code, { nl, en }, 409, details)

const linesOf = (db: DB, poId: number) => all<PurchaseOrderDetail['lines'][number]>(db,
  'SELECT l.*, i.sku, i.unit FROM purchase_order_lines l JOIN items i ON i.id = l.item_id WHERE l.po_id = ? ORDER BY l.line_no', poId)
const total = (lines: PurchaseOrderLine[]) => lines.reduce((s, l) => s + lineNet(l.qty_milli, l.unit_price_fc), 0)

/** Insert a draft (id null) or replace one; returns its id. */
function write(db: DB, id: number | null, input: z.input<typeof PurchaseOrderInput>, origin: Origin): number {
  const po = PurchaseOrderInput.parse(input)
  const supplier = getContact(db, po.supplier_id)
  if (id != null && getPurchaseOrder(db, id).order.status !== 'draft')
    throw err('PO_NOT_DRAFT', 'Alleen een conceptbestelling kan worden gewijzigd', 'Only a draft purchase order can be changed')
  const items = po.lines.map((l) => getItem(db, l.item_id))
  const expected = po.expected_date ?? addDays(po.order_date, Math.max(...items.map((i) => i.lead_time_days)))
  if (expected < po.order_date)
    throw new DomainError('INVALID_EXPECTED_DATE', { nl: 'De verwachte leverdatum ligt voor de besteldatum', en: 'The expected date is before the order date' })
  if (id == null)
    id = run(db, 'INSERT INTO purchase_orders(supplier_id, order_date, expected_date, currency, notes, origin) VALUES (?, ?, ?, ?, ?, ?)',
      supplier.id, po.order_date, expected, supplier.currency, po.notes, origin)
  else {
    run(db, 'UPDATE purchase_orders SET supplier_id = ?, order_date = ?, expected_date = ?, currency = ?, notes = ? WHERE id = ?', supplier.id, po.order_date, expected, supplier.currency, po.notes, id)
    run(db, 'DELETE FROM purchase_order_lines WHERE po_id = ?', id)
  }
  // shortcut: the item's purchase price is a base-currency amount and is used as it is for a foreign supplier, convert it once price lists per currency exist
  po.lines.forEach((l, i) => run(db, 'INSERT INTO purchase_order_lines(po_id, line_no, item_id, description, qty_milli, unit_price_fc) VALUES (?, ?, ?, ?, ?, ?)',
    id, i + 1, l.item_id, l.description ?? items[i].name_nl, l.qty_milli, l.unit_price_fc ?? items[i].purchase_price_cents))
  return id
}

/**
 * A draft purchase order in the supplier's currency. Defaults: description and price from the item, expected date =
 * order date + the longest lead time of its items. Throws NOT_FOUND (supplier, item), INVALID_EXPECTED_DATE, AMOUNT_TOO_LARGE.
 */
export function createPurchaseOrder(db: DB, input: z.input<typeof PurchaseOrderInput>, origin: Origin = 'user'): PurchaseOrderDetail {
  return tx(db, () => exact(() => {
    const id = write(db, null, input, origin)
    audit(db, origin, 'purchase_order.create', 'purchase_order', id)
    return getPurchaseOrder(db, id)
  }))
}

/** Replace a draft with new input. Throws NOT_FOUND, PO_NOT_DRAFT + createPurchaseOrder's codes. */
export function updatePurchaseOrder(db: DB, id: number, input: z.input<typeof PurchaseOrderInput>, origin: Origin = 'user'): PurchaseOrderDetail {
  return tx(db, () => exact(() => {
    write(db, id, input, origin)
    audit(db, origin, 'purchase_order.update', 'purchase_order', id)
    return getPurchaseOrder(db, id)
  }))
}

const NEXT: Record<PurchaseOrder['status'], string[]> = { draft: ['ordered', 'cancelled'], ordered: ['received', 'cancelled'], received: [], cancelled: [] }

/**
 * draft -> ordered -> received, or cancelled from draft or ordered. The number ('PO-2026-0001', per year of the
 * order date) is given out when the order is placed, so drafts leave no gaps. Posting a bill made from the order
 * marks it received by itself. Throws NOT_FOUND, PO_STATUS_INVALID.
 */
export function setPurchaseOrderStatus(db: DB, id: number, status: 'ordered' | 'received' | 'cancelled', origin: Origin = 'user'): PurchaseOrderDetail {
  return tx(db, () => {
    const { order } = getPurchaseOrder(db, id)
    if (!NEXT[order.status].includes(status))
      throw err('PO_STATUS_INVALID', 'Deze stap kan niet bij de huidige status van de bestelling', 'This step is not possible in the current status of the purchase order')
    const year = Number(order.order_date.slice(0, 4))
    const number = status === 'ordered' ? `PO-${year}-${String(nextNumber(db, 'po', year)).padStart(4, '0')}` : order.number
    run(db, 'UPDATE purchase_orders SET status = ?, number = ? WHERE id = ?', status, number, id)
    audit(db, origin, `purchase_order.${status}`, 'purchase_order', id)
    return getPurchaseOrder(db, id)
  })
}

export function getPurchaseOrder(db: DB, id: number): PurchaseOrderDetail {
  const order = get<PurchaseOrder>(db, 'SELECT * FROM purchase_orders WHERE id = ?', id)
  if (!order) throw notFound('Purchase order')
  const lines = linesOf(db, id)
  return {
    order, lines, supplier: getContact(db, order.supplier_id), total_fc: total(lines),
    bills: all(db, 'SELECT id, number, status FROM invoices WHERE po_id = ? ORDER BY id', id),
  }
}

/** Newest first. */
export function listPurchaseOrders(db: DB, filter: PurchaseOrderFilter = {}): PurchaseOrderRow[] {
  return all<PurchaseOrder & { supplier_name: string }>(db, `SELECT o.*, c.name AS supplier_name FROM purchase_orders o JOIN contacts c ON c.id = o.supplier_id
     WHERE (?1 IS NULL OR o.status = ?1) AND (?2 IS NULL OR o.supplier_id = ?2) ORDER BY o.order_date DESC, o.id DESC`, filter.status ?? null, filter.supplier_id ?? null)
    .map((o) => ({ ...o, total_fc: total(linesOf(db, o.id)) }))
}

/**
 * The goods and the supplier's invoice have arrived: a draft bill with the lines of the order, dated today and linked
 * by po_id. The tax situation per line is the item's, else the supplier's, else what the country pack suggests.
 * Throws NOT_FOUND, PO_STATUS_INVALID (not ordered), PO_ALREADY_BILLED + createInvoice's codes.
 */
export function billFromPurchaseOrder(db: DB, poId: number, origin: Origin = 'user'): InvoiceDetail {
  return tx(db, () => {
    const { order, lines, supplier, bills } = getPurchaseOrder(db, poId)
    if (order.status !== 'ordered')
      throw err('PO_STATUS_INVALID', 'Alleen van een geplaatste bestelling kan een inkoopfactuur worden gemaakt', 'A bill can only be made from a purchase order that has been placed')
    if (bills.length)
      throw err('PO_ALREADY_BILLED', 'Van deze bestelling is al een inkoopfactuur gemaakt', 'A bill has already been made from this purchase order', { invoice_id: bills[0].id })
    return createInvoice(db, {
      kind: 'purchase', contact_id: supplier.id, issue_date: today(), currency: order.currency, po_id: poId,
      lines: lines.map((l) => {
        const item = getItem(db, l.item_id)
        const suggested = () => get<{ id: number }>(db, 'SELECT id FROM tax_codes WHERE code = ?',
          packOf(db).suggestTaxCode({ direction: 'purchase', country: supplier.country, hasVatId: !!supplier.vat_id, goods: item.kind === 'stock' }))!.id
        return { item_id: l.item_id, description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc,
          tax_code_id: item.purchase_tax_code_id ?? supplier.default_tax_code_id ?? suggested() }
      }),
    }, origin)
  })
}

/** Quantity (thousandths) that is ordered and not yet received, per item id. Items with nothing on order are left out. */
export function onOrder(db: DB): Record<number, number> {
  return Object.fromEntries(all<{ item_id: number; qty_milli: number }>(db,
    `SELECT l.item_id, SUM(l.qty_milli) AS qty_milli FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id
      WHERE o.status = 'ordered' GROUP BY l.item_id`).map((r) => [r.item_id, r.qty_milli]))
}
