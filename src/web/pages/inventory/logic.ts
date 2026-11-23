// Product form <-> API input, outside JSX so it can be tested.
import type { Item, ItemInput, TaxCode } from '../../../shared/types'

export interface ItemForm {
  kind: Item['kind']
  sku: string
  name_nl: string
  name_en: string
  category: string
  unit: Item['unit']
  sales_price_cents: number | null
  purchase_price_cents: number | null
  sales_tax_code_id: number | null
  purchase_tax_code_id: number | null
  /** 0 = let Helder pick the standard account. */
  revenue_account_id: number
  cogs_account_id: number
  inventory_account_id: number
  /** 0 = no regular supplier. */
  supplier_id: number
  lead_time_days: number | null
  min_order_qty_milli: number | null
}

/** The usual situation for a new product: the highest ordinary rate (21% in the Netherlands). */
export const defaultTaxCode = (codes: TaxCode[], direction: TaxCode['direction']): number | null =>
  codes.filter((c) => c.direction === direction && c.active && c.treatment === 'standard').sort((a, b) => b.rate_bp - a.rate_bp)[0]?.id ?? null

export const blankItem = (codes: TaxCode[]): ItemForm => ({
  kind: 'stock', sku: '', name_nl: '', name_en: '', category: '', unit: 'pc', sales_price_cents: null, purchase_price_cents: null,
  sales_tax_code_id: defaultTaxCode(codes, 'sale'), purchase_tax_code_id: defaultTaxCode(codes, 'purchase'),
  revenue_account_id: 0, cogs_account_id: 0, inventory_account_id: 0, supplier_id: 0, lead_time_days: 7, min_order_qty_milli: 1000,
})

export const itemFormOf = (i: Item): ItemForm => ({
  kind: i.kind, sku: i.sku, name_nl: i.name_nl, name_en: i.name_en, category: i.category, unit: i.unit,
  sales_price_cents: i.sales_price_cents, purchase_price_cents: i.purchase_price_cents,
  sales_tax_code_id: i.sales_tax_code_id, purchase_tax_code_id: i.purchase_tax_code_id,
  revenue_account_id: i.revenue_account_id, cogs_account_id: i.cogs_account_id ?? 0, inventory_account_id: i.inventory_account_id ?? 0,
  supplier_id: i.supplier_id ?? 0, lead_time_days: i.lead_time_days, min_order_qty_milli: i.min_order_qty_milli,
})

/** The form as the API wants it; null while the code or the name is missing or a number is out of range. */
export function itemInput(f: ItemForm): ItemInput | null {
  const sku = f.sku.trim()
  const name_nl = f.name_nl.trim()
  const lead = f.lead_time_days ?? 7
  const min = f.min_order_qty_milli ?? 1000
  if (!sku || !name_nl || !Number.isInteger(lead) || lead < 0 || lead > 365 || min < 1) return null
  const stock = f.kind === 'stock'
  return {
    kind: f.kind, sku, name_nl, name_en: f.name_en.trim() || name_nl, category: f.category.trim(), unit: f.unit,
    sales_price_cents: f.sales_price_cents ?? 0, purchase_price_cents: f.purchase_price_cents ?? 0,
    sales_tax_code_id: f.sales_tax_code_id, purchase_tax_code_id: f.purchase_tax_code_id,
    revenue_account_id: f.revenue_account_id || null,
    // a service has no stock: its cost and stock accounts stay empty
    cogs_account_id: (stock && f.cogs_account_id) || null,
    inventory_account_id: (stock && f.inventory_account_id) || null,
    supplier_id: f.supplier_id || null, lead_time_days: lead, min_order_qty_milli: min,
  }
}
