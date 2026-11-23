// The bank over HTTP: import a statement file, see what is still open, explain a line. Mounted at /api/bank.
import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'
import { DomainError, notFound, type L10n } from '../../shared/errors'
import { BankReconcileInput, type Account, type BankAccount, type BankTransaction, type Payment, type TaxCode } from '../../shared/types'
import { normalizeIban } from '../../shared/validators'
import { proposeBankMatches, type BankMatchResult } from '../ai/bankmatch'
import type { Ctx } from '../app'
import { today } from '../clock'
import { MAX_BANK_FILE_BYTES, currencyError, fileTooLarge, parseBankFile, type BankFileFormat } from '../bank/parse'
import { getBankTransaction, importBankTransactions, linkToManual, listBankTransactions, reconcile, unreconcile } from '../core/bank'
import { listInvoices } from '../core/documents'
import { accountBalance, controlOf } from '../core/ledger'
import { listAccounts, listTaxCodes } from '../core/masterdata'
import { listProposals, supersede, type Proposal } from '../core/proposals'
import { all, get, tx, type DB } from '../db'

/** `balance_cents`: what the books say is in the account today, the cut-off of the cash tile. `last_line_date`: up to when statements were imported. */
export interface BankAccountRow extends BankAccount { balance_cents: number; last_line_date: string | null; open_count: number }
/** `invoice_numbers`: what a reconciled line settled. `proposal_id`: a suggestion that waits for a decision on an open line. */
export type BankTxRow = BankTransaction & { invoice_numbers: string[]; proposal_id: number | null }
/** Counts over the same account, text and dates as the list, whatever its status filter: "matched van total gematcht". */
export interface BankHeader { total: number; matched: number; open: number; open_in_cents: number; open_out_cents: number } // both sums positive
export interface BankTxList { rows: BankTxRow[]; next_offset: number | null; header: BankHeader }
export type BankPaymentRow = Payment & { invoice_number: string; invoice_kind: 'sale' | 'purchase'; contact_id: number; contact_name: string }
export interface BankTxDetail {
  transaction: BankTransaction
  account: BankAccount
  journal_entry_id: number | null // drill-down: GET /api/ledger/entries/:id
  payments: BankPaymentRow[] // what the line settles now; empty for an open line and for a line booked on accounts only
  proposal: Proposal | null // the pending suggestion for this line
}
/** `match`: what the matcher made of the lines that are open after this import; null when it failed (the import itself stands). */
export interface BankImportResult { inserted: number; duplicates: number; warnings: L10n[]; account: BankAccount; format: BankFileFormat; match: BankMatchResult | null }
export type MatchReason = 'number' | 'amount' | 'iban' | 'name'
export interface InvoiceOption {
  invoice_id: number; kind: 'sale' | 'purchase'; credit_note: boolean; number: string; external_ref: string | null
  contact_id: number; contact_name: string; issue_date: string; due_date: string; currency: string
  open_fc: number // still open in the invoice's own currency, positive
  open_cents: number // the same as the books carry it in base currency, positive
  reasons: { code: MatchReason; text: L10n }[] // why this one is likely; empty = nothing points at it
}
export interface BankTxOptions {
  transaction: BankTransaction
  invoices: InvoiceOption[] // open documents that fit the direction of the money, the most likely first
  accounts: Account[] // what a loose amount may be booked on
  tax_codes: TaxCode[]
  manual_matches: BankTransaction[] // payments recorded by hand that this line may be the bank's copy of (POST .../link)
}

const Id = z.coerce.number().int().positive()
const ListQuery = z.object({
  bank_account_id: Id.optional(), status: z.enum(['open', 'reconciled', 'all']).default('all'), text: z.string().optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
})
const Allocations = BankReconcileInput.pick({ allocations: true })
const Link = z.object({ manual_tx_id: Id })
const MatchBody = z.object({ use_model: z.boolean().default(false) })

const id = (c: Context) => Id.parse(c.req.param('id'))
const err = (code: string, nl: string, en: string, status: 400 | 422 = 422, details?: unknown) => new DomainError(code, { nl, en }, status, details)

function accounts(db: DB): BankAccountRow[] {
  return all<Omit<BankAccountRow, 'balance_cents'>>(db,
    `SELECT a.*, (SELECT MAX(date) FROM bank_transactions WHERE bank_account_id = a.id AND manual = 0) AS last_line_date,
            (SELECT COUNT(*) FROM bank_transactions WHERE bank_account_id = a.id AND manual = 0 AND status = 'open') AS open_count
       FROM bank_accounts a ORDER BY a.id`).map((a) => ({ ...a, balance_cents: accountBalance(db, a.account_id, today()) }))
}

/** The payments a line stands for now: those of an explanation that was undone do not count. */
function paymentsOf(db: DB, t: BankTransaction): BankPaymentRow[] {
  return t.journal_entry_id == null ? [] : all<BankPaymentRow>(db,
    `SELECT p.*, i.number AS invoice_number, i.kind AS invoice_kind, i.contact_id, c.name AS contact_name
       FROM payments p JOIN invoices i ON i.id = p.invoice_id JOIN contacts c ON c.id = i.contact_id
      WHERE p.bank_tx_id = ? AND p.journal_entry_id = ? ORDER BY p.id`, t.id, t.journal_entry_id)
}

const pendingProposal = (db: DB, bankTxId: number): Proposal | null => listProposals(db, { status: 'pending', bank_tx_id: bankTxId })[0] ?? null

function list(db: DB, { status, limit, offset, ...filter }: z.infer<typeof ListQuery>): BankTxList {
  const every = listBankTransactions(db, filter)
  const open = every.filter((t) => t.status === 'open')
  const shown = status === 'all' ? every : status === 'open' ? open : every.filter((t) => t.status === 'reconciled')
  const openSum = (sign: number) => open.reduce((s, t) => s + Math.max(0, sign * t.amount_cents), 0)
  return {
    // shortcut: the core list has no paging, a page is cut from the whole list; page in SQL when an account holds tens of thousands of lines
    rows: shown.slice(offset, offset + limit).map((t) => ({
      ...t, invoice_numbers: paymentsOf(db, t).map((p) => p.invoice_number), proposal_id: t.status === 'open' ? pendingProposal(db, t.id)?.id ?? null : null,
    })),
    next_offset: offset + limit < shown.length ? offset + limit : null,
    header: { total: every.length, matched: every.length - open.length, open: open.length, open_in_cents: openSum(1), open_out_cents: openSum(-1) },
  }
}

function detail(db: DB, bankTxId: number): BankTxDetail {
  const transaction = getBankTransaction(db, bankTxId)
  return {
    transaction,
    account: get<BankAccount>(db, 'SELECT * FROM bank_accounts WHERE id = ?', transaction.bank_account_id)!,
    journal_entry_id: transaction.journal_entry_id,
    payments: paymentsOf(db, transaction),
    proposal: pendingProposal(db, bankTxId),
  }
}

/** The account a file belongs to: the one the file names, else the one the user chose, else the only one there is. */
function accountFor(db: DB, iban: string | null, chosenId: number | undefined): BankAccount {
  const known = all<BankAccount>(db, 'SELECT * FROM bank_accounts ORDER BY id')
  if (iban) {
    const named = known.find((a) => normalizeIban(a.iban) === iban)
    // importing it into another account would put someone else's money in the books
    if (!named) throw err('BANK_ACCOUNT_UNKNOWN', `Dit bestand is van rekening ${iban}. Die rekening staat nog niet in Helder; voeg haar eerst toe bij Instellingen.`,
      `This file is about account ${iban}. That account is not in Helder yet; add it under Settings first.`, 422, { iban })
    return named
  }
  if (chosenId != null) {
    const chosen = known.find((a) => a.id === chosenId)
    if (!chosen) throw notFound('Bank account')
    return chosen
  }
  if (known.length === 1) return known[0]
  throw known.length
    ? err('BANK_ACCOUNT_REQUIRED', 'Dit bestand zegt niet van welke rekening het is. Kies de rekening.', 'This file does not say which account it is about. Choose the account.')
    : err('BANK_ACCOUNT_REQUIRED', 'Voeg eerst een bankrekening toe bij Instellingen.', 'Add a bank account under Settings first.')
}

function importFile(db: DB, file: File, bytes: Uint8Array, chosenId: number | undefined): Omit<BankImportResult, 'match'> {
  const parsed = parseBankFile(file.name, bytes)
  const account = accountFor(db, parsed.iban, chosenId)
  if (parsed.currency && parsed.currency !== account.currency) throw currencyError(parsed.currency, account.currency)
  return { ...importBankTransactions(db, parsed.rows.map((r) => ({ ...r, bank_account_id: account.id }))), warnings: parsed.warnings, account, format: parsed.format }
}

/** Letters and digits only, without case or accents: "B.V." = "bv", "2026-0002" = "2026 0002". */
const compact = (s: string | null) => (s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
// the invoice number names the invoice; after that an exact amount says more than a known payer, and a known account number more than a name
const WEIGHT: Record<MatchReason, number> = { number: 8, amount: 4, iban: 3, name: 2 }
const REASON: Record<MatchReason, L10n> = {
  number: { nl: 'Factuurnummer staat in de omschrijving', en: 'Invoice number is in the description' },
  amount: { nl: 'Bedrag is precies wat nog openstaat', en: 'Amount is exactly what is still open' },
  iban: { nl: 'Rekeningnummer hoort bij dit contact', en: 'Account number belongs to this contact' },
  name: { nl: 'Naam komt overeen', en: 'Name matches' },
}

function options(db: DB, bankTxId: number): BankTxOptions {
  const t = getBankTransaction(db, bankTxId)
  const dir = Math.sign(t.amount_cents)
  const paid = new Map(all<{ invoice_id: number; cents: number }>(db, 'SELECT invoice_id, SUM(amount_cents) AS cents FROM payments GROUP BY invoice_id').map((p) => [p.invoice_id, p.cents]))
  const ibanOf = new Map(all<{ id: number; iban: string | null }>(db, 'SELECT id, iban FROM contacts').map((k) => [k.id, k.iban]))
  // contacts whose invoices were paid from (or to) this account number before, as the bank reported it
  const paidBefore = new Set(t.counterparty_iban == null ? [] : all<{ contact_id: number }>(db,
    `SELECT DISTINCT i.contact_id FROM bank_transactions b JOIN payments p ON p.bank_tx_id = b.id JOIN invoices i ON i.id = p.invoice_id
      WHERE b.counterparty_iban = ? AND b.manual = 0 AND b.status = 'reconciled'`, t.counterparty_iban).map((r) => r.contact_id))
  const text = compact(`${t.counterparty_name ?? ''} ${t.description}`)
  const payer = compact(t.counterparty_name)

  const invoices = listInvoices(db, { open: true })
    // money in settles a sales invoice or a purchase credit note, money out a bill or a sales credit note
    .filter((i) => (i.kind === 'sale' ? 1 : -1) * Math.sign(i.gross_fc) === dir)
    .map((i) => {
      const open_cents = Math.abs(i.gross_cents - (paid.get(i.id) ?? 0))
      const name = compact(i.contact_name)
      const hit: Record<MatchReason, boolean> = {
        // under four characters a number is found in any text
        number: [i.number, i.external_ref].some((n) => compact(n).length >= 4 && text.includes(compact(n))),
        amount: open_cents === Math.abs(t.amount_cents),
        iban: t.counterparty_iban != null && (ibanOf.get(i.contact_id) === t.counterparty_iban || paidBefore.has(i.contact_id)),
        // the bank often cuts a name short: "Branderij Van Dijk" is still Branderij Van Dijk B.V.
        name: name.length >= 4 && (text.includes(name) || (payer.length >= 4 && name.includes(payer))),
      }
      const codes = (Object.keys(WEIGHT) as MatchReason[]).filter((k) => hit[k])
      const option: InvoiceOption = {
        invoice_id: i.id, kind: i.kind, credit_note: i.gross_fc < 0, number: i.number!, external_ref: i.external_ref,
        contact_id: i.contact_id, contact_name: i.contact_name, issue_date: i.issue_date, due_date: i.due_date, currency: i.currency,
        open_fc: Math.abs(i.open_fc), open_cents, reasons: codes.map((code) => ({ code, text: REASON[code] })),
      }
      return { option, score: codes.reduce((s, k) => s + WEIGHT[k], 0) }
    })
    // equally likely: the one that has been waiting longest
    .sort((a, b) => b.score - a.score || a.option.due_date.localeCompare(b.option.due_date) || a.option.invoice_id - b.option.invoice_id)
    .map((r) => r.option)

  return {
    transaction: t,
    invoices,
    accounts: listAccounts(db).filter((a) => a.active && !controlOf(db, a.id)),
    tax_codes: listTaxCodes(db).filter((k) => k.active),
    manual_matches: t.manual || t.status !== 'open' ? [] : all<BankTransaction>(db,
      "SELECT * FROM bank_transactions WHERE manual = 1 AND status = 'reconciled' AND bank_account_id = ? AND amount_cents = ? ORDER BY date DESC, id DESC", t.bank_account_id, t.amount_cents),
  }
}

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/accounts', (c) => c.json(accounts(ctx.db)))
  app.get('/transactions', (c) => c.json(list(ctx.db, ListQuery.parse(c.req.query()))))
  app.get('/transactions/:id', (c) => c.json(detail(ctx.db, id(c))))
  app.get('/transactions/:id/options', (c) => c.json(options(ctx.db, id(c))))

  // multipart: file (+ bank_account_id). The same file twice adds nothing the second time.
  app.post('/import',
    // refused while it comes in, before it is held in memory; the margin is for the multipart wrapping around the file
    bodyLimit({ maxSize: MAX_BANK_FILE_BYTES + 64 * 1024, onError: () => { throw fileTooLarge() } }),
    async (c) => {
      const form = await c.req.parseBody().catch(() => ({}) as Record<string, string | File>)
      const { file } = form
      if (!(file instanceof File)) throw err('BANK_FILE_MISSING', 'Kies een bestand van je bank om te importeren', 'Choose a file from your bank to import', 400)
      const imported = importFile(ctx.db, file, new Uint8Array(await file.arrayBuffer()), Id.optional().parse(form.bank_account_id || undefined))
      // suggestions at once, by the rules only (the model takes seconds per line: POST /match). The lines are in: a matcher that fails must not make the import look failed.
      const match = await proposeBankMatches(ctx.db).catch((e) => (console.error('[helder] bank matcher failed after import', e), null))
      return c.json<BankImportResult>({ ...imported, match })
    })

  // body (optional): { use_model }. Suggests an explanation for every open line that has none waiting; safe to repeat.
  app.post('/match', async (c) => {
    const text = (await c.req.text()).trim()
    return c.json<BankMatchResult>(await proposeBankMatches(ctx.db, { useModel: MatchBody.parse(text ? JSON.parse(text) : {}).use_model }))
  })

  // body: { allocations } as in BankReconcileInput; the line is the one in the path
  app.post('/transactions/:id/reconcile', async (c) => {
    const input = { bank_tx_id: id(c), ...Allocations.parse(await c.req.json()) }
    tx(ctx.db, () => {
      reconcile(ctx.db, input)
      // the person explained the line: a suggestion for it has nothing left to suggest
      supersede(ctx.db, `bank:${input.bank_tx_id}`, input.bank_tx_id)
    })
    return c.json(detail(ctx.db, input.bank_tx_id))
  })
  app.post('/transactions/:id/unreconcile', (c) => c.json(detail(ctx.db, unreconcile(ctx.db, id(c)).id)))
  // answers with the line that survives: the payment recorded by hand, now carrying what the bank reported
  app.post('/transactions/:id/link', async (c) => c.json(detail(ctx.db, linkToManual(ctx.db, id(c), Link.parse(await c.req.json()).manual_tx_id).id)))

  return app
}
