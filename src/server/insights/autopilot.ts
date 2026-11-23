// Autopilot: Helder prepares the routine work as proposals - bank matches, purchase orders for stock that runs out,
// payment reminders. It decides nothing: a person approves each one (ARCHITECTURE 9.3, 9.4). Running it again creates
// nothing new; a suggestion whose reason is gone is withdrawn, one that was rejected does not come back.
import { addDays, daysBetween, type ISODate } from '../../shared/dates'
import { formatMoney, formatQty, lineNet } from '../../shared/money'
import type { Evidence, L10n, ProposalKind, PurchaseOrderInput, ReminderPayload } from '../../shared/types'
import { proposeBankMatches } from '../ai/bankmatch'
import { today } from '../clock'
import { getCompany } from '../core/company'
import { getContact } from '../core/masterdata'
import { createProposal, supersede } from '../core/proposals'
import { all, get, tx, type DB } from '../db'
import { demandFor } from './demandInput'
import { autopilotSettings } from './settings'

export interface AutopilotResult {
  created: number // new suggestions of every kind
  bank_match: number
  purchase_order: number
  reminder: number
  auto_booked: number // bank lines booked at once (only with the opt-in setting)
  superseded: number // suggestions withdrawn because their reason is gone or their content changed
}

const ORDER_WITHIN_DAYS = 7
const REMINDER_PAUSE_DAYS = 14
const ENGINE = 'autopilot'

const l = (nl: string, en: string): L10n => ({ nl, en })
const both = (f: (locale: 'nl-NL' | 'en-GB') => string): L10n => l(f('nl-NL'), f('en-GB'))
const day = (d: ISODate) => both((loc) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)))
const info = (text: L10n, field?: string): Evidence => ({ kind: 'info', text, ...(field ? { field } : {}) })

function groupBy<T>(rows: T[], key: (row: T) => number): Map<number, T[]> {
  const m = new Map<number, T[]>()
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r])
  return m
}

interface Draft { kind: ProposalKind; key: string; title: L10n; payload: unknown; evidence: Evidence[]; same: string }

/** One purchase order per supplier for the items that must be ordered within a week. */
function reorders(db: DB, now: ISODate): Draft[] {
  // an item already on a draft order is waiting for the owner to place it: no second suggestion
  const drafted = new Set(all<{ item_id: number }>(db,
    "SELECT DISTINCT l.item_id FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.po_id WHERE o.status = 'draft'").map((r) => r.item_id))
  const due = demandFor(db, now).filter((d) => d.reorder && d.supplier && !drafted.has(d.item.id)
    && d.advice.order_by_date !== null && d.advice.order_by_date <= addDays(now, ORDER_WITHIN_DAYS))
  const bySupplier = groupBy(due, (d) => d.supplier!.id)

  return [...bySupplier].map(([supplierId, rows]): Draft => {
    rows.sort((a, b) => a.item.id - b.item.id)
    const currency = getContact(db, supplierId).currency
    const lines = rows.map((d) => ({ item_id: d.item.id, description: d.item.name_nl, qty_milli: d.advice.suggested_qty_milli, unit_price_fc: d.item.purchase_price_cents }))
    const total = lines.reduce((n, x) => n + lineNet(x.qty_milli, x.unit_price_fc), 0)
    const amount = both((loc) => formatMoney(total, currency, loc))
    const n = rows.length
    const payload: PurchaseOrderInput = { supplier_id: supplierId, order_date: now, notes: null, lines }
    return {
      kind: 'purchase_order',
      // shortcut: the month is in the key, so a rejected order for the same items comes back next month at the earliest; store a "not before" date when owners want another pause.
      key: `reorder:${supplierId}:${now.slice(0, 7)}:${rows.map((d) => d.item.id).join(',')}.`,
      title: l(`Bestel bij ${rows[0].supplier!.name}: ${n} ${n === 1 ? 'product' : 'producten'}, ${amount.nl}`, `Order from ${rows[0].supplier!.name}: ${n} ${n === 1 ? 'product' : 'products'}, ${amount.en}`),
      payload,
      evidence: rows.flatMap((d, i) => {
        const q = (milli: number) => both((loc) => formatQty(milli, loc))
        const [demand, safety, point, onHand, onOrder, qty, by] = [q(d.demand.daily_milli), q(d.advice.safety_stock_milli), q(d.advice.reorder_point_milli), q(d.on_hand_milli), q(d.on_order_milli), q(d.advice.suggested_qty_milli), day(d.advice.order_by_date!)]
        const lead = d.item.lead_time_days
        return [
          info(l(
            `${d.item.name_nl}: vraag ${demand.nl} per dag, levertijd ${lead} dagen, veiligheidsvoorraad ${safety.nl} → bestelpunt ${point.nl}. Op voorraad ${onHand.nl}, al besteld ${onOrder.nl} → bestel ${qty.nl}.`,
            `${d.item.name_en}: demand ${demand.en} per day, lead time ${lead} days, safety stock ${safety.en} → reorder point ${point.en}. In stock ${onHand.en}, on order ${onOrder.en} → order ${qty.en}.`), `lines.${i}.qty_milli`),
          info(l(`${d.item.name_nl}: bestel uiterlijk ${by.nl}${d.advice.stockout_date ? `, anders is de voorraad op ${day(d.advice.stockout_date).nl} op` : ''}.`,
            `${d.item.name_en}: order by ${by.en}${d.advice.stockout_date ? `, or the stock runs out on ${day(d.advice.stockout_date).en}` : ''}.`), `lines.${i}.item_id`),
        ]
      }),
      same: JSON.stringify(lines),
    }
  })
}

interface Overdue { id: number; contact_id: number; number: string; issue_date: ISODate; due_date: ISODate; currency: string; open_fc: number }
interface Decided { status: 'approved' | 'rejected'; payload: string; on: ISODate }

/** One reminder per customer for the invoices overdue longer than the setting. `paused` = decided on one less than 14 days ago. */
function reminders(db: DB, now: ISODate): (Draft & { paused: boolean })[] {
  const company = getCompany(db)
  const overdue = all<Overdue>(db,
    `SELECT id, contact_id, number, issue_date, due_date, currency, gross_fc - paid_fc AS open_fc FROM invoices
      WHERE kind = 'sale' AND status = 'posted' AND gross_fc > 0 AND gross_fc > paid_fc AND due_date < ? ORDER BY due_date, id`, addDays(now, -autopilotSettings(db).reminder_after_days))
  const decided = all<Decided>(db, "SELECT status, payload, substr(decided_at, 1, 10) AS \"on\" FROM proposals WHERE kind = 'reminder' AND status IN ('approved', 'rejected')")
    .map((d) => ({ ...d, payload: JSON.parse(d.payload) as ReminderPayload }))

  return [...groupBy(overdue, (i) => i.contact_id)].map(([contactId, invoices]) => {
    const contact = getContact(db, contactId)
    const earlier = decided.filter((d) => d.payload.contact_id === contactId)
    const ids = invoices.map((i) => i.id)
    const second = earlier.some((d) => d.status === 'approved' && d.payload.invoice_ids.some((id) => ids.includes(id)))
    const oneCurrency = invoices.every((i) => i.currency === invoices[0].currency)
    const total = invoices.reduce((n, i) => n + i.open_fc, 0)
    const numbers = invoices.map((i) => i.number).join(', ')
    const n = invoices.length

    const text = (nl: boolean): { subject: string; body: string } => {
      const loc = nl ? 'nl-NL' : 'en-GB'
      const lines = invoices.map((i) => `- ${i.number} ${nl ? 'van' : 'of'} ${day(i.issue_date)[nl ? 'nl' : 'en']}, ${nl ? 'vervallen op' : 'due on'} ${day(i.due_date)[nl ? 'nl' : 'en']}: ${formatMoney(i.open_fc, i.currency, loc)}`)
      if (oneCurrency && n > 1) lines.push(`${nl ? 'Totaal' : 'Total'}: ${formatMoney(total, invoices[0].currency, loc)}`)
      const list = lines.join('\n')
      if (nl) return {
        subject: `${second ? 'Tweede herinnering' : 'Herinnering'}: ${n === 1 ? 'factuur' : 'facturen'} ${numbers}`,
        body: `Beste ${contact.name},\n\n${second
          ? `Ondanks onze eerdere herinnering hebben wij nog geen betaling ontvangen voor:`
          : `Volgens onze administratie staat het volgende nog open. Wellicht is het aan uw aandacht ontsnapt:`}\n\n${list}\n\n${second
          ? `Wij verzoeken u vriendelijk maar dringend het bedrag binnen 5 dagen over te maken naar ${company.iban} t.n.v. ${company.name}. Is er iets niet in orde met de factuur, laat het ons dan weten.`
          : `Wilt u het bedrag binnen 7 dagen overmaken naar ${company.iban} t.n.v. ${company.name}, onder vermelding van het factuurnummer?`} Heeft u inmiddels betaald, dan kunt u dit bericht als niet verzonden beschouwen.\n\nMet vriendelijke groet,\n${company.name}`,
      }
      return {
        subject: `${second ? 'Second reminder' : 'Reminder'}: ${n === 1 ? 'invoice' : 'invoices'} ${numbers}`,
        body: `Dear ${contact.name},\n\n${second
          ? `Despite our earlier reminder we have not yet received payment for:`
          : `According to our records the following is still open. It may have escaped your attention:`}\n\n${list}\n\n${second
          ? `We kindly but urgently ask you to transfer the amount within 5 days to ${company.iban} in the name of ${company.name}. If something is wrong with the invoice, please let us know.`
          : `Could you transfer the amount within 7 days to ${company.iban} in the name of ${company.name}, quoting the invoice number?`} If you have paid in the meantime, please disregard this message.\n\nKind regards,\n${company.name}`,
      }
    }
    const [nl, en] = [text(true), text(false)]
    const payload: ReminderPayload = { contact_id: contactId, invoice_ids: ids, subject: l(nl.subject, en.subject), body: l(nl.body, en.body) }
    // shortcut: language by country only (Dutch for NL, BE, SR; English elsewhere); add a language field on the contact when customers differ.
    const dutch = ['NL', 'BE', 'SR'].includes(contact.country)
    const amount = oneCurrency ? both((loc) => `, ${formatMoney(total, invoices[0].currency, loc)}`) : l('', '')
    const last = earlier.map((d) => d.on).sort().at(-1)
    return {
      kind: 'reminder' as const,
      key: `reminder:${contactId}:${second ? 2 : 1}:${ids.join(',')}.`,
      title: l(`${second ? 'Tweede betalingsherinnering' : 'Betalingsherinnering'} aan ${contact.name}: ${n} ${n === 1 ? 'factuur' : 'facturen'}${amount.nl}`,
        `${second ? 'Second payment reminder' : 'Payment reminder'} to ${contact.name}: ${n} ${n === 1 ? 'invoice' : 'invoices'}${amount.en}`),
      payload,
      evidence: [
        ...invoices.map((i, k) => {
          const late = daysBetween(i.due_date, now)
          return info(l(`Factuur ${i.number} is ${late} dagen te laat (vervallen op ${day(i.due_date).nl}).`, `Invoice ${i.number} is ${late} days late (due on ${day(i.due_date).en}).`), `invoice_ids.${k}`)
        }),
        info(second ? l('Een eerdere herinnering voor deze facturen is goedgekeurd: dit is de tweede.', 'An earlier reminder for these invoices was approved: this is the second.')
          : l('Voor deze facturen is nog geen herinnering goedgekeurd: dit is de eerste.', 'No reminder was approved for these invoices yet: this is the first.')),
        info(l(`De klant zit in ${contact.country}: de ${dutch ? 'Nederlandse' : 'Engelse'} tekst is bedoeld om te versturen.`, `The customer is in ${contact.country}: the ${dutch ? 'Dutch' : 'English'} text is the one to send.`), dutch ? 'body.nl' : 'body.en'),
      ],
      same: JSON.stringify(payload.body),
      paused: last !== undefined && last > addDays(now, -REMINDER_PAUSE_DAYS),
    }
  })
}

/** Reorder and reminder suggestions, in one transaction. */
function prepare(db: DB): Pick<AutopilotResult, 'purchase_order' | 'reminder' | 'superseded'> {
  const now = today()
  const r = { purchase_order: 0, reminder: 0, superseded: 0 }
  return tx(db, () => {
    const drafts: (Draft & { paused?: boolean })[] = [...reorders(db, now), ...reminders(db, now)]
    const wanted = new Set(drafts.map((d) => d.key))
    for (const { key } of all<{ key: string }>(db, "SELECT dedupe_key AS key FROM proposals WHERE status = 'pending' AND engine = ? AND dedupe_key IS NOT NULL", ENGINE))
      if (!wanted.has(key)) r.superseded += supersede(db, key)

    for (const d of drafts) {
      const old = get<{ status: string; payload: string }>(db, 'SELECT status, payload FROM proposals WHERE dedupe_key = ?', d.key)
      if (old) {
        const p = JSON.parse(old.payload)
        if (old.status !== 'pending' || JSON.stringify(p.lines ?? p.body) === d.same) continue // decided, or still saying the same
        r.superseded += supersede(db, d.key) // quantities or amounts moved: replace it
      } else if (d.paused) continue
      createProposal(db, { kind: d.kind, title: d.title, payload: d.payload, evidence: d.evidence, confidence: 95, engine: ENGINE, dedupe_key: d.key })
      r[d.kind as 'purchase_order' | 'reminder']++
    }
    return r
  })
}

/**
 * Prepare the routine work. Reorders and reminders are done when this returns and are what `created` counts; the
 * bank lines are matched by the rules (no model, so start-up stays fast) and their numbers come with `done`, which
 * never rejects. index.ts reads `created`; POST /api/insights/autopilot/run awaits `done`.
 * Throws NO_COMPANY.
 */
export function runAutopilot(db: DB): AutopilotResult & { done: Promise<AutopilotResult> } {
  const p = prepare(db)
  const now: AutopilotResult = { ...p, created: p.purchase_order + p.reminder, bank_match: 0, auto_booked: 0 }
  const done = proposeBankMatches(db).then(
    (m): AutopilotResult => ({ ...now, bank_match: m.proposals, auto_booked: m.auto_booked, created: now.created + m.proposals }),
    (e) => {
      console.error('[helder] autopilot: bank matching failed (the other suggestions stand)', e)
      return now
    })
  return { ...now, done }
}
