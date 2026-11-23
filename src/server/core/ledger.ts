// The general ledger: the only code that writes journal entries. Entries are numbered without gaps and chained
// by hash, so any later change to posted history is detectable (verifyChain) as well as blocked (schema triggers).
import { createHash } from 'node:crypto'
import { isISODate, type ISODate } from '../../shared/dates'
import { DomainError, notFound, toDomainError } from '../../shared/errors'
import { JournalInput, type Account, type AccountRole, type JournalEntry, type JournalLine, type Origin } from '../../shared/types'
import type { z } from 'zod'
import { today } from '../clock'
import { all, get, getSetting, run, tx, type DB } from '../db'
import { audit } from './audit'

export interface EntryLine {
  account_id: number
  debit_cents: number
  credit_cents: number
  contact_id?: number | null
  item_id?: number | null
  tax_code_id?: number | null
  tax_kind?: JournalLine['tax_kind']
  memo?: string | null
  currency?: string | null // with amount_fc: the line originates in a foreign currency
  amount_fc?: number | null // signed, debit positive
}

export interface EntryInput {
  date: ISODate
  description: string
  source_type: 'manual' | 'invoice' | 'payment' | 'bank' | 'stock' | 'tax_return' | 'opening' | 'reversal'
  source_id?: number | null
  origin?: Origin
  reverses_id?: number | null
  lines: EntryLine[]
}

const err = (code: string, nl: string, en: string, status: 400 | 404 | 409 | 422 = 422) => new DomainError(code, { nl, en }, status)

/**
 * The sub-ledger an account is proven against, if any: receivables and payables against invoices, bank accounts
 * against bank lines, stock accounts against stock movements, tax accounts against the tax return. Only the module
 * that keeps that sub-ledger may book on such an account; a loose amount on it makes verifyBooks fail.
 */
export function controlOf(db: DB, accountId: number): 'ar' | 'ap' | 'bank' | 'inventory' | 'tax' | null {
  return get<{ kind: 'ar' | 'ap' | 'bank' | 'inventory' | 'tax' | null }>(db, `SELECT CASE
      WHEN role IN ('ar', 'ap') THEN role
      WHEN id IN (SELECT account_id FROM bank_accounts) THEN 'bank'
      WHEN role = 'inventory' OR id IN (SELECT inventory_account_id FROM items) THEN 'inventory'
      WHEN id IN (SELECT tax_account_id FROM tax_codes) OR id IN (SELECT rc_account_id FROM tax_codes) THEN 'tax' END AS kind
    FROM accounts WHERE id = ?`, accountId)?.kind ?? null
}

export const controlAccountError = () => err('CONTROL_ACCOUNT',
  'Op deze rekening kan niet rechtstreeks worden geboekt: ze wordt bijgehouden vanuit facturen, bank, voorraad of btw',
  'This account cannot be booked on directly: it is kept by invoices, bank lines, stock or the tax return')

/**
 * money.ts and node:sqlite throw RangeError when an amount leaves the range in which a JS number is exact.
 * From typed-in quantities and prices that is a user error (AMOUNT_TOO_LARGE), not a crash.
 */
export function exact<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    throw e instanceof RangeError ? err('AMOUNT_TOO_LARGE', 'Dit bedrag is te groot om te boeken', 'This amount is too large to be booked') : e
  }
}

type Hashed = Pick<JournalEntry, 'entry_no' | 'date' | 'description' | 'source_type' | 'reverses_id' | 'origin' | 'posted_at'>

/**
 * sha256(prev_hash + canonical JSON). Arrays in a fixed column order, so the result depends on stored values only.
 * source_id is left out: it may be linked once after posting.
 */
function hashEntry(prevHash: string | null, e: Hashed, lines: JournalLine[]): string {
  const canonical = JSON.stringify([
    e.entry_no, e.date, e.description, e.source_type, e.reverses_id, e.origin, e.posted_at,
    lines.map((l) => [l.line_no, l.account_id, l.debit_cents, l.credit_cents, l.currency, l.amount_fc, l.contact_id, l.item_id, l.tax_code_id, l.tax_kind, l.memo]),
  ])
  return createHash('sha256').update((prevHash ?? '') + canonical).digest('hex')
}

/**
 * Post a balanced entry and return its id. Call it inside the caller's own tx() so the entry and the document
 * it belongs to are committed together. Throws LEDGER_LINE_INVALID, LEDGER_EMPTY, LEDGER_UNBALANCED, INVALID_DATE,
 * PERIOD_LOCKED, ACCOUNT_INACTIVE, NOT_FOUND; the schema triggers raise the same codes as a backstop.
 */
export function postEntry(db: DB, input: EntryInput): number {
  const lines = input.lines.filter((l) => l.debit_cents !== 0 || l.credit_cents !== 0)
  for (const l of lines)
    if (!Number.isSafeInteger(l.debit_cents) || !Number.isSafeInteger(l.credit_cents) || l.debit_cents < 0 || l.credit_cents < 0 || (l.debit_cents > 0 && l.credit_cents > 0))
      throw err('LEDGER_LINE_INVALID', 'Een boekingsregel heeft een debet- of een creditbedrag in hele centen', 'A journal line has either a debit or a credit amount in whole cents')
  if (lines.length < 2) throw err('LEDGER_EMPTY', 'Een boeking heeft minimaal twee regels nodig', 'An entry needs at least two lines')
  if (lines.reduce((sum, l) => sum + l.debit_cents - l.credit_cents, 0) !== 0)
    throw err('LEDGER_UNBALANCED', 'Debet en credit zijn niet in evenwicht', 'Debits must equal credits')
  if (!isISODate(input.date)) throw err('INVALID_DATE', 'Deze datum klopt niet', 'This date is not valid', 400)
  if (input.date <= getSetting(db, 'lock_date', '0000-00-00'))
    throw err('PERIOD_LOCKED', 'Deze datum valt in een afgesloten periode', 'This date is in a closed period', 409)
  for (const id of new Set(lines.map((l) => l.account_id))) {
    const account = get<Account>(db, 'SELECT * FROM accounts WHERE id = ?', id)
    if (!account) throw notFound('Account')
    if (!account.active) throw err('ACCOUNT_INACTIVE', `Grootboekrekening ${account.code} is niet meer in gebruik`, `Ledger account ${account.code} is no longer in use`)
  }
  try {
    return tx(db, () => {
      const id = run(db, 'INSERT INTO journal_entries(date, description, source_type, source_id, reverses_id, origin) VALUES (?, ?, ?, ?, ?, ?)',
        input.date, input.description, input.source_type, input.source_id ?? null, input.reverses_id ?? null, input.origin ?? 'user')
      lines.forEach((l, i) =>
        run(db, `INSERT INTO journal_lines(entry_id, line_no, account_id, debit_cents, credit_cents, currency, amount_fc, contact_id, item_id, tax_code_id, tax_kind, memo)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, i + 1, l.account_id, l.debit_cents, l.credit_cents, l.currency ?? null, l.amount_fc ?? null,
          l.contact_id ?? null, l.item_id ?? null, l.tax_code_id ?? null, l.tax_kind ?? null, l.memo ?? null))
      const last = get<{ entry_no: number; hash: string }>(db, "SELECT entry_no, hash FROM journal_entries WHERE status = 'posted' ORDER BY entry_no DESC LIMIT 1")
      const entryNo = (last?.entry_no ?? 0) + 1
      const postedAt = new Date().toISOString() // wall-clock audit stamp, not a business date
      // hash what was stored, not what was passed in: that is what verifyChain will read back
      const stored = get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', id)!
      const hash = hashEntry(last?.hash ?? null, { ...stored, entry_no: entryNo, posted_at: postedAt }, storedLines(db, id))
      run(db, "UPDATE journal_entries SET status = 'posted', entry_no = ?, posted_at = ?, prev_hash = ?, hash = ? WHERE id = ?",
        entryNo, postedAt, last?.hash ?? null, hash, id)
      return id
    })
  } catch (e) {
    throw toDomainError(e)
  }
}

const storedLines = (db: DB, entryId: number) => all<JournalLine>(db, 'SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no', entryId)

/**
 * A journal entry typed in by a person (or proposed by AI and approved). Tax accounts only move with a tax code,
 * otherwise the amount would be missing from the tax return. Receivables, payables, bank and stock accounts are kept
 * by their own modules. Throws TAX_CODE_REQUIRED, TAX_KIND_INVALID, CONTROL_ACCOUNT + postEntry's codes.
 */
export function postManualEntry(db: DB, input: z.input<typeof JournalInput>, origin: Origin = 'user'): number {
  const j = JournalInput.parse(input)
  const taxAccounts = new Set(all<{ id: number }>(db,
    'SELECT tax_account_id AS id FROM tax_codes WHERE tax_account_id IS NOT NULL UNION SELECT rc_account_id FROM tax_codes WHERE rc_account_id IS NOT NULL').map((r) => r.id))
  for (const l of j.lines) {
    const onTaxAccount = taxAccounts.has(l.account_id)
    if (onTaxAccount && l.tax_code_id == null)
      throw err('TAX_CODE_REQUIRED', 'Kies een btw-situatie bij een regel op een btw-rekening', 'Choose a VAT situation for a line on a VAT account')
    // 'base' belongs on the revenue or cost line, 'tax' and 'deduct' on the tax account itself
    if ((l.tax_code_id == null) !== (l.tax_kind == null) || onTaxAccount !== (l.tax_kind === 'tax' || l.tax_kind === 'deduct'))
      throw err('TAX_KIND_INVALID', 'De btw-gegevens van een regel passen niet bij de rekening', 'The VAT details of a line do not fit its account')
    // a tax account ties out through the tax tags checked above; the other control accounts cannot be booked by hand at all
    if (!onTaxAccount && controlOf(db, l.account_id)) throw controlAccountError()
  }
  return tx(db, () => {
    const id = postEntry(db, { date: j.date, description: j.description, source_type: 'manual', origin, lines: j.lines })
    audit(db, origin, 'journal.post', 'journal_entry', id)
    return id
  })
}

/**
 * Undo a manual entry with a mirror entry (default date: today). Entries made by documents, payments, bank or
 * stock are undone through their own module. Throws NOT_FOUND, NOT_REVERSIBLE, ALREADY_REVERSED + postEntry's codes.
 */
export function reverseEntry(db: DB, entryId: number, date: ISODate = today()): number {
  return tx(db, () => {
    const e = get<JournalEntry>(db, "SELECT * FROM journal_entries WHERE id = ? AND status = 'posted'", entryId)
    if (!e) throw notFound('Entry')
    if (e.source_type !== 'manual')
      throw err('NOT_REVERSIBLE', 'Alleen handmatige boekingen kunnen hier worden teruggedraaid', 'Only manual entries can be reversed here', 409)
    if (get(db, 'SELECT 1 FROM journal_entries WHERE reverses_id = ?', entryId))
      throw err('ALREADY_REVERSED', 'Deze boeking is al teruggedraaid', 'This entry has already been reversed', 409)
    const id = postEntry(db, {
      date, description: `Tegenboeking / reversal ${e.entry_no}: ${e.description}`, source_type: 'reversal', reverses_id: entryId,
      lines: storedLines(db, entryId).map((l) => ({ ...l, debit_cents: l.credit_cents, credit_cents: l.debit_cents, amount_fc: l.amount_fc == null ? null : -l.amount_fc })),
    })
    audit(db, 'user', 'journal.reverse', 'journal_entry', id, { reverses_id: entryId })
    return id
  })
}

/** How the core finds "the receivables account" without knowing any country's numbering. Throws ACCOUNT_ROLE_MISSING. */
export function accountByRole(db: DB, role: AccountRole): Account {
  const account = get<Account>(db, 'SELECT * FROM accounts WHERE role = ?', role)
  if (!account) throw err('ACCOUNT_ROLE_MISSING', `Er is geen grootboekrekening voor de rol ${role}`, `No ledger account has the role ${role}`, 409)
  return account
}

/**
 * The next number of a sequence ('sale' + 2026 -> row 'sale:2026'), starting at 1. Gapless only when called
 * inside the transaction that uses the number: a rollback then gives the number back.
 */
export function nextNumber(db: DB, name: string, year?: number): number {
  const key = year == null ? name : `${name}:${year}`
  return tx(db, () => get<{ n: number }>(db,
    'INSERT INTO sequences(name, next) VALUES (?, 2) ON CONFLICT(name) DO UPDATE SET next = next + 1 RETURNING next - 1 AS n', key)!.n)
}

/** Recompute the whole chain. `broken` lists the ids of entries whose number, link or hash is not what it must be. */
export function verifyChain(db: DB): { ok: boolean; entries: number; broken: number[] } {
  const entries = all<JournalEntry>(db, "SELECT * FROM journal_entries WHERE status = 'posted' ORDER BY entry_no")
  const lines = new Map<number, JournalLine[]>()
  for (const l of all<JournalLine>(db, 'SELECT * FROM journal_lines ORDER BY entry_id, line_no')) {
    if (!lines.has(l.entry_id)) lines.set(l.entry_id, [])
    lines.get(l.entry_id)!.push(l)
  }
  const broken: number[] = []
  let prev: string | null = null
  entries.forEach((e, i) => {
    if (e.entry_no !== i + 1 || e.prev_hash !== prev || e.hash !== hashEntry(prev, e, lines.get(e.id) ?? [])) broken.push(e.id)
    prev = e.hash
  })
  return { ok: broken.length === 0, entries: entries.length, broken }
}

/** Balance of an account from posted lines, debit positive, up to and including `asOf`. */
export function accountBalance(db: DB, accountId: number, asOf: ISODate = '9999-12-31'): number {
  return get<{ balance: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS balance FROM gl WHERE account_id = ? AND date <= ?', accountId, asOf)!.balance
}
