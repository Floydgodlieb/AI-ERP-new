import { beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import { get, setSetting, tx, type DB } from '../db'
import { accountId, testDb } from '../testing'
import { adjustStock, stockMoves, stockPlan } from './inventory'
import { accountBalance, postEntry, verifyChain } from './ledger'
import { getItem } from './masterdata'

let db: DB
let f: ReturnType<typeof testDb>
let inventory: number, adjustment: number
beforeEach(() => {
  f = testDb()
  db = f.db
  inventory = accountId(db, '3000')
  adjustment = accountId(db, '7300')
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
const trace = () => [count('journal_entries'), count('journal_lines'), count('stock_moves'), count('audit_log')]
const adjust = (qty_milli: number, unit_cost_cents?: number, item_id = f.espresso) => adjustStock(db, { item_id, date: '2026-03-02', qty_milli, unit_cost_cents })
const state = (id = f.espresso) => {
  const i = getItem(db, id)
  return [i.on_hand_milli, i.stock_value_cents]
}

describe('moving average', () => {
  it('receipts at their own cost, issues at the average, value exactly 0 at quantity 0', () => {
    const steps: [qty: number, cost: number | undefined, onHand: number, value: number][] = [
      [10_000, 14_00, 10_000, 140_00],
      [-3_000, undefined, 7_000, 98_00], // 3 x 14.00 = 42.00 out
      [5_000, 16_33, 12_000, 179_65], // 81.65 in
      [-7_000, undefined, 5_000, 74_85], // 7/12 of 179.65 = 104.7958 -> 104.80 out
      [333, 10_00, 5_333, 78_18], // 0.333 x 10.00 = 3.33 in
      [-2_500, undefined, 2_833, 41_53], // 2.5/5.333 of 78.18 = 36.649 -> 36.65 out
      [-2_833, undefined, 0, 0], // the last units take all that is left: 41.53
    ]
    for (const [qty, cost, onHand, value] of steps) {
      expect(adjust(qty, cost)).toMatchObject({ on_hand_milli: onHand, stock_value_cents: value })
      expect(accountBalance(db, inventory)).toBe(value) // the ledger follows the stock value at every step
    }
    expect(stockMoves(db, f.espresso).map((m) => [m.qty_milli, m.value_cents, m.reason])).toEqual([
      [10_000, 140_00, 'adjustment'], [-3_000, -42_00, 'adjustment'], [5_000, 81_65, 'adjustment'], [-7_000, -104_80, 'adjustment'],
      [333, 3_33, 'adjustment'], [-2_500, -36_65, 'adjustment'], [-2_833, -41_53, 'adjustment'],
    ])
    expect(accountBalance(db, adjustment)).toBe(0) // 224.98 came in and exactly 224.98 went out
    expect(verifyChain(db).ok).toBe(true)
    expect(get(db, 'SELECT typeof(qty_milli) AS q, typeof(value_cents) AS v FROM stock_moves LIMIT 1')).toEqual({ q: 'integer', v: 'integer' })
  })

  it('books an increase and a decrease against the stock adjustment account', () => {
    adjust(10_000, 14_00)
    expect([accountBalance(db, inventory), accountBalance(db, adjustment)]).toEqual([140_00, -140_00])
    adjust(-4_000)
    expect([accountBalance(db, inventory), accountBalance(db, adjustment)]).toEqual([84_00, -84_00])
    const entry = get<{ source_type: string; source_id: number; date: string }>(db, 'SELECT source_type, source_id, date FROM journal_entries ORDER BY id DESC LIMIT 1')
    expect(entry).toEqual({ source_type: 'stock', source_id: f.espresso, date: '2026-03-02' })
    expect(get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'stock.adjust'")!.n).toBe(2)
  })

  it('an increase without a cost comes in at the current average', () => {
    adjust(10_000, 14_00)
    expect(adjust(2_000)).toMatchObject({ on_hand_milli: 12_000, stock_value_cents: 168_00 })
    expect(code(() => adjust(1_000, undefined, f.decaf))).toBe('UNIT_COST_REQUIRED') // nothing on hand: no average
  })
})

describe('refusals leave no trace', () => {
  it('INSUFFICIENT_STOCK', () => {
    adjust(2_000, 14_00)
    const before = trace()
    expect(code(() => adjust(-2_001))).toBe('INSUFFICIENT_STOCK')
    expect(code(() => adjust(-1_000, undefined, f.decaf))).toBe('INSUFFICIENT_STOCK')
    expect(trace()).toEqual(before)
    expect(state()).toEqual([2_000, 28_00])
    expect(state(f.decaf)).toEqual([0, 0])
  })

  it('service items, unknown items and closed periods', () => {
    const before = trace()
    expect(code(() => adjust(1_000, 10_00, f.training))).toBe('NOT_STOCK_ITEM')
    expect(code(() => adjust(1_000, 10_00, 9999))).toBe('NOT_FOUND')
    setSetting(db, 'lock_date', '2026-03-31')
    expect(code(() => adjust(1_000, 10_00))).toBe('PERIOD_LOCKED')
    expect(trace()).toEqual(before)
    expect(state()).toEqual([0, 0])
  })

  it('the database itself refuses negative stock and changes to movements', () => {
    adjust(1_000, 14_00)
    const entryId = get<{ id: number }>(db, 'SELECT id FROM journal_entries')!.id
    const insert = (qty: number, value: number) => () => db.prepare("INSERT INTO stock_moves(item_id, date, qty_milli, value_cents, reason, journal_entry_id) VALUES (?, '2026-03-02', ?, ?, 'adjustment', ?)").run(f.espresso, qty, value, entryId)
    expect(code(insert(-2_000, -14_00))).toBe('CONSTRAINT')
    expect(code(() => db.exec('UPDATE stock_moves SET value_cents = 1'))).toBe('STOCK_IMMUTABLE')
    expect(code(() => db.exec('DELETE FROM stock_moves'))).toBe('STOCK_IMMUTABLE')
    expect(state()).toEqual([1_000, 14_00])
  })
})

describe('stockPlan', () => {
  it('lines for the same item in one posting see each other', () => {
    adjust(10_000, 14_00)
    adjust(1_000, 14_07) // 11 units worth 154.07
    const plan = stockPlan(db)
    const first = plan.issue(f.espresso, 6_000, 'sale')
    const second = plan.issue(f.espresso, 5_000, 'sale')
    expect([first, second]).toEqual([84_04, 70_03]) // 6/11 of 154.07 = 84.0382; the rest takes the remainder
    expect(code(() => plan.issue(f.espresso, 1, 'sale'))).toBe('INSUFFICIENT_STOCK')
    expect(state()).toEqual([11_000, 154_07]) // a plan writes nothing until write()

    tx(db, () => {
      const entryId = postEntry(db, { date: '2026-03-03', description: 'test', source_type: 'stock', lines: [
        { account_id: accountId(db, '7000'), debit_cents: 154_07, credit_cents: 0 }, { account_id: inventory, debit_cents: 0, credit_cents: 154_07 },
      ] })
      plan.write('2026-03-03', entryId)
    })
    expect(state()).toEqual([0, 0])
    expect(accountBalance(db, inventory)).toBe(0)
  })

  it('a receipt in the plan is available to a later issue in the same plan', () => {
    const plan = stockPlan(db)
    plan.receive(f.espresso, 4_000, 60_00, 'purchase')
    expect(plan.issue(f.espresso, 1_000, 'sale')).toBe(15_00)
    expect(code(() => plan.receive(f.training, 1_000, 10_00, 'purchase'))).toBe('NOT_STOCK_ITEM')
  })
})
