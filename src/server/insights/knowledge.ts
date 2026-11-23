// "Wat Helder weet" about a contact (ARCHITECTURE 9.5): facts read from posted history only, each with a sentence
// a shop owner understands. The account history is the same one the rule-based categoriser decides on, so the
// contact page shows exactly what a suggestion is based on.
import { daysBetween, type ISODate } from '../../shared/dates'
import type { L10n } from '../../shared/errors'
import { mean, median } from '../../shared/forecast/stats'
import { formatMoney } from '../../shared/money'
import type { Account, TaxCode } from '../../shared/types'
import { byHistory } from '../ai/rules/categorize'
import { today } from '../clock'
import { getCompany } from '../core/company'
import { listInvoices, type InvoiceListRow } from '../core/documents'
import { controlOf } from '../core/ledger'
import { getContact } from '../core/masterdata'
import { all, type DB } from '../db'

type Side = 'sale' | 'purchase'
type AccountRef = Pick<Account, 'code' | 'name_nl' | 'name_en'> & { account_id: number }

export interface AccountFact extends AccountRef { count: number; total: number; certainty: 'sure' | 'check'; text: L10n }
export interface TaxCodeFact { tax_code_id: number; code: string; name_nl: string; name_en: string; count: number; total: number; text: L10n }
export interface AmountFact { median_cents: number; count: number; text: L10n }
export interface RhythmFact { every_days: number; count: number; last_date: ISODate; text: L10n }
export interface PaymentFact {
  paid: number // invoices paid in full with money (a credit note is not a payment)
  avg_days_to_pay: number // invoice date -> last payment
  avg_days_late: number // due date -> last payment; negative = early
  trend: 'faster' | 'slower' | 'stable' | null // the last 3 against the 3 to 9 before; null under 6 paid invoices
  text: L10n
}
/** One direction of the relationship. A fact is null until history exists for it. */
export interface KnowledgeSide { account: AccountFact | null; tax_code: TaxCodeFact | null; amount: AmountFact | null; rhythm: RhythmFact | null; payment: PaymentFact | null }
export interface IbanFact { iban: string; on_contact: boolean; payments: number; text: L10n } // payments = bank lines booked on their invoices
export interface OpenAmounts { receivable_cents: number; payable_cents: number; overdue_receivable_cents: number; overdue_payable_cents: number }

export interface Knowledge {
  contact_id: number
  sale: KnowledgeSide // what we invoice them
  purchase: KnowledgeSide // what they bill us
  ibans: IbanFact[]
  open: OpenAmounts & { text: L10n }
  last_documents: InvoiceListRow[] // newest first, posted only, at most 10
}

const count = (n: number, nl: [string, string], en: [string, string]): L10n => ({ nl: `${n} ${nl[n === 1 ? 0 : 1]}`, en: `${n} ${en[n === 1 ? 0 : 1]}` })
const days = (n: number) => count(n, ['dag', 'dagen'], ['day', 'days'])
const invoices = (n: number) => count(n, ['factuur', 'facturen'], ['invoice', 'invoices'])

// a credit note, an undone booking and its undo are corrections: nothing to learn from
const KEPT = `NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_id = g.entry_id)
        AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.id = g.entry_id AND r.reverses_id IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM invoices i WHERE g.source_type = 'invoice' AND i.id = g.source_id AND i.credit_of_id IS NOT NULL)`

/**
 * How often this contact was booked on each account, most used first. Control accounts (their receivable or payable,
 * stock) are left out: nobody chooses those. `side` splits on account type: revenue = what we sell them.
 * This is the `history` that categorize's byHistory and suggestAccount take.
 */
export function accountHistory(db: DB, contactId: number, side?: Side): (AccountRef & { count: number })[] {
  return all<AccountRef & { count: number; type: string }>(db,
    `SELECT a.id AS account_id, a.code, a.name_nl, a.name_en, a.type, COUNT(*) AS count
       FROM gl g JOIN accounts a ON a.id = g.account_id WHERE g.contact_id = ? AND ${KEPT} GROUP BY a.id ORDER BY count DESC, a.code`, contactId)
    .filter((a) => !controlOf(db, a.account_id) && (!side || (a.type === 'revenue') === (side === 'sale')))
    .map(({ type: _, ...a }) => a)
}

/** The account this contact is usually booked on, with the categoriser's own verdict and wording. */
export function usualAccount(db: DB, contactId: number, side: Side): AccountFact | null {
  const history = accountHistory(db, contactId, side)
  const pick = byHistory({ description: '', fallbackCode: '', counterparty: getContact(db, contactId).name, accounts: history, history })
  if (!pick) return null
  const { count: n, ...account } = history.find((h) => h.code === pick.code)!
  return { ...account, count: n, total: history.reduce((s, h) => s + h.count, 0), certainty: pick.certainty === 'sure' ? 'sure' : 'check', text: pick.reason }
}

/** What is still to be received from and to be paid to a contact, in base currency, as the ledger carries it. */
export function openAmounts(db: DB, contactId: number): OpenAmounts {
  const rows = all<{ kind: Side; due_date: ISODate; open_cents: number }>(db,
    `SELECT i.kind, i.due_date, i.gross_cents - COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.invoice_id = i.id), 0) AS open_cents
       FROM invoices i WHERE i.status = 'posted' AND i.contact_id = ?`, contactId)
  const sum = (kind: Side, overdue: boolean) => rows.filter((r) => r.kind === kind && (!overdue || (r.open_cents > 0 && r.due_date < today()))).reduce((s, r) => s + r.open_cents, 0)
  return { receivable_cents: sum('sale', false), payable_cents: sum('purchase', false), overdue_receivable_cents: sum('sale', true), overdue_payable_cents: sum('purchase', true) }
}

function rhythmText(every: number): L10n {
  if (every >= 6 && every <= 8) return { nl: 'ongeveer elke week', en: 'about every week' }
  if (every >= 26 && every <= 35) return { nl: 'ongeveer elke maand', en: 'about every month' }
  if (every >= 85 && every <= 98) return { nl: 'ongeveer elk kwartaal', en: 'about every quarter' }
  const d = days(every)
  return { nl: `ongeveer elke ${d.nl}`, en: `about every ${d.en}` }
}

function sideOf(db: DB, contactId: number, side: Side, money: (cents: number) => L10n): KnowledgeSide {
  const sale = side === 'sale'
  const codes = all<Pick<TaxCode, 'code' | 'name_nl' | 'name_en'> & { tax_code_id: number; count: number }>(db,
    `SELECT t.id AS tax_code_id, t.code, t.name_nl, t.name_en, COUNT(*) AS count FROM gl g JOIN tax_codes t ON t.id = g.tax_code_id
      WHERE g.contact_id = ? AND g.tax_kind = 'base' AND t.direction = ? AND ${KEPT} GROUP BY t.id ORDER BY count DESC, t.id`, contactId, side)
  const lines = codes.reduce((s, c) => s + c.count, 0)

  // credit notes are corrections, not what an invoice for this contact normally looks like;
  // a payment that was undone keeps its row, so it is left out by its reversed entry
  const docs = all<{ issue_date: ISODate; due_date: ISODate; gross_cents: number; paid_on: ISODate | null }>(db,
    `SELECT i.issue_date, i.due_date, i.gross_cents,
            CASE WHEN i.gross_fc = i.paid_fc AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id AND p.method = 'credit_note')
                 THEN (SELECT MAX(p.date) FROM payments p WHERE p.invoice_id = i.id AND p.amount_fc > 0
                          AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_id = p.journal_entry_id)) END AS paid_on
       FROM invoices i WHERE i.contact_id = ? AND i.kind = ? AND i.status = 'posted' AND i.credit_of_id IS NULL AND i.gross_fc > 0
      ORDER BY i.issue_date, i.id`, contactId, side)
  const n = docs.length
  const typical = Math.round(median(docs.map((d) => d.gross_cents)))
  const every = Math.round(median(docs.slice(1).map((d, i) => daysBetween(docs[i].issue_date, d.issue_date))))

  const paid = docs.filter((d) => d.paid_on).sort((a, b) => (a.paid_on! < b.paid_on! ? -1 : 1))
  const late = paid.map((d) => daysBetween(d.due_date, d.paid_on!))
  const toPay = Math.round(mean(paid.map((d) => daysBetween(d.issue_date, d.paid_on!))))
  const avgLate = Math.round(mean(late))
  const drift = late.length < 6 ? null : median(late.slice(-3)) - median(late.slice(-12, -3))
  const trend = drift == null ? null : drift >= 5 ? 'slower' : drift <= -5 ? 'faster' : 'stable'
  const [d, l, p] = [days(toPay), days(Math.abs(avgLate)), invoices(paid.length)]
  const when: L10n = avgLate > 0 ? { nl: `${l.nl} te laat`, en: `${l.en} late` } : avgLate < 0 ? { nl: `${l.nl} voor de vervaldatum`, en: `${l.en} before the due date` } : { nl: 'op de vervaldatum', en: 'on the due date' }
  const lately: L10n = trend === 'slower' ? { nl: '; de laatste tijd later', en: '; later than before recently' } : trend === 'faster' ? { nl: '; de laatste tijd sneller', en: '; faster than before recently' } : { nl: '', en: '' }

  return {
    account: usualAccount(db, contactId, side),
    tax_code: codes.length ? {
      ...codes[0], total: lines,
      text: { nl: `Btw-situatie meestal "${codes[0].name_nl}" (${codes[0].count} van de ${lines} regels)`, en: `VAT situation is usually "${codes[0].name_en}" (${codes[0].count} of ${lines} lines)` },
    } : null,
    amount: n ? {
      median_cents: typical, count: n,
      text: { nl: `Een factuur is meestal rond ${money(typical).nl} (${invoices(n).nl})`, en: `An invoice is usually around ${money(typical).en} (${invoices(n).en})` },
    } : null,
    rhythm: n >= 3 && every > 0 ? {
      every_days: every, count: n, last_date: docs[n - 1].issue_date,
      text: { nl: `${sale ? 'Je factureert' : 'Je krijgt'} ${rhythmText(every).nl}${sale ? '' : ' een factuur'}`, en: `${sale ? 'You invoice' : 'You get a bill'} ${rhythmText(every).en}` },
    } : null,
    payment: paid.length ? {
      paid: paid.length, avg_days_to_pay: toPay, avg_days_late: avgLate, trend,
      text: {
        nl: `${sale ? 'Betaalt' : 'Je betaalt'} gemiddeld na ${d.nl}, ${when.nl} (${p.nl})${lately.nl}`,
        en: `${sale ? 'Pays' : 'You pay'} after ${d.en} on average, ${when.en} (${p.en})${lately.en}`,
      },
    } : null,
  }
}

/** Everything Helder has learned about one contact. Throws NOT_FOUND. Reads only. */
export function knowledgeOf(db: DB, contactId: number): Knowledge {
  const contact = getContact(db, contactId)
  const base = getCompany(db).base_currency
  const money = (cents: number): L10n => ({ nl: formatMoney(cents, base, 'nl-NL'), en: formatMoney(cents, base, 'en-GB') })

  // a manual "mark as paid" line carries the contact's own IBAN, so it proves nothing
  const seen = all<{ iban: string; payments: number }>(db,
    `SELECT b.counterparty_iban AS iban, COUNT(DISTINCT b.id) AS payments
       FROM bank_transactions b JOIN payments p ON p.bank_tx_id = b.id JOIN invoices i ON i.id = p.invoice_id
      WHERE i.contact_id = ? AND b.status = 'reconciled' AND b.manual = 0 AND b.counterparty_iban IS NOT NULL
      GROUP BY b.counterparty_iban ORDER BY payments DESC, iban`, contactId)
  const ibans = [...(contact.iban && !seen.some((s) => s.iban === contact.iban) ? [{ iban: contact.iban, payments: 0 }] : []), ...seen].map((s): IbanFact => {
    const on_contact = s.iban === contact.iban
    const used = count(s.payments, ['betaling', 'betalingen'], ['payment', 'payments'])
    return {
      ...s, on_contact,
      text: !s.payments ? { nl: 'Ingevuld bij dit contact, nog niet gezien op de bank', en: 'Entered on this contact, not yet seen at the bank' }
        : on_contact ? { nl: `Ingevuld bij dit contact en gezien bij ${used.nl}`, en: `Entered on this contact and seen on ${used.en}` }
        : { nl: `Gezien bij ${used.nl}, staat nog niet bij dit contact`, en: `Seen on ${used.en}, not yet entered on this contact` },
    }
  })

  const open = openAmounts(db, contactId)
  const part = (nl: string, en: string, cents: number, overdue: number): L10n[] => (cents ? [{
    nl: `${nl} ${money(cents).nl}${overdue ? `, waarvan ${money(overdue).nl} te laat` : ''}`,
    en: `${en} ${money(cents).en}${overdue ? `, of which ${money(overdue).en} overdue` : ''}`,
  }] : [])
  const parts = [...part('Nog te ontvangen', 'Still to receive', open.receivable_cents, open.overdue_receivable_cents),
    ...part('Nog te betalen', 'Still to pay', open.payable_cents, open.overdue_payable_cents)]

  return {
    contact_id: contactId,
    sale: sideOf(db, contactId, 'sale', money),
    purchase: sideOf(db, contactId, 'purchase', money),
    ibans,
    open: { ...open, text: parts.length ? { nl: parts.map((p) => p.nl).join('; '), en: parts.map((p) => p.en).join('; ') } : { nl: 'Er staat niets open', en: 'Nothing is open' } },
    last_documents: listInvoices(db, { contact_id: contactId, status: 'posted' }).slice(0, 10),
  }
}
