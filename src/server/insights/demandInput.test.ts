// demandFor on the year of overview.fixture.ts: the history is what was really sold.
import { afterAll, describe, expect, it } from 'vitest'
import { createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { getItem } from '../core/masterdata'
import { get } from '../db'
import { demandFor } from './demandInput'
import { shopYear, TODAY, undone } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

describe('demandFor', () => {
  const s = shopYear(true) // 300 kg espresso written off on 16 October: 40 kg left; 60 kg decaf never sold
  const { db } = s
  const list = demandFor(db, TODAY)
  const espresso = list.find((d) => d.item.id === s.espresso)!

  it('history is the units really sold, per complete week', () => {
    // 52 Mondays up to 12 October; this week (19 October) is not history
    expect(espresso.history).toHaveLength(52)
    expect(espresso.history[0].period).toBe('2025-10-20')
    expect(espresso.history.at(-1)).toEqual({ period: '2026-10-12', qty_milli: 60_000 })
    const invoiced = get<{ n: number }>(db,
      `SELECT SUM(l.qty_milli) AS n FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
        WHERE i.kind = 'sale' AND i.status = 'posted' AND l.item_id = ? AND i.issue_date < '2026-10-19'`, s.espresso)!.n
    expect(espresso.sold_milli).toBe(invoiced)
    expect(espresso.sold_milli).toBe(41 * 60_000) // every Monday from 5 January to 12 October
    const grinder = list.find((d) => d.item.id === s.grinder)!
    expect(grinder.sold_milli).toBe(9000) // one on the 20th of January to September
  })

  it('gives the advice with its arithmetic', () => {
    expect(espresso.on_hand_milli).toBe(getItem(db, s.espresso).on_hand_milli)
    expect(espresso.on_hand_milli).toBe(40_000)
    expect(espresso.supplier).toEqual({ id: s.supplierNl, name: 'Branderij Van Dijk B.V.' })
    expect(espresso.demand.daily_milli).toBeGreaterThan(8000) // 60 kg a week
    expect(espresso.demand.daily_milli).toBeLessThan(9000)
    expect(espresso.demand).toMatchObject({ class: 'smooth', confidence: 'normal' })
    expect(espresso.advice.days_of_cover).toBe(4)
    expect(espresso.advice.stockout_date).not.toBeNull()
    expect(espresso.advice.order_by_date).toBe(TODAY)
    expect(espresso.reorder).toBe(true)
    const { suggested } = espresso.advice.explain
    expect(suggested.result.value).toBe(espresso.advice.suggested_qty_milli)
    for (const t of suggested.terms) expect(suggested.expression).toContain(t.key)
  })

  it('lists every active stock item, worst first', () => {
    expect(list.map((d) => d.item.sku)).toEqual(['ESP-1KG', 'GRND-01', 'DEC-1KG'])
    const decaf = list.at(-1)!
    expect(decaf).toMatchObject({ sold_milli: 0, on_hand_milli: 60_000, reorder: false, demand: { class: 'none', daily_milli: 0 }, advice: { stockout_date: null }, status: { status: 'dead' } })
  })

  it('one item, and only stock items', () => {
    expect(demandFor(db, TODAY, s.espresso)).toEqual([espresso])
    expect(() => demandFor(db, TODAY, s.training)).toThrow(/NOT_FOUND/)
    expect(() => demandFor(db, TODAY, 9999)).toThrow(/NOT_FOUND/)
  })

  it('an open purchase order arrives on its date and takes the advice away', () => {
    undone(db, () => {
      const po = createPurchaseOrder(db, { supplier_id: s.supplierNl, order_date: TODAY, expected_date: '2026-10-21', lines: [{ item_id: s.espresso, qty_milli: 560_000 }] })
      setPurchaseOrderStatus(db, po.order.id, 'ordered')
      const [d] = demandFor(db, TODAY, s.espresso)
      expect(d.on_order).toEqual([{ po_id: po.order.id, number: 'PO-2026-0001', date: '2026-10-21', qty_milli: 560_000 }])
      expect(d.on_order_milli).toBe(560_000)
      expect(d.advice.suggested_qty_milli).toBe(0)
      expect(d.reorder).toBe(false)
      expect(d.advice.stockout_date! > espresso.advice.stockout_date!).toBe(true)
    })
  })

  it('looks back: stock and sales as they stood on an earlier day', () => {
    const [d] = demandFor(db, '2026-10-15', s.espresso) // before the write-off
    expect(d.on_hand_milli).toBe(340_000)
    expect(d.history.at(-1)!.period).toBe('2026-10-05')
    expect(d.reorder).toBe(false)
  })
})
