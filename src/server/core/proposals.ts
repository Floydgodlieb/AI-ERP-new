// AI proposals: the only rows AI code may write. A person approves; the payload then goes through the same core
// function the UI uses, so nothing an engine suggests reaches the books unchecked.
import { z } from 'zod'
import { DomainError, notFound, toDomainError } from '../../shared/errors'
import {
  Evidence, PROPOSAL_KINDS, PROPOSAL_PAYLOADS,
  type BankReconcileInput, type ContactInput, type InvoiceProposalPayload, type JournalInput, type ProposalKind, type ProposalRow, type PurchaseOrderInput, type ReminderPayload,
} from '../../shared/types'
import { all, get, run, tx, type DB } from '../db'
import { audit } from './audit'
import { reconcile } from './bank'
import { createInvoice } from './documents'
import { postManualEntry } from './ledger'
import { createContact, getContact } from './masterdata'
import { createPurchaseOrder } from './purchasing'

export const ProposalInput = z.object({
  kind: z.enum(PROPOSAL_KINDS),
  title: z.object({ nl: z.string().trim().min(1), en: z.string().trim().min(1) }),
  payload: z.unknown(), // checked against PROPOSAL_PAYLOADS[kind]
  evidence: z.array(Evidence).default([]),
  confidence: z.int().min(0).max(100).default(0),
  engine: z.string().trim().min(1), // 'rules' | 'ollama:<model>' | 'autopilot'
  dedupe_key: z.string().min(1).nullish(),
  document_id: z.int().positive().nullish(),
  bank_tx_id: z.int().positive().nullish(), // bank_match: defaults to the bank line in the payload
})
export type ProposalInput = z.input<typeof ProposalInput>

/** A proposal row with its JSON columns parsed. */
export type Proposal = Omit<ProposalRow, 'payload' | 'evidence'> & { payload: unknown; evidence: Evidence[] }
export interface ProposalFilter { status?: ProposalRow['status']; kind?: ProposalKind; document_id?: number; bank_tx_id?: number }

const ORIGIN = 'ai_approved'
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ','now')" // wall-clock audit stamp, the same format as created_at
const err = (code: string, nl: string, en: string, status: 400 | 409 | 422 = 422, details?: unknown) => new DomainError(code, { nl, en }, status, details)

/** Paths of the keys in `input` that the schema dropped. */
function unknownKeys(input: unknown, parsed: unknown, path = ''): string[] {
  if (Array.isArray(input)) return input.flatMap((v, i) => unknownKeys(v, (parsed as unknown[])[i], `${path}[${i}]`))
  if (input === null || typeof input !== 'object') return []
  const known = parsed as Record<string, unknown>
  return Object.entries(input).flatMap(([k, v]) => {
    const at = path ? `${path}.${k}` : k
    return v === undefined ? [] : k in known ? unknownKeys(v, known[k], at) : [at]
  })
}

/**
 * The payload as the core will receive it. Zod drops keys it does not know; here they are refused, so a payload
 * that carries its own totals cannot look as if those were checked. Throws ZodError, UNKNOWN_FIELD, PROPOSAL_KIND_MISMATCH.
 */
function checked(kind: ProposalKind, payload: unknown): unknown {
  const parsed = PROPOSAL_PAYLOADS[kind].parse(payload)
  const extra = unknownKeys(payload, parsed)
  if (extra.length) throw err('UNKNOWN_FIELD', `Het voorstel bevat velden die niet zijn toegestaan: ${extra.join(', ')}`, `The proposal has fields that are not allowed: ${extra.join(', ')}`, 400, extra)
  if ((kind === 'bill' || kind === 'invoice') && (parsed as InvoiceProposalPayload).invoice.kind !== (kind === 'bill' ? 'purchase' : 'sale'))
    throw err('PROPOSAL_KIND_MISMATCH', 'Het soort factuur past niet bij dit voorstel', 'The kind of document does not fit this proposal', 400)
  return parsed
}

const parse = (r: ProposalRow): Proposal => ({ ...r, payload: JSON.parse(r.payload), evidence: JSON.parse(r.evidence) })

export function getProposal(db: DB, id: number): Proposal {
  const row = get<ProposalRow>(db, 'SELECT * FROM proposals WHERE id = ?', id)
  if (!row) throw notFound('Proposal')
  return parse(row)
}

/** Newest first. Every filter is optional; they are combined with AND. */
export function listProposals(db: DB, filter: ProposalFilter = {}): Proposal[] {
  // a fixed list: the column names go into the SQL, the filter may come straight from a query string
  const where = (['status', 'kind', 'document_id', 'bank_tx_id'] as const).filter((k) => filter[k] != null)
  return all<ProposalRow>(db, `SELECT * FROM proposals ${where.length ? `WHERE ${where.map((k) => `${k} = ?`).join(' AND ')}` : ''} ORDER BY id DESC`,
    ...where.map((k) => filter[k]!)).map(parse)
}

/**
 * Store a suggestion for a person to decide on. With a dedupe_key the same suggestion is made once: a second call
 * returns the existing row, whatever was decided about it. Throws ZodError, UNKNOWN_FIELD, PROPOSAL_KIND_MISMATCH,
 * CONSTRAINT (unknown document or bank line).
 */
export function createProposal(db: DB, input: ProposalInput): Proposal {
  const p = ProposalInput.parse(input)
  const payload = checked(p.kind, p.payload)
  return tx(db, () => {
    const existing = p.dedupe_key == null ? undefined : get<{ id: number }>(db, 'SELECT id FROM proposals WHERE dedupe_key = ?', p.dedupe_key)
    if (existing) return getProposal(db, existing.id)
    try {
      const id = run(db, 'INSERT INTO proposals(kind, title_nl, title_en, payload, evidence, confidence, engine, dedupe_key, document_id, bank_tx_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        p.kind, p.title.nl, p.title.en, JSON.stringify(payload), JSON.stringify(p.evidence), p.confidence, p.engine, p.dedupe_key ?? null, p.document_id ?? null,
        p.bank_tx_id ?? (p.kind === 'bank_match' ? (payload as BankReconcileInput).bank_tx_id : null))
      audit(db, `ai:${p.engine}`, 'proposal.create', 'proposal', id, { kind: p.kind })
      return getProposal(db, id)
    } catch (e) {
      throw toDomainError(e)
    }
  })
}

function pending(db: DB, id: number): ProposalRow {
  const row = get<ProposalRow>(db, 'SELECT * FROM proposals WHERE id = ?', id)
  if (!row) throw notFound('Proposal')
  if (row.status !== 'pending') throw err('PROPOSAL_DECIDED', 'Over dit voorstel is al beslist', 'This proposal has already been decided', 409)
  return row
}

/** Hand an approved payload to the core. Documents stay drafts: posting is a separate step by a person. */
function apply(db: DB, p: ProposalRow, payload: unknown): { result_type: string; result_id: number | null } {
  switch (p.kind) {
    case 'bill':
    case 'invoice': {
      const { invoice, new_contact } = payload as InvoiceProposalPayload
      // a contact that is already known wins, so approving twice the same supplier does not create it twice
      const contact_id = invoice.contact_id ?? (new_contact ? createContact(db, new_contact, ORIGIN).id : null)
      if (contact_id == null) throw err('CONTACT_REQUIRED', 'Kies eerst een contact', 'Choose a contact first')
      return { result_type: 'invoice', result_id: createInvoice(db, { ...invoice, contact_id, document_id: invoice.document_id ?? p.document_id }, ORIGIN).invoice.id }
    }
    case 'bank_match': return { result_type: 'bank_transaction', result_id: reconcile(db, payload as BankReconcileInput, ORIGIN).id }
    case 'purchase_order': return { result_type: 'purchase_order', result_id: createPurchaseOrder(db, payload as PurchaseOrderInput, ORIGIN).order.id }
    case 'journal': return { result_type: 'journal_entry', result_id: postManualEntry(db, payload as JournalInput, ORIGIN) }
    case 'contact': return { result_type: 'contact', result_id: createContact(db, payload as ContactInput, ORIGIN).id }
    case 'reminder': {
      const r = payload as ReminderPayload
      getContact(db, r.contact_id)
      for (const id of r.invoice_ids)
        if (!get(db, "SELECT 1 FROM invoices WHERE id = ? AND contact_id = ? AND kind = 'sale' AND status = 'posted'", id, r.contact_id)) throw notFound('Invoice')
      // shortcut: nothing is sent, the app has no mail connection; the log shows that the reminder was approved
      audit(db, ORIGIN, 'reminder.sent', 'contact', r.contact_id, { invoice_ids: r.invoice_ids, subject: r.subject })
      return { result_type: 'reminder', result_id: null }
    }
  }
}

/**
 * A person (or autopilot, within the owner's settings) approves, optionally after editing the payload: it is checked again and handed to the core with origin
 * 'ai_approved'. If the core refuses, nothing is written and the proposal stays pending.
 * Throws NOT_FOUND, PROPOSAL_DECIDED, createProposal's validation codes, CONTACT_REQUIRED + the codes of the core function.
 */
export function approveProposal(db: DB, id: number, editedPayload?: unknown, actor: 'user' | 'autopilot' = 'user'): Proposal {
  return tx(db, () => {
    const p = pending(db, id)
    const payload = checked(p.kind, editedPayload ?? JSON.parse(p.payload))
    const result = apply(db, p, payload)
    run(db, `UPDATE proposals SET status = 'approved', payload = ?, result_type = ?, result_id = ?, decided_at = ${NOW} WHERE id = ?`,
      JSON.stringify(payload), result.result_type, result.result_id, id)
    audit(db, actor, 'proposal.approve', 'proposal', id, { kind: p.kind, ...result, edited: editedPayload != null })
    return getProposal(db, id)
  })
}

/** Throws NOT_FOUND, PROPOSAL_DECIDED. */
export function rejectProposal(db: DB, id: number): Proposal {
  return tx(db, () => {
    pending(db, id)
    run(db, `UPDATE proposals SET status = 'rejected', decided_at = ${NOW} WHERE id = ?`, id)
    audit(db, 'user', 'proposal.reject', 'proposal', id)
    return getProposal(db, id)
  })
}

/**
 * Withdraw the pending suggestions whose dedupe_key starts with `dedupePrefix`; returns how many. Their key is
 * freed, so the same suggestion can be made again when it is true again. Decided proposals are left alone.
 * `bankTxId` narrows it to the suggestions for that bank line: 'bank:1' is also how the keys of line 10 start.
 */
export function supersede(db: DB, dedupePrefix: string, bankTxId?: number): number {
  if (!dedupePrefix) throw new RangeError('supersede needs a prefix: an empty one would withdraw every suggestion')
  return tx(db, () => {
    const n = Number(db.prepare(`UPDATE proposals SET status = 'superseded', dedupe_key = NULL WHERE status = 'pending' AND substr(dedupe_key, 1, length(?)) = ?${bankTxId == null ? '' : ' AND bank_tx_id = ?'}`)
      .run(dedupePrefix, dedupePrefix, ...(bankTxId == null ? [] : [bankTxId])).changes)
    if (n) audit(db, 'system', 'proposal.supersede', 'proposal', null, { prefix: dedupePrefix, count: n })
    return n
  })
}
