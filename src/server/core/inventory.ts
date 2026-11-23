// Perpetual inventory at moving average cost. The stock_moves trigger keeps items.on_hand_milli and
// items.stock_value_cents; this module decides what each movement is worth.
import type { z } from 'zod'
import type { ISODate } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import { assertInt, formatQty, lineNet, mulDiv } from '../../shared/money'
import { StockAdjustmentInput, type Item, type Origin, type StockMove } from '../../shared/types'
import { all, run, tx, type DB } from '../db'
import { audit } from './audit'
import { accountByRole, exact, postEntry } from './ledger'
import { getItem } from './masterdata'

function stockItem(db: DB, id: number): Item {
  const item = getItem(db, id)
  if (item.kind !== 'stock')
    throw new DomainError('NOT_STOCK_ITEM', { nl: `${item.sku} is geen voorraadartikel`, en: `${item.sku} is not a stock item` })
  return item
}

/**
 * Values the stock movements of one posting before its journal entry exists: the entry needs the values, the
 * movements need the entry id. It keeps a running balance per item, so two lines for the same item see each other.
 * Call write() in the same tx once the entry is posted.
 * shortcut: a backdated document is valued at the average of the moment it is posted, not of its date; upgrade
 * when stock must be valued per period.
 */
export function stockPlan(db: DB) {
  const balances = new Map<number, { item: Item; qty: number; value: number }>()
  const moves: Pick<StockMove, 'item_id' | 'qty_milli' | 'value_cents' | 'reason' | 'invoice_line_id'>[] = []
  const balanceOf = (itemId: number) => {
    let b = balances.get(itemId)
    if (!b) {
      const item = stockItem(db, itemId)
      balances.set(itemId, (b = { item, qty: item.on_hand_milli, value: item.stock_value_cents }))
    }
    return b
  }
  return {
    /** Stock in, at its own cost. */
    receive(itemId: number, qtyMilli: number, valueCents: number, reason: StockMove['reason'], invoiceLineId: number | null = null): void {
      const b = balanceOf(itemId)
      b.qty += qtyMilli
      b.value = assertInt(b.value + valueCents, 'stock value') // beyond this the item could not be read back
      moves.push({ item_id: itemId, qty_milli: qtyMilli, value_cents: valueCents, reason, invoice_line_id: invoiceLineId })
    },
    /** Stock out at the current average; returns the value that leaves. Throws INSUFFICIENT_STOCK. */
    issue(itemId: number, qtyMilli: number, reason: StockMove['reason'], invoiceLineId: number | null = null): number {
      const b = balanceOf(itemId)
      if (qtyMilli > b.qty)
        throw new DomainError('INSUFFICIENT_STOCK', {
          nl: `Niet genoeg voorraad van ${b.item.sku}: ${formatQty(b.qty)} beschikbaar, ${formatQty(qtyMilli)} nodig`,
          en: `Not enough stock of ${b.item.sku}: ${formatQty(b.qty, 'en-GB')} available, ${formatQty(qtyMilli, 'en-GB')} needed`,
        }, 409, { item_id: itemId, on_hand_milli: b.qty, needed_milli: qtyMilli })
      // the last units take all remaining value, so the value is exactly 0 when the quantity is
      const value = qtyMilli === b.qty ? b.value : mulDiv(qtyMilli, b.value, b.qty)
      b.qty -= qtyMilli
      b.value -= value
      moves.push({ item_id: itemId, qty_milli: -qtyMilli, value_cents: -value, reason, invoice_line_id: invoiceLineId })
      return value
    },
    write(date: ISODate, entryId: number): void {
      for (const m of moves)
        run(db, 'INSERT INTO stock_moves(item_id, date, qty_milli, value_cents, reason, invoice_line_id, journal_entry_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          m.item_id, date, m.qty_milli, m.value_cents, m.reason, m.invoice_line_id, entryId)
    },
  }
}

/**
 * Correct the stock of an item after a count, loss or find. An increase comes in at `unit_cost_cents`, or at the
 * current average when none is given; a decrease leaves at the average. Throws NOT_FOUND, NOT_STOCK_ITEM,
 * UNIT_COST_REQUIRED, INSUFFICIENT_STOCK, AMOUNT_TOO_LARGE + postEntry's codes.
 * shortcut: a movement worth 0.00 cannot be booked (every movement needs a journal entry) and fails with LEDGER_EMPTY.
 */
export function adjustStock(db: DB, input: z.input<typeof StockAdjustmentInput>, origin: Origin = 'user'): Item {
  const a = StockAdjustmentInput.parse(input)
  return tx(db, () => exact(() => {
    const item = stockItem(db, a.item_id)
    const plan = stockPlan(db)
    let value: number // signed like the quantity
    if (a.qty_milli < 0) value = -plan.issue(item.id, -a.qty_milli, 'adjustment')
    else {
      if (a.unit_cost_cents == null && item.on_hand_milli === 0)
        throw new DomainError('UNIT_COST_REQUIRED', {
          nl: 'Vul de kostprijs per stuk in: er is geen voorraad om een gemiddelde van te nemen',
          en: 'Enter the cost per unit: there is no stock to take an average from',
        })
      value = a.unit_cost_cents != null ? lineNet(a.qty_milli, a.unit_cost_cents) : mulDiv(a.qty_milli, item.stock_value_cents, item.on_hand_milli)
      plan.receive(item.id, a.qty_milli, value, 'adjustment')
    }
    const [dr, cr] = value > 0 ? [item.inventory_account_id!, accountByRole(db, 'stock_adjustment').id] : [accountByRole(db, 'stock_adjustment').id, item.inventory_account_id!]
    const line = { item_id: item.id, memo: a.memo }
    const entryId = postEntry(db, {
      date: a.date, description: `Voorraadcorrectie / stock adjustment ${item.sku}`, source_type: 'stock', source_id: item.id, origin,
      lines: [{ ...line, account_id: dr, debit_cents: Math.abs(value), credit_cents: 0 }, { ...line, account_id: cr, debit_cents: 0, credit_cents: Math.abs(value) }],
    })
    plan.write(a.date, entryId)
    audit(db, origin, 'stock.adjust', 'item', item.id, { qty_milli: a.qty_milli, value_cents: value })
    return getItem(db, item.id)
  }))
}

/** Every movement of an item in the order it happened (the order the moving average was built in). */
export const stockMoves = (db: DB, itemId: number): StockMove[] => all<StockMove>(db, 'SELECT * FROM stock_moves WHERE item_id = ? ORDER BY id', itemId)
