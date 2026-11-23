// The tiles and charts of Overzicht. Flow figures come from profitAndLoss, positions from balanceSheet and
// agedItems, so a tile can never disagree with Boekhouding; the month-end history of the positions is read
// from the same ledger lines and is tested against balanceSheet.
import { addDays, addMonths, daysBetween, endOfMonth, startOfMonth, type ISODate } from '../../shared/dates'
import { term, type Formula, type Term } from '../../shared/forecast/explain'
import { BP_SCALE, mulDiv } from '../../shared/money'
import type { GlQuery, L10n } from '../../shared/types'
import { today } from '../clock'
import { accountByRole } from '../core/ledger'
import { agedItems, balanceSheet, overdueOpen, profitAndLoss, type AgedBuckets, type PnlFigures } from '../core/reports'
import { all, type DB } from '../db'

/** One term of a "Waarom?" formula; `drill` lists the journal lines behind it (GET /api/ledger/lines). */
export type KpiTerm = Term & { drill?: GlQuery }

export interface Kpi {
  key: string
  label: L10n
  value_cents: number // flows: this month so far; positions: today
  prev_month_cents: number // flows: the same days one month earlier; positions: the same day one month earlier
  prev_year_cents: number // the same, one year earlier
  series: { month: string; value_cents: number }[] // oldest first; the last point is this month (= value_cents)
  why: Omit<Formula, 'terms'> & { terms: KpiTerm[] }
  drill: GlQuery | null // null = made of several account groups: every term drills on its own
}

/** A part of a total, largest first; key '' = everything else. */
export interface Slice { key: string; label: L10n; value_cents: number; drill?: GlQuery }

export interface Kpis {
  as_of: ISODate
  from: ISODate // first day of this month: flows run from..as_of
  revenue: Kpi
  gross_margin: Kpi & { margin_bp: number | null; prev_month_bp: number | null; prev_year_bp: number | null } // share of revenue; null without revenue
  operating_costs: Kpi
  result: Kpi
  cash: Kpi
  receivables: Kpi & { overdue_cents: number; avg_days_to_pay: number | null } // invoice date -> paid in full, invoices paid in the last 365 days
  payables: Kpi & { overdue_cents: number }
  stock: Kpi
  charts: {
    months: { month: string; revenue_cents: number; costs_cents: number; result_cents: number }[] // result = revenue - costs
    cash_weeks: { date: ISODate; balance_cents: number }[] // 26 points a week apart, the last one today
    revenue_by_group: Slice[] // product category, over the months of the series
    top_customers: Slice[] // the same period
    aged_receivables: AgedBuckets
  }
}

type PnlGroup = keyof PnlFigures['groups']
type Position = 'cash' | 'receivables' | 'payables' | 'stock'

const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0)
const marginBp = (f: PnlFigures) => (f.revenue_cents > 0 ? mulDiv(f.gross_margin_cents, BP_SCALE, f.revenue_cents) : null)
// revenue exactly as profitAndLoss groups it, on the gl view
const REVENUE = `g.account_type IN ('revenue', 'expense') AND (g.account_grp = 'revenue'
  OR (g.account_type = 'revenue' AND g.account_grp NOT IN ('cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax')))`

function slices(rows: Slice[], top: number, other: L10n): Slice[] {
  const named = rows.filter((r) => r.key !== '').slice(0, top)
  const rest = sum(rows.map((r) => r.value_cents)) - sum(named.map((r) => r.value_cents))
  return rest ? [...named, { key: '', label: other, value_cents: rest }] : named
}

export interface PaidSale { contact_id: number; issue_date: ISODate; due_date: ISODate; paid_on: ISODate }

/** Sales invoices paid in full with money (a credit note is not a payment), in the order they were paid. */
export function paidSales(db: DB): PaidSale[] {
  return all<PaidSale>(db,
    `SELECT i.contact_id, i.issue_date, i.due_date, (SELECT MAX(p.date) FROM payments p WHERE p.invoice_id = i.id AND p.amount_fc > 0) AS paid_on
       FROM invoices i
      WHERE i.kind = 'sale' AND i.status = 'posted' AND i.credit_of_id IS NULL AND i.gross_fc > 0 AND i.gross_fc = i.paid_fc
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = i.id AND p.method = 'credit_note')
      ORDER BY paid_on, i.id`)
}

/** Reads only. `months` = length of the monthly series, this month included. */
export function kpis(db: DB, { months = 12 }: { months?: number } = {}): Kpis {
  const now = today()
  const from = startOfMonth(now)
  const start = addMonths(from, 1 - months)
  const pnl = profitAndLoss(db, start, now)
  const cur = pnl.months[pnl.months.length - 1]
  const toDate = (d: ISODate) => profitAndLoss(db, startOfMonth(d), d)
  const [lastMonth, lastYear] = [toDate(addMonths(now, -1)), toDate(addMonths(now, -12))]

  const g = (grp: PnlGroup, nl: string, en: string): KpiTerm => ({ ...term(grp, nl, en, cur.groups[grp], 'cents'), drill: { grp, from, to: now } })
  const revenue = g('revenue', 'Omzet', 'Revenue')
  const cogs = g('cogs', 'Inkoopwaarde van wat je verkocht', 'Cost of what you sold')
  const running = [g('personnel', 'Personeelskosten', 'Staff costs'), g('opex', 'Bedrijfskosten', 'Running costs'), g('depreciation', 'Afschrijvingen', 'Depreciation')]
  const flow = (key: string, nl: string, en: string, pick: (f: PnlFigures) => number, terms: KpiTerm[], drill: GlQuery | null = null): Kpi => ({
    key, label: { nl, en }, value_cents: pick(cur), prev_month_cents: pick(lastMonth), prev_year_cents: pick(lastYear),
    series: pnl.months.map((m) => ({ month: m.month, value_cents: pick(m) })),
    // revenue is the only term that adds; every other group is a cost
    why: { key, title: { nl, en }, expression: terms.map((t) => t.key).join(terms[0] === revenue ? ' - ' : ' + '), terms, result: term(key, nl, en, pick(cur), 'cents') },
    drill,
  })

  const [ar, ap] = [accountByRole(db, 'ar').id, accountByRole(db, 'ap').id]
  // one pass over the ledger gives every position on every day: assets debit-positive, the rest credit-positive, as on the balance sheet
  const moves = all<{ k: Position; date: ISODate; cents: number }>(db,
    `SELECT CASE WHEN a.id = ? THEN 'receivables' WHEN a.id = ? THEN 'payables' WHEN a.grp = 'inventory' THEN 'stock' ELSE 'cash' END AS k,
            g.date, SUM(CASE a.type WHEN 'asset' THEN g.amount_cents ELSE -g.amount_cents END) AS cents
       FROM gl g JOIN accounts a ON a.id = g.account_id
      WHERE g.date <= ? AND a.type NOT IN ('revenue', 'expense') AND (a.grp IN ('cash', 'inventory') OR a.id IN (?, ?))
      GROUP BY k, g.date`, ar, ap, now, ar, ap)
  const balance = (k: Position, d: ISODate) => moves.reduce((s, m) => (m.k === k && m.date <= d ? s + m.cents : s), 0)
  const bs = balanceSheet(db, now)
  const [owed, owing] = [agedItems(db, 'sale', now).total, agedItems(db, 'purchase', now).total]
  const accounts = (grp: 'cash' | 'inventory'): KpiTerm[] =>
    bs.accounts.filter((a) => a.grp === grp).map((a) => ({ ...term(a.code, a.name_nl, a.name_en, a.amount_cents, 'cents'), drill: { account_id: a.id, to: now } }))
  const aged = (b: AgedBuckets): KpiTerm[] => [
    term('not_due', 'Nog niet vervallen', 'Not due yet', b.current_cents, 'cents'),
    term('overdue', 'Te laat', 'Overdue', b.total_cents - b.current_cents, 'cents'),
  ]
  const position = (key: Position, nl: string, en: string, value: number, terms: KpiTerm[], drill: GlQuery): Kpi => ({
    key, label: { nl, en }, value_cents: value, prev_month_cents: balance(key, addMonths(now, -1)), prev_year_cents: balance(key, addMonths(now, -12)),
    series: pnl.months.map(({ month }) => ({ month, value_cents: balance(key, month === cur.month ? now : endOfMonth(`${month}-01`)) })),
    why: { key, title: { nl, en }, expression: terms.map((t) => t.key).join(' + '), terms, result: term(key, nl, en, value, 'cents') },
    drill,
  })

  const paid = paidSales(db).filter((p) => p.paid_on > addDays(now, -365) && p.paid_on <= now)
  const byGroup = all<{ key: string; cents: number }>(db,
    `SELECT COALESCE(i.category, '') AS key, -SUM(g.amount_cents) AS cents FROM gl g LEFT JOIN items i ON i.id = g.item_id
      WHERE ${REVENUE} AND g.date BETWEEN ? AND ? GROUP BY key ORDER BY cents DESC, key`, start, now)
  const byCustomer = all<{ id: number | null; name: string | null; cents: number }>(db,
    `SELECT g.contact_id AS id, c.name, -SUM(g.amount_cents) AS cents FROM gl g LEFT JOIN contacts c ON c.id = g.contact_id
      WHERE ${REVENUE} AND g.date BETWEEN ? AND ? GROUP BY g.contact_id ORDER BY cents DESC, g.contact_id`, start, now)

  return {
    as_of: now, from,
    revenue: flow('revenue', 'Omzet', 'Revenue', (f) => f.revenue_cents, [revenue], revenue.drill),
    gross_margin: {
      ...flow('gross_margin', 'Brutomarge', 'Gross margin', (f) => f.gross_margin_cents, [revenue, cogs]),
      margin_bp: marginBp(cur), prev_month_bp: marginBp(lastMonth), prev_year_bp: marginBp(lastYear),
    },
    operating_costs: flow('operating_costs', 'Kosten', 'Costs', (f) => f.operating_costs_cents, running),
    result: flow('result', 'Resultaat', 'Result', (f) => f.net_result_cents,
      [revenue, cogs, ...running, g('financial', 'Rente en bankkosten', 'Interest and bank charges'), g('tax', 'Belasting over de winst', 'Tax on profit')]),
    cash: position('cash', 'Geld op de bank', 'Money in the bank', bs.groups.cash, accounts('cash'), { grp: 'cash', to: now }),
    receivables: {
      ...position('receivables', 'Nog te ontvangen', 'To receive', owed.total_cents, aged(owed), { account_id: ar, to: now }),
      overdue_cents: overdueOpen(db, 'sale', now),
      avg_days_to_pay: paid.length ? Math.round(sum(paid.map((p) => daysBetween(p.issue_date, p.paid_on))) / paid.length) : null,
    },
    payables: {
      ...position('payables', 'Nog te betalen', 'To pay', owing.total_cents, aged(owing), { account_id: ap, to: now }),
      overdue_cents: overdueOpen(db, 'purchase', now),
    },
    stock: position('stock', 'Voorraadwaarde', 'Stock value', bs.groups.inventory, accounts('inventory'), { grp: 'inventory', to: now }),
    charts: {
      months: pnl.months.map((m) => ({ month: m.month, revenue_cents: m.revenue_cents, costs_cents: m.revenue_cents - m.net_result_cents, result_cents: m.net_result_cents })),
      cash_weeks: Array.from({ length: 26 }, (_, i) => addDays(now, 7 * (i - 25))).map((date) => ({ date, balance_cents: balance('cash', date) })),
      revenue_by_group: slices(byGroup.map((r) => ({ key: r.key, label: { nl: r.key, en: r.key }, value_cents: r.cents })), 6, { nl: 'Overig', en: 'Other' }),
      top_customers: slices(byCustomer.map((r) => ({
        key: r.id == null ? '' : String(r.id), label: { nl: r.name ?? '', en: r.name ?? '' }, value_cents: r.cents,
        drill: r.id == null ? undefined : { grp: 'revenue', contact_id: r.id, from: start, to: now },
      })), 5, { nl: 'Overige klanten', en: 'Other customers' }),
      aged_receivables: owed,
    },
  }
}
