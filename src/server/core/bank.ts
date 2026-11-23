// Bank lines: import them, explain them (reconcile), undo that, and merge an imported line with a payment recorded by hand.
import { createHash } from 'node:crypto'
import { z } from 'zod'
import { addDays, type ISODate } from '../../shared/dates'
import { DomainError, notFound } from '../../shared/errors'
import { BP_SCALE, mulDiv, taxOn } from '../../shared/money'
import { BankAllocation, BankReconcileInput, BankTxInput, type BankAccount, type BankTransaction, type Invoice, type JournalEntry, type JournalLine, type Origin, type Payment, type TaxCode } from '../../shared/types'
import { normalizeIban } from '../../shared/validators'
import { today } from '../clock'
import { all, get, getSetting, run, tx, type DB } from '../db'
import { audit } from './audit'
import { getCompany } from './company'
import { controlOf, postEntry, type EntryLine } from './ledger'
import { getContact } from './masterdata'
import { debit, planSettlement, writePayment, type Settlement } from './payments'

export interface BankTxFilter {
  bank_account_id?: number
  status?: 'open' | 'reconciled'
  from?: ISODate // date range, inclusive
  to?: ISODate
  text?: string // part of the counterparty name, its IBAN or the description
}

const err = (code: string, nl: string, en: string, status: 400 | 404 | 409 | 422 = 422, details?: unknown) => new DomainError(code, { nl, en }, status, details)

export function getBankTransaction(db: DB, id: number): BankTransaction {
  const t = get<BankTransaction>(db, 'SELECT * FROM bank_transactions WHERE id = ?', id)
  if (!t) throw notFound('Bank transaction')
  return t
}

/**
 * Add bank lines; lines that are already there are skipped, so the same file can be imported twice. A line is
 * recognised by the bank's own reference, else by a hash of its content. Throws NOT_FOUND (bank account).
 * shortcut: a line imported once with and once without the bank's reference is not recognised, keep to one file format per account.
 */
export function importBankTransactions(db: DB, input: z.input<typeof BankTxInput>[], origin: Origin = 'user'): { inserted: number; duplicates: number } {
  const rows = z.array(BankTxInput).parse(input)
  return tx(db, () => {
    const seen = new Map<string, number>()
    let inserted = 0
    for (const r of rows) {
      if (!get(db, 'SELECT 1 FROM bank_accounts WHERE id = ?', r.bank_account_id)) throw notFound('Bank account')
      const iban = r.counterparty_iban && normalizeIban(r.counterparty_iban)
      let externalId = r.external_id
      if (!externalId) {
        // two identical lines in one file are two payments: the nth one gets its own hash, and gets the same one on a re-import
        const content = JSON.stringify([r.bank_account_id, r.date, r.amount_cents, iban, r.counterparty_name, r.description])
        const nth = (seen.get(content) ?? 0) + 1
        seen.set(content, nth)
        externalId = `h:${createHash('sha256').update(`${content}#${nth}`).digest('hex')}`
      }
      if (get(db, 'SELECT 1 FROM bank_transactions WHERE bank_account_id = ? AND external_id = ?', r.bank_account_id, externalId)) continue
      run(db, 'INSERT INTO bank_transactions(bank_account_id, date, amount_cents, counterparty_name, counterparty_iban, description, external_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        r.bank_account_id, r.date, r.amount_cents, r.counterparty_name, iban, r.description, externalId)
      inserted++
    }
    const result = { inserted, duplicates: rows.length - inserted }
    if (inserted) audit(db, origin, 'bank.import', 'bank_transaction', null, result)
    return result
  })
}

/** Newest first. Every filter is optional; they are combined with AND. */
export function listBankTransactions(db: DB, filter: BankTxFilter = {}): BankTransaction[] {
  // a payment recorded by hand and then undone leaves its line behind (payments point at it): that is not a bank line to explain
  const where = ["NOT (manual = 1 AND status = 'open')"]
  const params: (string | number)[] = []
  const add = (sql: string, ...values: (string | number)[]) => {
    where.push(sql)
    params.push(...values)
  }
  if (filter.bank_account_id != null) add('bank_account_id = ?', filter.bank_account_id)
  if (filter.status) add('status = ?', filter.status)
  if (filter.from) add('date >= ?', filter.from)
  if (filter.to) add('date <= ?', filter.to)
  if (filter.text?.trim()) {
    const like = `%${filter.text.trim()}%`
    add('(counterparty_name LIKE ? OR counterparty_iban LIKE ? OR description LIKE ?)', like, like, like)
  }
  return all<BankTransaction>(db, `SELECT * FROM bank_transactions WHERE ${where.join(' AND ')} ORDER BY date DESC, id DESC`, ...params)
}

/** The date itself, or the first open day when it is in a closed period: what belongs to a closed period is booked in the open one. */
function openDate(db: DB, date: ISODate): ISODate {
  const lock = getSetting(db, 'lock_date', '')
  return date > lock ? date : addDays(lock, 1)
}

/**
 * Refuses to settle (or re-open) an invoice on a day that is still to come: the first open day after the running
 * period was filed early. The invoice would be paid on its own page and still open in every figure as of today.
 * A line booked on accounts only (the tax payment itself) has no such second view and is booked on that day.
 */
function notAhead(date: ISODate): void {
  if (date > today())
    throw err('PERIOD_LOCKED', `De boeken zijn afgesloten tot ${date}. Een betaling op een factuur kun je vanaf die dag verwerken.`,
      `The books are closed until ${date}. A payment on an invoice can be processed from that day.`, 409, { open_from: date })
}

/**
 * Book part of a bank line straight to an account; `dir` is +1 for money in, -1 for money out. With a tax code the
 * amount includes the tax; a reverse-charge code is self-assessed on top, as on a bill.
 */
function accountLines(db: DB, a: Extract<z.infer<typeof BankAllocation>, { type: 'account' }>, dir: number): EntryLine[] {
  // these accounts are proven against invoices, stock, bank lines and the tax return: a loose amount on them breaks that proof
  if (controlOf(db, a.account_id))
    throw err('CONTROL_ACCOUNT', 'Op deze rekening kan niet rechtstreeks vanuit de bank worden geboekt; kies een factuur of een andere rekening',
      'A bank line cannot be booked straight to this account; choose an invoice or another account')
  if (a.contact_id != null) getContact(db, a.contact_id)
  const tag = { contact_id: a.contact_id, memo: a.memo }
  if (a.tax_code_id == null) return [debit(a.account_id, -dir * a.amount_cents, tag)]
  const code = get<TaxCode>(db, 'SELECT * FROM tax_codes WHERE id = ?', a.tax_code_id)
  if (!code) throw notFound('Tax code')
  const tax = { tax_code_id: code.id }
  const included = code.treatment === 'standard' ? mulDiv(a.amount_cents, code.rate_bp, BP_SCALE + code.rate_bp) : 0
  const net = a.amount_cents - included
  // only purchase codes are reverse charge with a rate: owed and deductible at once, no part of the money that moved
  const selfAssessed = code.treatment === 'reverse_charge' ? taxOn(net, code.rate_bp) : 0
  return [
    debit(a.account_id, -dir * net, { ...tag, ...tax, tax_kind: 'base' }),
    debit(code.tax_account_id!, -dir * (included + selfAssessed), { ...tax, tax_kind: code.direction === 'sale' ? 'tax' : 'deduct' }),
    debit(code.rc_account_id!, dir * selfAssessed, { ...tax, tax_kind: 'tax' }),
  ]
}

/**
 * Explain an open bank line with one entry: the bank account against invoices (which are settled, with the realised
 * exchange result for foreign ones) and/or ledger accounts. The allocations must add up to the bank amount; money in
 * settles a sales invoice or a purchase credit note, money out a bill or a sales credit note.
 * Throws NOT_FOUND, ALREADY_RECONCILED, BANK_LINE_VOID, ALLOCATION_MISMATCH, WRONG_DIRECTION, DUPLICATE_ALLOCATION,
 * CONTROL_ACCOUNT, PERIOD_LOCKED (an invoice on a day still to come) + planSettlement's codes (PAYMENT_GUARD, OVERPAYMENT, PAYMENT_AMOUNT_INVALID) + postEntry's codes.
 */
export function reconcile(db: DB, input: z.input<typeof BankReconcileInput>, origin: Origin = 'user'): BankTransaction {
  const r = BankReconcileInput.parse(input)
  return tx(db, () => {
    const t = getBankTransaction(db, r.bank_tx_id)
    if (t.status !== 'open') throw err('ALREADY_RECONCILED', 'Deze bankregel is al verwerkt', 'This bank line has already been reconciled', 409)
    if (t.manual) throw err('BANK_LINE_VOID', 'Deze handmatig geboekte betaling is ongedaan gemaakt', 'This payment was recorded by hand and has been undone', 409)
    const dir = Math.sign(t.amount_cents)
    const allocated = r.allocations.reduce((s, a) => s + a.amount_cents, 0)
    if (allocated !== Math.abs(t.amount_cents))
      throw err('ALLOCATION_MISMATCH', 'De verdeling telt niet op tot het bedrag van de bankregel', 'The allocations do not add up to the amount of the bank line', 422,
        { bank_cents: Math.abs(t.amount_cents), allocated_cents: allocated })

    const base = getCompany(db).base_currency
    const settlements: Settlement[] = []
    const lines = [debit(get<BankAccount>(db, 'SELECT * FROM bank_accounts WHERE id = ?', t.bank_account_id)!.account_id, t.amount_cents)]
    for (const a of r.allocations) {
      if (a.type === 'account') {
        lines.push(...accountLines(db, a, dir))
        continue
      }
      const inv = get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', a.invoice_id)
      if (!inv) throw notFound('Invoice')
      // planSettlement does not see a settlement of the same invoice that is planned but not yet written
      if (settlements.some((s) => s.invoice.id === inv.id))
        throw err('DUPLICATE_ALLOCATION', 'Dezelfde factuur staat twee keer in de verdeling', 'The same invoice is allocated twice')
      const sign = Math.sign(inv.gross_fc) // a credit note is settled with negative amounts
      if ((inv.kind === 'sale' ? sign : -sign) !== dir)
        throw err('WRONG_DIRECTION', 'Deze factuur past niet bij de richting van de bankregel (bij of af)', 'This document does not fit the direction of the bank line (money in or out)')
      const amountFc = a.amount_fc ?? (inv.currency === base ? a.amount_cents : Math.abs(inv.gross_fc - inv.paid_fc))
      const s = planSettlement(db, inv.id, sign * amountFc, sign * a.amount_cents)
      settlements.push(s)
      lines.push(...s.lines)
    }

    const date = openDate(db, t.date)
    if (settlements.length) notAhead(date)
    const entryId = postEntry(db, {
      date, description: [t.counterparty_name, t.description].filter(Boolean).join(' - ') || 'Bank', source_type: 'bank', source_id: t.id, origin, lines,
    })
    run(db, "UPDATE bank_transactions SET status = 'reconciled', journal_entry_id = ? WHERE id = ?", entryId, t.id)
    for (const s of settlements) writePayment(db, s, date, t.id, entryId)
    audit(db, origin, 'bank.reconcile', 'bank_transaction', t.id, { entry_id: entryId })
    return getBankTransaction(db, t.id)
  })
}

/**
 * Undo the explanation of a bank line, also of a payment recorded by hand: a mirror entry (on the date of the
 * original, or the first open day), payment rows with the opposite sign so the invoices are open again exactly as
 * before, and the line back to open. Throws NOT_FOUND, NOT_RECONCILED + postEntry's codes.
 */
export function unreconcile(db: DB, bankTxId: number, origin: Origin = 'user'): BankTransaction {
  return tx(db, () => {
    const t = getBankTransaction(db, bankTxId)
    const e = get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', t.journal_entry_id)
    if (!e) throw err('NOT_RECONCILED', 'Deze bankregel is nog niet verwerkt', 'This bank line has not been reconciled', 409)
    const date = openDate(db, e.date)
    const payments = all<Payment>(db, 'SELECT * FROM payments WHERE journal_entry_id = ? ORDER BY id', e.id)
    if (payments.length) notAhead(date)
    const reversalId = postEntry(db, {
      date, description: `Tegenboeking / reversal ${e.entry_no}: ${e.description}`, source_type: 'reversal', reverses_id: e.id, origin,
      lines: all<JournalLine>(db, 'SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no', e.id)
        .map((l) => ({ ...l, debit_cents: l.credit_cents, credit_cents: l.debit_cents, amount_fc: l.amount_fc == null ? null : -l.amount_fc })),
    })
    run(db, "UPDATE bank_transactions SET status = 'open', journal_entry_id = NULL WHERE id = ?", t.id)
    for (const p of payments)
      run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method, bank_tx_id, journal_entry_id) VALUES (?, ?, ?, ?, 'bank', ?, ?)",
        p.invoice_id, date, -p.amount_fc, -p.amount_cents, t.id, reversalId)
    audit(db, origin, 'bank.unreconcile', 'bank_transaction', t.id, { entry_id: reversalId, reverses_id: e.id })
    return getBankTransaction(db, t.id)
  })
}

/**
 * The bank line of a payment that was already recorded by hand has arrived: merge the two, without a second entry.
 * The hand-made line survives (its payments point at it and cannot change), takes over what the bank reported and
 * stops being manual; the imported row is removed, and a pending suggestion for it is withdrawn.
 * Returns the surviving line (id = manualTxId). Throws NOT_FOUND, LINK_MISMATCH, BANK_LINE_HAS_HISTORY.
 */
export function linkToManual(db: DB, importedTxId: number, manualTxId: number, origin: Origin = 'user'): BankTransaction {
  return tx(db, () => {
    const imported = getBankTransaction(db, importedTxId)
    const manual = getBankTransaction(db, manualTxId)
    if (imported.manual || imported.status !== 'open' || !manual.manual || manual.status !== 'reconciled'
      || imported.bank_account_id !== manual.bank_account_id || imported.amount_cents !== manual.amount_cents)
      throw err('LINK_MISMATCH', 'Deze bankregel past niet bij de handmatig geboekte betaling', 'This bank line does not fit the payment that was recorded by hand', 409)
    // entries and payments of an explanation that was undone point at the imported row, and a removed row's id is given out again
    if (get(db, "SELECT 1 FROM journal_entries WHERE source_type = 'bank' AND source_id = ?", imported.id))
      throw err('BANK_LINE_HAS_HISTORY', 'Deze bankregel is al eens verwerkt; maak de handmatig geboekte betaling ongedaan en verwerk de bankregel zelf',
        'This bank line has been reconciled before; undo the payment that was recorded by hand and reconcile the bank line itself', 409)
    run(db, "UPDATE proposals SET bank_tx_id = ?, status = CASE status WHEN 'pending' THEN 'superseded' ELSE status END WHERE bank_tx_id = ?", manual.id, imported.id)
    run(db, 'DELETE FROM bank_transactions WHERE id = ?', imported.id)
    run(db, 'UPDATE bank_transactions SET date = ?, counterparty_name = ?, counterparty_iban = ?, description = ?, external_id = ?, manual = 0 WHERE id = ?',
      imported.date, imported.counterparty_name, imported.counterparty_iban, imported.description, imported.external_id, manual.id)
    audit(db, origin, 'bank.link', 'bank_transaction', manual.id, { imported_id: imported.id })
    return getBankTransaction(db, manual.id)
  })
}
