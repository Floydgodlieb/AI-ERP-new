// Purchasing and stock logic outside JSX: status rules, form -> API input, reorder grouping, "Waarom?" terms.
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ProposalView } from '../../../server/routes/ai'
import type { PurchaseOrderRow, PurchaseOrderView } from '../../../server/routes/purchasing'
import type { Formula, Term } from '../../../shared/forecast/explain'
import type { PurchaseOrder, PurchaseOrderInput } from '../../../shared/types'
import type { Tone, WhyTerm } from '../../components/ui'

export type PoStatus = PurchaseOrder['status']
export type PoStep = 'ordered' | 'received' | 'cancelled'

export const PO_TONE: Record<PoStatus, Tone> = { draft: 'neutral', ordered: 'info', received: 'ok', cancelled: 'danger' }

/** The steps the API allows from a status (it does not list them itself, see backend-api.md section 3). */
export const poSteps = (status: PoStatus): PoStep[] => (status === 'draft' ? ['ordered', 'cancelled'] : status === 'ordered' ? ['received', 'cancelled'] : [])

/** "Maak inkoopfactuur" only for a placed order that has no bill yet. */
export const canBill = (po: Pick<PurchaseOrderView, 'order' | 'bill'>): boolean => po.order.status === 'ordered' && !po.bill

/** `description` is kept from a saved line (null = the product's name); picking another product clears it. */
export interface PoLineForm { key: number; item_id: number | null; description: string | null; qty_milli: number | null; unit_price_fc: number | null }
export interface PoForm { supplier_id: number | null; order_date: string | null; expected_date: string | null; notes: string; lines: PoLineForm[] }

export const emptyLine = (key: number): PoLineForm => ({ key, item_id: null, description: null, qty_milli: null, unit_price_fc: null })

export const poFormOf = (po: PurchaseOrderView): PoForm => ({
  supplier_id: po.order.supplier_id,
  order_date: po.order.order_date,
  expected_date: po.order.expected_date,
  notes: po.order.notes ?? '',
  lines: po.lines.map((l) => ({ key: l.id, item_id: l.item_id, description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc })),
})

/** The form as the API wants it; null while something is missing. Lines without a product are left out. */
export function poInput(f: PoForm): PurchaseOrderInput | null {
  const lines = f.lines.filter((l) => l.item_id != null)
  if (f.supplier_id == null || !f.order_date || lines.length === 0) return null
  if (lines.some((l) => l.qty_milli == null || l.qty_milli <= 0 || l.unit_price_fc == null || l.unit_price_fc < 0)) return null
  return {
    supplier_id: f.supplier_id,
    order_date: f.order_date,
    expected_date: f.expected_date,
    notes: f.notes.trim() || null,
    lines: lines.map((l) => ({ item_id: l.item_id!, description: l.description, qty_milli: l.qty_milli!, unit_price_fc: l.unit_price_fc! })),
  }
}

export interface ReorderGroup {
  /** null = products without a supplier: nothing can be ordered until one is chosen. */
  supplier: { id: number; name: string } | null
  rows: ItemDemand[]
  /** The order Helder prepared for this supplier, waiting for approval. */
  proposal: ProposalView | null
  /** Item ids on that prepared order. */
  prepared: Set<number>
  /** A draft order for this supplier that is not placed yet. */
  draft: PurchaseOrderRow | null
}

/**
 * Reorder advice per supplier. `demand` is worst first (the API's order); rows keep that order and the groups are
 * ordered by their worst row. `also` adds one item that needs no order, so a deep link always lands somewhere.
 */
export function reorderGroups(demand: ItemDemand[], proposals: ProposalView[], drafts: PurchaseOrderRow[], also?: number): ReorderGroup[] {
  const groups = new Map<number, ReorderGroup>()
  for (const d of demand) {
    if (!d.reorder && d.item.id !== also) continue
    const id = d.supplier?.id ?? 0
    let g = groups.get(id)
    if (!g) {
      const proposal =
        proposals.find((p) => p.status === 'pending' && p.display?.type === 'purchase_order' && p.display.supplier != null && p.display.supplier.id === id) ?? null
      const lines = proposal?.display?.type === 'purchase_order' ? proposal.display.lines : []
      g = {
        supplier: d.supplier,
        rows: [],
        proposal,
        prepared: new Set(lines.flatMap((l) => (l.item ? [l.item.id] : []))),
        draft: drafts.find((o) => o.status === 'draft' && o.supplier_id === id) ?? null,
      }
      groups.set(id, g)
    }
    g.rows.push(d)
  }
  return [...groups.values()]
}

/** A draft order for the suggested quantities of a group; prices default to each product's purchase price on the server. */
export function draftFromAdvice(g: ReorderGroup, today: string): PurchaseOrderInput | null {
  const lines = g.rows.filter((d) => d.advice.suggested_qty_milli > 0).map((d) => ({ item_id: d.item.id, description: null, qty_milli: d.advice.suggested_qty_milli }))
  return g.supplier && lines.length ? { supplier_id: g.supplier.id, order_date: today, notes: null, lines } : null
}

export type StockChip = 'ok' | 'low' | 'out' | 'slow'

/** Status of a stock item: out (nothing on hand) beats low (at or below the reorder point) beats slow (hardly sells). */
export function stockChip(onHandMilli: number, demand?: Pick<ItemDemand, 'reorder' | 'status'>): StockChip {
  if (onHandMilli <= 0) return 'out'
  if (demand?.reorder) return 'low'
  return demand && demand.status.status !== 'ok' ? 'slow' : 'ok'
}
export const CHIP_TONE: Record<StockChip, Tone> = { ok: 'ok', low: 'warn', out: 'danger', slow: 'neutral' }

export interface TermFmt { money: (cents: number) => string; qty: (milli: number) => string; percent: (bp: number, digits?: number) => string; days: (n: number) => string; perDay: (text: string) => string; number: (n: number) => string }

const termText = (t: Term, f: TermFmt): string =>
  t.unit === 'cents' ? f.money(t.value)
  : t.unit === 'milli' ? f.qty(t.value)
  : t.unit === 'milli_per_day' ? f.perDay(f.qty(t.value))
  : t.unit === 'days' ? f.days(t.value)
  : t.unit === 'bp' ? f.percent(t.value, 1)
  : f.number(t.value)

/** The count that goes into "{n} dagen": whole days as they are (so 1 finds its singular), a fraction rounded in the language. */
export const daysCount = (n: number, number: (n: number) => string): number | string => (Number.isInteger(n) ? n : number(n))

/** A server formula as the rows of a WhyPopover: its terms, then the outcome ruled off. */
export const whyTerms = (formula: Formula, lang: 'nl' | 'en', f: TermFmt): WhyTerm[] => [
  ...formula.terms.map((t) => ({ label: t.label[lang], value: termText(t, f) })),
  { label: formula.result.label[lang], value: termText(formula.result, f), op: '=' as const },
]
