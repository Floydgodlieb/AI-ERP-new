// The inbox over HTTP: the documents that were dropped in, and the proposals that wait for one approval.
// Mounted at /api/ai. Everything a screen shows is resolved here (names next to ids, totals, the sentence on the
// approve button), with the core's own arithmetic, so the web holds no accounting logic.
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { DomainError, notFound, toDomainError } from '../../shared/errors'
import { formatMoney, lineNet } from '../../shared/money'
import {
  PROPOSAL_KINDS,
  type Account, type AiSettings, type BankReconcileInput, type BankTransaction, type ContactInput, type DocumentRow, type InvoiceProposalPayload, type Item,
  type JournalInput, type L10n, type PurchaseOrderInput, type ReminderPayload, type TaxCode, type TaxLine,
} from '../../shared/types'
import type { Certainty } from '../ai/checks'
import { CommandPicks, runCommand, type CommandResult } from '../ai/command'
import { aiStatus, type AiStatus } from '../ai/engine'
import {
  MAX_UPLOAD_BYTES, certaintyOf, documentBytes, documentNote, documentProgress, enqueueDocument, getDocument, ingestDocument, listDocuments, proposalOfDocument,
  queueLength, type Progress,
} from '../ai/pipeline'
import type { Ctx } from '../app'
import { getCompany } from '../core/company'
import { previewTotals, type Totals } from '../core/documents'
import { listAccounts, listTaxCodes } from '../core/masterdata'
import { approveProposal, getProposal, listProposals, rejectProposal, type Proposal } from '../core/proposals'
import { get, getSetting, tx, type DB } from '../db'

// ------------------------------------------------------------------ response types

/** A document in the inbox. `note` says why there is nothing to approve (duplicate, unreadable, not an invoice). */
export type DocumentView = Omit<DocumentRow, 'text' | 'path' | 'error'> & { note: L10n | null; proposal_id: number | null; progress: Progress }
export type DocumentDetail = DocumentView & { text: string | null } // text: what was read from the file
export type UploadedDocument = DocumentView & { existing: boolean } // existing: this exact file was dropped before

type AccountRef = Pick<Account, 'id' | 'code' | 'name_nl' | 'name_en'>
type TaxCodeRef = Pick<TaxCode, 'id' | 'code' | 'name_nl' | 'name_en' | 'rate_bp'>
type ItemRef = Pick<Item, 'id' | 'sku' | 'name_nl' | 'name_en'>
interface Named { id: number; name: string }

/** A bill or sales-invoice proposal as the draft it would become. Amounts are null when `problem` says why they cannot be computed. */
export interface InvoiceDisplay {
  type: 'invoice'
  contact: { id: number | null; name: string; is_new: boolean } | null // is_new: approval creates this contact; null: still to choose
  currency: string
  issue_date: string
  due_date: string | null // null: the contact's payment term decides
  external_ref: string | null
  lines: {
    description: string; qty_milli: number; unit_price_fc: number; discount_bp: number; net_fc: number | null
    item: ItemRef | null; account: AccountRef | null; tax_code: TaxCodeRef | null
  }[]
  tax_lines: (TaxLine & { name_nl: string; name_en: string })[]
  net_fc: number | null
  tax_fc: number | null
  gross_fc: number | null
  problem: L10n | null
}
export type ProposalDisplay =
  | InvoiceDisplay
  | {
    type: 'bank_match'
    bank_tx: Pick<BankTransaction, 'id' | 'date' | 'amount_cents' | 'counterparty_name' | 'description'> | null
    allocations: { amount_cents: number; invoice: { id: number; number: string | null; contact_name: string } | null; account: AccountRef | null }[]
  }
  | { type: 'purchase_order'; supplier: Named | null; currency: string; lines: { item: ItemRef | null; qty_milli: number; unit_price_fc: number; net_fc: number }[]; total_fc: number }
  | { type: 'journal'; date: string; description: string; lines: { account: AccountRef | null; debit_cents: number; credit_cents: number; memo: string | null }[]; total_cents: number }
  | { type: 'contact'; name: string }
  | { type: 'reminder'; contact: Named | null; invoices: { id: number; number: string | null }[] }

export interface ProposalView extends Omit<Proposal, 'title_nl' | 'title_en'> {
  title: L10n
  certainty: Certainty // zeker / controleer / onzeker, from the checks in `evidence`
  display: ProposalDisplay | null // the payload with names and totals; null: the stored payload can no longer be read
  consequence: L10n // what the approve button does, in one sentence
  document: Pick<DocumentRow, 'id' | 'filename' | 'mime'> | null // the source, shown next to the draft (GET /documents/:id/file)
  result: { type: string; id: number | null; href: string | null; label: L10n } | null // what approval made, with its in-app link
}
export interface ApproveAllResult { approved: ProposalView[]; skipped: { id: number; title: L10n; reason: L10n }[] }
export type AiStatusView = AiStatus & { queue: number } // queue: documents waiting or being read
/** What the command bar gets back. A draft comes with its proposal as the inbox shows it, so it can be approved on the spot. */
export type CommandResponse = CommandResult & { proposal?: ProposalView }

// ------------------------------------------------------------------ input

const Id = z.coerce.number().int().positive()
const blank = <T extends z.ZodType>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional()) // "?status=" means no filter
const DocumentQuery = z.object({ status: blank(z.enum(['new', 'processed', 'failed'])) })
const ProposalQuery = z.object({ status: blank(z.enum(['pending', 'approved', 'rejected', 'superseded'])), kind: blank(z.enum(PROPOSAL_KINDS)) })
// strict: an edited payload sent under another name must not approve the unedited one
const ApproveBody = z.strictObject({ payload: z.unknown().optional() })
const ApproveAllBody = z.strictObject({ kind: z.enum(PROPOSAL_KINDS).optional() })
const CommandBody = z.strictObject({ text: z.string().trim().min(1).max(500), lang: z.enum(['nl', 'en']).default('nl'), picks: CommandPicks.optional() })
/** A JSON body that may be left out. Text that is not JSON is refused (SyntaxError -> 400), never read as "nothing". */
const jsonBody = async (c: Context): Promise<unknown> => {
  const text = await c.req.text()
  return text.trim() ? JSON.parse(text) : {}
}

const MAX_REQUEST_BYTES = 8 * MAX_UPLOAD_BYTES // several files in one drop; more than this goes in a second drop
const TOO_LARGE = new DomainError('FILE_TOO_LARGE', { nl: 'Dit is te veel in één keer: maximaal 15 MB per bestand en 120 MB per keer', en: 'This is too much at once: at most 15 MB per file and 120 MB per drop' }, 400)

// what a browser may show in place; everything else (e-mail, XML, HTML, SVG) goes out as plain text, so nothing in it can run
const INLINE: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

// ------------------------------------------------------------------ documents

const documentView = (db: DB, d: DocumentRow): DocumentView => {
  const { text: _text, path: _path, error: _error, ...row } = d
  return { ...row, note: documentNote(d), proposal_id: proposalOfDocument(db, d.id), progress: documentProgress(db, d) }
}

// ------------------------------------------------------------------ proposals

const both = (f: (nl: boolean) => string): L10n => ({ nl: f(true), en: f(false) })
const moneyIn = (currency: string) => (cents: number, nl: boolean) => formatMoney(cents, currency, nl ? 'nl-NL' : 'en-GB')
const cannot = (why: L10n): L10n => ({ nl: `Dit voorstel kan zo niet worden goedgekeurd: ${why.nl}`, en: `This proposal cannot be approved as it is: ${why.en}` })
const stop = (s: string) => (s.endsWith('.') ? s : `${s}.`) // a name like 'Van Dijk B.V.' already ends the sentence
const UNREADABLE: L10n = { nl: 'het voorstel kan niet meer worden gelezen', en: 'the proposal can no longer be read' }

/** Names for the ids in a payload. Accounts and tax codes are read once per request. */
function lookup(db: DB) {
  const accounts = new Map(listAccounts(db).map((a): [number, AccountRef] => [a.id, { id: a.id, code: a.code, name_nl: a.name_nl, name_en: a.name_en }]))
  const taxCodes = new Map(listTaxCodes(db).map((t): [number, TaxCodeRef] => [t.id, { id: t.id, code: t.code, name_nl: t.name_nl, name_en: t.name_en, rate_bp: t.rate_bp }]))
  return {
    account: (id?: number | null) => (id == null ? null : accounts.get(id) ?? null),
    taxCode: (id?: number | null) => (id == null ? null : taxCodes.get(id) ?? null),
    item: (id?: number | null) => (id == null ? null : get<ItemRef>(db, 'SELECT id, sku, name_nl, name_en FROM items WHERE id = ?', id) ?? null),
    contact: (id?: number | null) => (id == null ? null : get<Named & { currency: string }>(db, 'SELECT id, name, currency FROM contacts WHERE id = ?', id) ?? null),
  }
}
type Lookup = ReturnType<typeof lookup>

function invoiceDisplay(db: DB, { invoice, new_contact }: InvoiceProposalPayload, look: Lookup): InvoiceDisplay {
  const known = look.contact(invoice.contact_id)
  const contact = known ? { id: known.id, name: known.name, is_new: false } : invoice.contact_id == null && new_contact ? { id: null, name: new_contact.name, is_new: true } : null
  let totals: Totals | null = null
  let problem: L10n | null = contact ? null : { nl: 'kies eerst een contact', en: 'choose a contact first' }
  try {
    totals = previewTotals(db, invoice) // the arithmetic approval itself will use
  } catch (e) {
    const d = toDomainError(e)
    problem = d instanceof DomainError ? d.text : { nl: 'de bedragen kunnen niet worden berekend', en: 'the amounts cannot be computed' }
  }
  return {
    type: 'invoice', contact, problem,
    currency: invoice.currency ?? known?.currency ?? new_contact?.currency ?? getCompany(db).base_currency,
    issue_date: invoice.issue_date, due_date: invoice.due_date ?? null, external_ref: invoice.external_ref ?? null,
    lines: invoice.lines.map((l, i) => ({
      description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc, discount_bp: l.discount_bp, net_fc: totals?.lines[i].net_fc ?? null,
      item: look.item(l.item_id), account: look.account(totals?.lines[i].account_id ?? l.account_id), tax_code: look.taxCode(l.tax_code_id),
    })),
    tax_lines: (totals?.taxLines ?? []).map((t) => ({ ...t, name_nl: look.taxCode(t.tax_code_id)?.name_nl ?? t.code, name_en: look.taxCode(t.tax_code_id)?.name_en ?? t.code })),
    net_fc: totals?.net_fc ?? null, tax_fc: totals?.tax_fc ?? null, gross_fc: totals?.gross_fc ?? null,
  }
}

/** "Maak een concept-inkoopfactuur van EUR 779,35 (EUR 64,35 btw) van X op 3000 Voorraad." Approval never posts a document. */
function invoiceConsequence(kind: 'bill' | 'invoice', d: InvoiceDisplay): L10n {
  if (d.problem || !d.contact || d.gross_fc == null || d.tax_fc == null) return cannot(d.problem ?? UNREADABLE)
  const money = moneyIn(d.currency)
  const [gross, tax, who] = [Math.abs(d.gross_fc), Math.abs(d.tax_fc), d.contact.name]
  const accounts = new Set(d.lines.map((l) => l.account?.id))
  const on = kind === 'bill' && accounts.size === 1 ? d.lines[0].account : null // one account: say where it goes
  const [whatNl, whatEn] = kind === 'invoice' ? ['conceptfactuur', 'draft invoice'] : d.gross_fc < 0 ? ['concept-creditfactuur', 'draft credit note'] : ['concept-inkoopfactuur', 'draft bill']
  return both((nl) => nl
    ? `Maak een ${whatNl} van ${money(gross, nl)} (${money(tax, nl)} btw) ${stop(`${kind === 'bill' ? 'van' : 'voor'} ${who}${on ? ` op ${on.code} ${on.name_nl}` : ''}`)}${d.contact!.is_new ? ` ${who} komt bij je contacten.` : ''} Er wordt nog niets geboekt.`
    : `Create a ${whatEn} of ${money(gross, nl)} (${money(tax, nl)} VAT) ${stop(`${kind === 'bill' ? 'from' : 'for'} ${who}${on ? ` on ${on.code} ${on.name_en}` : ''}`)}${d.contact!.is_new ? ` ${who} is added to your contacts.` : ''} Nothing is posted yet.`)
}

/** "12 nov 2026": the approve button is read by the owner, not by a parser. */
const day = (d: string, nl: boolean) => new Intl.DateTimeFormat(nl ? 'nl-NL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))

/** The payload resolved for display, and the sentence for the approve button. */
function describe(db: DB, p: Proposal, look: Lookup): { display: ProposalDisplay; consequence: L10n } {
  const base = moneyIn(getCompany(db).base_currency)
  switch (p.kind) {
    case 'bill':
    case 'invoice': {
      const display = invoiceDisplay(db, p.payload as InvoiceProposalPayload, look)
      return { display, consequence: invoiceConsequence(p.kind, display) }
    }
    case 'bank_match': {
      const m = p.payload as BankReconcileInput
      const bank_tx = get<NonNullable<Extract<ProposalDisplay, { type: 'bank_match' }>['bank_tx']>>(db, 'SELECT id, date, amount_cents, counterparty_name, description FROM bank_transactions WHERE id = ?', m.bank_tx_id) ?? null
      const allocations = m.allocations.map((a) => ({
        amount_cents: a.amount_cents,
        invoice: a.type !== 'invoice' ? null
          : get<{ id: number; number: string | null; contact_name: string }>(db, 'SELECT i.id, i.number, c.name AS contact_name FROM invoices i JOIN contacts c ON c.id = i.contact_id WHERE i.id = ?', a.invoice_id) ?? null,
        account: a.type === 'account' ? look.account(a.account_id) : null,
      }))
      if (!bank_tx) return { display: { type: 'bank_match', bank_tx, allocations }, consequence: cannot({ nl: 'de bankregel bestaat niet meer', en: 'the bank line no longer exists' }) }
      const to = (nl: boolean) => allocations.map((a) => (a.invoice ? `${nl ? 'factuur' : 'invoice'} ${a.invoice.number ?? ''} ${nl ? 'van' : 'of'} ${a.invoice.contact_name}`.replace(/ +/g, ' ')
        : a.account ? `${a.account.code} ${nl ? a.account.name_nl : a.account.name_en}` : '?')).join(', ')
      return { display: { type: 'bank_match', bank_tx, allocations }, consequence: both((nl) => nl
        ? `Boek de bankregel van ${day(bank_tx.date, nl)} (${base(bank_tx.amount_cents, nl)}) ${stop(`op ${to(nl)}`)}`
        : `Book the bank line of ${day(bank_tx.date, nl)} (${base(bank_tx.amount_cents, nl)}) ${stop(`on ${to(nl)}`)}`) }
    }
    case 'purchase_order': {
      const o = p.payload as PurchaseOrderInput
      const supplier = look.contact(o.supplier_id)
      const lines = o.lines.map((l) => {
        // the defaults of createPurchaseOrder: the item's purchase price
        const unit_price_fc = l.unit_price_fc ?? get<{ p: number }>(db, 'SELECT purchase_price_cents AS p FROM items WHERE id = ?', l.item_id)?.p ?? 0
        return { item: look.item(l.item_id), qty_milli: l.qty_milli, unit_price_fc, net_fc: lineNet(l.qty_milli, unit_price_fc) }
      })
      const total_fc = lines.reduce((sum, l) => sum + l.net_fc, 0)
      const currency = supplier?.currency ?? getCompany(db).base_currency
      const who = supplier?.name ?? '?'
      return { display: { type: 'purchase_order', supplier: supplier && { id: supplier.id, name: supplier.name }, currency, lines, total_fc }, consequence: both((nl) => nl
        ? `Maak een conceptbestelling van ${moneyIn(currency)(total_fc, nl)} ${stop(`bij ${who}`)} Er wordt nog niets besteld.`
        : `Create a draft purchase order of ${moneyIn(currency)(total_fc, nl)} ${stop(`with ${who}`)} Nothing is ordered yet.`) }
    }
    case 'journal': {
      const j = p.payload as JournalInput
      const lines = j.lines.map((l) => ({ account: look.account(l.account_id), debit_cents: l.debit_cents, credit_cents: l.credit_cents, memo: l.memo ?? null }))
      const total_cents = lines.reduce((sum, l) => sum + l.debit_cents, 0)
      // unlike a document, a journal entry has no draft: approval posts it
      return { display: { type: 'journal', date: j.date, description: j.description, lines, total_cents }, consequence: both((nl) => nl
        ? `Boek direct ${base(total_cents, nl)} op ${j.date}: ${stop(j.description)}` : `Post ${base(total_cents, nl)} on ${j.date} right away: ${stop(j.description)}`) }
    }
    case 'contact': {
      const { name } = p.payload as ContactInput
      return { display: { type: 'contact', name }, consequence: { nl: `Voeg ${name} toe aan je contacten.`, en: `Add ${name} to your contacts.` } }
    }
    case 'reminder': {
      const r = p.payload as ReminderPayload
      const contact = look.contact(r.contact_id)
      const invoices = r.invoice_ids.map((id) => get<{ id: number; number: string | null }>(db, 'SELECT id, number FROM invoices WHERE id = ?', id) ?? { id, number: null })
      const [who, n] = [contact?.name ?? '?', invoices.length]
      return { display: { type: 'reminder', contact: contact && { id: contact.id, name: contact.name }, invoices }, consequence: {
        nl: `Leg vast dat ${who} is herinnerd aan ${n} ${n === 1 ? 'factuur' : 'facturen'}. Helder verstuurt zelf geen e-mail.`,
        en: `Record that ${who} was reminded of ${n} ${n === 1 ? 'invoice' : 'invoices'}. Helder does not send e-mail itself.`,
      } }
    }
  }
}

const RESULTS: Record<string, { label: L10n; href: (id: number) => string }> = {
  bank_transaction: { label: { nl: 'Bankregel', en: 'Bank line' }, href: (id) => `/bank?tx=${id}` },
  purchase_order: { label: { nl: 'Inkooporder', en: 'Purchase order' }, href: () => '/purchases?tab=orders' },
  journal_entry: { label: { nl: 'Boeking', en: 'Journal entry' }, href: (id) => `/books?entry=${id}` },
  contact: { label: { nl: 'Contact', en: 'Contact' }, href: (id) => `/contacts/${id}` },
}

/** What an approved proposal made, with the in-app route to it (null when it is gone, e.g. a deleted draft). */
function resultOf(db: DB, p: Proposal): ProposalView['result'] {
  if (p.status !== 'approved' || !p.result_type) return null
  const { result_type: type, result_id: id } = p
  if (type === 'invoice') {
    const kind = get<{ kind: 'sale' | 'purchase' }>(db, 'SELECT kind FROM invoices WHERE id = ?', id)?.kind
    const sale = (kind ?? (p.kind === 'invoice' ? 'sale' : 'purchase')) === 'sale'
    return { type, id, href: kind ? `/${sale ? 'sales' : 'purchases'}/${id}` : null, label: sale ? { nl: 'Verkoopfactuur', en: 'Sales invoice' } : { nl: 'Inkoopfactuur', en: 'Bill' } }
  }
  if (type === 'reminder') return { type, id, href: `/contacts/${(p.payload as ReminderPayload).contact_id}`, label: { nl: 'Herinnering', en: 'Reminder' } }
  const known = RESULTS[type]
  return { type, id, href: known && id != null ? known.href(id) : null, label: known?.label ?? { nl: type, en: type } }
}

function view(db: DB, p: Proposal, look: Lookup = lookup(db)): ProposalView {
  const { title_nl, title_en, ...row } = p
  let described: { display: ProposalDisplay | null; consequence: L10n }
  try {
    described = describe(db, p, look)
  } catch (e) {
    // one stored payload that no longer fits must not empty the whole inbox
    console.error(`[helder] proposal ${p.id} cannot be shown`, e)
    described = { display: null, consequence: cannot(UNREADABLE) }
  }
  return {
    ...row, title: { nl: title_nl, en: title_en }, certainty: certaintyOf(p.confidence), ...described, result: resultOf(db, p),
    document: p.document_id == null ? null : get<Pick<DocumentRow, 'id' | 'filename' | 'mime'>>(db, 'SELECT id, filename, mime FROM documents WHERE id = ?', p.document_id) ?? null,
  }
}

// ------------------------------------------------------------------ routes

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  // One or more files in one multipart request (any field name). Answers at once; reading happens in the queue.
  app.post('/documents', bodyLimit({ maxSize: MAX_REQUEST_BYTES, onError: () => { throw TOO_LARGE } }), async (c) => {
    const form = await c.req.parseBody({ all: true })
    const files = Object.values(form).flat().filter((v): v is File => v instanceof File)
    if (!files.length) throw new DomainError('NO_FILE', { nl: 'Er is geen bestand ontvangen', en: 'No file was received' }, 400)
    const loaded = await Promise.all(files.map(async (f) => ({ filename: f.name, mime: f.type, bytes: new Uint8Array(await f.arrayBuffer()) })))
    // all or nothing: one refused file (empty, too large) leaves no half upload behind
    const done = tx(ctx.db, () => loaded.map((f) => ingestDocument(ctx.db, f)))
    for (const { document } of done) if (document.status === 'new') enqueueDocument(ctx.db, document.id)
    return c.json(done.map((d): UploadedDocument => ({ ...documentView(ctx.db, d.document), existing: d.existing })), 201)
  })

  app.get('/documents', (c) => c.json(listDocuments(ctx.db, DocumentQuery.parse(c.req.query()).status).map((d) => documentView(ctx.db, d))))

  app.get('/documents/:id', (c) => {
    const doc = getDocument(ctx.db, Id.parse(c.req.param('id')))
    return c.json<DocumentDetail>({ ...documentView(ctx.db, doc), text: doc.text })
  })

  // The original bytes, for the side-by-side view. The file is found by the document's own stored name only.
  app.get('/documents/:id/file', (c) => {
    const doc = getDocument(ctx.db, Id.parse(c.req.param('id')))
    const bytes = documentBytes(ctx.db, doc)
    if (!bytes) throw notFound('File')
    const ext = /\.(\w+)$/.exec(doc.filename)?.[1].toLowerCase() ?? ''
    return c.body(bytes.slice().buffer, 200, {
      // shortcut: text is declared UTF-8, so an older Windows-1252 e-mail shows its accents wrong; decode like readDocument when that bothers someone
      'Content-Type': Object.values(INLINE).includes(doc.mime) ? doc.mime : INLINE[ext] ?? 'text/plain; charset=utf-8',
      'Content-Disposition': `inline; filename="${doc.filename.replace(/[^\x20-\x7e]|["\\%]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(doc.filename).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`,
      'X-Content-Type-Options': 'nosniff',
    })
  })

  // shortcut: the newest 500; page it when the history of decided proposals is really browsed
  app.get('/proposals', (c) => {
    const look = lookup(ctx.db)
    return c.json(listProposals(ctx.db, ProposalQuery.parse(c.req.query())).slice(0, 500).map((p) => view(ctx.db, p, look)))
  })

  app.get('/proposals/:id', (c) => c.json(view(ctx.db, getProposal(ctx.db, Id.parse(c.req.param('id'))))))

  // Approve everything that passed every check ("Shift+A"). Each proposal stands on its own: one refusal does not undo the others.
  app.post('/proposals/approve-all', async (c) => {
    const { kind } = ApproveAllBody.parse(await jsonBody(c))
    const out: ApproveAllResult = { approved: [], skipped: [] }
    for (const p of listProposals(ctx.db, { status: 'pending', kind }).reverse()) { // oldest first
      const skip = (reason: L10n) => out.skipped.push({ id: p.id, title: { nl: p.title_nl, en: p.title_en }, reason })
      if (certaintyOf(p.confidence) !== 'sure') {
        skip({ nl: 'Vraagt eerst om een blik van jou', en: 'Needs a look from you first' })
        continue
      }
      try {
        out.approved.push(view(ctx.db, approveProposal(ctx.db, p.id)))
      } catch (e) {
        const d = toDomainError(e)
        if (!(d instanceof DomainError)) console.error(`[helder] proposal ${p.id} could not be approved`, e)
        skip(d instanceof DomainError ? d.text : { nl: 'Kon niet worden goedgekeurd', en: 'Could not be approved' })
      }
    }
    return c.json(out)
  })

  // Body { payload? }: the payload as edited on screen; it is checked again by the core. A bill or invoice becomes a draft.
  app.post('/proposals/:id/approve', async (c) => {
    const id = Id.parse(c.req.param('id'))
    const { payload } = ApproveBody.parse(await jsonBody(c))
    const p = getProposal(ctx.db, id)
    // an edit may change what is booked, not which bank line it is about
    if (payload != null && p.kind === 'bank_match' && (payload as { bank_tx_id?: unknown }).bank_tx_id !== p.bank_tx_id)
      throw new DomainError('PROPOSAL_MISMATCH', { nl: 'Dit voorstel hoort bij een andere bankregel', en: 'This proposal belongs to another bank line' }, 400)
    return c.json(view(ctx.db, approveProposal(ctx.db, id, payload ?? undefined)))
  })

  app.post('/proposals/:id/reject', (c) => c.json(view(ctx.db, rejectProposal(ctx.db, Id.parse(c.req.param('id'))))))

  // "Ask or do" (Ctrl+K): one sentence -> an answer, a pending proposal, a question back, a page, a what-if or a refusal.
  // The only thing it can write is that proposal; `picks` answers an earlier question for the same text.
  app.post('/command', async (c) => {
    const { text, lang, picks } = CommandBody.parse(await jsonBody(c))
    const out = await runCommand(ctx.db, text, lang, { picks })
    return c.json<CommandResponse>(out.kind === 'draft' ? { ...out, proposal: view(ctx.db, getProposal(ctx.db, out.proposal_id)) } : out)
  })

  app.get('/status', async (c) => c.json<AiStatusView>({
    ...(await aiStatus(getSetting<AiSettings>(ctx.db, 'ai', { enabled: false, base_url: '', model: null, timeout_ms: 0 }))),
    queue: queueLength(ctx.db),
  }))

  return app
}
