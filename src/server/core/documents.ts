// Sales invoices and purchase bills: drafts, totals, posting (journal entry + stock) and credit notes.
import type { z } from 'zod'
import { addDays, type ISODate } from '../../shared/dates'
import { DomainError, notFound } from '../../shared/errors'
import { allocate, assertInt, FX_SCALE, lineNet, mulDiv, taxOn, toBase } from '../../shared/money'
import { InvoiceInput, InvoiceProposalPayload, type Contact, type Invoice, type InvoiceLine, type Item, type Origin, type Payment, type StockMove, type TaxCode, type TaxLine } from '../../shared/types'
import { today } from '../clock'
import { all, get, run, tx, type DB } from '../db'
import type { InvoiceIssue } from '../jurisdictions'
import { audit } from './audit'
import { getCompany, packOf } from './company'
import { rateOn } from './fx'
import { stockPlan } from './inventory'
import { accountByRole, controlAccountError, controlOf, exact, nextNumber, postEntry } from './ledger'
import { getContact, getItem } from './masterdata'
import { debit, setOff } from './payments'

export type ResolvedLine = Omit<InvoiceLine, 'id' | 'invoice_id'>
export interface Totals { lines: ResolvedLine[]; taxLines: TaxLine[]; net_fc: number; tax_fc: number; gross_fc: number }

export interface InvoiceRef { id: number; number: string; issue_date: ISODate }
export interface InvoiceDetail {
  invoice: Invoice
  lines: (InvoiceLine & { sku: string | null; unit: Item['unit'] | null })[]
  taxLines: TaxLine[]
  payments: Payment[]
  contact: Contact
  open_fc: number // gross_fc - paid_fc; what is still to be received or paid once the document is posted
  credit_of: InvoiceRef | null // the invoice this credit note credits
  credit_notes: InvoiceRef[] // credit notes on this invoice
}

export interface InvoiceFilter {
  kind?: 'sale' | 'purchase'
  status?: 'draft' | 'posted'
  open?: boolean // posted and not fully settled
  overdue?: boolean // posted, still something to receive or pay, due before today
  contact_id?: number
  text?: string // part of the number, the external reference or the contact name
  from?: ISODate // issue date range, inclusive
  to?: ISODate
}
export type InvoiceListRow = Invoice & { contact_name: string; open_fc: number }

// every partial sum is checked, so a total is exact or refused (RangeError), never a rounded float
const sum = (ns: number[]) => ns.reduce((s, n) => assertInt(s + n), 0)

function taxCodeById(db: DB, id: number): TaxCode {
  const code = get<TaxCode>(db, 'SELECT * FROM tax_codes WHERE id = ?', id)
  if (!code) throw notFound('Tax code')
  return code
}

/** Tax per tax code on the summed base (EN 16931): tax rounded per line would not add up to the printed total. */
function taxLinesOf(db: DB, lines: Pick<InvoiceLine, 'tax_code_id' | 'net_fc'>[]): TaxLine[] {
  const bases = new Map<number, number>()
  for (const l of lines) bases.set(l.tax_code_id, (bases.get(l.tax_code_id) ?? 0) + l.net_fc)
  return [...bases].map(([tax_code_id, base_fc]) => {
    const c = taxCodeById(db, tax_code_id)
    return { tax_code_id, code: c.code, rate_bp: c.rate_bp, base_fc, tax_fc: c.treatment === 'standard' ? taxOn(base_fc, c.rate_bp) : 0 }
  })
}

/**
 * The lines with their net amount and ledger account filled in, the tax per tax code, and the document totals.
 * Throws NOT_FOUND (contact, item, tax code), TAX_CODE_MISMATCH, CONTROL_ACCOUNT, AMOUNT_TOO_LARGE, ACCOUNT_ROLE_MISSING.
 */
export function computeTotals(db: DB, input: z.input<typeof InvoiceInput>): Totals {
  const inv = InvoiceInput.parse(input)
  return exact(() => totalsOf(db, inv))
}

/**
 * computeTotals for an AI proposal, whose contact may not exist yet (approval creates it): without a contact there
 * is no contact default account, everything else is the same. Writes nothing. Throws computeTotals' codes.
 */
export function previewTotals(db: DB, input: z.input<typeof InvoiceProposalPayload>['invoice']): Totals {
  const inv = InvoiceProposalPayload.shape.invoice.parse(input)
  return exact(() => totalsOf(db, inv))
}

function totalsOf(db: DB, inv: Omit<InvoiceInput, 'contact_id'> & { contact_id?: number | null }): Totals {
  const contact = inv.contact_id == null ? null : getContact(db, inv.contact_id)
  const lines = inv.lines.map((l, i): ResolvedLine => {
    const item = l.item_id == null ? null : getItem(db, l.item_id)
    if (taxCodeById(db, l.tax_code_id).direction !== inv.kind)
      throw new DomainError('TAX_CODE_MISMATCH', {
        nl: 'Deze btw-situatie hoort niet bij dit soort factuur',
        en: 'This VAT situation does not belong to this kind of document',
      })
    const account_id = inv.kind === 'sale'
      ? l.account_id ?? item?.revenue_account_id ?? accountByRole(db, 'revenue_default').id
      // a purchased stock item always lands on its stock account, or the stock value and the ledger drift apart
      : item?.kind === 'stock' ? item.inventory_account_id!
      : l.account_id ?? contact?.default_account_id ?? accountByRole(db, 'expense_default').id
    // a line books revenue or costs; the stock account of a purchased stock item is the one exception
    if (!(inv.kind === 'purchase' && item?.kind === 'stock') && controlOf(db, account_id)) throw controlAccountError()
    return {
      line_no: i + 1, item_id: item?.id ?? null, description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc,
      discount_bp: l.discount_bp, tax_code_id: l.tax_code_id, account_id, net_fc: lineNet(l.qty_milli, l.unit_price_fc, l.discount_bp),
    }
  })
  const taxLines = taxLinesOf(db, lines)
  const net_fc = sum(lines.map((l) => l.net_fc))
  const tax_fc = sum(taxLines.map((t) => t.tax_fc))
  return { lines, taxLines, net_fc, tax_fc, gross_fc: sum([net_fc, tax_fc]) }
}

function draftOf(db: DB, id: number): Invoice {
  const inv = get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', id)
  if (!inv) throw notFound('Invoice')
  if (inv.status !== 'draft')
    throw new DomainError('DOCUMENT_IMMUTABLE', {
      nl: 'Geboekte facturen kunnen niet worden gewijzigd; maak een creditfactuur',
      en: 'Posted documents cannot be changed; create a credit note',
    }, 409)
  return inv
}

const HEADER = ['kind', 'contact_id', 'issue_date', 'due_date', 'currency', 'fx_rate_micro', 'external_ref', 'notes', 'document_id', 'po_id', 'net_fc', 'tax_fc', 'gross_fc'] as const

/** Insert a draft (id null) or replace one; returns its id. */
function write(db: DB, id: number | null, input: z.input<typeof InvoiceInput>, origin: Origin, creditOfId: number | null = null): number {
  const inv = InvoiceInput.parse(input)
  if (id != null) draftOf(db, id)
  const contact = getContact(db, inv.contact_id)
  const totals = computeTotals(db, inv)
  const currency = inv.currency ?? contact.currency
  const due = inv.due_date ?? addDays(inv.issue_date, contact.payment_terms_days)
  // posting the document marks the order received
  if (inv.po_id != null && (inv.kind !== 'purchase' || get<{ supplier_id: number }>(db, 'SELECT supplier_id FROM purchase_orders WHERE id = ?', inv.po_id)?.supplier_id !== contact.id))
    throw new DomainError('PO_LINK_INVALID', { nl: 'Een bestelling hoort bij een inkoopfactuur van dezelfde leverancier', en: 'A purchase order belongs to a purchase bill from the same supplier' })
  if (due < inv.issue_date)
    throw new DomainError('INVALID_DUE_DATE', { nl: 'De vervaldatum ligt voor de factuurdatum', en: 'The due date is before the invoice date' })
  if (inv.kind === 'purchase' && inv.external_ref
    && get(db, "SELECT 1 FROM invoices WHERE kind = 'purchase' AND contact_id = ? AND lower(external_ref) = lower(?) AND id IS NOT ?", contact.id, inv.external_ref, id))
    throw new DomainError('DUPLICATE_SUPPLIER_REF', {
      nl: `Factuur ${inv.external_ref} van ${contact.name} is al ingevoerd`,
      en: `Invoice ${inv.external_ref} from ${contact.name} has already been entered`,
    }, 409)
  const fx = currency === getCompany(db).base_currency ? FX_SCALE : inv.fx_rate_micro ?? rateOn(db, currency, inv.issue_date)
  const values = [inv.kind, contact.id, inv.issue_date, due, currency, fx, inv.external_ref, inv.notes, inv.document_id ?? null, inv.po_id ?? null,
    totals.net_fc, totals.tax_fc, totals.gross_fc]
  if (id == null)
    id = run(db, `INSERT INTO invoices(${HEADER.join(', ')}, origin, credit_of_id) VALUES (${HEADER.map(() => '?').join(', ')}, ?, ?)`, ...values, origin, creditOfId)
  else {
    run(db, `UPDATE invoices SET ${HEADER.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...values, id)
    run(db, 'DELETE FROM invoice_lines WHERE invoice_id = ?', id)
  }
  for (const l of totals.lines)
    run(db, `INSERT INTO invoice_lines(invoice_id, line_no, item_id, description, qty_milli, unit_price_fc, discount_bp, tax_code_id, account_id, net_fc)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, l.line_no, l.item_id, l.description, l.qty_milli, l.unit_price_fc, l.discount_bp, l.tax_code_id, l.account_id, l.net_fc)
  return id
}

/**
 * A draft sales invoice or purchase bill. Defaults: currency of the contact, due date from its payment terms,
 * exchange rate of the issue date. Throws computeTotals' codes, INVALID_DUE_DATE, PO_LINK_INVALID, DUPLICATE_SUPPLIER_REF, FX_RATE_MISSING.
 */
export function createInvoice(db: DB, input: z.input<typeof InvoiceInput>, origin: Origin = 'user'): InvoiceDetail {
  return tx(db, () => {
    const id = write(db, null, input, origin)
    audit(db, origin, 'invoice.create', 'invoice', id)
    return getInvoice(db, id)
  })
}

/** Replace a draft with new input. Throws NOT_FOUND, DOCUMENT_IMMUTABLE (posted) + createInvoice's codes. */
export function updateInvoice(db: DB, id: number, input: z.input<typeof InvoiceInput>, origin: Origin = 'user'): InvoiceDetail {
  return tx(db, () => {
    write(db, id, input, origin)
    audit(db, origin, 'invoice.update', 'invoice', id)
    return getInvoice(db, id)
  })
}

/** Throw a draft away. Throws NOT_FOUND, DOCUMENT_IMMUTABLE (posted). */
export function deleteInvoice(db: DB, id: number, origin: Origin = 'user'): void {
  tx(db, () => {
    draftOf(db, id)
    // lines first: the cascade would run their trigger after the invoice is gone, and that trigger then refuses
    run(db, 'DELETE FROM invoice_lines WHERE invoice_id = ?', id)
    run(db, 'DELETE FROM invoices WHERE id = ?', id)
    audit(db, origin, 'invoice.delete', 'invoice', id)
  })
}

export function getInvoice(db: DB, id: number): InvoiceDetail {
  const invoice = get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', id)
  if (!invoice) throw notFound('Invoice')
  const lines = all<InvoiceDetail['lines'][number]>(db,
    'SELECT l.*, i.sku, i.unit FROM invoice_lines l LEFT JOIN items i ON i.id = l.item_id WHERE l.invoice_id = ? ORDER BY l.line_no', id)
  return {
    invoice, lines, taxLines: taxLinesOf(db, lines),
    payments: all<Payment>(db, 'SELECT * FROM payments WHERE invoice_id = ? ORDER BY id', id),
    contact: getContact(db, invoice.contact_id),
    open_fc: invoice.gross_fc - invoice.paid_fc,
    credit_of: get<InvoiceRef>(db, 'SELECT id, number, issue_date FROM invoices WHERE id = ?', invoice.credit_of_id) ?? null,
    credit_notes: all<InvoiceRef>(db, 'SELECT id, number, issue_date FROM invoices WHERE credit_of_id = ? ORDER BY id', id),
  }
}

/** Newest first. Every filter is optional; they are combined with AND. */
export function listInvoices(db: DB, filter: InvoiceFilter = {}): InvoiceListRow[] {
  const where: string[] = []
  const params: (string | number)[] = []
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql)
    params.push(...values)
  }
  if (filter.kind) add('i.kind = ?', filter.kind)
  if (filter.status) add('i.status = ?', filter.status)
  if (filter.open) add("i.status = 'posted' AND i.gross_fc <> i.paid_fc")
  if (filter.overdue) add("i.status = 'posted' AND i.gross_fc > i.paid_fc AND i.due_date < ?", today())
  if (filter.contact_id != null) add('i.contact_id = ?', filter.contact_id)
  if (filter.text?.trim()) {
    const like = `%${filter.text.trim()}%`
    add('(i.number LIKE ? OR i.external_ref LIKE ? OR c.name LIKE ?)', like, like, like)
  }
  if (filter.from) add('i.issue_date >= ?', filter.from)
  if (filter.to) add('i.issue_date <= ?', filter.to)
  return all<InvoiceListRow>(db, `SELECT i.*, c.name AS contact_name, i.gross_fc - i.paid_fc AS open_fc
      FROM invoices i JOIN contacts c ON c.id = i.contact_id
     ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY i.issue_date DESC, i.id DESC`, ...params)
}

/** What the country pack has to say about a document. Errors block posting, warnings do not. */
export function invoiceIssues(db: DB, id: number): InvoiceIssue[] {
  const { invoice, contact, taxLines } = getInvoice(db, id)
  return packOf(db).invoiceIssues({ kind: invoice.kind, company: getCompany(db), contact, taxCodes: taxLines.map((t) => taxCodeById(db, t.tax_code_id)) })
}

/**
 * Base-currency value per line, adding up to `total` exactly. Lines against the sign of the document (a discount
 * line on an invoice) are converted one by one, because allocate() only splits amounts of one sign.
 */
function baseNets(total: number, nets: number[], rateMicro: number): number[] {
  const against = (n: number) => (total < 0 ? n > 0 : n < 0)
  const converted = nets.map((n) => (against(n) ? toBase(n, rateMicro) : 0))
  const rest = allocate(total - sum(converted), nets.map((n) => (against(n) ? 0 : n)))
  return nets.map((_, i) => converted[i] + rest[i])
}

/** Number the draft, book it and move its stock. No audit row: the public callers write theirs. */
function post(db: DB, id: number, origin: Origin): void {
  exact(() => book(db, id, origin))
}

function book(db: DB, id: number, origin: Origin): void {
  const inv = draftOf(db, id)
  const issues = invoiceIssues(db, id)
  const blocking = issues.find((i) => i.severity === 'error')
  if (blocking) throw new DomainError(blocking.code, blocking.text, 422, issues)
  const contact = getContact(db, inv.contact_id)
  const lines = all<InvoiceLine>(db, 'SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY line_no', id)
  const sale = inv.kind === 'sale'
  // the draft may be older than a change to an item or to the chart: settle the line accounts again, as computeTotals does
  for (const l of lines) {
    const item = l.item_id == null ? null : getItem(db, l.item_id)
    const stock = !sale && item?.kind === 'stock'
    const account = stock ? item.inventory_account_id! : l.account_id
    if (!stock && controlOf(db, account)) throw controlAccountError()
    if (account !== l.account_id) run(db, 'UPDATE invoice_lines SET account_id = ? WHERE id = ?', (l.account_id = account), l.id)
  }
  const side = sale ? 1 : -1 // a sale debits the customer, a bill credits the supplier; negative amounts flip by themselves
  const year = Number(inv.issue_date.slice(0, 4))
  const seq = String(nextNumber(db, inv.kind, year)).padStart(4, '0')
  const number = sale ? `${year}-${seq}` : `INK-${year}-${seq}`
  const foreign = inv.currency !== getCompany(db).base_currency

  const taxes = taxLinesOf(db, lines).map((t) => ({ code: taxCodeById(db, t.tax_code_id), cents: toBase(t.tax_fc, inv.fx_rate_micro) }))
  const gross = toBase(inv.gross_fc, inv.fx_rate_micro)
  const tax = sum(taxes.map((t) => t.cents))
  const nets = baseNets(gross - tax, lines.map((l) => l.net_fc), inv.fx_rate_micro)

  const entry = [debit(accountByRole(db, sale ? 'ar' : 'ap').id, side * gross,
    { contact_id: contact.id, ...(foreign ? { currency: inv.currency, amount_fc: side * inv.gross_fc } : {}) })]
  lines.forEach((l, i) => entry.push(debit(l.account_id, -side * nets[i],
    { contact_id: contact.id, item_id: l.item_id, tax_code_id: l.tax_code_id, tax_kind: 'base', memo: l.description })))
  for (const { code, cents } of taxes) {
    if (code.treatment === 'standard') entry.push(debit(code.tax_account_id!, -side * cents, { tax_code_id: code.id, tax_kind: sale ? 'tax' : 'deduct' }))
    else if (!sale && code.treatment === 'reverse_charge') {
      // the buyer accounts for the tax: owed and deductible at once, and no part of what the supplier is paid
      const selfAssessed = taxOn(sum(nets.filter((_, i) => lines[i].tax_code_id === code.id)), code.rate_bp)
      entry.push(debit(code.tax_account_id!, selfAssessed, { tax_code_id: code.id, tax_kind: 'deduct' }),
        debit(code.rc_account_id!, -selfAssessed, { tax_code_id: code.id, tax_kind: 'tax' }))
    }
  }

  const stock = stockPlan(db)
  lines.forEach((l, i) => {
    const item = l.item_id == null ? null : getItem(db, l.item_id)
    if (item?.kind !== 'stock') return
    const qty = Math.abs(l.qty_milli)
    const tag = { item_id: item.id }
    if (sale) {
      let cost: number // + goods leave, - goods come back
      if (l.qty_milli > 0) cost = stock.issue(item.id, qty, 'sale', l.id)
      else {
        // a return comes back at what it left for, so the cost of sales of the credited invoice is undone exactly
        const sold = get<StockMove>(db, 'SELECT m.* FROM stock_moves m JOIN invoice_lines o ON o.id = m.invoice_line_id WHERE o.invoice_id = ? AND o.line_no = ?',
          inv.credit_of_id, l.line_no)
        if (!sold)
          throw new DomainError('STOCK_RETURN_NEEDS_INVOICE', {
            nl: 'Voorraad terugnemen kan alleen met een creditfactuur op de oorspronkelijke factuur',
            en: 'Stock can only be taken back with a credit note on the original invoice',
          })
        cost = -mulDiv(qty, sold.value_cents, sold.qty_milli)
        stock.receive(item.id, qty, -cost, 'sale_return', l.id)
      }
      entry.push(debit(item.cogs_account_id!, cost, tag), debit(item.inventory_account_id!, -cost, tag))
    } else if (l.qty_milli > 0) stock.receive(item.id, qty, nets[i], 'purchase', l.id)
    else {
      // the line above took the credited amount off stock; the goods leave at the average, the rest is a price difference
      const gain = -nets[i] - stock.issue(item.id, qty, 'purchase_return', l.id)
      entry.push(debit(item.inventory_account_id!, gain, tag), debit(accountByRole(db, 'price_variance').id, -gain, tag))
    }
  })

  const entryId = postEntry(db, { date: inv.issue_date, description: `${number} ${contact.name}`, source_type: 'invoice', source_id: id, origin, lines: entry })
  stock.write(inv.issue_date, entryId)
  // posted_at is a wall-clock audit stamp, not a business date
  run(db, "UPDATE invoices SET status = 'posted', number = ?, net_cents = ?, tax_cents = ?, gross_cents = ?, journal_entry_id = ?, posted_at = ? WHERE id = ?",
    number, gross - tax, tax, gross, entryId, new Date().toISOString(), id)
  if (inv.po_id != null) run(db, "UPDATE purchase_orders SET status = 'received' WHERE id = ? AND status <> 'cancelled'", inv.po_id)
}

/**
 * Make a draft final: number it ('2026-0001' / 'INK-2026-0001', per year of the issue date), convert to base currency,
 * post the entry on the issue date and move stock. Throws NOT_FOUND, DOCUMENT_IMMUTABLE (already posted), the code of
 * the first blocking pack issue (details = all issues), INSUFFICIENT_STOCK, STOCK_RETURN_NEEDS_INVOICE, AMOUNT_TOO_LARGE + postEntry's codes.
 */
export function postInvoice(db: DB, id: number, origin: Origin = 'user'): InvoiceDetail {
  return tx(db, () => {
    post(db, id, origin)
    audit(db, origin, 'invoice.post', 'invoice', id)
    return getInvoice(db, id)
  })
}

/**
 * Credit a posted invoice in full: a posted copy with negated quantities at the original exchange rate, set off
 * against whatever the original still has open. Returns the credit note. Throws NOT_FOUND, NOT_CREDITABLE (a draft
 * or a credit note), ALREADY_CREDITED + postInvoice's codes.
 * shortcut: full credit only; partial credits need per-line credited-quantity tracking.
 */
export function creditInvoice(db: DB, id: number, date: ISODate = today(), origin: Origin = 'user'): InvoiceDetail {
  return tx(db, () => {
    const { invoice: orig, lines } = getInvoice(db, id)
    if (orig.status !== 'posted' || orig.credit_of_id != null)
      throw new DomainError('NOT_CREDITABLE', { nl: 'Alleen een geboekte factuur kan worden gecrediteerd', en: 'Only a posted invoice can be credited' }, 409)
    if (get(db, 'SELECT 1 FROM invoices WHERE credit_of_id = ?', id))
      throw new DomainError('ALREADY_CREDITED', { nl: 'Deze factuur is al gecrediteerd', en: 'This invoice has already been credited' }, 409)
    const creditId = write(db, null, {
      kind: orig.kind, contact_id: orig.contact_id, issue_date: date, due_date: date, currency: orig.currency, fx_rate_micro: orig.fx_rate_micro,
      lines: lines.map((l) => ({ ...l, qty_milli: -l.qty_milli })),
    }, origin, id)
    post(db, creditId, origin)
    setOff(db, id, creditId, date)
    audit(db, origin, 'invoice.credit', 'invoice', creditId, { credit_of_id: id })
    return getInvoice(db, creditId)
  })
}
