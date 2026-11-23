// Financial statements and the ledger drill-down. Everything is read from the `gl` view (posted lines only).
// There are no closing entries: the result of the running year and of earlier years is derived, never booked.
// shortcut: the financial year is the calendar year, until a company with a broken year needs it.
import { daysBetween, monthsBetween, startOfYear, type ISODate } from '../../shared/dates'
import { notFound } from '../../shared/errors'
import type { Account, AccountGroup, EntryDetail, GlQuery, GlResult, GlRow, Invoice, JournalEntry } from '../../shared/types'
import { all, get, type DB } from '../db'
import { accountByRole } from './ledger'
import { BOX_SQL, checkPeriod } from './taxreturn'

const BS_GROUPS = ['fixed_assets', 'inventory', 'receivables', 'cash', 'other_assets', 'equity', 'long_term_debt', 'payables', 'tax_liabilities', 'other_liabilities'] as const satisfies readonly AccountGroup[]
const PNL_GROUPS = ['revenue', 'cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax'] as const satisfies readonly AccountGroup[]
type BsGroup = (typeof BS_GROUPS)[number]
type PnlGroup = (typeof PNL_GROUPS)[number]

type AccountRef = Pick<Account, 'id' | 'code' | 'name_nl' | 'name_en' | 'type' | 'grp'>
export type AccountAmount = AccountRef & { amount_cents: number }

export interface TrialBalanceRow extends AccountRef {
  opening_cents: number // balance before `from`, debit-positive
  debit_cents: number // movements from..to
  credit_cents: number
  closing_cents: number // balance at `to`, debit-positive
}

export interface PnlFigures {
  groups: Record<PnlGroup, number> // revenue as income, every other group as cost: both positive in a normal period
  revenue_cents: number
  cost_of_sales_cents: number
  gross_margin_cents: number
  operating_costs_cents: number // personnel + opex + depreciation
  operating_result_cents: number
  net_result_cents: number // after the financial result and tax
}

export interface ProfitAndLoss extends PnlFigures {
  from: ISODate
  to: ISODate
  accounts: AccountAmount[] // signed like their group
  months: ({ month: string } & PnlFigures)[] // every month from..to, also the empty ones
}

export interface BalanceSheet {
  as_of: ISODate
  accounts: AccountAmount[] // assets debit-positive, liabilities and equity credit-positive; balances of zero are left out
  groups: Record<BsGroup, number> // the same accounts per group
  retained_earnings_cents: number // the retained-earnings account, which here includes the results of earlier years
  current_result_cents: number // result of the year of as_of so far: part of equity_cents, in no account or group
  assets_cents: number
  liabilities_cents: number
  equity_cents: number // always assets_cents - liabilities_cents
}

export interface AgedBuckets {
  current_cents: number // not due yet
  days_1_30_cents: number // days past the due date
  days_31_60_cents: number
  days_61_90_cents: number
  days_90_plus_cents: number
  total_cents: number
}

export interface AgedItems {
  kind: 'sale' | 'purchase'
  as_of: ISODate
  contacts: ({ contact_id: number; contact_name: string } & AgedBuckets)[]
  total: AgedBuckets
}

const ACCOUNT_COLS = 'a.id, a.code, a.name_nl, a.name_en, a.type, a.grp'
const zeros = <K extends string>(keys: readonly K[]) => Object.fromEntries(keys.map((k) => [k, 0])) as Record<K, number>
const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0)
// a chart may give an account a group of the other statement; its type then decides where it is shown
const groupOf = <G extends AccountGroup>(a: AccountRef, groups: readonly G[], fallback: Record<string, G>): G =>
  (groups as readonly string[]).includes(a.grp) ? (a.grp as G) : fallback[a.type]

/** Every account with postings up to `to`: opening balance, movements from `from` (default: the beginning) and closing balance. */
export function trialBalance(db: DB, { from = '0000-01-01', to }: { from?: ISODate; to: ISODate }): { rows: TrialBalanceRow[]; debit_cents: number; credit_cents: number } {
  const rows = all<TrialBalanceRow>(db,
    `SELECT ${ACCOUNT_COLS},
            COALESCE(SUM(CASE WHEN g.date < ? THEN g.amount_cents END), 0) AS opening_cents,
            COALESCE(SUM(CASE WHEN g.date >= ? THEN g.debit_cents END), 0) AS debit_cents,
            COALESCE(SUM(CASE WHEN g.date >= ? THEN g.credit_cents END), 0) AS credit_cents,
            SUM(g.amount_cents) AS closing_cents
       FROM gl g JOIN accounts a ON a.id = g.account_id WHERE g.date <= ? GROUP BY a.id ORDER BY a.code`, from, from, from, to)
  return { rows, debit_cents: sum(rows.map((r) => r.debit_cents)), credit_cents: sum(rows.map((r) => r.credit_cents)) }
}

function figures(groups: Record<PnlGroup, number>): PnlFigures {
  const gross = groups.revenue - groups.cogs
  const operatingCosts = groups.personnel + groups.opex + groups.depreciation
  return {
    groups, revenue_cents: groups.revenue, cost_of_sales_cents: groups.cogs, gross_margin_cents: gross,
    operating_costs_cents: operatingCosts, operating_result_cents: gross - operatingCosts,
    net_result_cents: gross - operatingCosts - groups.financial - groups.tax,
  }
}

/** Profit and loss over from..to, in total and per month. Throws INVALID_PERIOD. */
export function profitAndLoss(db: DB, from: ISODate, to: ISODate): ProfitAndLoss {
  checkPeriod(from, to)
  const rows = all<AccountRef & { month: string; amount: number }>(db,
    `SELECT ${ACCOUNT_COLS}, substr(g.date, 1, 7) AS month, SUM(g.amount_cents) AS amount
       FROM gl g JOIN accounts a ON a.id = g.account_id
      WHERE a.type IN ('revenue', 'expense') AND g.date BETWEEN ? AND ? GROUP BY a.id, month ORDER BY a.code`, from, to)
  const total = zeros(PNL_GROUPS)
  const months = new Map(monthsBetween(from, to).map((m) => [m, zeros(PNL_GROUPS)]))
  const accounts = new Map<number, AccountAmount>()
  for (const { month, amount, ...a } of rows) {
    const grp = groupOf(a, PNL_GROUPS, { revenue: 'revenue', expense: 'opex' })
    const cents = grp === 'revenue' ? -amount : amount
    total[grp] += cents
    months.get(month)![grp] += cents
    const account = accounts.get(a.id) ?? { ...a, amount_cents: 0 }
    account.amount_cents += cents
    accounts.set(a.id, account)
  }
  return { from, to, ...figures(total), accounts: [...accounts.values()], months: [...months].map(([month, groups]) => ({ month, ...figures(groups) })) }
}

/** The balance sheet at the end of `asOf`. It balances whenever the ledger does. Throws ACCOUNT_ROLE_MISSING (retained_earnings). */
export function balanceSheet(db: DB, asOf: ISODate): BalanceSheet {
  const retained = accountByRole(db, 'retained_earnings').id
  const rows = all<AccountRef & { amount: number; before: number }>(db,
    `SELECT ${ACCOUNT_COLS}, COALESCE(SUM(g.amount_cents), 0) AS amount,
            COALESCE(SUM(CASE WHEN g.date < ? THEN g.amount_cents END), 0) AS before
       FROM accounts a LEFT JOIN gl g ON g.account_id = a.id AND g.date <= ? GROUP BY a.id ORDER BY a.code`, startOfYear(asOf), asOf)
  let earlier = 0
  let current = 0
  const accounts: AccountAmount[] = []
  for (const { amount, before, ...a } of rows) {
    if (a.type === 'revenue' || a.type === 'expense') {
      earlier -= before
      current -= amount - before
    } else accounts.push({ ...a, amount_cents: a.type === 'asset' ? amount : -amount })
  }
  const retainedRow = accounts.find((a) => a.id === retained)!
  retainedRow.amount_cents += earlier
  const shown = accounts.filter((a) => a.amount_cents !== 0)
  const groups = zeros(BS_GROUPS)
  for (const a of shown) groups[groupOf(a, BS_GROUPS, { asset: 'other_assets', liability: 'other_liabilities', equity: 'equity' })] += a.amount_cents
  const ofType = (type: Account['type']) => sum(shown.filter((a) => a.type === type).map((a) => a.amount_cents))
  return {
    as_of: asOf, accounts: shown, groups, retained_earnings_cents: retainedRow.amount_cents, current_result_cents: current,
    assets_cents: ofType('asset'), liabilities_cents: ofType('liability'), equity_cents: ofType('equity') + current,
  }
}

const openDocuments = (db: DB, kind: 'sale' | 'purchase', asOf: ISODate) =>
  all<{ contact_id: number; contact_name: string; due_date: ISODate; open_cents: number }>(db,
    // a payment dated before its invoice is already in the ledger at that date, so it counts even while the invoice does not
    `SELECT i.contact_id, c.name AS contact_name, i.due_date,
            CASE WHEN i.issue_date <= ? THEN i.gross_cents ELSE 0 END
              - COALESCE((SELECT SUM(p.amount_cents) FROM payments p WHERE p.invoice_id = i.id AND p.date <= ?), 0) AS open_cents
       FROM invoices i JOIN contacts c ON c.id = i.contact_id
      WHERE i.kind = ? AND i.status = 'posted' ORDER BY c.name, c.id`, asOf, asOf, kind)

/** What is past its due date with something still to receive or pay. An open credit note is not taken off: the invoice list, the badge and the contact page count the same way. */
export const overdueOpen = (db: DB, kind: 'sale' | 'purchase', asOf: ISODate): number =>
  openDocuments(db, kind, asOf).reduce((s, o) => s + (o.open_cents > 0 && o.due_date < asOf ? o.open_cents : 0), 0)

/**
 * Open amounts of posted invoices at `asOf` by age past the due date, per contact and in total, in base currency
 * at the amount they stand for in the ledger: the total equals the receivables (sale) or payables (purchase) account.
 */
export function agedItems(db: DB, kind: 'sale' | 'purchase', asOf: ISODate): AgedItems {
  const open = openDocuments(db, kind, asOf)
  const empty = (): AgedBuckets => ({ current_cents: 0, days_1_30_cents: 0, days_31_60_cents: 0, days_61_90_cents: 0, days_90_plus_cents: 0, total_cents: 0 })
  const total = empty()
  const contacts = new Map<number, AgedItems['contacts'][number]>()
  for (const o of open) {
    if (!o.open_cents) continue
    const days = daysBetween(o.due_date, asOf)
    const bucket = days <= 0 ? 'current_cents' : days <= 30 ? 'days_1_30_cents' : days <= 60 ? 'days_31_60_cents' : days <= 90 ? 'days_61_90_cents' : 'days_90_plus_cents'
    if (!contacts.has(o.contact_id)) contacts.set(o.contact_id, { contact_id: o.contact_id, contact_name: o.contact_name, ...empty() })
    for (const t of [contacts.get(o.contact_id)!, total]) {
      t[bucket] += o.open_cents
      t.total_cents += o.open_cents
    }
  }
  return { kind, as_of: asOf, contacts: [...contacts.values()], total }
}

/** Posted journal lines, newest first: the drill-down behind every figure. `count` and `total_cents` cover all matches, not only the page. */
export function glLines(db: DB, q: GlQuery = {}): GlResult {
  const where: string[] = []
  const params: (string | number)[] = []
  const filter = (sql: string, value: string | number | undefined) => {
    if (value == null) return
    where.push(sql)
    params.push(value)
  }
  filter('g.account_id = ?', q.account_id)
  filter('g.account_grp = ?', q.grp)
  filter('g.account_type = ?', q.type)
  filter('g.date >= ?', q.from)
  filter('g.date <= ?', q.to)
  filter('g.contact_id = ?', q.contact_id)
  filter('g.item_id = ?', q.item_id)
  filter('t.code = ?', q.tax_code)
  filter(`${BOX_SQL} = ?`, q.box)
  filter('g.source_type = ?', q.source_type)
  filter("(g.account_type IN ('revenue', 'expense')) = ?", q.statement && Number(q.statement === 'pnl'))
  filter('g.entry_id = ?', q.entry_id)
  const from = `FROM gl g JOIN accounts a ON a.id = g.account_id LEFT JOIN contacts c ON c.id = g.contact_id LEFT JOIN tax_codes t ON t.id = g.tax_code_id
                ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`
  const totals = get<{ count: number; total_cents: number }>(db, `SELECT COUNT(*) AS count, COALESCE(SUM(g.amount_cents), 0) AS total_cents ${from}`, ...params)!
  const rows = all<GlRow>(db,
    `SELECT g.line_id, g.entry_id, g.entry_no, g.date, g.description, g.source_type, g.source_id, g.origin,
            g.account_id, g.account_code, a.name_nl AS account_name_nl, a.name_en AS account_name_en,
            g.debit_cents, g.credit_cents, g.amount_cents, g.contact_id, c.name AS contact_name, g.item_id,
            t.code AS tax_code, g.tax_kind, g.memo
       ${from} ORDER BY g.date DESC, g.entry_no DESC, g.line_no LIMIT CAST(? AS INTEGER) OFFSET CAST(? AS INTEGER)`,
    ...params, Math.min(Math.max(q.limit ?? 200, 0), 1000), Math.max(q.offset ?? 0, 0))
  return { rows, ...totals }
}

function sourceOf(db: DB, e: JournalEntry): EntryDetail['source'] {
  const source = (id: number, nl: string, en: string, href: string | null) => ({ type: e.source_type, id, label: { nl, en }, href })
  if (e.reverses_id != null) {
    const no = get<{ entry_no: number }>(db, 'SELECT entry_no FROM journal_entries WHERE id = ?', e.reverses_id)!.entry_no
    return source(e.reverses_id, `Tegenboeking van boeking ${no}`, `Reversal of entry ${no}`, null)
  }
  if (e.source_id == null) return null
  if (e.source_type === 'invoice' || e.source_type === 'payment') {
    const inv = get<Pick<Invoice, 'id' | 'kind' | 'number' | 'credit_of_id'>>(db, e.source_type === 'invoice'
      ? 'SELECT id, kind, number, credit_of_id FROM invoices WHERE id = ?'
      : 'SELECT i.id, i.kind, i.number, i.credit_of_id FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE p.id = ?', e.source_id)
    if (!inv) return null
    const [nl, en] = e.source_type === 'payment' ? ['Betaling', 'Payment']
      : inv.credit_of_id ? ['Creditfactuur', 'Credit note'] : inv.kind === 'sale' ? ['Verkoopfactuur', 'Sales invoice'] : ['Inkoopfactuur', 'Purchase bill']
    return source(e.source_id, `${nl} ${inv.number}`, `${en} ${inv.number}`, `/${inv.kind === 'sale' ? 'sales' : 'purchases'}/${inv.id}`)
  }
  if (e.source_type === 'bank') {
    const t = get<{ date: string; who: string }>(db, 'SELECT date, COALESCE(counterparty_name, description) AS who FROM bank_transactions WHERE id = ?', e.source_id)
    return t ? source(e.source_id, `Bankregel ${t.date} ${t.who}`.trim(), `Bank line ${t.date} ${t.who}`.trim(), `/bank?tx=${e.source_id}`) : null
  }
  if (e.source_type === 'stock') {
    const sku = get<{ sku: string }>(db, 'SELECT sku FROM items WHERE id = ?', e.source_id)?.sku
    return sku ? source(e.source_id, `Voorraadcorrectie ${sku}`, `Stock adjustment ${sku}`, null) : null
  }
  if (e.source_type === 'tax_return') {
    const r = get<{ period_start: string; period_end: string }>(db, 'SELECT period_start, period_end FROM tax_returns WHERE id = ?', e.source_id)
    return r ? source(e.source_id, `Aangifte ${r.period_start} - ${r.period_end}`, `Tax return ${r.period_start} - ${r.period_end}`, '/tax') : null
  }
  return null
}

/** One entry with its lines, the document it came from and, when an approved proposal made it, the engine that prepared it. Throws NOT_FOUND. */
export function entryDetail(db: DB, id: number): EntryDetail {
  const entry = get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', id)
  if (!entry) throw notFound('Entry')
  const lines = all<EntryDetail['lines'][number]>(db,
    `SELECT l.*, a.code AS account_code, a.name_nl AS account_name_nl, a.name_en AS account_name_en, c.name AS contact_name
       FROM journal_lines l JOIN accounts a ON a.id = l.account_id LEFT JOIN contacts c ON c.id = l.contact_id
      WHERE l.entry_id = ? ORDER BY l.line_no`, id)
  // an invoice keeps the proposal that drafted it whoever posts it; a bank line can be explained again by hand after an undo.
  // The id of a deleted draft is given out again, so the invoice's own origin decides whether a proposal made it.
  const drafted = entry.source_type === 'invoice' && get(db, "SELECT 1 FROM invoices WHERE id = ? AND origin = 'ai_approved'", entry.source_id)
  const result: [string, number | null] | null = drafted ? ['invoice', entry.source_id]
    : entry.source_type === 'bank' && entry.origin === 'ai_approved' ? ['bank_transaction', entry.source_id]
    : entry.source_type === 'manual' ? ['journal_entry', entry.id] : null
  const prepared_by = result && get<{ engine: string; decided_at: string | null }>(db,
    'SELECT engine, decided_at FROM proposals WHERE result_type = ? AND result_id = ? ORDER BY id DESC LIMIT 1', ...result)
  return { entry, lines, source: sourceOf(db, entry), prepared_by: prepared_by ?? null }
}
