// The books over HTTP: journal, chart of accounts, statements, integrity and the audit log.
// Every amount row of a statement carries the GlQuery whose lines add up to it, so a screen can drill down
// from any figure without knowing any accounting.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { addDays, addMonths, endOfMonth, startOfYear, type ISODate } from '../../shared/dates'
import { ACCOUNT_GROUPS, ACCOUNT_TYPES, ORIGINS, type Account, type AccountGroup, type AccountType, type GlQuery, type JournalEntry, type L10n } from '../../shared/types'
import type { Ctx } from '../app'
import { today } from '../clock'
import { verifyBooks, type IntegrityCheck } from '../core/integrity'
import { accountBalance, accountByRole, controlOf, postManualEntry, reverseEntry, verifyChain, type EntryInput } from '../core/ledger'
import { TYPE_GROUPS, accountLocked, createAccount, listAccounts, updateAccount } from '../core/masterdata'
import { agedItems, balanceSheet, entryDetail, glLines, profitAndLoss, trialBalance, type AccountAmount, type AgedItems, type BalanceSheet, type PnlFigures, type ProfitAndLoss, type TrialBalanceRow } from '../core/reports'
import { checkPeriod } from '../core/taxreturn'
import { all, get, type DB } from '../db'

// ------------------------------------------------------------------ response types

/** A list that can grow without bound: ask for the next page with `offset = next_offset` until it is null. */
export interface Page<T> { rows: T[]; next_offset: number | null }

/** How a figure is proven: the lines of `query` add up (debit-positive, GlResult.total_cents) to `sign` x the figure. */
export interface Drill { sign: 1 | -1; query: GlQuery }

export interface JournalRow extends Pick<JournalEntry, 'id' | 'entry_no' | 'date' | 'description' | 'source_type' | 'source_id' | 'origin' | 'reverses_id'> {
  reversed_by_id: number | null // the entry that undid this one
  amount_cents: number // the debit side of the entry
  lines: number
}

export interface AccountRow extends Account {
  balance_cents: number // at as_of, debit-positive
  ytd_cents: number // movement from 1 January of as_of's year up to as_of, debit-positive
  postings: number // journal lines up to as_of
  control: ReturnType<typeof controlOf> // kept by invoices, bank, stock or the tax return: leave it out of pick-lists
  locked: boolean // type and group can no longer change
  query: GlQuery // the lines behind balance_cents
}

/** The lines of `query` add up to debit_cents - credit_cents. */
export interface TrialBalanceReport { from: ISODate | null; to: ISODate; rows: (TrialBalanceRow & { query: GlQuery })[]; debit_cents: number; credit_cents: number }

type PnlGroup = keyof PnlFigures['groups']
export interface PnlSection extends Drill {
  grp: PnlGroup
  label: L10n
  amount_cents: number // signed as in PnlFigures.groups: revenue as income, the rest as cost
  previous_cents: number | null // the same period one year earlier; null when the books do not go back that far
  accounts: (AccountAmount & Drill & { previous_cents: number | null })[] // also accounts that only moved in the earlier period
}
export interface PnlReport extends ProfitAndLoss {
  sections: PnlSection[] // every profit-and-loss group, in statement order
  previous: ProfitAndLoss | null // the same period one year earlier, also per month
}

type BsGroup = keyof BalanceSheet['groups']
export interface BalanceSheetSection {
  grp: BsGroup
  label: L10n
  type: 'asset' | 'liability' | 'equity' // the side of the balance sheet
  amount_cents: number // the sum of its rows
  drill: Drill | null // null for equity: the results in it have no account, its rows are proven one by one
  rows: (Drill & { id: number | null; code: string | null; name_nl: string; name_en: string; amount_cents: number })[] // id null: a derived result
}
/** In `sections` the results of earlier years are a row of their own instead of part of the retained-earnings account. */
export interface BalanceSheetReport extends BalanceSheet { sections: BalanceSheetSection[] }

export interface AgedReport extends AgedItems {
  contacts: (AgedItems['contacts'][number] & Drill)[] // the drill-down proves total_cents
  total: AgedItems['total'] & Drill
}

export interface IntegrityReport { ok: boolean; label: L10n; checks: IntegrityCheck[]; chain: ReturnType<typeof verifyChain> }

export interface AuditRow { id: number; at: string; actor: string; action: string; entity: string; entity_id: number | null; detail: unknown }

export const GROUP_LABELS: Record<AccountGroup, L10n> = {
  fixed_assets: { nl: 'Vaste activa', en: 'Fixed assets' },
  inventory: { nl: 'Voorraad', en: 'Inventory' },
  receivables: { nl: 'Vorderingen', en: 'Receivables' },
  cash: { nl: 'Bank en kas', en: 'Bank and cash' },
  other_assets: { nl: 'Overige activa', en: 'Other assets' },
  equity: { nl: 'Eigen vermogen', en: 'Equity' },
  long_term_debt: { nl: 'Langlopende schulden', en: 'Long-term debt' },
  payables: { nl: 'Crediteuren', en: 'Payables' },
  tax_liabilities: { nl: 'Af te dragen belastingen', en: 'Taxes payable' },
  other_liabilities: { nl: 'Overige schulden', en: 'Other liabilities' },
  revenue: { nl: 'Omzet', en: 'Revenue' },
  cogs: { nl: 'Kostprijs van de omzet', en: 'Cost of sales' },
  personnel: { nl: 'Personeelskosten', en: 'Personnel costs' },
  opex: { nl: 'Overige bedrijfskosten', en: 'Other operating costs' },
  depreciation: { nl: 'Afschrijvingen', en: 'Depreciation' },
  financial: { nl: 'Financiële baten en lasten', en: 'Financial income and expenses' },
  tax: { nl: 'Belasting over de winst', en: 'Tax on profit' },
}

// ------------------------------------------------------------------ input

const int = z.coerce.number().int()
const id = int.positive()
const date = z.iso.date()
const paging = { limit: int.min(1).max(200), offset: int.min(0) }
const SOURCE_TYPES = ['manual', 'invoice', 'payment', 'bank', 'stock', 'tax_return', 'opening', 'reversal'] as const satisfies readonly EntryInput['source_type'][]

// strict everywhere: a misspelt filter must be refused, not answered with the unfiltered figure
const GlQueryInput = z.strictObject({
  account_id: id, grp: z.enum(ACCOUNT_GROUPS), type: z.enum(ACCOUNT_TYPES), from: date, to: date,
  contact_id: id, item_id: id, tax_code: z.string().min(1).max(40), box: z.string().min(1).max(20),
  source_type: z.enum(SOURCE_TYPES), statement: z.enum(['pnl', 'balance']), entry_id: id,
  limit: int.min(0).max(1000), offset: int.min(0),
} satisfies Record<keyof GlQuery, z.ZodType>).partial()
const JournalQuery = z.strictObject({ from: date, to: date, q: z.string().trim().max(100), origin: z.enum(ORIGINS), source_type: z.enum(SOURCE_TYPES), ...paging }).partial()
const AuditQuery = z.strictObject({ entity: z.string().min(1).max(40), entity_id: id, ...paging }).partial()
const PeriodQuery = z.strictObject({ from: date, to: date }).partial()
const AsOfQuery = z.strictObject({ as_of: date }).partial()
const AgedQuery = z.strictObject({ kind: z.enum(['sale', 'purchase']), as_of: date.optional() })
const ReverseInput = z.strictObject({ date: date.optional() })

const query = <T extends z.ZodType>(c: Context, schema: T): z.output<T> => schema.parse(c.req.query())
const idParam = (c: Context): number => id.parse(c.req.param('id'))
/** A body is optional where every field is: no body means no fields. */
const optionalJson = async (c: Context): Promise<unknown> => {
  const text = await c.req.text()
  return text.trim() ? JSON.parse(text) : {}
}

// ------------------------------------------------------------------ reads

type Filter = { where: string[]; params: (string | number)[] }
const filter = (f: Filter, sql: string, value: string | number | undefined): void => {
  if (value == null || value === '') return
  f.where.push(sql)
  f.params.push(value)
}
const PAGE = 'LIMIT CAST(? AS INTEGER) OFFSET CAST(? AS INTEGER)'
/** `rows` was read with limit + 1 to see whether there is more. */
const page = <T>(rows: T[], limit: number, offset: number): Page<T> => ({ rows: rows.slice(0, limit), next_offset: rows.length > limit ? offset + limit : null })

/** Posted entries, newest first. `q` searches the description, which names the document and the contact. */
export function listEntries(db: DB, q: z.output<typeof JournalQuery> = {}): Page<JournalRow> {
  const f: Filter = { where: ["e.status = 'posted'"], params: [] }
  filter(f, 'e.date >= ?', q.from)
  filter(f, 'e.date <= ?', q.to)
  filter(f, "e.description LIKE '%' || ? || '%' ESCAPE '\\'", q.q?.replace(/[\\%_]/g, '\\$&'))
  filter(f, 'e.origin = ?', q.origin)
  filter(f, 'e.source_type = ?', q.source_type)
  const { limit = 50, offset = 0 } = q
  const rows = all<JournalRow>(db,
    `SELECT e.id, e.entry_no, e.date, e.description, e.source_type, e.source_id, e.origin, e.reverses_id,
            (SELECT r.id FROM journal_entries r WHERE r.reverses_id = e.id) AS reversed_by_id,
            (SELECT SUM(l.debit_cents) FROM journal_lines l WHERE l.entry_id = e.id) AS amount_cents,
            (SELECT COUNT(*) FROM journal_lines l WHERE l.entry_id = e.id) AS lines
       FROM journal_entries e WHERE ${f.where.join(' AND ')} ORDER BY e.date DESC, e.entry_no DESC ${PAGE}`, ...f.params, limit + 1, offset)
  return page(rows, limit, offset)
}

/** The audit log, newest first. */
export function listAudit(db: DB, q: z.output<typeof AuditQuery> = {}): Page<AuditRow> {
  const f: Filter = { where: ['1 = 1'], params: [] }
  filter(f, 'entity = ?', q.entity)
  filter(f, 'entity_id = ?', q.entity_id)
  const { limit = 50, offset = 0 } = q
  const rows = all<Omit<AuditRow, 'detail'> & { detail: string | null }>(db,
    `SELECT id, at, actor, action, entity, entity_id, detail FROM audit_log WHERE ${f.where.join(' AND ')} ORDER BY id DESC ${PAGE}`, ...f.params, limit + 1, offset)
  return page(rows.map((r) => ({ ...r, detail: r.detail == null ? null : JSON.parse(r.detail) })), limit, offset)
}

/** The chart of accounts with what is on each account at `asOf`. */
export function accountRows(db: DB, asOf: ISODate = today()): AccountRow[] {
  const sums = new Map(all<{ account_id: number; balance_cents: number; ytd_cents: number; postings: number }>(db,
    `SELECT account_id, SUM(amount_cents) AS balance_cents, COALESCE(SUM(CASE WHEN date >= ? THEN amount_cents END), 0) AS ytd_cents, COUNT(*) AS postings
       FROM gl WHERE date <= ? GROUP BY account_id`, startOfYear(asOf), asOf).map((r) => [r.account_id, r]))
  return listAccounts(db).map((a) => {
    const { balance_cents, ytd_cents, postings } = sums.get(a.id) ?? { balance_cents: 0, ytd_cents: 0, postings: 0 }
    return { ...a, balance_cents, ytd_cents, postings, control: controlOf(db, a.id), locked: accountLocked(db, a), query: { account_id: a.id, to: asOf } }
  })
}

function trialBalanceReport(db: DB, from: ISODate | undefined, to: ISODate): TrialBalanceReport {
  if (from) checkPeriod(from, to)
  const tb = trialBalance(db, { from, to })
  return { from: from ?? null, to, ...tb, rows: tb.rows.map((r) => ({ ...r, query: { account_id: r.id, from, to } })) }
}

// shortcut: the sections place an account by its own group, which is right while every account's group fits its type
// (TYPE_GROUPS: tested for the NL pack, enforced for new accounts); a pack that breaks it needs groupOf of core/reports here.
function pnlReport(db: DB, from: ISODate, to: ISODate): PnlReport {
  const pnl = profitAndLoss(db, from, to)
  const yearAgo = (d: ISODate) => (d === endOfMonth(d) ? endOfMonth(addMonths(d, -12)) : addMonths(d, -12))
  const [prevFrom, prevTo] = [addMonths(from, -12), yearAgo(to)]
  // a year the books do not go back to is no comparison: everything would look like growth from nothing
  const began = get<{ d: ISODate | null }>(db, 'SELECT MIN(date) AS d FROM gl')!.d
  const prev = began && began <= prevTo ? profitAndLoss(db, prevFrom, prevTo) : null
  const before = new Map(prev?.accounts.map((a) => [a.id, a.amount_cents]))
  const accounts = [...pnl.accounts, ...(prev?.accounts ?? []).filter((p) => !pnl.accounts.some((a) => a.id === p.id)).map((p) => ({ ...p, amount_cents: 0 }))]
    .sort((a, b) => (a.code < b.code ? -1 : 1))
  const sections = (Object.keys(pnl.groups) as PnlGroup[]).map((grp): PnlSection => {
    const sign = grp === 'revenue' ? -1 : 1
    return {
      grp, label: GROUP_LABELS[grp], amount_cents: pnl.groups[grp], previous_cents: prev ? prev.groups[grp] : null, sign, query: { grp, from, to },
      accounts: accounts.filter((a) => a.grp === grp).map((a) => ({ ...a, previous_cents: prev ? (before.get(a.id) ?? 0) : null, sign, query: { account_id: a.id, from, to } })),
    }
  })
  return { ...pnl, sections, previous: prev }
}

function balanceSheetReport(db: DB, asOf: ISODate): BalanceSheetReport {
  const bs = balanceSheet(db, asOf)
  const yearStart = startOfYear(asOf)
  const retained = accountByRole(db, 'retained_earnings')
  // the core adds the results of earlier years to the retained-earnings account; apart, each row is one set of lines
  const booked = -accountBalance(db, retained.id, asOf)
  const derived = (name_nl: string, name_en: string, amount_cents: number, q: GlQuery) =>
    ({ id: null, code: null, name_nl, name_en, grp: retained.grp, amount_cents, sign: -1 as const, query: { statement: 'pnl' as const, ...q } })
  const rows = [
    ...bs.accounts.filter((a) => a.id !== retained.id),
    ...(booked ? [{ ...retained, amount_cents: booked }] : []),
  ].sort((a, b) => (a.code < b.code ? -1 : 1)).map((a) => ({
    id: a.id, code: a.code, name_nl: a.name_nl, name_en: a.name_en, grp: a.grp, amount_cents: a.amount_cents,
    sign: a.type === 'asset' ? 1 as const : -1 as const, query: { account_id: a.id, to: asOf },
  }))
  const placed = [
    ...rows,
    ...(bs.retained_earnings_cents - booked ? [derived('Resultaat eerdere jaren', 'Result of earlier years', bs.retained_earnings_cents - booked, { to: addDays(yearStart, -1) })] : []),
    derived('Resultaat lopend jaar', 'Result this year', bs.current_result_cents, { from: yearStart, to: asOf }),
  ]
  const sections = (Object.keys(bs.groups) as BsGroup[]).map((grp): BalanceSheetSection => {
    const type = (['asset', 'liability', 'equity'] as const).find((t) => (TYPE_GROUPS[t] as readonly AccountGroup[]).includes(grp))!
    const own = placed.filter((r) => r.grp === grp).map(({ grp: _g, ...r }) => r)
    return {
      grp, label: GROUP_LABELS[grp], type, amount_cents: own.reduce((s, r) => s + r.amount_cents, 0),
      drill: own.some((r) => r.id == null) ? null : { sign: type === 'asset' ? 1 : -1, query: { grp, to: asOf } }, rows: own,
    }
  })
  return { ...bs, sections }
}

function agedReport(db: DB, kind: 'sale' | 'purchase', asOf: ISODate): AgedReport {
  const aged = agedItems(db, kind, asOf)
  const account_id = accountByRole(db, kind === 'sale' ? 'ar' : 'ap').id
  const drill = (q: GlQuery): Drill => ({ sign: kind === 'sale' ? 1 : -1, query: { account_id, ...q, to: asOf } })
  return { ...aged, contacts: aged.contacts.map((c) => ({ ...c, ...drill({ contact_id: c.contact_id }) })), total: { ...aged.total, ...drill({}) } }
}

function integrityReport(db: DB): IntegrityReport {
  const books = verifyBooks(db)
  const chain = verifyChain(db)
  const failed = books.checks.filter((c) => !c.ok).length
  const n = books.checks.length
  return {
    ok: books.ok && chain.ok, checks: books.checks, chain,
    label: failed || !chain.ok
      ? { nl: `Let op: ${failed} van ${n} controles kloppen niet`, en: `Attention: ${failed} of ${n} checks failed` }
      : { nl: `De boeken kloppen: ${n} controles geslaagd, ${chain.entries} boekingen nagerekend`, en: `The books are sound: ${n} checks passed, ${chain.entries} entries recomputed` },
  }
}

// ------------------------------------------------------------------ routes

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/lines', (c) => c.json(glLines(ctx.db, query(c, GlQueryInput))))

  app.get('/entries', (c) => c.json(listEntries(ctx.db, query(c, JournalQuery))))
  app.get('/entries/:id', (c) => c.json(entryDetail(ctx.db, idParam(c))))
  app.post('/entries', async (c) => c.json(entryDetail(ctx.db, postManualEntry(ctx.db, await c.req.json())), 201))
  app.post('/entries/:id/reverse', async (c) => {
    const { date } = ReverseInput.parse(await optionalJson(c))
    return c.json(entryDetail(ctx.db, reverseEntry(ctx.db, idParam(c), date)), 201)
  })

  app.get('/accounts', (c) => c.json(accountRows(ctx.db, query(c, AsOfQuery).as_of)))
  app.post('/accounts', async (c) => c.json(createAccount(ctx.db, await c.req.json()), 201))
  app.patch('/accounts/:id', async (c) => c.json(updateAccount(ctx.db, idParam(c), await c.req.json())))

  app.get('/reports/trial-balance', (c) => {
    const { from, to = today() } = query(c, PeriodQuery)
    return c.json(trialBalanceReport(ctx.db, from, to))
  })
  app.get('/reports/profit-loss', (c) => {
    const { to = today(), from = startOfYear(to) } = query(c, PeriodQuery)
    return c.json(pnlReport(ctx.db, from, to))
  })
  app.get('/reports/balance-sheet', (c) => c.json(balanceSheetReport(ctx.db, query(c, AsOfQuery).as_of ?? today())))
  app.get('/reports/aged', (c) => {
    const { kind, as_of = today() } = query(c, AgedQuery)
    return c.json(agedReport(ctx.db, kind, as_of))
  })

  app.get('/integrity', (c) => c.json(integrityReport(ctx.db)))
  app.get('/audit', (c) => c.json(listAudit(ctx.db, query(c, AuditQuery))))

  return app
}
