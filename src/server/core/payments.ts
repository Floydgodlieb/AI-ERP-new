// Settling invoices: "mark as paid", the credit-note set-off, and the building blocks the bank module reuses.
import type { z } from 'zod'
import type { ISODate } from '../../shared/dates'
import { DomainError, notFound } from '../../shared/errors'
import { mulDiv, toBase } from '../../shared/money'
import { PaymentInput, type BankAccount, type Invoice, type Origin, type Payment } from '../../shared/types'
import { get, run, tx, type DB } from '../db'
import { audit } from './audit'
import { getCompany } from './company'
import { accountByRole, postEntry, type EntryLine } from './ledger'
import { getContact } from './masterdata'

/** A journal line for a signed amount: positive debits, negative credits. This is how a credit note flips every side by itself. */
export const debit = (account_id: number, cents: number, rest: Omit<EntryLine, 'account_id' | 'debit_cents' | 'credit_cents'> = {}): EntryLine =>
  ({ ...rest, account_id, debit_cents: Math.max(cents, 0), credit_cents: Math.max(-cents, 0) })

/** Settling part of one invoice, worked out before the journal entry exists. Amounts follow the sign of the invoice's gross. */
export interface Settlement {
  invoice: Invoice
  amount_fc: number // the part of the invoice that is settled, invoice currency
  carrying_cents: number // what that part stands for on AR/AP
  bank_cents: number // the money on the bank line: + in, - out
  lines: EntryLine[] // AR/AP and the realised exchange result; the caller adds the bank side (debit bank_cents)
}

/** Pro rata of gross_cents; the payment that closes the invoice takes whatever is left, so AR/AP ends at exactly zero. */
function carrying(db: DB, inv: Invoice, amountFc: number): number {
  if (inv.paid_fc + amountFc !== inv.gross_fc) return mulDiv(amountFc, inv.gross_cents, inv.gross_fc)
  return inv.gross_cents - get<{ paid: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM payments WHERE invoice_id = ?', inv.id)!.paid
}

/**
 * Work out what settling `amountFc` of an invoice does to the ledger. `cashCents` is the base-currency money that
 * moved (same sign as amountFc); default: converted at the invoice rate. Cash minus carrying amount is the realised
 * exchange result. Writes nothing: post the lines in an entry, then call writePayment() in the same tx.
 * Plan and write one settlement per invoice at a time: a second plan made before the first is written does not see it.
 * Throws NOT_FOUND, PAYMENT_GUARD (not posted), OVERPAYMENT, PAYMENT_AMOUNT_INVALID.
 */
export function planSettlement(db: DB, invoiceId: number, amountFc: number, cashCents?: number | null): Settlement {
  const inv = get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', invoiceId)
  if (!inv) throw notFound('Invoice')
  if (inv.status !== 'posted')
    throw new DomainError('PAYMENT_GUARD', { nl: 'Alleen geboekte facturen kunnen worden betaald', en: 'Only posted documents can be paid' }, 409)
  const open = inv.gross_fc - inv.paid_fc
  if (Math.sign(amountFc) !== Math.sign(open) || Math.abs(amountFc) > Math.abs(open))
    throw new DomainError('OVERPAYMENT', { nl: 'Dit bedrag is hoger dan wat er nog openstaat', en: 'This amount is more than what is still open' }, 422, { open_fc: open })
  const foreign = inv.currency !== getCompany(db).base_currency
  const cash = cashCents ?? toBase(amountFc, inv.fx_rate_micro)
  if (Math.sign(cash) !== Math.sign(amountFc) || (!foreign && cash !== amountFc))
    throw new DomainError('PAYMENT_AMOUNT_INVALID', { nl: 'Het ontvangen of betaalde bedrag past niet bij deze betaling', en: 'The amount received or paid does not fit this payment' })
  const carried = carrying(db, inv, amountFc)
  const side = inv.kind === 'sale' ? 1 : -1 // money for a sale comes in, money for a bill goes out
  const lines = [debit(accountByRole(db, inv.kind === 'sale' ? 'ar' : 'ap').id, -side * carried,
    { contact_id: inv.contact_id, ...(foreign ? { currency: inv.currency, amount_fc: -side * amountFc } : {}) })]
  if (cash !== carried) lines.push(debit(accountByRole(db, 'fx_result').id, side * (carried - cash)))
  return { invoice: inv, amount_fc: amountFc, carrying_cents: carried, bank_cents: side * cash, lines }
}

/** Store the payment row of a planned settlement once its entry and bank line exist. Returns the payment id. */
export function writePayment(db: DB, s: Settlement, date: ISODate, bankTxId: number, entryId: number): number {
  return run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method, bank_tx_id, journal_entry_id) VALUES (?, ?, ?, ?, 'bank', ?, ?)",
    s.invoice.id, date, s.amount_fc, s.carrying_cents, bankTxId, entryId)
}

/**
 * "Mark as paid": money received for, or paid on, one invoice outside a bank import. Creates a reconciled manual
 * bank line, the entry and the payment row. A refund of a credit note is a payment with a negative amount.
 * Throws planSettlement's and postEntry's codes, NOT_FOUND (bank account).
 */
export function recordPayment(db: DB, input: z.input<typeof PaymentInput>, origin: Origin = 'user'): Payment {
  const p = PaymentInput.parse(input)
  return tx(db, () => {
    const bank = get<BankAccount>(db, 'SELECT * FROM bank_accounts WHERE id = ?', p.bank_account_id)
    if (!bank) throw notFound('Bank account')
    const s = planSettlement(db, p.invoice_id, p.amount_fc, p.amount_cents)
    const contact = getContact(db, s.invoice.contact_id)
    const entryId = postEntry(db, {
      date: p.date, description: `Betaling / payment ${s.invoice.number} ${contact.name}`, source_type: 'payment', origin,
      lines: [debit(bank.account_id, s.bank_cents), ...s.lines],
    })
    const bankTxId = run(db, `INSERT INTO bank_transactions(bank_account_id, date, amount_cents, counterparty_name, counterparty_iban, description, status, journal_entry_id, manual)
                              VALUES (?, ?, ?, ?, ?, ?, 'reconciled', ?, 1)`, bank.id, p.date, s.bank_cents, contact.name, contact.iban, s.invoice.number, entryId)
    const id = writePayment(db, s, p.date, bankTxId, entryId)
    run(db, 'UPDATE journal_entries SET source_id = ? WHERE id = ?', id, entryId)
    audit(db, origin, 'payment.record', 'payment', id, { invoice_id: s.invoice.id, amount_fc: s.amount_fc, bank_cents: s.bank_cents })
    return get<Payment>(db, 'SELECT * FROM payments WHERE id = ?', id)!
  })
}

/**
 * Set a credit note off against the invoice it credits, for whatever that invoice still has open. Both documents
 * sit on the same control account for the same contact, so two payment rows that cancel out are enough: no entry.
 * The credit note must cover the open amount (a full credit note always does).
 */
export function setOff(db: DB, invoiceId: number, creditNoteId: number, date: ISODate): void {
  const inv = get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', invoiceId)
  if (!inv) throw notFound('Invoice')
  const open = inv.gross_fc - inv.paid_fc
  if (open === 0) return
  const carried = carrying(db, inv, open)
  tx(db, () => {
    for (const [id, sign] of [[invoiceId, 1], [creditNoteId, -1]])
      run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (?, ?, ?, ?, 'credit_note')", id, date, sign * open, sign * carried)
  })
}
