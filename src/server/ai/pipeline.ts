// The document pipeline (ARCHITECTURE 1.1, 6, 9.6): a dropped PDF, e-mail, UBL file or photo is stored, read,
// checked and matched, and ends as ONE proposal - a pre-filled draft bill or sales invoice next to its source -
// or as a document with a sentence that says why there is nothing to approve.
// A document is untrusted input. Nothing in it can do more than fill the fields of a proposal a person looks at:
// this file writes the documents table and calls createProposal, nothing else - except that a small supplier invoice
// whose every check passed is approved at once when the owner's autopilot settings allow it (on by default, capped).
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import { DomainError, notFound } from '../../shared/errors'
import { BP_SCALE, QTY_SCALE, formatMoney, formatQty, lineNet, mulDiv, taxOn, toBase } from '../../shared/money'
import { MAX_INVOICE_LINES, type AiSettings, type DocumentRow, type Evidence, type ExtractedInvoice, type InvoiceProposalPayload, type L10n } from '../../shared/types'
import { isEuCountry, normalizeIban } from '../../shared/validators'
import { today } from '../clock'
import { getCompany } from '../core/company'
import { previewTotals } from '../core/documents'
import { rateOn } from '../core/fx'
import { listTaxCodes } from '../core/masterdata'
import { approveProposal, createProposal, type Proposal, type ProposalInput } from '../core/proposals'
import { all, get, getSetting, run, tx, type DB } from '../db'
import { parseUbl, ublAccounts } from '../einvoice/ubl'
import { knowledgeOf } from '../insights/knowledge'
import { autopilotSettings } from '../insights/settings'
import { checkExtraction, type Certainty } from './checks'
import { extractInvoice } from './extract'
import { findDuplicate, guessCostAccount, isOwnCompany, matchCustomer, matchItem, matchSupplier, normName, ownIbans, taxCodeFor, usualCostAccount, type ContactMatch, type Duplicate } from './match'
import { withoutOwn } from './own'
import { readDocument } from './read'
import { datesIn, ibansAnywhere, monthFirst, parseByRules, printed, readInvoice } from './rules/invoice'

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024

/** The three levels a person sees (zeker / controleer / onzeker) as the number the proposals table stores, and back. */
export const CONFIDENCE: Record<Certainty, number> = { sure: 95, check: 60, unsure: 25 }
export const certaintyOf = (confidence: number): Certainty => (confidence >= 90 ? 'sure' : confidence >= 50 ? 'check' : 'unsure')

// ------------------------------------------------------------------ storage

// The bytes live under uploads/ next to the database file, named by their own sha256: a name someone typed or sent
// never becomes a path. In-memory databases (tests) keep them here.
const memory = new WeakMap<DB, Map<string, Uint8Array>>()
const STORED_NAME = /^[0-9a-f]{64}$/
const uploadsDir = (db: DB): string | null => {
  const file = db.location()
  return file ? join(dirname(file), 'uploads') : null
}

function saveBytes(db: DB, sha256: string, bytes: Uint8Array): void {
  const dir = uploadsDir(db)
  if (!dir) return void memory.set(db, (memory.get(db) ?? new Map<string, Uint8Array>()).set(sha256, bytes.slice()))
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, sha256), bytes)
}

/** The original file of a document, or null when it is gone. A row whose path is not a stored name is not followed. */
export function documentBytes(db: DB, doc: Pick<DocumentRow, 'path'>): Uint8Array | null {
  if (!doc.path || !STORED_NAME.test(doc.path)) return null
  const dir = uploadsDir(db)
  if (!dir) return memory.get(db)?.get(doc.path) ?? null
  const file = join(dir, doc.path)
  return existsSync(file) ? new Uint8Array(readFileSync(file)) : null
}

/** A name to show and to offer on download: the last path segment, without control and reserved characters. */
export const safeFilename = (name: string): string =>
  (name.split(/[\\/]/).pop() ?? '').replace(/[\x00-\x1f\x7f<>:"|?*]/g, '').replace(/^[.\s]+/, '').trim().slice(0, 120) || 'document'

export function getDocument(db: DB, id: number): DocumentRow {
  const doc = get<DocumentRow>(db, 'SELECT * FROM documents WHERE id = ?', id)
  if (!doc) throw notFound('Document')
  return doc
}

/** Newest first. shortcut: the newest 200; page it when an inbox really holds more. */
export const listDocuments = (db: DB, status?: DocumentRow['status']): DocumentRow[] =>
  status ? all<DocumentRow>(db, 'SELECT * FROM documents WHERE status = ? ORDER BY id DESC LIMIT 200', status) : all<DocumentRow>(db, 'SELECT * FROM documents ORDER BY id DESC LIMIT 200')

/** Why a document has no proposal (documents.error holds it as JSON), for the inbox to show. */
export function documentNote(doc: Pick<DocumentRow, 'error'>): L10n | null {
  try {
    const note = doc.error ? JSON.parse(doc.error) : null
    return note && typeof note.nl === 'string' && typeof note.en === 'string' ? { nl: note.nl, en: note.en } : null
  } catch {
    return null
  }
}

/** The proposal made from a document (the latest, should there be more). */
export const proposalOfDocument = (db: DB, documentId: number): number | null =>
  get<{ id: number }>(db, 'SELECT id FROM proposals WHERE document_id = ? ORDER BY id DESC LIMIT 1', documentId)?.id ?? null

export interface Ingested { document: DocumentRow; proposal_id: number | null; existing: boolean }

/**
 * Store an uploaded file. The same bytes are stored once: a second upload returns the first document and its
 * proposal (`existing`), and puts a document that failed before back in line - dropping it again is how a person
 * says "try once more". Throws FILE_EMPTY, FILE_TOO_LARGE.
 */
export function ingestDocument(db: DB, input: { filename: string; mime?: string | null; bytes: Uint8Array }): Ingested {
  const { bytes } = input
  if (!bytes.length) throw new DomainError('FILE_EMPTY', { nl: 'Dit bestand is leeg', en: 'This file is empty' }, 400)
  if (bytes.length > MAX_UPLOAD_BYTES) throw new DomainError('FILE_TOO_LARGE', { nl: 'Dit bestand is groter dan 15 MB', en: 'This file is larger than 15 MB' }, 400)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const found = get<{ id: number; status: DocumentRow['status'] }>(db, 'SELECT id, status FROM documents WHERE sha256 = ?', sha256)
  if (found) {
    if (found.status === 'failed') {
      saveBytes(db, sha256, bytes)
      run(db, "UPDATE documents SET status = 'new', error = NULL WHERE id = ?", found.id)
    }
    return { document: getDocument(db, found.id), proposal_id: proposalOfDocument(db, found.id), existing: true }
  }
  saveBytes(db, sha256, bytes)
  const mime = (input.mime ?? '').split(';')[0].trim().toLowerCase()
  const id = run(db, 'INSERT INTO documents(filename, mime, size, sha256, path) VALUES (?, ?, ?, ?, ?)',
    safeFilename(input.filename), /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'application/octet-stream', bytes.length, sha256, sha256)
  return { document: getDocument(db, id), proposal_id: null, existing: false }
}

// ------------------------------------------------------------------ processing

const NOTE = {
  missing: { nl: 'Het bestand is niet meer te vinden. Sleep het opnieuw naar Helder.', en: 'The file can no longer be found. Drop it into Helder again.' },
  unreadable: { nl: 'Dit bestand kan Helder niet lezen.', en: 'Helder cannot read this file.' },
  crashed: { nl: 'Dit document kon niet worden verwerkt. Voer het met de hand in.', en: 'This document could not be processed. Enter it by hand.' },
  other: {
    nl: 'Dit is geen factuur en geen bestelling. Het document is bewaard; er is niets voorgesteld.',
    en: 'This is neither an invoice nor an order. The document is kept; nothing was suggested.',
  },
  own: {
    nl: 'Op dit document is je eigen bedrijf als afzender gelezen. Is het je eigen verkoopfactuur, dan hoeft er niets te gebeuren. Is het een inkoopfactuur, voer hem dan met de hand in.',
    en: 'Your own company was read as the sender of this document. If it is your own sales invoice, nothing needs to happen. If it is a bill, enter it by hand.',
  },
  tooLong: {
    nl: `Dit document heeft meer dan ${MAX_INVOICE_LINES} regels; zoveel passen er niet op één factuur in Helder. Voer het met de hand in, verdeeld over meer facturen of als één totaalregel.`,
    en: `This document has more than ${MAX_INVOICE_LINES} lines; one invoice in Helder cannot hold that many. Enter it by hand, split over several invoices or as one total line.`,
  },
  noAmounts: { nl: 'Op deze factuur zijn geen regels of bedragen gevonden. Voer hem met de hand in.', en: 'No lines or amounts were found on this invoice. Enter it by hand.' },
  noOrderLines: {
    nl: 'Dit lijkt een bestelling, maar er zijn geen bestelregels gevonden. Maak de factuur met de hand.',
    en: 'This looks like an order, but no order lines were found. Create the invoice by hand.',
  },
} satisfies Record<string, L10n>

const MAX_STORED_TEXT = 100_000 // a UBL file is returned whole by readDocument; the inbox shows the start

export type Step = 'reading' | 'extracting' | 'matching'
export interface ProcessOptions {
  settings?: AiSettings | null // default: settings key 'ai'; null = rules only
  onStep?: (step: Step) => void
}

type Line = ExtractedInvoice['lines'][number]
type DraftInvoice = z.input<typeof InvoiceProposalPayload>['invoice']
type DraftLine = DraftInvoice['lines'][number]
type Draft = { invoice: DraftInvoice; title: L10n; evidence: Evidence[] } | { note: L10n }

const certaintyFrom = (evidence: Evidence[]): Certainty => {
  const counted = evidence.filter((e) => e.kind !== 'info')
  return !counted.length || counted.some((e) => e.kind === 'check_failed') ? 'unsure' : counted.some((e) => e.kind === 'warning') ? 'check' : 'sure'
}
const l10n = (f: (nl: boolean) => string): L10n => ({ nl: f(true), en: f(false) })
const moneyIn = (currency: string) => (cents: number, nl: boolean) => formatMoney(cents, currency, nl ? 'nl-NL' : 'en-GB')
const rateOf = (db: DB, taxCodeId: number | null): number | undefined =>
  taxCodeId == null ? undefined : get<{ rate_bp: number }>(db, 'SELECT rate_bp FROM tax_codes WHERE id = ?', taxCodeId)?.rate_bp

/**
 * Read, check and match one stored document and leave a proposal, or the reason there is none. Does nothing for a
 * document that is no longer 'new'. Bad input never throws: the document ends 'failed' with a sentence for the inbox.
 * Throws NOT_FOUND for an unknown id.
 */
export async function processDocument(db: DB, id: number, opts: ProcessOptions = {}): Promise<DocumentRow> {
  const doc = getDocument(db, id)
  if (doc.status !== 'new') return doc
  const finish = (status: 'processed' | 'failed', kind: DocumentRow['kind'], note: L10n | null): DocumentRow => {
    run(db, 'UPDATE documents SET status = ?, kind = ?, error = ? WHERE id = ?', status, kind, note && JSON.stringify(note), id)
    return getDocument(db, id)
  }
  try {
    const bytes = documentBytes(db, doc)
    if (!bytes) return finish('failed', 'unknown', NOTE.missing)
    opts.onStep?.('reading')
    const read = await readDocument(bytes, doc.filename, doc.mime)
    run(db, 'UPDATE documents SET text = ? WHERE id = ?', read.text.slice(0, MAX_STORED_TEXT) || null, id)
    // shortcut: photos and scans are not read, because extractInvoice takes text only. Send the image to a local
    // vision model (generateJson({ images })) once one is installed; until then the inbox says what is needed.
    if (read.kind === 'unsupported' || read.kind === 'image') return finish('failed', 'unknown', read.note ?? NOTE.unreadable)

    opts.onStep?.('extracting')
    const settings = opts.settings === undefined ? getSetting<AiSettings | null>(db, 'ai', null) : opts.settings
    let found: { extracted: ExtractedInvoice; engine: string }
    const page = read.kind === 'ubl' ? null : withoutOwn(read.text, getCompany(db), ownIbans(db))
    if (read.kind !== 'ubl') found = await extractInvoice(page ?? read.text, page == null ? null : settings) // null: the user's own sales invoice, recognised below
    else {
      try {
        found = { extracted: parseUbl(read.text), engine: 'ubl' }
      } catch (e) {
        return finish('failed', 'unknown', e instanceof DomainError ? e.text : NOTE.unreadable)
      }
    }
    const order = found.extracted.doc_type === 'customer_order'
    const kind = found.extracted.doc_type === 'credit_note' ? 'purchase_invoice' : found.extracted.doc_type // the column has no credit-note value
    if (kind === 'other') return finish('processed', 'other', NOTE.other)
    // a reader that takes the addressee for the sender returns the user's own company: there is no supplier to book on
    if (isOwnCompany(db, found.extracted.party)) return finish('failed', kind, NOTE.own)
    // before any line is matched or sent to the model: a 15 MB e-invoice holds 150,000 lines
    if (found.extracted.lines.length > MAX_INVOICE_LINES) return finish('failed', kind, NOTE.tooLong)

    opts.onStep?.('matching')
    const match = order ? matchCustomer(db, found.extracted.party) : matchSupplier(db, found.extracted.party)
    // many Dutch invoices print no currency: for a supplier we know, its own currency is what the amounts are in
    const filled = !order && !found.extracted.currency && match.contact ? { ...found.extracted, currency: match.contact.currency } : found.extracted
    const checked = checkExtraction(filled, { today: today(), knownIbans: match.contact ? knowledgeOf(db, match.contact.id).ibans.map((i) => i.iban) : [] })
    const x = checked.extracted
    const perRate = order ? null : linesPerRate(x)
    const sign = x.doc_type === 'credit_note' ? -1 : 1

    if (!order && match.contact) {
      const dup = findDuplicate(db, { contact_id: match.contact.id, number: x.number, gross_fc: x.gross_cents == null ? null : sign * x.gross_cents, issue_date: x.issue_date })
      if (dup) return finish('processed', kind, duplicateNote(dup, match.contact.name))
    }

    // engine 'rules' with a model switched on: the model just failed to answer, so the cost lines are not sent to it either
    const draft = order ? orderDraft(db, id, x, match) : await billDraft(db, id, perRate ? { ...x, lines: perRate } : x, match, found.engine === 'rules' ? null : settings)
    if ('note' in draft) return finish('failed', kind, draft.note)

    const model = found.engine.startsWith('ollama:') ? found.engine.slice(7) : null
    const evidence: Evidence[] = [
      ...checked.evidence, ...(model && !order ? pageEvidence(page ?? read.text, x, match.contact?.currency ?? null) : []),
      ...(!order && found.engine !== 'ubl' && x.doc_type !== 'other' ? missingLines(page ?? read.text, x) : []), ...match.evidence, ...draft.evidence,
      ...(perRate ? [{ kind: 'warning' as const, field: 'lines', text: { nl: 'De losse regels konden niet goed worden gelezen. De totalen kloppen wel, dus het voorstel heeft één regel per btw-tarief.', en: 'The separate lines could not be read well. The totals are right, so the proposal has one line per VAT rate.' } }] : []),
      ...(read.note ? [{ kind: 'warning' as const, text: read.note }] : []),
      { kind: 'info', text: found.engine === 'ubl' ? { nl: 'E-factuur (UBL): de velden zijn exact uit het bestand overgenomen', en: 'E-invoice (UBL): the fields were taken exactly from the file' }
        : model ? { nl: `Gelezen door het lokale AI-model ${model}; de controles hierboven zijn nagerekend`, en: `Read by the local AI model ${model}; the checks above were recomputed` }
        : { nl: 'Gelezen met vaste regels, zonder AI-model', en: 'Read by fixed rules, without an AI model' } },
    ]
    // amounts: a high one is always flagged, a small faultless one from a known supplier is accepted at once
    const auto = order ? null : autopilotSettings(db)
    const gross = !auto || x.doc_type !== 'purchase_invoice' || x.gross_cents == null ? null
      : inBase(db, x.gross_cents, x.currency ?? match.contact?.currency ?? getCompany(db).base_currency, x.issue_date ?? today())
    if (auto && gross != null && gross >= auto.bill_high_cents) evidence.push(highAmount(gross, auto.bill_high_cents, getCompany(db).base_currency))
    // the same invoice arriving as another file (PDF and UBL, a re-scan) must not become a second proposal
    const who = match.contact ? `c${match.contact.id}` : normName(x.party.name)
    const input: ProposalInput = {
      kind: order ? 'invoice' : 'bill', title: draft.title,
      payload: { invoice: draft.invoice, new_contact: match.contact ? null : match.new_contact },
      evidence, confidence: CONFIDENCE[certaintyFrom(evidence)], engine: found.engine, document_id: id,
      dedupe_key: !order && x.number && who ? `doc:bill:${who}:${x.number.trim().toLowerCase()}` : null,
    }
    // an attached file inside an e-invoice is a wall of letters and digits in which anything can be found
    const accounts = () => found.engine !== 'ubl' ? ibansAnywhere(read.text)
      : [...ublAccounts(read.text), ...ibansAnywhere(read.text.replace(/<(?:[\w.-]+:)?EmbeddedDocumentBinaryObject[^<>]*>[^<]*/g, ' '))]
    const fresh = input.dedupe_key == null || !get(db, 'SELECT 1 FROM proposals WHERE dedupe_key = ?', input.dedupe_key)
    if (auto?.auto_accept_bills && fresh && trusted(db, match, x.party, accounts) && gross != null && gross > 0 && gross <= auto.bill_auto_max_cents && certaintyFrom(evidence) === 'sure') {
      try {
        tx(db, () => approveProposal(db, createProposal(db, { ...input, evidence: [...evidence, autoAccepted(auto.bill_auto_max_cents, getCompany(db).base_currency)] }).id, undefined, 'autopilot'))
        return finish('processed', kind, null)
      } catch (e) {
        // whatever went wrong, the invoice still reaches a person as a proposal
        if (!(e instanceof DomainError)) console.error(`[helder] document ${id} could not be accepted automatically`, e)
      }
    }
    const proposal = createProposal(db, input)
    return finish('processed', kind, proposal.document_id === id ? null : alreadyProposed(proposal))
  } catch (e) {
    if (!(e instanceof DomainError)) console.error(`[helder] document ${id} could not be processed`, e) // a DomainError explains itself on the document
    try {
      return finish('failed', 'unknown', e instanceof DomainError ? e.text : NOTE.crashed)
    } catch {
      return doc // the database itself is gone (demo data was reset while this ran)
    }
  }
}

/**
 * A supplier safe enough to accept from without a look: an active supplier recognised by a number of its own, not just
 * a name or e-mail address. Every account number on the document must be known for this supplier; without one, the name
 * must be right as well. A name, an e-mail address and a VAT number can all be copied from a real invoice.
 */
function trusted(db: DB, match: ContactMatch, party: ExtractedInvoice['party'], accounts: () => string[]): boolean {
  const c = match.contact
  if (!c || !c.active || (c.kind !== 'supplier' && c.kind !== 'both')) return false
  if (match.by !== 'vat_id' && match.by !== 'company_no' && match.by !== 'iban') return false
  const own = ownIbans(db) // an e-invoice may name the account it is collected from
  const printed = [...(party.iban ? [normalizeIban(party.iban)] : []), ...accounts()].filter((i) => !own.includes(i))
  if (!printed.length) return normName(party.name) === normName(c.name)
  const known = knowledgeOf(db, c.id).ibans.map((k) => normalizeIban(k.iban))
  return printed.every((i) => known.includes(i))
}

/** An amount in the base currency, or null when there is no exchange rate for it. */
function inBase(db: DB, cents: number, currency: string, date: string): number | null {
  try {
    return toBase(cents, rateOn(db, currency, date))
  } catch (e) {
    if (e instanceof DomainError) return null
    throw e
  }
}

const highAmount = (gross: number, from: number, base: string): Evidence => {
  const eur = moneyIn(base)
  return {
  kind: 'warning', field: 'amount_high', text: l10n((nl) => nl
    ? `Hoog bedrag: ${eur(gross, nl)} (vanaf ${eur(from, nl)} kijkt altijd iemand mee)`
    : `High amount: ${eur(gross, nl)} (from ${eur(from, nl)} a person always checks)`),
  }
}
const autoAccepted = (max: number, base: string): Evidence => {
  const eur = moneyIn(base)
  return {
  kind: 'info', field: 'auto', text: l10n((nl) => nl
    ? `Automatisch geaccepteerd: alle controles kloppen en het bedrag is niet hoger dan ${eur(max, nl)}. Het blijft een concept tot je het boekt`
    : `Accepted automatically: every check passed and the amount is at most ${eur(max, nl)}. It stays a draft until you post it`),
  }
}

/**
 * A line printed on the page that is not in the proposal. When the document's own subtotal leaves a line out, a reader
 * that drops the same line gets lines that add up, and every other check passes (measured: the hidden test set).
 * A line counts as there when the proposal has its amount or its description; subtotal rows are not lines.
 */
function missingLines(text: string, x: ExtractedInvoice): Evidence[] {
  const raw = readInvoice(text).lines
  const words = (s: string) => s.toLowerCase().split(/[^\p{L}\d]+/u).filter((w) => w.length >= 4)
  const amounts = x.lines.map((l) => Math.abs(l.net_cents ?? 0))
  const said = new Set(x.lines.flatMap((l) => words(l.description)))
  const totals = [x.net_cents, x.vat_cents, x.gross_cents].filter((v) => v != null).map((v) => Math.abs(v!))
  let section = 0 // the lines since the last subtotal; a subtotal row itself is not added
  const missing = raw.filter((l) => {
    const cents = Math.abs(l.net_cents ?? 0)
    if (cents && (cents === Math.abs(section) || totals.includes(cents))) return (section = 0, false)
    section += l.net_cents ?? 0
    if (!cents) return false
    const at = amounts.indexOf(cents)
    if (at >= 0) return (amounts.splice(at, 1), false)
    const w = words(l.description)
    return !w.length || !w.some((v) => said.has(v))
  })
  const money = (c: number) => (c / 100).toFixed(2)
  return missing.slice(0, 3).map((l) => ({ kind: 'warning' as const, field: 'page.lines', text: {
    nl: `Op het document staat een regel die niet in het voorstel zit: "${l.description}" (${money(l.net_cents!)}). Vergelijk het met het document.`,
    en: `The document has a line that is not in the proposal: "${l.description}" (${money(l.net_cents!)}). Compare it with the document.`,
  } }))
}

/**
 * The model's totals, currency and date against the page itself. checkExtraction only proves that the model's
 * numbers agree with each other: ten times the quantity with ten times the total passes it. A fact counts when the
 * rules read the same, or (an amount) when it is printed on the page; anything else is a warning, so the proposal
 * is never "zeker" and approve-all leaves it for a person.
 */
function pageEvidence(text: string, x: ExtractedInvoice, contactCurrency: string | null): Evidence[] {
  const rules = parseByRules(text)
  const amount = (mine: number | null, theirs: number | null) => mine == null || mine === theirs || (mine >= 0 && printed(text, mine))
  const currency = rules.currency ?? contactCurrency
  const off: [string, L10n][] = []
  const money = (c: number) => (c / 100).toFixed(2)
  if (!amount(x.gross_cents, rules.gross_cents)) off.push(['gross_cents', { nl: `het totaal incl. btw ${money(x.gross_cents!)}`, en: `the total incl. VAT ${money(x.gross_cents!)}` }])
  if (!amount(x.net_cents, rules.net_cents)) off.push(['net_cents', { nl: `het totaal excl. btw ${money(x.net_cents!)}`, en: `the total excl. VAT ${money(x.net_cents!)}` }])
  if (x.currency && x.currency !== currency?.toUpperCase()) off.push(['currency', { nl: `de valuta ${x.currency}`, en: `the currency ${x.currency}` }])
  // the invoice date the rules found (after its label, or else the first date on the page) must be the one
  if (x.issue_date && (rules.issue_date ? x.issue_date !== rules.issue_date : ![...datesIn(text, monthFirst(text))].includes(x.issue_date)))
    off.push(['issue_date', { nl: `de factuurdatum ${x.issue_date}`, en: `the invoice date ${x.issue_date}` }])
  // bill or credit note, and whether it is an invoice at all: the model's word alone is not enough
  if (x.doc_type !== rules.doc_type && (x.doc_type === 'purchase_invoice' || x.doc_type === 'credit_note'))
    off.push(['doc_type', x.doc_type === 'credit_note' ? { nl: 'een creditnota', en: 'a credit note' } : { nl: 'een factuur', en: 'an invoice' }])
  return off.length
    ? off.map(([field, what]) => ({ kind: 'warning' as const, field: `page.${field}`, text: {
      nl: `Het AI-model las ${what.nl}, maar dat is op het document niet teruggevonden. Vergelijk het met het document.`,
      en: `The AI model read ${what.en}, but that was not found on the document. Compare it with the document.`,
    } }))
    : [{ kind: 'check_ok', field: 'page', text: { nl: 'Totalen, valuta en factuurdatum van het AI-model staan zo op het document', en: 'The totals, currency and invoice date read by the AI model are on the document like that' } }]
}

/**
 * The lines do not add up to the invoice, but its VAT block proves itself: one line per rate, so the bill is booked for
 * the right amounts. The failed check stays in the evidence. Null when the lines are fine or the block cannot be trusted.
 */
function linesPerRate(x: ExtractedInvoice): ExtractedInvoice['lines'] | null {
  if (!x.vat_rows?.length || x.net_cents == null) return null
  const perRate = new Map<number | null, number>()
  const only = x.vat_rows.length === 1 ? x.vat_rows[0].rate_bp : null // one VAT row: a line without a printed rate falls under it
  for (const l of x.lines) {
    const rate = l.vat_rate_bp ?? only
    perRate.set(rate, (perRate.get(rate) ?? 0) + (l.net_cents ?? NaN))
  }
  if (x.lines.length && x.vat_rows.length === perRate.size && x.vat_rows.every((r) => Math.abs(perRate.get(r.rate_bp) ?? NaN) === Math.abs(r.base_cents))) return null // a sign that contradicts the totals is warned about elsewhere; the lines stay
  return x.vat_rows.map((r) => ({
    description: `${x.doc_type === 'credit_note' ? 'Creditfactuur' : 'Factuur'} ${x.number ?? ''}${x.vat_rows!.length > 1 ? ` (btw ${r.rate_bp / 100}%)` : ''}`.trim(),
    qty_milli: r.base_cents < 0 ? -QTY_SCALE : QTY_SCALE, unit_price_cents: Math.abs(r.base_cents), net_cents: r.base_cents, vat_rate_bp: r.rate_bp,
  }))
}

function duplicateNote({ invoice, by }: Duplicate, supplier: string): L10n {
  const ref = invoice.number ?? invoice.external_ref ?? invoice.issue_date
  return l10n((nl) => nl
    ? `Deze factuur staat al in Helder: ${ref} van ${supplier} (${invoice.status === 'draft' ? 'concept' : 'geboekt'}), herkend aan ${by === 'number' ? 'het factuurnummer' : 'hetzelfde bedrag op dezelfde datum'}. Er is niets nieuws voorgesteld.`
    : `This invoice is already in Helder: ${ref} from ${supplier} (${invoice.status === 'draft' ? 'draft' : 'posted'}), recognised by ${by === 'number' ? 'its invoice number' : 'the same total on the same date'}. Nothing new was suggested.`)
}

function alreadyProposed(p: Proposal): L10n {
  const [nl, en] = p.status === 'pending' ? ['staat al klaar om goed te keuren', 'is already waiting for approval']
    : p.status === 'approved' ? ['is al goedgekeurd', 'has already been approved'] : ['is eerder afgewezen', 'was rejected before']
  return { nl: `Dit document is al eerder binnengekomen: "${p.title_nl}" ${nl}. Er is niets nieuws voorgesteld.`, en: `This document came in before: "${p.title_en}" ${en}. Nothing new was suggested.` }
}

/**
 * Quantity, price and discount that the core's own line arithmetic turns into exactly the printed line total.
 * The printed total is what the supplier asks for, so it wins:
 *  - as printed when that multiplies out; a negative price (a discount line, 1 x -20,00) becomes a negative quantity;
 *  - a price with fractions of a cent (250 at 39,90 per 100) or a discount column: the printed quantity at the unit
 *    price rounded to the cent, less a discount for the difference;
 *  - otherwise (the document contradicts itself) one unit at the line total, with the printed figures kept in the text.
 *    A stock line keeps its quantity instead - it is what enters the warehouse - and the totals check reports the gap.
 */
export function coreLine(l: Line, keepQty: boolean, money: (cents: number, nl: boolean) => string): Pick<DraftLine, 'qty_milli' | 'unit_price_fc' | 'discount_bp'> & { suffix: string } {
  const q = l.qty_milli || QTY_SCALE
  const p = l.unit_price_cents
  const n = l.net_cents ?? (p == null ? 0 : mulDiv(q, p, QTY_SCALE))
  const fits = (qty: number, price: number, discount = 0) => price >= 0 && lineNet(qty, price, discount) === n
  const line = (qty_milli: number, unit_price_fc: number, discount_bp = 0, suffix = '') => ({ qty_milli, unit_price_fc, discount_bp, suffix })

  if (p != null && fits(p < 0 ? -q : q, Math.abs(p))) return line(p < 0 ? -q : q, Math.abs(p))
  const qty = n !== 0 && n < 0 !== q < 0 ? -q : q
  const unit = mulDiv(Math.abs(n), QTY_SCALE, Math.abs(qty))
  for (const price of [unit, unit + 1]) {
    if (fits(qty, price)) return line(qty, price)
    const full = lineNet(qty, price)
    const discount = full === 0 ? 0 : mulDiv(full - n, BP_SCALE, full)
    for (const d of [discount - 1, discount, discount + 1]) if (d > 0 && d <= BP_SCALE && fits(qty, price, d)) return line(qty, price, d)
  }
  if (keepQty) return line(qty, unit)
  return line(n < 0 ? -QTY_SCALE : QTY_SCALE, Math.abs(n), 0, p == null ? '' : ` (${formatQty(q)} × ${money(p, true)})`)
}

async function billDraft(db: DB, id: number, x: ExtractedInvoice, match: ContactMatch, settings: AiSettings | null): Promise<Draft> {
  const company = getCompany(db)
  const credit = x.doc_type === 'credit_note'
  const sign = credit ? -1 : 1
  // a credit note states its amounts positive (finish), but one that prints negative lines above a positive total
  // keeps them negative: those lines already are the credit, turning them once more would book a bill under the title "credit note"
  const lineSign = credit && x.lines.reduce((s, l) => s + (l.net_cents ?? 0), 0) < 0 ? 1 : sign
  const who = match.contact ?? match.new_contact ?? { country: company.country, vat_id: null }
  const name = match.contact?.name ?? x.party.name
  const currency = /^[A-Z]{3}$/.test(x.currency ?? '') ? x.currency! : match.contact?.currency ?? company.base_currency
  const money = moneyIn(currency)
  const evidence: Evidence[] = []

  // lines without any amount are text between the lines; a document read without lines is booked on its net total
  let source = x.lines.filter((l) => l.net_cents != null || l.unit_price_cents != null)
  if (!source.length && x.net_cents != null) {
    const { net_cents: net, vat_cents: vat } = x
    const rates = listTaxCodes(db).filter((t) => t.direction === 'purchase' && t.treatment === 'standard').map((t) => t.rate_bp)
    source = [{
      description: `${credit ? 'Creditfactuur' : 'Factuur'} ${x.number ?? ''}`.trim(), qty_milli: QTY_SCALE, unit_price_cents: net, net_cents: net,
      vat_rate_bp: vat == null ? null : rates.find((r) => taxOn(net, r) === vat) ?? null,
    }]
  }
  if (!source.length) return { note: NOTE.noAmounts }

  const usual = match.contact ? usualCostAccount(db, match.contact) : null
  const lines: DraftLine[] = []
  let ai = settings
  for (const [i, l] of source.entries()) {
    const no = i + 1
    // on a bill only a stock item matters: it decides the stock account and the quantity that enters the warehouse
    const { item, by } = matchItem(db, l.description, 'stock')
    const tax = taxCodeFor(db, 'purchase', l.vat_rate_bp ?? (x.vat_cents === 0 ? 0 : null), who, true, rateOf(db, item?.purchase_tax_code_id ?? null))
    const pick = item ? null : usual ?? await guessCostAccount(db, { description: l.description, counterparty: name, amountCents: l.net_cents }, ai)
    // "nothing found" by the rules with a model switched on: the model did not answer. It is not asked again for every next line (20 s each).
    if (ai && pick && pick !== usual && pick.engine === 'rules' && pick.certainty === 'unsure') ai = null
    const shape = coreLine(l, !!item, money)
    lines.push({
      item_id: item?.id ?? null, description: (l.description + shape.suffix).slice(0, 300), qty_milli: lineSign * shape.qty_milli,
      unit_price_fc: shape.unit_price_fc, discount_bp: shape.discount_bp, tax_code_id: tax.id, account_id: pick?.account.id ?? null,
    })
    if (item) evidence.push({
      kind: by === 'similar' ? 'warning' : 'check_ok', field: `invoice.lines.${i}.item_id`,
      text: by === 'similar'
        ? { nl: `Regel ${no} lijkt op je product ${item.sku} ${item.name_nl}. Controleer of dat klopt: de regel komt dan op voorraad.`, en: `Line ${no} looks like your product ${item.sku} ${item.name_en}. Check that: the line then goes into stock.` }
        : { nl: `Regel ${no} is je product ${item.sku} ${item.name_nl} en komt op voorraad`, en: `Line ${no} is your product ${item.sku} ${item.name_en} and goes into stock` },
    })
    else if (pick !== usual) evidence.push({
      kind: pick!.certainty === 'sure' ? 'check_ok' : 'warning', field: `invoice.lines.${i}.account_id`,
      text: { nl: `Regel ${no} op ${pick!.account.code} ${pick!.account.name_nl}: ${pick!.reason.nl}`, en: `Line ${no} on ${pick!.account.code} ${pick!.account.name_en}: ${pick!.reason.en}` },
    })
  }
  if (usual && lines.some((l) => l.item_id == null)) evidence.push({ kind: usual.certainty === 'sure' ? 'check_ok' : 'warning', field: 'invoice.lines.account_id', text: usual.reason })

  const home = who.country === company.country
  if (!home && (x.vat_cents ?? 0) > 0) {
    // VAT of another country cannot be deducted here: it is part of what the purchase cost
    lines.push({
      description: 'Buitenlandse btw (niet aftrekbaar) / Foreign VAT (not deductible)', qty_milli: sign * QTY_SCALE, unit_price_fc: x.vat_cents!, discount_bp: 0,
      tax_code_id: taxCodeFor(db, 'purchase', 1, who).id, account_id: lines.find((l) => l.item_id == null)?.account_id ?? null,
    })
    evidence.push({ kind: 'warning', field: `invoice.lines.${lines.length - 1}`, text: l10n((nl) => nl
      ? `De leverancier rekent ${money(x.vat_cents!, nl)} buitenlandse btw. Die kun je niet aftrekken in je aangifte en staat daarom als kosten op een eigen regel.`
      : `The supplier charges ${money(x.vat_cents!, nl)} of foreign VAT. It cannot be deducted in your return, so it is a cost on a line of its own.`) })
  }
  if (!home && !isEuCountry(who.country)) evidence.push({ kind: 'warning', field: 'invoice.lines.tax_code_id', text: {
    nl: 'Leverancier buiten de EU: controleer de btw-situatie. Bij diensten wordt de btw naar jou verlegd; bij goederen betaal je btw bij de invoer.',
    en: 'Supplier outside the EU: check the VAT situation. For services the VAT is reverse-charged to you; for goods you pay VAT at import.',
  } })
  const situations = listTaxCodes(db).filter((t) => lines.some((l) => l.tax_code_id === t.id))
  evidence.push({ kind: 'info', field: 'invoice.lines.tax_code_id', text: { nl: `Btw-situatie: ${situations.map((t) => t.name_nl).join(', ')}`, en: `VAT situation: ${situations.map((t) => t.name_en).join(', ')}` } })

  const issue_date = x.issue_date ?? today()
  if (currency !== company.base_currency) {
    try {
      rateOn(db, currency, issue_date)
    } catch {
      evidence.push({ kind: 'warning', field: 'invoice.fx_rate_micro', text: {
        nl: `Er is geen wisselkoers voor ${currency} op ${issue_date}. Vul de koers in voordat je goedkeurt.`, en: `There is no exchange rate for ${currency} on ${issue_date}. Enter the rate before you approve.`,
      } })
    }
  }

  const invoice: DraftInvoice = {
    kind: 'purchase', contact_id: match.contact?.id ?? null, issue_date, due_date: x.due_date && x.due_date >= issue_date ? x.due_date : null,
    currency, external_ref: x.number?.slice(0, 60) ?? null, document_id: id, lines,
  }
  // the proof that the draft is the document: the core's own arithmetic on these lines against the printed total
  try {
    const got = previewTotals(db, invoice).gross_fc
    const want = x.gross_cents == null ? null : sign * x.gross_cents
    const codes = new Set(lines.map((l) => l.tax_code_id)).size
    evidence.push(want == null
      ? { kind: 'warning', field: 'invoice.lines', text: l10n((nl) => (nl ? `Op het document is geen totaalbedrag gelezen; het concept komt uit op ${money(got, nl)}` : `No total was read from the document; the draft comes to ${money(got, nl)}`)) }
      : got === want
        ? { kind: 'check_ok', field: 'invoice.lines', text: l10n((nl) => (nl ? `Het concept komt uit op hetzelfde totaal als het document: ${money(want, nl)}` : `The draft comes to the same total as the document: ${money(want, nl)}`)) }
        : { kind: Math.abs(got - want) <= codes ? 'warning' : 'check_failed', field: 'invoice.lines', text: l10n((nl) => nl
          ? `Het concept komt uit op ${money(got, nl)}, op het document staat ${money(want, nl)}${Math.abs(got - want) <= codes ? ' (afrondingsverschil in de btw)' : ''}`
          : `The draft comes to ${money(got, nl)}, the document says ${money(want, nl)}${Math.abs(got - want) <= codes ? ' (a rounding difference in the VAT)' : ''}`) })
  } catch (e) {
    const why = e instanceof DomainError ? e.text : { nl: '', en: '' }
    evidence.push({ kind: 'check_failed', field: 'invoice.lines', text: { nl: `Het concept kon niet worden doorgerekend. ${why.nl}`.trim(), en: `The draft could not be computed. ${why.en}`.trim() } })
  }

  const number = x.number ? ` ${x.number}` : ''
  return {
    invoice, evidence,
    title: { nl: `${credit ? 'Creditfactuur' : 'Inkoopfactuur'}${number} van ${name ?? 'onbekende leverancier'}`, en: `${credit ? 'Credit note' : 'Bill'}${number} from ${name ?? 'unknown supplier'}` },
  }
}

/** A customer's order becomes a draft sales invoice: their quantities, your products and prices. */
function orderDraft(db: DB, id: number, x: ExtractedInvoice, match: ContactMatch): Draft {
  if (!x.lines.length) return { note: NOTE.noOrderLines }
  const company = getCompany(db)
  const who = match.contact ?? match.new_contact ?? { country: company.country, vat_id: null }
  const currency = match.contact?.currency ?? company.base_currency
  const money = moneyIn(currency)
  const local = who.country === company.country
  const evidence: Evidence[] = []
  const lines = x.lines.map((l, i): DraftLine => {
    const { item, by } = matchItem(db, l.description)
    const said = `"${l.description.slice(0, 80)}"`
    const field = `invoice.lines.${i}.item_id`
    if (!item) evidence.push({ kind: 'warning', field, text: {
      nl: `Regel ${i + 1}: ${said} staat niet in je producten. Kies een product of vul zelf een prijs in.`, en: `Line ${i + 1}: ${said} is not one of your products. Choose a product or enter a price yourself.`,
    } })
    else if (by === 'similar' || !item.sales_price_cents) evidence.push({ kind: 'warning', field, text: by === 'similar'
      ? { nl: `Regel ${i + 1}: ${said} lijkt op ${item.sku} ${item.name_nl}. Controleer of dit het juiste product is.`, en: `Line ${i + 1}: ${said} looks like ${item.sku} ${item.name_en}. Check that this is the right product.` }
      : { nl: `Regel ${i + 1}: ${item.sku} ${item.name_nl} heeft nog geen verkoopprijs. Vul een prijs in.`, en: `Line ${i + 1}: ${item.sku} ${item.name_en} has no sales price yet. Enter a price.` } })
    else evidence.push({ kind: 'check_ok', field, text: l10n((nl) => nl
      ? `Regel ${i + 1}: ${said} is ${item.sku} ${item.name_nl}, ${money(item.sales_price_cents, nl)} uit je prijslijst`
      : `Line ${i + 1}: ${said} is ${item.sku} ${item.name_en}, ${money(item.sales_price_cents, nl)} from your price list`) })
    return {
      item_id: item?.id ?? null, description: item ? (local ? item.name_nl : item.name_en) : l.description.slice(0, 300),
      qty_milli: l.qty_milli && l.qty_milli > 0 ? l.qty_milli : QTY_SCALE, unit_price_fc: item?.sales_price_cents ?? 0, discount_bp: 0,
      tax_code_id: taxCodeFor(db, 'sale', null, who, item ? item.kind === 'stock' : true, rateOf(db, item?.sales_tax_code_id ?? null)).id, account_id: null,
    }
  })
  const invoice: DraftInvoice = { kind: 'sale', contact_id: match.contact?.id ?? null, issue_date: today(), currency, document_id: id, lines }
  try {
    const { gross_fc, tax_fc } = previewTotals(db, invoice)
    evidence.push({ kind: 'info', field: 'invoice.lines', text: l10n((nl) => nl
      ? `Het concept komt uit op ${money(gross_fc, nl)} incl. ${money(tax_fc, nl)} btw`
      : `The draft comes to ${money(gross_fc, nl)} incl. ${money(tax_fc, nl)} VAT`) })
  } catch (e) {
    const why = e instanceof DomainError ? e.text : { nl: '', en: '' }
    evidence.push({ kind: 'check_failed', field: 'invoice.lines', text: { nl: `Het concept kon niet worden doorgerekend. ${why.nl}`.trim(), en: `The draft could not be computed. ${why.en}`.trim() } })
  }
  const name = match.contact?.name ?? x.party.name
  return { invoice, evidence, title: { nl: `Bestelling van ${name ?? 'onbekende klant'}`, en: `Order from ${name ?? 'unknown customer'}` } }
}

// ------------------------------------------------------------------ queue

// Reading a document with a local model takes seconds to minutes, so an upload answers at once and the work is
// done here, one document at a time (the model runs one request at a time anyway). In-process and per database:
// what is still 'new' when the app starts is queued again by startDocumentQueue.
interface Queue { waiting: number[]; current: { id: number; step: Step } | null; idle: Promise<void> }
const queues = new WeakMap<DB, Queue>()
const queueOf = (db: DB): Queue => queues.get(db) ?? (queues.set(db, { waiting: [], current: null, idle: Promise.resolve() }), queues.get(db)!)

/** Put a stored document in line for processDocument. Returns at once; a document already in line is not added twice. */
export function enqueueDocument(db: DB, id: number): void {
  const q = queueOf(db)
  if (q.current?.id === id || q.waiting.includes(id)) return
  q.waiting.push(id)
  q.idle = q.idle.then(async () => {
    q.waiting.shift()
    q.current = { id, step: 'reading' }
    try {
      await processDocument(db, id, { onStep: (step) => (q.current = { id, step }) })
    } catch (e) {
      console.error(`[helder] document ${id} was skipped`, e) // deleted meanwhile, or the database was closed
    } finally {
      q.current = null
    }
  })
}

/** Documents waiting or being processed. */
export const queueLength = (db: DB): number => {
  const q = queues.get(db)
  return q ? q.waiting.length + (q.current ? 1 : 0) : 0
}

/** Resolves when everything queued so far has been processed (tests, and a clean shutdown). */
export const documentQueueIdle = (db: DB): Promise<void> => queueOf(db).idle

/** Call once at startup: documents that were still waiting when the app stopped are queued again. Returns how many. */
export function startDocumentQueue(db: DB): number {
  const ids = all<{ id: number }>(db, "SELECT id FROM documents WHERE status = 'new' ORDER BY id")
  for (const { id } of ids) enqueueDocument(db, id)
  return ids.length
}

export interface Progress { state: 'queued' | Step | 'done' | 'failed'; ahead: number; text: L10n }

const PROGRESS: Record<Exclude<Progress['state'], 'queued'>, L10n> = {
  reading: { nl: 'Bestand wordt gelezen', en: 'Reading the file' },
  extracting: { nl: 'Gegevens worden uitgelezen (dit kan een minuut duren)', en: 'Extracting the data (this can take a minute)' },
  matching: { nl: 'Controleren en koppelen', en: 'Checking and matching' },
  done: { nl: 'Klaar', en: 'Done' },
  failed: { nl: 'Niet gelukt', en: 'Did not work' },
}

/** Where a document is on its way to a proposal; `ahead` = documents that go first. */
export function documentProgress(db: DB, doc: Pick<DocumentRow, 'id' | 'status'>): Progress {
  if (doc.status !== 'new') {
    const state = doc.status === 'processed' ? 'done' : 'failed'
    return { state, ahead: 0, text: PROGRESS[state] }
  }
  const q = queues.get(db)
  if (q?.current?.id === doc.id) return { state: q.current.step, ahead: 0, text: PROGRESS[q.current.step] }
  const ahead = Math.max(q?.waiting.indexOf(doc.id) ?? 0, 0) + (q?.current ? 1 : 0)
  return { state: 'queued', ahead, text: { nl: ahead ? `Wacht op verwerking (${ahead} ervoor)` : 'Wacht op verwerking', en: ahead ? `Waiting to be processed (${ahead} ahead)` : 'Waiting to be processed' } }
}
