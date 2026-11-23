// Everything on the Boekhouding screens that is not JSX: periods, statement rows, the manual-entry form, audit text.
import { addMonths, endOfMonth, endOfQuarter, startOfMonth, startOfQuarter, startOfYear, type ISODate } from '../../../shared/dates'
import type { AccountGroup, AccountType, GlQuery, JournalInput } from '../../../shared/types'
import type { BalanceSheetReport, PnlReport } from '../../../server/routes/ledger'

export interface Period { from: ISODate; to: ISODate }
export const PERIOD_PRESETS = ['this_year', 'this_quarter', 'this_month', 'last_month', 'last_quarter', 'last_year'] as const
export type PeriodPreset = (typeof PERIOD_PRESETS)[number]

/** A running period ends today (the books hold nothing later); a past one is whole. */
export function presetPeriod(preset: PeriodPreset, today: ISODate): Period {
  switch (preset) {
    case 'this_year': return { from: startOfYear(today), to: today }
    case 'this_quarter': return { from: startOfQuarter(today), to: today }
    case 'this_month': return { from: startOfMonth(today), to: today }
    case 'last_month': { const from = addMonths(startOfMonth(today), -1); return { from, to: endOfMonth(from) } }
    case 'last_quarter': { const from = addMonths(startOfQuarter(today), -3); return { from, to: endOfQuarter(from) } }
    case 'last_year': { const y = Number(today.slice(0, 4)) - 1; return { from: `${y}-01-01`, to: `${y}-12-31` } }
  }
}

export const AS_OF_PRESETS = ['today', 'last_month', 'last_quarter', 'last_year'] as const
export type AsOfPreset = (typeof AS_OF_PRESETS)[number]
export const presetAsOf = (preset: AsOfPreset, today: ISODate): ISODate => (preset === 'today' ? today : presetPeriod(preset, today).to)

/** The same lines, narrowed to one month ('YYYY-MM') of the report's period. */
export function monthQuery(query: GlQuery, month: string, period: Period): GlQuery {
  const first = `${month}-01`
  const last = endOfMonth(first)
  return { ...query, from: first > period.from ? first : period.from, to: last < period.to ? last : period.to }
}

export type PnlResult = 'gross_margin' | 'operating_result' | 'net_result'
export interface PnlRow {
  key: string
  kind: 'section' | 'account' | 'result'
  /** Section or account name; for a result row the component translates `result`. */
  label: string
  result?: PnlResult
  /** One figure per month of the report; null where the API has none (accounts). */
  months: (number | null)[]
  amount_cents: number
  previous_cents: number | null
  query?: GlQuery
}

const RESULT_AFTER: Partial<Record<string, PnlResult>> = { cogs: 'gross_margin', depreciation: 'operating_result', tax: 'net_result' }
const RESULT_FIELD = { gross_margin: 'gross_margin_cents', operating_result: 'operating_result_cents', net_result: 'net_result_cents' } as const

/** The profit-and-loss statement top to bottom: each group with its accounts, and the results where the statement draws a line. */
export function pnlRows(r: PnlReport, lang: 'nl' | 'en'): PnlRow[] {
  const rows: PnlRow[] = []
  for (const s of r.sections) {
    if (s.accounts.length || s.amount_cents || s.previous_cents) {
      rows.push({ key: s.grp, kind: 'section', label: s.label[lang], months: r.months.map((m) => m.groups[s.grp]), amount_cents: s.amount_cents, previous_cents: s.previous_cents, query: s.query })
      for (const a of s.accounts)
        rows.push({ key: `a${a.id}`, kind: 'account', label: `${a.code} ${lang === 'nl' ? a.name_nl : a.name_en}`, months: r.months.map(() => null), amount_cents: a.amount_cents, previous_cents: a.previous_cents, query: a.query })
    }
    const result = RESULT_AFTER[s.grp]
    if (result) {
      const field = RESULT_FIELD[result]
      rows.push({
        key: result, kind: 'result', label: '', result, months: r.months.map((m) => m[field]), amount_cents: r[field], previous_cents: r.previous ? r.previous[field] : null,
        // only the net result is one set of lines; the others are sums of groups
        query: result === 'net_result' ? { statement: 'pnl', from: r.from, to: r.to } : undefined,
      })
    }
  }
  return rows
}

export interface BsRow { key: string; kind: 'section' | 'account' | 'total'; label: string; total?: 'assets' | 'liabilities' | 'both'; amount_cents: number; query?: GlQuery }

/** One side of the balance sheet: 'asset', or liabilities followed by equity. */
export function bsRows(r: BalanceSheetReport, side: 'asset' | 'other', lang: 'nl' | 'en'): BsRow[] {
  const rows: BsRow[] = []
  const add = (type: 'asset' | 'liability' | 'equity') => {
    for (const s of r.sections.filter((x) => x.type === type && (x.rows.length || x.amount_cents))) {
      rows.push({ key: s.grp, kind: 'section', label: s.label[lang], amount_cents: s.amount_cents, query: s.drill?.query })
      s.rows.forEach((a, i) => rows.push({ key: `${s.grp}-${a.id ?? `d${i}`}`, kind: 'account', label: [a.code, lang === 'nl' ? a.name_nl : a.name_en].filter(Boolean).join(' '), amount_cents: a.amount_cents, query: a.query }))
    }
  }
  if (side === 'asset') {
    add('asset')
    rows.push({ key: 'total', kind: 'total', label: '', total: 'assets', amount_cents: r.assets_cents })
  } else {
    add('liability')
    rows.push({ key: 'liabilities', kind: 'total', label: '', total: 'liabilities', amount_cents: r.liabilities_cents })
    add('equity')
    rows.push({ key: 'total', kind: 'total', label: '', total: 'both', amount_cents: r.liabilities_cents + r.equity_cents })
  }
  return rows
}

// ------------------------------------------------------------------ manual entry

export interface DraftLine { account_id: number | null; debit_cents: number | null; credit_cents: number | null; memo: string }
export interface Draft { date: ISODate | null; description: string; lines: DraftLine[] }
export type DraftProblem = 'date' | 'locked' | 'description' | 'lines' | 'account' | 'amount' | 'unbalanced'

export const emptyLine = (): DraftLine => ({ account_id: null, debit_cents: null, credit_cents: null, memo: '' })
/** Nothing filled in yet: the form is incomplete, but there is no mistake to point at. */
export const untouched = (d: Draft): boolean => !d.description && d.lines.every((l) => l.account_id == null && l.debit_cents == null && l.credit_cents == null && !l.memo)
const used = (l: DraftLine) => l.account_id != null || !!l.debit_cents || !!l.credit_cents

/** The live check of the form: both totals and everything that still stops the entry. Untouched lines do not count. */
export function checkDraft(d: Draft, lockDate: ISODate | null): { debit_cents: number; credit_cents: number; problems: DraftProblem[] } {
  const lines = d.lines.filter(used)
  const debit_cents = lines.reduce((s, l) => s + (l.debit_cents ?? 0), 0)
  const credit_cents = lines.reduce((s, l) => s + (l.credit_cents ?? 0), 0)
  const problems: DraftProblem[] = []
  if (!d.date) problems.push('date')
  else if (lockDate && d.date <= lockDate) problems.push('locked')
  if (!d.description.trim()) problems.push('description')
  if (lines.length < 2) problems.push('lines')
  if (lines.some((l) => l.account_id == null)) problems.push('account')
  // a line is one side, and a positive amount
  if (lines.some((l) => !!l.debit_cents === !!l.credit_cents || (l.debit_cents ?? 0) < 0 || (l.credit_cents ?? 0) < 0)) problems.push('amount')
  if (debit_cents !== credit_cents) problems.push('unbalanced')
  return { debit_cents, credit_cents, problems }
}

/** The form as the API takes it. Call only when checkDraft finds no problems. */
export const toJournalInput = (d: Draft): JournalInput => ({
  date: d.date!,
  description: d.description.trim(),
  lines: d.lines.filter(used).map((l) => ({ account_id: l.account_id!, debit_cents: l.debit_cents ?? 0, credit_cents: l.credit_cents ?? 0, memo: l.memo.trim() || null })),
})

// ------------------------------------------------------------------ accounts

// Mirror of TYPE_GROUPS in server/core/masterdata.ts (importing it would pull the database into the browser bundle).
export const TYPE_GROUPS = {
  asset: ['fixed_assets', 'inventory', 'receivables', 'cash', 'other_assets'],
  liability: ['long_term_debt', 'payables', 'tax_liabilities', 'other_liabilities'],
  equity: ['equity'],
  revenue: ['revenue', 'financial'],
  expense: ['cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax'],
} as const satisfies Record<AccountType, readonly AccountGroup[]>

// ------------------------------------------------------------------ audit log

// internal ids and bookkeeping of the log itself: no use to a reader
const AUDIT_HIDDEN = /^(kind|result_type|sha256|jurisdiction)$|^(?!entry_|reverses_).+_id$/

/**
 * The detail of an audit row as one line of plain text: "van: 1 jul 2026 · t/m: 30 sep 2026 · te betalen: € 192,24".
 * `label` gives a key in the reader's words (null = unknown: the server's own name); amounts, quantities and dates go through `f`.
 */
export function auditDetail(detail: unknown, f: { money: (cents: number) => string; qty: (milli: number) => string; date: (iso: string) => string }, label: (key: string) => string | null): string {
  if (detail == null) return ''
  if (typeof detail !== 'object') return String(detail)
  const text = (k: string, v: unknown): string => {
    if (typeof v === 'number' && /_(cents|fc)$/.test(k)) return f.money(v)
    if (typeof v === 'number' && k.endsWith('_milli')) return f.qty(v)
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return f.date(v)
    if (typeof v === 'boolean') return label(String(v)) ?? String(v)
    // which fields changed is named in the database's words: the count says enough
    if (k === 'changed' && Array.isArray(v)) return String(v.length)
    if (Array.isArray(v) && v.every((x) => typeof x !== 'object')) return v.join(', ')
    return typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
  return Object.entries(detail)
    .filter(([k, v]) => v != null && v !== '' && !AUDIT_HIDDEN.test(k))
    .map(([k, v]) => `${label(k) ?? k}: ${text(k, v)}`)
    .join(' · ')
}

/** A UTC timestamp on the reader's own clock: the local date ('YYYY-MM-DD') and time ('HH:MM'). */
export function localStamp(at: string): { date: string; time: string } {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` }
}
