// What the bank screen decides outside JSX: the explanation being built in the dialog and what a key does.
import type { z } from 'zod'
import type { BankReconcileInput } from '../../../shared/types'

/** As it is sent: the server fills in what is left out. */
export type Allocation = z.input<typeof BankReconcileInput>['allocations'][number]

/** An open invoice that is ticked, with the bank money that goes to it. */
export interface Pick { invoice_id: number; amount_cents: number | null }
/** A loose amount booked straight to an account. `id` only keeps the rows apart on screen. */
export interface Split { id: number; account_id: number | null; amount_cents: number | null; tax_code_id: number | null; memo: string }
export interface Draft { picks: Pick[]; splits: Split[] }

export const EMPTY: Draft = { picks: [], splits: [] }

export const allocated = (d: Draft): number => [...d.picks, ...d.splits].reduce((sum, x) => sum + (x.amount_cents ?? 0), 0)
/** Bank money not yet explained; negative when too much was divided. */
export const remaining = (bankCents: number, d: Draft): number => Math.abs(bankCents) - allocated(d)

/** Tick or untick an invoice. Ticking gives it what is left of the bank amount, at most what the invoice still has open. */
export function togglePick(d: Draft, inv: { invoice_id: number; open_cents: number; foreign: boolean }, bankCents: number): Draft {
  if (d.picks.some((p) => p.invoice_id === inv.invoice_id)) return { ...d, picks: d.picks.filter((p) => p.invoice_id !== inv.invoice_id) }
  const rest = remaining(bankCents, d)
  // a foreign invoice is worth what the bank says it was: the exchange difference is the server's to book
  const amount = rest <= 0 ? inv.open_cents : inv.foreign ? rest : Math.min(rest, inv.open_cents)
  return { ...d, picks: [...d.picks, { invoice_id: inv.invoice_id, amount_cents: amount }] }
}

/** A new account row that takes what is left. */
export function addSplit(d: Draft, bankCents: number): Draft {
  const rest = remaining(bankCents, d)
  return { ...d, splits: [...d.splits, { id: Math.max(0, ...d.splits.map((s) => s.id)) + 1, account_id: null, amount_cents: rest > 0 ? rest : null, tax_code_id: null, memo: '' }] }
}

/** The request body, or null while a row is incomplete or the amounts do not add up to the bank line. */
export function toAllocations(d: Draft, bankCents: number): Allocation[] | null {
  const out: Allocation[] = []
  for (const p of d.picks) {
    if (!p.amount_cents || p.amount_cents < 0) return null
    // shortcut: no amount_fc is sent, so a foreign-currency invoice is always settled in full; add a field for the settled part when part payments in foreign currency occur
    out.push({ type: 'invoice', invoice_id: p.invoice_id, amount_cents: p.amount_cents })
  }
  for (const s of d.splits) {
    if (s.account_id == null || !s.amount_cents || s.amount_cents < 0) return null
    out.push({ type: 'account', account_id: s.account_id, amount_cents: s.amount_cents, tax_code_id: s.tax_code_id ?? undefined, memo: s.memo.trim() || undefined })
  }
  return out.length > 0 && remaining(bankCents, d) === 0 ? out : null
}

/** Start the dialog from Helder's suggestion, leaving out what can no longer be chosen. */
export function fromProposal(payload: unknown, invoiceIds: number[], accountIds: number[]): Draft {
  const list = (payload as { allocations?: Allocation[] } | null)?.allocations
  if (!Array.isArray(list)) return EMPTY
  const d: Draft = { picks: [], splits: [] }
  for (const a of list) {
    if (a.type === 'invoice' && invoiceIds.includes(a.invoice_id)) d.picks.push({ invoice_id: a.invoice_id, amount_cents: a.amount_cents })
    if (a.type === 'account' && accountIds.includes(a.account_id))
      d.splits.push({ id: d.splits.length + 1, account_id: a.account_id, amount_cents: a.amount_cents, tax_code_id: a.tax_code_id ?? null, memo: a.memo ?? '' })
  }
  return d
}

export type KeyAction = 'next' | 'prev' | 'approve' | 'explain' | 'reject'

/**
 * What a key does on the selected line. `typing`: the focus is in a text field; `onButton`: on a button or link
 * (Enter then belongs to that button); `elsewhere`: not on the line itself, so Enter must not post its suggestion
 * (the first line is selected without the owner choosing it).
 */
export function keyAction(
  e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean },
  row: { status: 'open' | 'reconciled'; proposal_id: number | null } | undefined,
  focus: { typing?: boolean; onButton?: boolean; elsewhere?: boolean } = {},
): KeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey || focus.typing) return null
  const key = e.key.toLowerCase()
  if (key === 'j') return 'next'
  if (key === 'k') return 'prev'
  if (!row) return null
  const suggested = row.status === 'open' && row.proposal_id != null
  if (key === 'enter') return focus.onButton ? null : !suggested ? 'explain' : focus.elsewhere ? null : 'approve'
  if (key === 'e') return 'explain'
  if (key === 'x') return suggested ? 'reject' : null
  return null
}
