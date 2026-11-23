// The books turned into the input of the cash forecast (shared/forecast/cash.ts), as they stood at the end of
// `asOf`. Reads only. The result goes to buildCashForecast unchanged, on the server and in the browser (what-if).
import { addDays, addMonths, daysBetween, startOfMonth, startOfYear, type ISODate } from '../../shared/dates'
import { detectRecurring, median, quantile, type CashForecastInput, type MonthFigures, type OpenItem, type RecurringCost, type TaxPayment } from '../../shared/forecast'
import { BP_SCALE, lineNet, mulDiv, toBase } from '../../shared/money'
import type { L10n } from '../../shared/types'
import { today } from '../clock'
import { getCompany, packOf } from '../core/company'
import { rateOn } from '../core/fx'
import { profitAndLoss, type PnlFigures } from '../core/reports'
import { computeTaxReturn, taxPeriod, upcomingTaxObligations } from '../core/taxreturn'
import { all, get, type DB } from '../db'

/** An open invoice, bill or purchase order behind a forecast figure. `href` opens it. */
export interface OpenDoc extends OpenItem { type: 'invoice' | 'purchase_order'; id: number; number: string; contact_id: number; href: string }
export interface DatedTax extends TaxPayment { label: L10n }
export interface Recurring extends RecurringCost { label: string; n: number }

export interface CashInput extends CashForecastInput {
  receivables: OpenDoc[]
  /** Open bills, then purchase orders on order (type 'purchase_order'): goods that still have to be paid for. */
  payables: OpenDoc[]
  recurring: Recurring[]
  taxes: DatedTax[]
  /** The part of `payables` that is purchase orders. */
  on_order_cents: number
  /** 'YYYY-MM' of every entry of `history`. */
  history_months: string[]
}

const HISTORY_MONTHS = 36
const l = (nl: string, en: string): L10n => ({ nl, en })
const figures = (f: PnlFigures): MonthFigures => ({ revenue_cents: f.revenue_cents, cost_of_sales_cents: f.cost_of_sales_cents, operating_costs_cents: f.operating_costs_cents })
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(n)))
const share = (part: number, whole: number) => (whole > 0 ? clamp(mulDiv(part, BP_SCALE, whole), 0, BP_SCALE) : 0)

interface Paid { contact_id: number; issue_date: ISODate; due_date: ISODate; paid_on: ISODate }

/** How customers (sale) or we ourselves (purchase) pay: days from invoice to payment, and days after the due date per contact. */
function behaviour(db: DB, kind: 'sale' | 'purchase', asOf: ISODate) {
  // paid in full with money by asOf; a credit note is not a payment
  const paid = all<Paid>(db,
    `SELECT i.contact_id, i.issue_date, i.due_date, MAX(p.date) AS paid_on
       FROM invoices i JOIN payments p ON p.invoice_id = i.id
      WHERE i.kind = ? AND i.status = 'posted' AND i.credit_of_id IS NULL AND i.gross_fc > 0
      GROUP BY i.id HAVING MAX(p.date) <= ? AND SUM(p.amount_fc) = i.gross_fc AND SUM(p.method = 'credit_note') = 0
      ORDER BY paid_on, i.id`, kind, asOf)
  const late = paid.map((p) => daysBetween(p.due_date, p.paid_on))
  const usual = late.length ? median(late) : 0
  const perContact = new Map<number, number[]>()
  paid.forEach((p, i) => perContact.set(p.contact_id, [...(perContact.get(p.contact_id) ?? []), late[i]]))
  const terms = get<{ days: number | null }>(db,
    `SELECT AVG(julianday(due_date) - julianday(issue_date)) AS days FROM invoices WHERE kind = ? AND status = 'posted' AND issue_date <= ?`, kind, asOf)?.days
  return {
    late,
    // nothing paid yet: the payment terms on the invoices, else the terms a new contact gets
    lag_days: clamp(paid.length ? median(paid.map((p) => daysBetween(p.issue_date, p.paid_on))) : terms ?? 30, 0, 365),
    /** Days after the due date this contact is expected to pay: its own median (last 12), pulled towards everyone's while it has little history. */
    delay(contactId: number): number {
      const own = (perContact.get(contactId) ?? []).slice(-12)
      const d = (own.length * (own.length ? median(own) : 0) + 3 * usual) / (own.length + 3)
      return Math.round(kind === 'purchase' ? Math.max(0, d) : d)
    },
  }
}

/** Overdue (or expected before today) means "any day now": a week from asOf, never a date in the past. */
const soon = (expected: ISODate, asOf: ISODate): ISODate => (expected < asOf ? addDays(asOf, 7) : expected)

function openInvoices(db: DB, kind: 'sale' | 'purchase', asOf: ISODate, delay: (contactId: number) => number): OpenDoc[] {
  // shortcut: an unsettled credit note (negative open amount) is left out instead of netted against what that contact owes; net per contact when credit notes often stay open
  return all<{ id: number; number: string; contact_id: number; contact: string; due_date: ISODate; amount_cents: number }>(db,
    `SELECT i.id, COALESCE(i.number, i.external_ref, '') AS number, i.contact_id, c.name AS contact, i.due_date,
            i.gross_cents - COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.invoice_id = i.id AND p.date <= ?1), 0) AS amount_cents
       FROM invoices i JOIN contacts c ON c.id = i.contact_id
      WHERE i.kind = ?2 AND i.status = 'posted' AND i.issue_date <= ?1 AND amount_cents > 0 ORDER BY i.due_date, i.id`, asOf, kind)
    .map((r) => ({ ...r, type: 'invoice' as const, expected_date: soon(addDays(r.due_date, delay(r.contact_id)), asOf), href: `/${kind === 'sale' ? 'sales' : 'purchases'}/${r.id}` }))
}

/** Purchase orders placed and not yet received: paid the supplier's terms after the goods arrive. */
function onOrder(db: DB, asOf: ISODate): OpenDoc[] {
  // shortcut: only orders that are open now (no status history), amounts without VAT; fine for today, slightly low for a back-dated asOf
  const lines = all<{ id: number; number: string | null; contact_id: number; contact: string; terms: number; order_date: ISODate; expected_date: ISODate | null; currency: string; qty_milli: number; unit_price_fc: number; lead: number }>(db,
    `SELECT o.id, o.number, o.supplier_id AS contact_id, c.name AS contact, c.payment_terms_days AS terms, o.order_date, o.expected_date, o.currency, l.qty_milli, l.unit_price_fc, i.lead_time_days AS lead
       FROM purchase_orders o JOIN contacts c ON c.id = o.supplier_id JOIN purchase_order_lines l ON l.po_id = o.id JOIN items i ON i.id = l.item_id
      WHERE o.status = 'ordered' AND o.order_date <= ? ORDER BY o.id`, asOf)
  const orders = new Map<number, OpenDoc>()
  for (const r of lines) {
    const arrives = r.expected_date ?? addDays(r.order_date, r.lead)
    const due = addDays(arrives, r.terms)
    const o = orders.get(r.id) ?? { type: 'purchase_order' as const, id: r.id, number: r.number ?? '', contact_id: r.contact_id, contact: r.contact, amount_cents: 0, due_date: due, expected_date: soon(due, asOf), href: '/purchases?tab=orders' }
    if (due > o.due_date) Object.assign(o, { due_date: due, expected_date: soon(due, asOf) })
    o.amount_cents += toBase(lineNet(r.qty_milli, r.unit_price_fc), rateOn(db, r.currency, asOf))
    orders.set(r.id, o)
  }
  return [...orders.values()].filter((o) => o.amount_cents > 0)
}

/** Costs that come back on a rhythm, found in the last 13 months of bills (by due date: when the money leaves) and of bank lines booked straight on a cost account. */
function recurringCosts(db: DB, asOf: ISODate): Recurring[] {
  const rows = all<{ key: string; name: string | null; contact: string | null; date: ISODate; amount_cents: number }>(db,
    `SELECT 'c:' || i.contact_id AS key, c.name, c.name AS contact, i.due_date AS date, i.gross_cents AS amount_cents
       FROM invoices i JOIN contacts c ON c.id = i.contact_id
      WHERE i.kind = 'purchase' AND i.status = 'posted' AND i.gross_cents > 0 AND i.credit_of_id IS NULL AND i.issue_date BETWEEN ?1 AND ?2
        -- goods for resale move with sales: the forecast already buys them as cost of sales
        AND NOT EXISTS (SELECT 1 FROM invoice_lines il JOIN items it ON it.id = il.item_id WHERE il.invoice_id = i.id AND it.kind = 'stock')
     UNION ALL
     SELECT 'b:' || COALESCE(b.counterparty_iban, b.counterparty_name), COALESCE(b.counterparty_name, b.counterparty_iban), NULL, b.date, -b.amount_cents
       FROM bank_transactions b
      WHERE b.status = 'reconciled' AND b.amount_cents < 0 AND COALESCE(b.counterparty_iban, b.counterparty_name) IS NOT NULL AND b.date BETWEEN ?1 AND ?2
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.bank_tx_id = b.id)
        AND EXISTS (SELECT 1 FROM gl g WHERE g.entry_id = b.journal_entry_id AND g.account_type = 'expense')`, addMonths(asOf, -13), asOf)
  const who = new Map(rows.map((r) => [r.key, r]))
  return detectRecurring(rows, asOf).filter((s) => s.active).map((s) => ({
    contact: who.get(s.key)!.contact, label: who.get(s.key)!.name ?? '', n: s.n, amount_cents: Math.abs(s.amount_cents), next_date: s.next_date, interval: s.cadence,
  }))
}

/** Tax still to pay (+) or receive (-) on what is booked up to asOf. */
function taxes(db: DB, asOf: ISODate, profitThisYear: PnlFigures): DatedTax[] {
  const out: DatedTax[] = []
  const period = (from: ISODate, to: ISODate) => l(`Btw ${from} t/m ${to}`, `VAT ${from} to ${to}`)
  if (asOf === today()) {
    for (const o of upcomingTaxObligations(db))
      if (o.amount_cents) out.push({ date: o.due_date, amount_cents: o.amount_cents, certainty: o.status === 'filed' ? 'known' : 'estimated', label: period(o.from, o.to) })
  } else {
    // Looking back (the backtest): what the tax accounts owed on that day. The running period is what was booked in
    // it so far; everything older is taken to be due on the previous period's due date.
    const now = taxPeriod(db, asOf)
    // a return filed later is booked on its period end: leave that entry out while the period is still the running one
    const owed = -(get<{ n: number | null }>(db,
      `SELECT SUM(amount_cents) AS n FROM gl WHERE date <= ?1 AND NOT (source_type = 'tax_return' AND date >= ?2) AND account_id IN
         (SELECT account_id FROM gl WHERE tax_kind IN ('tax', 'deduct') UNION SELECT id FROM accounts WHERE role = 'vat_settlement')`, asOf, now.from)?.n ?? 0)
    const running = computeTaxReturn(db, now.from, asOf).raw_payable_cents
    const before = taxPeriod(db, addDays(now.from, -1))
    if (owed - running) out.push({ date: before.due_date, amount_cents: owed - running, certainty: 'known', label: period(before.from, before.to) })
    if (running) out.push({ date: now.due_date, amount_cents: running, certainty: 'estimated', label: period(now.from, now.to) })
  }
  const pack = packOf(db)
  // shortcut: the whole estimate for this year's profit so far, as if nothing was paid in advance, on the due date the
  // pack gives a yearly return; take the date from the pack (and subtract advance payments) once it knows profit-tax dates
  const profitTax = pack.corporateTax?.(profitThisYear.net_result_cents + profitThisYear.groups.tax, getCompany(db).legal_form) ?? 0
  if (profitTax > 0) out.push({
    date: pack.taxReturn.dueDate(`${asOf.slice(0, 4)}-12-31`, 'year'), amount_cents: profitTax, certainty: 'estimated',
    label: l(`Belasting over de winst van ${asOf.slice(0, 4)} (schatting)`, `Tax on the profit of ${asOf.slice(0, 4)} (estimate)`),
  })
  return out
}

/** Money in the bank and in cash at the end of `date` (the ledger accounts of the cash group). */
export const cashOn = (db: DB, date: ISODate): number =>
  get<{ n: number | null }>(db, `SELECT SUM(amount_cents) AS n FROM gl WHERE account_grp = 'cash' AND account_type = 'asset' AND date <= ?`, date)?.n ?? 0

/** Everything buildCashForecast needs, from the books at the end of `asOf`. Throws NO_COMPANY before a company is set up. */
export function cashForecastInput(db: DB, asOf: ISODate = today()): CashInput {
  const company = getCompany(db)
  const thisMonth = startOfMonth(asOf)
  const yearAgo = addMonths(thisMonth, -12)

  // complete months only, from the first month with a booking, ending with last month
  const firstBooking = get<{ d: ISODate | null }>(db, `SELECT MIN(date) AS d FROM gl WHERE account_type IN ('revenue', 'expense')`)?.d
  const from = firstBooking && startOfMonth(firstBooking) > addMonths(thisMonth, -HISTORY_MONTHS) ? startOfMonth(firstBooking) : addMonths(thisMonth, -HISTORY_MONTHS)
  const months = firstBooking && from < thisMonth ? profitAndLoss(db, from, addDays(thisMonth, -1)).months : []
  const last12 = months.slice(-12)
  const total = (k: keyof MonthFigures) => last12.reduce((s, m) => s + m[k], 0)
  const [revenue, cogs] = [total('revenue_cents'), total('cost_of_sales_cents')]

  const customers = behaviour(db, 'sale', asOf)
  const suppliers = behaviour(db, 'purchase', asOf)
  const orders = onOrder(db, asOf)

  const vat = (kind: 'sale' | 'purchase') => get<{ tax: number | null; net: number | null }>(db,
    `SELECT SUM(tax_cents) AS tax, SUM(net_cents) AS net FROM invoices WHERE kind = ? AND status = 'posted' AND issue_date >= ? AND issue_date <= ?`, kind, yearAgo, asOf)!
  const sales = vat('sale')
  const largest = get<{ net: number }>(db,
    `SELECT SUM(net_cents) AS net FROM invoices WHERE kind = 'sale' AND status = 'posted' AND issue_date >= ? AND issue_date <= ? GROUP BY contact_id ORDER BY net DESC LIMIT 1`, yearAgo, asOf)?.net ?? 0
  const p50 = customers.late.length ? median(customers.late) : 0

  return {
    today: asOf,
    opening_cash_cents: cashOn(db, asOf),
    history: months.map(figures),
    history_months: months.map((m) => m.month),
    month_to_date: figures(profitAndLoss(db, thisMonth, asOf)),
    receivables: openInvoices(db, 'sale', asOf, customers.delay),
    payables: [...openInvoices(db, 'purchase', asOf, suppliers.delay), ...orders],
    on_order_cents: orders.reduce((s, o) => s + o.amount_cents, 0),
    recurring: recurringCosts(db, asOf),
    taxes: taxes(db, asOf, profitAndLoss(db, startOfYear(asOf), asOf)),
    params: {
      dso_days: customers.lag_days,
      dpo_days: suppliers.lag_days,
      vat_on_sales_bp: share(sales.tax ?? 0, sales.net ?? 0),
      // shortcut: deductible VAT is read from bills only; VAT on costs booked straight from the bank is missed (forecast VAT refund slightly low)
      vat_on_costs_bp: share(vat('purchase').tax ?? 0, cogs + total('operating_costs_cents')),
      vat_period_months: ({ month: 1, quarter: 3, year: 12 } as const)[company.vat_period],
      gross_margin_bp: revenue > 0 ? clamp(mulDiv(revenue - cogs, BP_SCALE, revenue), -BP_SCALE, BP_SCALE) : 0,
      largest_customer_share_bp: share(largest, sales.net ?? 0),
      receivables_late_days: customers.late.length ? clamp(quantile(customers.late, 0.8) - p50, 0, 365) : 0,
      receivables_early_days: customers.late.length ? clamp(p50 - quantile(customers.late, 0.2), 0, 365) : 0,
    },
  }
}

