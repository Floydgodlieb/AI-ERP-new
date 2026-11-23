// Sales invoices and purchase bills over HTTP: one model, told apart by invoices.kind. Mounted at /api/invoices.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { addDays, type ISODate } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import { toBase } from '../../shared/money'
import { InvoiceInput, PaymentInput, type Account, type PurchaseOrder, type TaxCode } from '../../shared/types'
import type { Ctx } from '../app'
import { notAfterToday, today } from '../clock'
import { getCompany, packOf } from '../core/company'
import {
  computeTotals, createInvoice, creditInvoice, deleteInvoice, getInvoice, invoiceIssues, listInvoices, postInvoice, updateInvoice,
  type InvoiceDetail, type InvoiceListRow, type Totals,
} from '../core/documents'
import { rateOn } from '../core/fx'
import { accountByRole, controlOf } from '../core/ledger'
import { getContact, getItem, listAccounts, listTaxCodes } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { getPurchaseOrder } from '../core/purchasing'
import { all, get, type DB } from '../db'
import { buildUbl, validateUbl } from '../einvoice/ubl'
import { usualAccount, type AccountFact } from '../insights/knowledge'
import type { InvoiceIssue } from '../jurisdictions'

/** `open_cents`: what the ledger still carries for it in base currency (0 for a draft). `overdue`: posted, something to receive or pay, due before today. */
export type InvoiceRow = InvoiceListRow & { open_cents: number; overdue: boolean }
export interface InvoiceList {
  rows: InvoiceRow[]
  // base currency, over exactly these rows; a draft counts in gross at its own rate. Without `kind` sales and bills are added together.
  totals: { count: number; gross_cents: number; open_cents: number; overdue_cents: number }
}
export interface InvoiceView extends InvoiceDetail {
  issues: InvoiceIssue[] // the country rules: an error blocks posting, a warning does not
  journal_entry_id: number | null // drill-down: GET /api/ledger/entries/:id
  source_document: { id: number; filename: string } | null // the file in the inbox this document was read from
  prepared_by: { proposal_id: number; engine: string; decided_at: string | null } | null // set when it came from an approved proposal
  purchase_order: PurchaseOrder | null // bills only
}
export interface InvoicePreview extends Totals { currency: string; due_date: ISODate; issues: InvoiceIssue[] }
export interface InvoiceDefaults {
  kind: 'sale' | 'purchase'
  contact_id: number | null
  issue_date: ISODate
  due_date: ISODate
  payment_terms_days: number
  currency: string
  fx_rate_micro: number | null // null: no rate is known for this currency, the user has to give one
  tax_code_goods_id: number | null // the contact's own default, else the country rules for this contact
  tax_code_services_id: number | null
  account_id: number // what a line without a product starts on
  usual_account: AccountFact | null // what history says about this contact, with the sentence that explains it
  tax_codes: TaxCode[] // the pick-lists for this kind of document
  accounts: Account[]
}

const Id = z.coerce.number().int().positive()
const flag = z.enum(['true', 'false']).transform((v) => v === 'true')
const kind = z.enum(['sale', 'purchase'])
const ListQuery = z.object({
  kind: kind.optional(), status: z.enum(['draft', 'posted']).optional(), open: flag.optional(), overdue: flag.optional(),
  contact_id: Id.optional(), text: z.string().optional(), from: z.iso.date().optional(), to: z.iso.date().optional(),
})
const DefaultsQuery = z.object({ kind, contact_id: Id.optional() })
const UblQuery = z.object({ profile: z.enum(['peppol', 'nlcius']).optional() })
const Credit = z.object({ date: z.iso.date().optional() })
// everything has a default: today, the whole open amount, the first bank account
const Pay = PaymentInput.omit({ invoice_id: true }).partial()

const id = (c: Context) => Id.parse(c.req.param('id'))
/** A body in which everything is optional may also be left out. */
const optionalJson = async (c: Context): Promise<unknown> => JSON.parse((await c.req.text()) || '{}')

function list(db: DB, filter: z.infer<typeof ListQuery>): InvoiceList {
  const paid = new Map(all<{ invoice_id: number; cents: number }>(db, 'SELECT invoice_id, SUM(amount_cents) AS cents FROM payments GROUP BY invoice_id').map((p) => [p.invoice_id, p.cents]))
  const rows = listInvoices(db, filter).map((r): InvoiceRow => ({
    ...r,
    open_cents: r.status === 'posted' ? r.gross_cents - (paid.get(r.id) ?? 0) : 0,
    overdue: r.status === 'posted' && r.open_fc > 0 && r.due_date < today(),
  }))
  const sum = (of: (r: InvoiceRow) => number) => rows.reduce((s, r) => s + of(r), 0)
  return {
    rows,
    totals: {
      count: rows.length,
      gross_cents: sum((r) => (r.status === 'posted' ? r.gross_cents : toBase(r.gross_fc, r.fx_rate_micro))),
      open_cents: sum((r) => r.open_cents),
      overdue_cents: sum((r) => (r.overdue ? r.open_cents : 0)),
    },
  }
}

function view(db: DB, invoiceId: number): InvoiceView {
  const detail = getInvoice(db, invoiceId)
  const { document_id, po_id, journal_entry_id } = detail.invoice
  return {
    ...detail,
    issues: invoiceIssues(db, invoiceId),
    journal_entry_id,
    source_document: get<{ id: number; filename: string }>(db, 'SELECT id, filename FROM documents WHERE id = ?', document_id) ?? null,
    prepared_by: get<NonNullable<InvoiceView['prepared_by']>>(db,
      "SELECT id AS proposal_id, engine, decided_at FROM proposals WHERE result_type = 'invoice' AND result_id = ?", invoiceId) ?? null,
    purchase_order: po_id == null ? null : getPurchaseOrder(db, po_id).order,
  }
}

function preview(db: DB, input: InvoiceInput): InvoicePreview {
  const totals = computeTotals(db, input)
  const contact = getContact(db, input.contact_id)
  const codes = listTaxCodes(db)
  return {
    ...totals,
    currency: input.currency ?? contact.currency,
    due_date: input.due_date ?? addDays(input.issue_date, contact.payment_terms_days),
    issues: packOf(db).invoiceIssues({ kind: input.kind, company: getCompany(db), contact, taxCodes: totals.taxLines.map((t) => codes.find((k) => k.id === t.tax_code_id)!) }),
  }
}

function defaults(db: DB, { kind, contact_id }: z.infer<typeof DefaultsQuery>): InvoiceDefaults {
  const company = getCompany(db)
  // no contact chosen yet: start as for a new contact in the company's own country
  const contact = contact_id != null ? getContact(db, contact_id)
    : { id: null, country: company.country, vat_id: null, currency: company.base_currency, payment_terms_days: 30, default_tax_code_id: null, default_account_id: null }
  const tax_codes = listTaxCodes(db).filter((t) => t.direction === kind && t.active)
  // a line books revenue or costs (or something bought to keep); control accounts take no line
  const accounts = listAccounts(db).filter((a) => a.active && !controlOf(db, a.id)
    && (kind === 'sale' ? a.type === 'revenue' : a.type === 'expense' || a.grp === 'fixed_assets' || a.grp === 'other_assets'))
  const listed = (accountId: number | null | undefined) => accounts.find((a) => a.id === accountId)?.id
  const suggested = (goods: boolean) => tax_codes.find((t) => t.id === contact.default_tax_code_id)?.id
    ?? tax_codes.find((t) => t.code === packOf(db).suggestTaxCode({ direction: kind, country: contact.country, hasVatId: !!contact.vat_id, goods }))?.id ?? null
  const usual = contact.id == null ? null : usualAccount(db, contact.id, kind)
  let fx_rate_micro: number | null = null
  try {
    fx_rate_micro = rateOn(db, contact.currency, today())
  } catch (e) {
    if (!(e instanceof DomainError && e.code === 'FX_RATE_MISSING')) throw e
  }
  return {
    kind, contact_id: contact.id, issue_date: today(), due_date: addDays(today(), contact.payment_terms_days), payment_terms_days: contact.payment_terms_days,
    currency: contact.currency, fx_rate_micro,
    tax_code_goods_id: suggested(true), tax_code_services_id: suggested(false),
    // what the user set on the contact, then what history shows, then the general account: the order computeTotals books in
    account_id: (kind === 'purchase' ? listed(contact.default_account_id) : undefined) ?? listed(usual?.account_id)
      ?? accountByRole(db, kind === 'sale' ? 'revenue_default' : 'expense_default').id,
    usual_account: usual, tax_codes, accounts,
  }
}

function ubl(db: DB, invoiceId: number, profile?: 'peppol' | 'nlcius'): { xml: string; filename: string } {
  const d = getInvoice(db, invoiceId)
  const seller = getCompany(db)
  const name = d.contact.country === seller.country ? 'name_nl' : 'name_en'
  // buildUbl refuses a bill and a draft itself (EINVOICE_INVALID), and names everything that is missing at once
  const xml = buildUbl({
    invoice: d.invoice, taxLines: d.taxLines, taxCodes: listTaxCodes(db), seller, buyer: d.contact, credit_of: d.credit_of,
    lines: d.lines.map((l) => ({ ...l, item_name: l.item_id == null ? null : getItem(db, l.item_id)[name] })),
  }, profile)
  const problems = validateUbl(xml)
  if (problems.length)
    throw new DomainError('EINVOICE_INVALID', { nl: 'De e-factuur kan niet worden gemaakt: de controle vond fouten', en: 'The e-invoice cannot be made: the check found errors' }, 422, problems)
  return { xml, filename: `${d.invoice.number}.xml` }
}

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/', (c) => c.json(list(ctx.db, ListQuery.parse(c.req.query()))))
  // before /:id, or "defaults" would be read as an id
  app.get('/defaults', (c) => c.json(defaults(ctx.db, DefaultsQuery.parse(c.req.query()))))
  app.post('/preview', async (c) => c.json(preview(ctx.db, InvoiceInput.parse(await c.req.json()))))

  app.get('/:id', (c) => c.json(view(ctx.db, id(c))))
  app.get('/:id/ubl', (c) => {
    const { xml, filename } = ubl(ctx.db, id(c), UblQuery.parse(c.req.query()).profile)
    return c.body(xml, 200, { 'Content-Type': 'application/xml; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"` })
  })

  app.post('/', async (c) => c.json(view(ctx.db, createInvoice(ctx.db, InvoiceInput.parse(await c.req.json())).invoice.id), 201))
  app.put('/:id', async (c) => c.json(view(ctx.db, updateInvoice(ctx.db, id(c), InvoiceInput.parse(await c.req.json())).invoice.id)))
  app.delete('/:id', (c) => {
    deleteInvoice(ctx.db, id(c))
    return c.json({ ok: true })
  })

  app.post('/:id/post', (c) => c.json(view(ctx.db, postInvoice(ctx.db, id(c)).invoice.id)))
  // answers with the credit note
  app.post('/:id/credit', async (c) => c.json(view(ctx.db, creditInvoice(ctx.db, id(c), Credit.parse(await optionalJson(c)).date).invoice.id), 201))
  // "mark as paid" without a bank line; answers with the invoice as it is now
  app.post('/:id/payments', async (c) => {
    const p = Pay.parse(await optionalJson(c))
    recordPayment(ctx.db, {
      // nothing open: any amount is too much, and the core says so (OVERPAYMENT) instead of the input check tripping over zero
      invoice_id: id(c), date: notAfterToday(p.date ?? today()), amount_fc: p.amount_fc ?? (getInvoice(ctx.db, id(c)).open_fc || 1), amount_cents: p.amount_cents,
      bank_account_id: p.bank_account_id ?? get<{ id: number }>(ctx.db, 'SELECT id FROM bank_accounts ORDER BY id LIMIT 1')?.id as number,
    })
    return c.json(view(ctx.db, id(c)), 201)
  })

  return app
}
