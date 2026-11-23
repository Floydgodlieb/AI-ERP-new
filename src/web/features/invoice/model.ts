// Logic of the invoice screens that is not JSX: list filters, the editor's form and its conversion to InvoiceInput.
import type { InvoiceDefaults } from '../../../server/routes/invoices'
import { addMonths } from '../../../shared/dates'
import type { InvoiceInput, Item } from '../../../shared/types'

export type Kind = 'sale' | 'purchase'
export const baseRoute = (kind: Kind) => (kind === 'sale' ? '/sales' : '/purchases')
export const listRoute = (kind: Kind) => (kind === 'sale' ? '/sales' : '/purchases?tab=bills')

// ------------------------------------------------------------------ list

export const FILTERS = ['all', 'draft', 'open', 'overdue', 'paid'] as const
export type Filter = (typeof FILTERS)[number]

/** ?filter= wins; ?status=draft is what links from the overview and the inbox use. */
export const filterOf = (p: URLSearchParams): Filter => FILTERS.find((f) => f === p.get('filter')) ?? (p.get('status') === 'draft' ? 'draft' : 'all')

export interface ListState { filter: Filter; text: string; from: string | null; to: string | null; contact_id: number | null }

const BY_FILTER = { all: {}, draft: { status: 'draft' }, open: { open: true }, overdue: { overdue: true }, paid: { status: 'posted' } } as const

/**
 * The query of GET /invoices. "All" and "paid" have no natural bound and the list is not paged, so without a search
 * or a contact they start three months back; the screen shows that date in the "from" field.
 */
export function listQuery(kind: Kind, s: ListState, today: string) {
  const text = s.text.trim()
  const unbounded = (s.filter === 'all' || s.filter === 'paid') && !text && s.contact_id == null
  return { kind, ...BY_FILTER[s.filter], text, from: s.from ?? (unbounded ? addMonths(today, -3) : null), to: s.to, contact_id: s.contact_id }
}

export type Status = 'draft' | 'open' | 'overdue' | 'paid'
export const statusOf = (r: { status: 'draft' | 'posted'; open_fc: number; overdue: boolean }): Status =>
  r.status === 'draft' ? 'draft' : r.open_fc === 0 ? 'paid' : r.overdue ? 'overdue' : 'open'

// ------------------------------------------------------------------ pick-lists

export interface PickOption { id: number; label: string; hint?: string }

/** Options whose label or hint contains every typed word, in their own order, at most `max`. */
export function matchOptions(options: PickOption[], text: string, max = 50): PickOption[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean)
  const out: PickOption[] = []
  for (const o of options) {
    const hay = `${o.label} ${o.hint ?? ''}`.toLowerCase()
    if (words.every((w) => hay.includes(w)) && out.push(o) === max) break
  }
  return out
}

/** Where the list's highlight goes for a key; null = the key is not ours. */
export function moveActive(key: string, active: number, count: number): number | null {
  if (key === 'ArrowDown') return count ? (active + 1) % count : 0
  if (key === 'ArrowUp') return count ? (active - 1 + count) % count : 0
  return null
}

// ------------------------------------------------------------------ editor

export interface LineForm {
  key: number
  item_id: number | null
  description: string
  qty_milli: number | null
  unit_price_fc: number | null
  discount_bp: number
  tax_code_id: number | null
  account_id: number | null // free lines only; a product books on its own account
  unit: Item['unit'] | null
}
export interface DocForm {
  contact_id: number | null
  issue_date: string | null
  due_date: string | null // null = issue date + the contact's payment term
  currency: string | null // null = the contact's currency
  fx_rate_micro: number | null // null = the rate table
  external_ref: string
  notes: string
  document_id: number | null
  po_id: number | null
  lines: LineForm[]
}

let nextKey = 1
export const blankLine = (): LineForm => ({ key: nextKey++, item_id: null, description: '', qty_milli: 1000, unit_price_fc: null, discount_bp: 0, tax_code_id: null, account_id: null, unit: null })
export const blankDoc = (contact_id: number | null = null): DocForm => ({
  contact_id, issue_date: null, due_date: null, currency: null, fx_rate_micro: null, external_ref: '', notes: '', document_id: null, po_id: null, lines: [blankLine()],
})

/** The form of an existing draft: everything is sent back as it is stored. */
export function formOf(v: { invoice: { contact_id: number; issue_date: string; due_date: string; currency: string; fx_rate_micro: number; external_ref: string | null; notes: string | null; document_id: number | null; po_id: number | null }; lines: (Omit<LineForm, 'key' | 'account_id'> & { account_id: number })[] }): DocForm {
  const i = v.invoice
  return {
    contact_id: i.contact_id, issue_date: i.issue_date, due_date: i.due_date, currency: i.currency, fx_rate_micro: i.fx_rate_micro,
    external_ref: i.external_ref ?? '', notes: i.notes ?? '', document_id: i.document_id, po_id: i.po_id,
    lines: v.lines.map((l) => ({
      key: nextKey++, item_id: l.item_id, description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc, discount_bp: l.discount_bp,
      tax_code_id: l.tax_code_id, account_id: l.item_id == null ? l.account_id : null, unit: l.unit,
    })),
  }
}

/** A line nobody has touched: it is not sent and not complained about. */
export const isBlank = (l: LineForm) => l.item_id == null && !l.description.trim() && l.unit_price_fc == null

export type LineGap = 'description' | 'qty' | 'price' | 'tax'
/** The first thing a line still needs, or null when it can be sent. */
export function lineGap(l: LineForm): LineGap | null {
  if (!l.description.trim()) return 'description'
  if (!l.qty_milli) return 'qty'
  if (l.unit_price_fc == null || l.unit_price_fc < 0) return 'price'
  if (l.tax_code_id == null) return 'tax'
  return null
}

export type DocGap = 'contact' | 'date' | 'lines' | 'line'
/** Why the document cannot be previewed or saved yet, or null. */
export function docGap(f: DocForm): DocGap | null {
  if (f.contact_id == null) return 'contact'
  if (!f.issue_date) return 'date'
  const used = f.lines.filter((l) => !isBlank(l))
  if (!used.length) return 'lines'
  return used.some(lineGap) ? 'line' : null
}

/** The API input, plus the keys of the form lines that were sent, in order (the preview answers per line in that order). */
export function toInput(kind: Kind, f: DocForm): { input: InvoiceInput; keys: number[] } | null {
  if (docGap(f)) return null
  const used = f.lines.filter((l) => !isBlank(l))
  return {
    keys: used.map((l) => l.key),
    input: {
      kind, contact_id: f.contact_id!, issue_date: f.issue_date!, due_date: f.due_date, currency: f.currency, fx_rate_micro: f.fx_rate_micro,
      external_ref: f.external_ref.trim() || null, notes: f.notes.trim() || null, document_id: f.document_id, po_id: f.po_id,
      lines: used.map((l) => ({
        item_id: l.item_id, description: l.description.trim(), qty_milli: l.qty_milli!, unit_price_fc: l.unit_price_fc!, discount_bp: l.discount_bp,
        tax_code_id: l.tax_code_id!, account_id: l.item_id == null ? l.account_id : null,
      })),
    },
  }
}

type TaxDefaults = Pick<InvoiceDefaults, 'kind' | 'tax_code_goods_id' | 'tax_code_services_id' | 'tax_codes'>
type ItemTax = Pick<Item, 'kind' | 'sales_tax_code_id' | 'purchase_tax_code_id'>

/**
 * The btw situation a line starts on. The product's own rate (9% on food) only holds in the ordinary domestic
 * situation; for a foreign or reverse-charge contact the situation the server suggests for the contact wins.
 */
export function taxFor(d: TaxDefaults, item: ItemTax | null): number | null {
  const suggested = (item?.kind === 'stock' ? d.tax_code_goods_id : d.tax_code_services_id) ?? d.tax_code_goods_id
  const own = item && (d.kind === 'sale' ? item.sales_tax_code_id : item.purchase_tax_code_id)
  const base = d.tax_codes.find((t) => t.id === suggested)
  const domestic = !base || (base.treatment === 'standard' && base.rate_bp > 0)
  return own != null && domestic && d.tax_codes.some((t) => t.id === own) ? own : suggested
}

/**
 * Fill what the defaults know: the date, and per line the btw situation and (free lines) the account.
 * `retax`: the contact changed, so every line takes the situation of the new contact.
 */
export function withDefaults(f: DocForm, d: TaxDefaults & Pick<InvoiceDefaults, 'issue_date' | 'account_id' | 'accounts'>, items: (ItemTax & { id: number })[], retax: boolean): DocForm {
  return {
    ...f,
    issue_date: f.issue_date ?? d.issue_date,
    lines: f.lines.map((l) => ({
      ...l,
      tax_code_id: retax || l.tax_code_id == null ? taxFor(d, items.find((i) => i.id === l.item_id) ?? null) : l.tax_code_id,
      account_id: l.item_id != null ? null : d.accounts.some((a) => a.id === l.account_id) ? l.account_id : d.account_id,
    })),
  }
}

/** A product was picked on a line. The price list is in the company's currency: a foreign-currency document gets no price. */
export function pickItem(l: LineForm, item: Item, d: TaxDefaults, lang: 'nl' | 'en', inBaseCurrency: boolean): LineForm {
  return {
    ...l, item_id: item.id, description: lang === 'nl' ? item.name_nl : item.name_en, unit: item.unit, account_id: null,
    unit_price_fc: inBaseCurrency ? (d.kind === 'sale' ? item.sales_price_cents : item.purchase_price_cents) : l.unit_price_fc,
    tax_code_id: taxFor(d, item),
  }
}

/** Which field an issue of the country rules belongs to: the contact, or the document as a whole. */
export const issuePlace = (code: string): 'contact' | 'document' => (code.includes('CUSTOMER') ? 'contact' : 'document')
