// Everything the inbox decides outside JSX: queue order, keyboard, what an edit sends.
import type { ProposalView } from '../../../server/routes/ai'
import type { Evidence, InvoiceInput, InvoiceProposalPayload, ProposalKind } from '../../../shared/types'
import type { Certainty } from '../../components/ui'

export const LEVEL: Record<ProposalView['certainty'], Certainty> = { sure: 'zeker', check: 'controleer', unsure: 'onzeker' }

// documents first (what the owner dropped in), then what Helder prepared on its own
export const KIND_ORDER: ProposalKind[] = ['bill', 'invoice', 'bank_match', 'purchase_order', 'reminder', 'journal', 'contact']
/** Approving these books at once; the others only make a draft or a note. */
export const POSTS_AT_ONCE: ProposalKind[] = ['bank_match', 'journal']

export interface Group { kind: ProposalKind; rows: ProposalView[] }

/** The queue as shown: one group per kind in a fixed order, the server's order (newest first) inside a group. */
export function groupByKind(list: ProposalView[]): Group[] {
  return KIND_ORDER.map((kind) => ({ kind, rows: list.filter((p) => p.kind === kind) })).filter((g) => g.rows.length > 0)
}

/** The chips on a queue row: what failed first, then what needs a look. Passed checks and notes are not reasons to stop. */
export function reasonChips(evidence: Evidence[]): Evidence[] {
  return [...evidence.filter((e) => e.kind === 'check_failed'), ...evidence.filter((e) => e.kind === 'warning')]
}

/** False when the server already said approval cannot work as it stands: nothing to read, or an invoice with a problem. */
export function canApprove(p: ProposalView): boolean {
  return p.status === 'pending' && p.display != null && !(p.display.type === 'invoice' && p.display.problem != null)
}

export type KeyAction = 'next' | 'prev' | 'approve' | 'edit' | 'reject' | 'approveAll'
interface Key { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
interface Target { tagName?: string; isContentEditable?: boolean; dataset?: { queue?: string } }

/**
 * What a key press means in the queue. Never while typing in a field, and never with Ctrl/Cmd/Alt (browser shortcuts).
 * Enter on a button or link belongs to that control: it must not also approve. A queue row (data-queue) is the
 * exception: after clicking a proposal, Enter approves it. `chosen` = the owner picked the proposal on screen (click,
 * J/K, a link); when false it is only the first of the queue shown by default, and a stray Enter must not approve it.
 */
export function keyAction(e: Key, target: Target | null, chosen = true): KeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null
  const tag = target?.tagName?.toUpperCase() ?? ''
  if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return null
  const key = e.key.toLowerCase()
  if (e.shiftKey) return key === 'a' ? 'approveAll' : null
  if (key === 'enter') {
    const row = target?.dataset?.queue !== undefined
    return row || (chosen && !['BUTTON', 'A', 'SUMMARY'].includes(tag)) ? 'approve' : null
  }
  return key === 'j' ? 'next' : key === 'k' ? 'prev' : key === 'e' ? 'edit' : key === 'x' ? 'reject' : null
}

/** J/K: the id one step on, staying on the ends; the first one when nothing is selected. */
export function neighbour(ids: number[], id: number | null, step: 1 | -1): number | null {
  if (ids.length === 0) return null
  const i = id == null ? -1 : ids.indexOf(id)
  return i < 0 ? ids[0] : ids[Math.min(Math.max(i + step, 0), ids.length - 1)]
}

/** What to select once `id` has been decided and leaves the queue: the one below it, else the one above. */
export function afterDecision(ids: number[], id: number): number | null {
  const i = ids.indexOf(id)
  return i < 0 ? ids[0] ?? null : ids[i + 1] ?? ids[i - 1] ?? null
}

/** A change to one line of the draft. Choosing a product drops the account, so the product's own account applies. */
export function patchLine(p: InvoiceProposalPayload, index: number, patch: Partial<InvoiceProposalPayload['invoice']['lines'][number]>): InvoiceProposalPayload {
  const lines = p.invoice.lines.map((l, i) => (i === index ? { ...l, ...patch, ...('item_id' in patch ? { account_id: null } : {}) } : l))
  return { ...p, invoice: { ...p.invoice, lines } }
}

/** Choosing an existing contact; null goes back to "create the contact that was read from the document". */
export function setContact(p: InvoiceProposalPayload, original: InvoiceProposalPayload, contactId: number | null): InvoiceProposalPayload {
  return { ...p, invoice: { ...p.invoice, contact_id: contactId }, new_contact: contactId == null ? original.new_contact : null }
}

/** The edited draft as POST /invoices/preview takes it; null while the contact does not exist yet (the preview needs one). */
export function previewInput(p: InvoiceProposalPayload): InvoiceInput | null {
  return p.invoice.contact_id == null ? null : { ...p.invoice, contact_id: p.invoice.contact_id }
}
