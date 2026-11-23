import { expect, test } from 'vitest'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ProposalView } from '../../../server/routes/ai'
import type { PurchaseOrderRow } from '../../../server/routes/purchasing'
import { canBill, draftFromAdvice, poInput, poSteps, reorderGroups, stockChip, whyTerms, type PoForm, type TermFmt } from './logic'

const demand = (id: number, supplier: number | null, reorder: boolean, qty = 5000) =>
  ({ item: { id }, supplier: supplier ? { id: supplier, name: `S${supplier}` } : null, reorder, advice: { suggested_qty_milli: reorder ? qty : 0 }, status: { status: 'ok' } }) as unknown as ItemDemand
const proposal = (supplier: number, items: number[], status = 'pending') =>
  ({ status, display: { type: 'purchase_order', supplier: { id: supplier, name: '' }, lines: items.map((id) => ({ item: { id } })) } }) as unknown as ProposalView

test('status steps and billing follow the order life cycle', () => {
  expect(poSteps('draft')).toEqual(['ordered', 'cancelled'])
  expect(poSteps('ordered')).toEqual(['received', 'cancelled'])
  expect(poSteps('received')).toEqual([])
  expect(canBill({ order: { status: 'ordered' }, bill: null } as never)).toBe(true)
  expect(canBill({ order: { status: 'ordered' }, bill: { id: 1 } } as never)).toBe(false)
  expect(canBill({ order: { status: 'draft' }, bill: null } as never)).toBe(false)
})

test('poInput needs a supplier, a date and complete lines; empty lines are dropped', () => {
  const f: PoForm = { supplier_id: 3, order_date: '2026-11-17', expected_date: null, notes: '  ', lines: [{ key: 1, item_id: 7, description: 'Bout M8', qty_milli: 2000, unit_price_fc: 1250 }, { key: 2, item_id: null, description: null, qty_milli: null, unit_price_fc: null }] }
  expect(poInput(f)).toEqual({ supplier_id: 3, order_date: '2026-11-17', expected_date: null, notes: null, lines: [{ item_id: 7, description: 'Bout M8', qty_milli: 2000, unit_price_fc: 1250 }] })
  expect(poInput({ ...f, supplier_id: null })).toBeNull()
  expect(poInput({ ...f, lines: [{ ...f.lines[0], qty_milli: 0 }] })).toBeNull()
  expect(poInput({ ...f, lines: [f.lines[1]] })).toBeNull()
})

test('reorderGroups keeps worst first, groups per supplier and finds the prepared order and the draft', () => {
  const rows = [demand(1, 10, true), demand(2, 20, true), demand(3, 10, true), demand(4, 20, false), demand(5, null, true)]
  const drafts = [{ status: 'draft', supplier_id: 20 }, { status: 'ordered', supplier_id: 10 }] as PurchaseOrderRow[]
  const groups = reorderGroups(rows, [proposal(20, [2], 'rejected'), proposal(10, [1])], drafts)
  expect(groups.map((g) => [g.supplier?.id ?? null, g.rows.map((d) => d.item.id)])).toEqual([[10, [1, 3]], [20, [2]], [null, [5]]])
  expect([...groups[0].prepared]).toEqual([1])
  expect(groups[0].draft).toBeNull()
  expect(groups[1].proposal).toBeNull()
  expect(groups[1].draft).toBe(drafts[0])
  // a deep-linked item that needs no order is still shown
  expect(reorderGroups(rows, [], [], 4)[1].rows.map((d) => d.item.id)).toEqual([2, 4])
})

test('draftFromAdvice orders the suggested quantities and needs a supplier', () => {
  const [g, , none] = reorderGroups([demand(1, 10, true, 3000), demand(2, 10, false), demand(5, null, true)], [], [], 2)
  expect(draftFromAdvice(g, '2026-11-17')).toEqual({ supplier_id: 10, order_date: '2026-11-17', notes: null, lines: [{ item_id: 1, description: null, qty_milli: 3000 }] })
  expect(none).toBeUndefined()
  expect(draftFromAdvice(reorderGroups([demand(5, null, true)], [], [])[0], '2026-11-17')).toBeNull()
})

test('stockChip: out beats low beats slow', () => {
  expect(stockChip(0, { reorder: true, status: { status: 'ok' } } as never)).toBe('out')
  expect(stockChip(5000, { reorder: true, status: { status: 'slow' } } as never)).toBe('low')
  expect(stockChip(5000, { reorder: false, status: { status: 'dead' } } as never)).toBe('slow')
  expect(stockChip(5000)).toBe('ok')
})

test('whyTerms formats each term by its unit and rules off the result', () => {
  const f: TermFmt = { money: (n) => `€${n}`, qty: (n) => `${n / 1000}`, percent: (n) => `${n / 100}%`, days: (n) => `${n}d`, perDay: (s) => `${s}/d`, number: String }
  const t = (key: string, value: number, unit: string) => ({ key, label: { nl: key, en: key.toUpperCase() }, value, unit }) as never
  const rows = whyTerms({ key: 'k', title: { nl: '', en: '' }, expression: '', terms: [t('a', 1500, 'milli_per_day'), t('b', 14, 'days'), t('c', 1.65, 'factor')], result: t('r', 24000, 'milli') }, 'en', f)
  expect(rows).toEqual([{ label: 'A', value: '1.5/d' }, { label: 'B', value: '14d' }, { label: 'C', value: '1.65' }, { label: 'R', value: '24', op: '=' }])
})

test('ux-UX-11: a number of days that is not whole is rounded in the language, never the raw float', async () => {
  const { daysCount } = await import('./logic')
  const number = (n: number) => new Intl.NumberFormat('nl-NL', { maximumFractionDigits: 2 }).format(n)
  expect(daysCount(7 * 0.2, number)).toBe('1,4')
  expect(daysCount(7, number)).toBe(7) // whole: stays a number, so "1 dag" still finds its singular
})
