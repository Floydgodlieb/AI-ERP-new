// The tax return over HTTP: the running period with what is still to do before filing, any range of dates,
// the periods to file and to pay, and filing itself - the one explicit human step that closes a period.
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import { addDays, daysBetween, endOfMonth, endOfQuarter, startOfMonth, startOfQuarter, startOfYear, type ISODate } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import type { GlQuery, L10n } from '../../shared/types'
import type { Ctx } from '../app'
import { today } from '../clock'
import { computeTaxReturn, ecSalesList, fileTaxReturn, listTaxReturns, taxPeriod, upcomingTaxObligations, type TaxPeriod, type TaxReturn, type TaxReturnBox } from '../core/taxreturn'
import { get, type DB } from '../db'

// ------------------------------------------------------------------ response types

export interface TaxReturnView extends TaxReturn {
  label: L10n // the period by name: "3e kwartaal 2026" / "Q3 2026"
  boxes: (TaxReturnBox & { query: GlQuery | null })[] // query: the journal lines behind the box (GET /api/ledger/lines); null when it has none
  unmapped_lines: number // tax lines that fall in no box: filing is refused until they are corrected
  outcome: { kind: 'payable' | 'refund' | 'nil'; amount_cents: number; label: L10n } // payable_cents without its sign
}

/** Something to finish before filing. `count` 0 = done. `href` is the in-app screen where it is solved. */
export interface ChecklistItem {
  key: 'bank_open' | 'draft_sales' | 'draft_purchases' | 'proposals' | 'unmapped_tax' | 'eu_no_vat_id'
  label: L10n
  count: number
  ok: boolean
  href: string
}

export interface CurrentTaxReturn extends TaxReturnView {
  days_left: number // until due_date; negative = past it
  filed_at: string | null // set when this period has been filed already
  checklist: ChecklistItem[]
  ready: boolean // nothing left on the checklist
}

export interface TaxPeriodRow extends TaxPeriod {
  label: L10n
  status: 'open' | 'current' | 'filed' // over and not filed / running / filed
  amount_cents: number // + to pay, - to receive: as filed, else what the books say today (an estimate until filed)
  outstanding_cents: number // what is still to pay (+) or to receive (-); 0 once a filed return is settled
  days_left: number // until due_date; negative = past it
  return_id: number | null
  filed_at: string | null
}

// ------------------------------------------------------------------ input

const date = z.iso.date()
const Period = z.strictObject({ from: date, to: date })
const period = (c: Context) => Period.parse(c.req.query())

// ------------------------------------------------------------------ reads

/** "3e kwartaal 2026", "juli 2026", "2026"; the dates themselves when it is not a whole quarter, month or year. */
function periodLabel(from: ISODate, to: ISODate): L10n {
  const year = from.slice(0, 4)
  if (from === startOfYear(from) && to === `${year}-12-31`) return { nl: year, en: year }
  if (from === startOfQuarter(from) && to === endOfQuarter(from)) {
    const q = (Number(from.slice(5, 7)) + 2) / 3
    return { nl: `${q}e kwartaal ${year}`, en: `Q${q} ${year}` }
  }
  if (from === startOfMonth(from) && to === endOfMonth(from)) {
    const month = (locale: string) => new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(new Date(`${from}T00:00:00Z`))
    return { nl: `${month('nl-NL')} ${year}`, en: `${month('en-GB')} ${year}` }
  }
  return { nl: `${from} t/m ${to}`, en: `${from} to ${to}` }
}

/**
 * The period to file that contains `date`. After a change of filing frequency the last return can end inside it:
 * the period then starts the day after, or nothing could ever be filed again.
 */
function periodOf(db: DB, date: ISODate): TaxPeriod {
  const p = taxPeriod(db, date)
  const last = listTaxReturns(db)[0]
  return last && last.to >= p.from && last.to < p.to ? { ...p, from: addDays(last.to, 1) } : p
}

function view(db: DB, from: ISODate, to: ISODate): TaxReturnView {
  const r = computeTaxReturn(db, from, to)
  const kind = r.payable_cents > 0 ? 'payable' : r.payable_cents < 0 ? 'refund' : 'nil'
  return {
    ...r, label: periodLabel(from, to),
    boxes: r.boxes.map((b) => ({ ...b, query: b.lines ? { box: b.code, from, to } : null })),
    outcome: {
      kind, amount_cents: Math.abs(r.payable_cents),
      label: { payable: { nl: 'Te betalen', en: 'To pay' }, refund: { nl: 'Terug te ontvangen', en: 'To receive' }, nil: { nl: 'Niets te betalen', en: 'Nothing to pay' } }[kind],
    },
  }
}

// Counted up to the period end, not from its start: what is still open from before must be dealt with first as
// well, and a bank line dated in a closed period is booked in the open one.
function checklist(db: DB, r: TaxReturnView): ChecklistItem[] {
  const n = (table: string, ...params: string[]) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`, ...params)!.n
  const item = (key: ChecklistItem['key'], count: number, href: string, nl: string, en: string): ChecklistItem => ({ key, label: { nl, en }, count, ok: count === 0, href })
  return [
    item('bank_open', n("bank_transactions WHERE status = 'open' AND manual = 0 AND date <= ?", r.to), '/bank?status=open', 'Bankregels die nog niet zijn verwerkt', 'Bank lines that are not processed yet'),
    item('draft_sales', n("invoices WHERE status = 'draft' AND kind = 'sale' AND issue_date <= ?", r.to), '/sales?status=draft', 'Facturen die nog in concept staan', 'Invoices that are still a draft'),
    item('draft_purchases', n("invoices WHERE status = 'draft' AND kind = 'purchase' AND issue_date <= ?", r.to), '/purchases?tab=bills&status=draft', 'Inkoopfacturen die nog in concept staan', 'Bills that are still a draft'),
    item('proposals', n("proposals WHERE status = 'pending'"), '/inbox', 'Voorstellen die op jou wachten', 'Proposals waiting for you'),
    item('unmapped_tax', r.unmapped_lines, '/books?tab=journal', 'Btw-regels die in geen enkele rubriek vallen', 'VAT lines that fall in no box'),
    item('eu_no_vat_id', ecSalesList(db, r.from, r.to).rows.filter((x) => !x.vat_id).length, '/contacts', 'Klanten in het buitenland zonder btw-nummer', 'Customers abroad without a VAT number'),
  ]
}

function current(db: DB): CurrentTaxReturn {
  const p = periodOf(db, today())
  const r = view(db, p.from, p.to)
  const last = listTaxReturns(db)[0]
  const list = checklist(db, r)
  return { ...r, days_left: daysBetween(today(), r.due_date), filed_at: last && last.to >= p.to ? last.filed_at : null, checklist: list, ready: list.every((i) => i.ok) }
}

/** What is still to file, oldest first, then the filed returns, newest first. */
function periods(db: DB): TaxPeriodRow[] {
  const now = today()
  const due = upcomingTaxObligations(db)
  const row = (p: TaxPeriod, rest: Omit<TaxPeriodRow, keyof TaxPeriod | 'label' | 'days_left'>): TaxPeriodRow =>
    ({ from: p.from, to: p.to, due_date: p.due_date, label: periodLabel(p.from, p.to), days_left: daysBetween(now, p.due_date), ...rest })
  return [
    ...due.flatMap((o) => (o.status === 'filed' ? [] : [row(o, { status: o.status, amount_cents: o.amount_cents, outstanding_cents: o.amount_cents, return_id: null, filed_at: null })])),
    ...listTaxReturns(db).map((r) => row(r, {
      status: 'filed', amount_cents: r.payable_cents, outstanding_cents: due.find((o) => o.status === 'filed' && o.to === r.to)?.amount_cents ?? 0, return_id: r.id, filed_at: r.filed_at,
    })),
  ]
}

// ------------------------------------------------------------------ routes

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/current', (c) => c.json(current(ctx.db)))
  app.get('/return', (c) => {
    const { from, to } = period(c)
    return c.json(view(ctx.db, from, to))
  })
  app.get('/periods', (c) => c.json(periods(ctx.db)))
  app.get('/returns', (c) => c.json(listTaxReturns(ctx.db)))
  app.get('/ec-sales', (c) => {
    const { from, to } = period(c)
    return c.json(ecSalesList(ctx.db, from, to))
  })

  // filing closes the books up to `to` for good, so only a whole period of the company's filing frequency is taken
  app.post('/file', async (c) => {
    const { from, to } = Period.parse(await c.req.json())
    const p = periodOf(ctx.db, to)
    if (from !== p.from || to !== p.to)
      throw new DomainError('NOT_A_TAX_PERIOD', { nl: `Een aangifte gaat over een heel tijdvak: ${p.from} t/m ${p.to}`, en: `A return covers a whole period: ${p.from} to ${p.to}` }, 422, { from: p.from, to: p.to })
    return c.json(fileTaxReturn(ctx.db, from, to), 201)
  })

  return app
}
