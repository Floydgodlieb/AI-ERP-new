// The periodic tax return. Its figures are sums of the tax tags on posted journal lines, finalised by the country
// pack; filing moves the period's tax to the settlement account and closes the period.
import { createHash } from 'node:crypto'
import { addDays, endOfMonth, endOfQuarter, isISODate, startOfMonth, startOfQuarter, startOfYear, type ISODate } from '../../shared/dates'
import { DomainError } from '../../shared/errors'
import type { Origin, TaxReturnRow } from '../../shared/types'
import { today } from '../clock'
import { all, get, getSetting, run, setSetting, tx, type DB } from '../db'
import type { BoxAmounts, InvoiceIssue, ReturnBox } from '../jurisdictions'
import { audit } from './audit'
import { getCompany, packOf } from './company'
import { accountByRole, postEntry } from './ledger'
import { debit } from './payments'

/** The return box of a tagged journal line (alias g) under its tax code (alias t). The ledger drill-down filters on the same expression. */
export const BOX_SQL = "CASE g.tax_kind WHEN 'base' THEN t.box_base WHEN 'tax' THEN t.box_tax WHEN 'deduct' THEN t.box_deduct END"

export interface TaxPeriod { from: ISODate; to: ISODate; due_date: ISODate }

export interface TaxReturnBox extends ReturnBox {
  base_cents: number // as filed: rounded and totalled by the pack
  tax_cents: number
  raw_base_cents: number // exact ledger sums; 0 for boxes the pack computes itself
  raw_tax_cents: number
  lines: number // journal lines behind the box; list them with glLines({ box, from, to })
}

export interface TaxReturn extends TaxPeriod {
  jurisdiction: string
  boxes: TaxReturnBox[] // every box of the pack, in form order
  payable_cents: number // as filed: + to pay, - to receive
  raw_payable_cents: number // exact tax due less deductible tax in the ledger
}

export interface FiledTaxReturn extends TaxReturn { id: number; journal_entry_id: number | null; filed_at: string; sha256: string }

export interface TaxObligation extends TaxPeriod {
  amount_cents: number // + to pay, - to receive
  status: 'filed' | 'open' | 'current' // filed but not settled yet / period over, not filed / running period, figure so far
}

export interface EcSalesRow { vat_id: string | null; name: string; country: string; goods_cents: number; services_cents: number }

const err = (code: string, nl: string, en: string, status: 400 | 409 | 422 = 422, details?: unknown) => new DomainError(code, { nl, en }, status, details)

/** Throws INVALID_PERIOD unless both are real dates in order. */
export function checkPeriod(from: ISODate, to: ISODate): void {
  if (!isISODate(from) || !isISODate(to) || from > to) throw err('INVALID_PERIOD', 'Deze periode klopt niet', 'This period is not valid', 400)
}

/** The return period that contains `date`, by the company's filing frequency. */
export function taxPeriod(db: DB, date: ISODate): TaxPeriod {
  checkPeriod(date, date)
  const { vat_period } = getCompany(db)
  const [from, to] = vat_period === 'month' ? [startOfMonth(date), endOfMonth(date)]
    : vat_period === 'quarter' ? [startOfQuarter(date), endOfQuarter(date)]
    : [startOfYear(date), `${date.slice(0, 4)}-12-31`]
  return { from, to, due_date: packOf(db).taxReturn.dueDate(to, vat_period) }
}

/**
 * The return over any range of dates, filed or not. `unmapped_lines` counts tax lines whose tax code names no box
 * for them: their tax is in the ledger but in no box, so the return cannot be filed until they are corrected.
 */
export function computeTaxReturn(db: DB, from: ISODate, to: ISODate): TaxReturn & { unmapped_lines: number } {
  checkPeriod(from, to)
  const pack = packOf(db)
  const rows = all<{ box: string | null; kind: 'base' | 'tax' | 'deduct'; direction: 'sale' | 'purchase'; amount: number; n: number }>(db,
    `SELECT ${BOX_SQL} AS box, g.tax_kind AS kind, t.direction, SUM(g.amount_cents) AS amount, COUNT(*) AS n
       FROM gl g JOIN tax_codes t ON t.id = g.tax_code_id WHERE g.date BETWEEN ? AND ? GROUP BY 1, 2, 3`, from, to)
  const raw: BoxAmounts = {}
  const lines: Record<string, number> = {}
  let unmapped = 0
  let payable = 0
  for (const r of rows) {
    if (r.kind !== 'base') payable -= r.amount
    if (r.box == null) {
      if (r.kind !== 'base') unmapped += r.n
      continue
    }
    const box = (raw[r.box] ??= { base_cents: 0, tax_cents: 0 })
    // sales and tax due are credits, purchases and deductions debits: flipped here so every box reads as a positive figure
    if (r.kind === 'base') box.base_cents += r.direction === 'sale' ? -r.amount : r.amount
    else box.tax_cents += r.kind === 'tax' ? -r.amount : r.amount
    lines[r.box] = (lines[r.box] ?? 0) + r.n
  }
  const final = pack.taxReturn.finalize(raw)
  return {
    jurisdiction: pack.code, from, to, due_date: pack.taxReturn.dueDate(to, getCompany(db).vat_period),
    boxes: pack.taxReturn.boxes.map((b) => ({
      ...b,
      base_cents: final.boxes[b.code]?.base_cents ?? 0, tax_cents: final.boxes[b.code]?.tax_cents ?? 0,
      raw_base_cents: raw[b.code]?.base_cents ?? 0, raw_tax_cents: raw[b.code]?.tax_cents ?? 0,
      lines: lines[b.code] ?? 0,
    })),
    payable_cents: final.payable_cents, raw_payable_cents: payable, unmapped_lines: unmapped,
  }
}

/** Fingerprint of a return as filed; verifyBooks recomputes it from the stored row. */
export const taxReturnHash = (r: TaxReturn): string =>
  createHash('sha256').update(JSON.stringify([r.jurisdiction, r.from, r.to, r.due_date, r.payable_cents, r.raw_payable_cents, r.boxes])).digest('hex')

function filed(row: TaxReturnRow): FiledTaxReturn {
  const snapshot = JSON.parse(row.boxes) as Pick<FiledTaxReturn, 'boxes' | 'raw_payable_cents' | 'sha256'>
  return {
    id: row.id, jurisdiction: row.jurisdiction, from: row.period_start, to: row.period_end, due_date: row.due_date,
    boxes: snapshot.boxes, payable_cents: row.payable_cents, raw_payable_cents: snapshot.raw_payable_cents,
    journal_entry_id: row.journal_entry_id, filed_at: row.filed_at, sha256: snapshot.sha256,
  }
}

/** Newest first. */
export const listTaxReturns = (db: DB): FiledTaxReturn[] => all<TaxReturnRow>(db, 'SELECT * FROM tax_returns ORDER BY period_end DESC').map(filed)

/**
 * File the return: one settlement entry on the period end takes what the period put on every tax account to the
 * settlement account (role vat_settlement) for the amount as filed; the cents the return rounds away go to role
 * rounding. Then the period is locked. A return may be filed before its period is over (warning PERIOD_NOT_ELAPSED).
 * Throws INVALID_PERIOD, TAX_PERIOD_IN_FUTURE, TAX_PERIOD_NOT_CONTIGUOUS (also: a first return that would leave earlier tax behind), TAX_LINES_UNMAPPED, ACCOUNT_ROLE_MISSING + postEntry's codes (PERIOD_LOCKED).
 * shortcut: no supplementary return; a correction to a filed period is booked in the open period.
 */
export function fileTaxReturn(db: DB, from: ISODate, to: ISODate, origin: Origin = 'user'): FiledTaxReturn & { warnings: InvoiceIssue[] } {
  return tx(db, () => {
    // filing locks everything up to `to`: beyond the running period that would close the books for good
    if (to > taxPeriod(db, today()).to)
      throw err('TAX_PERIOD_IN_FUTURE', 'Deze periode is nog niet begonnen', 'This period has not started yet')
    const r = computeTaxReturn(db, from, to)
    const last = get<{ period_end: ISODate }>(db, 'SELECT period_end FROM tax_returns WHERE jurisdiction = ? ORDER BY period_end DESC LIMIT 1', r.jurisdiction)
    // the first return may start anywhere, but not after tax that no return would then ever cover
    const expected = last ? addDays(last.period_end, 1) : get<{ d: ISODate | null }>(db, 'SELECT MIN(date) AS d FROM gl WHERE tax_kind IS NOT NULL')!.d
    if (expected && (last ? from !== expected : from > expected))
      throw err('TAX_PERIOD_NOT_CONTIGUOUS', `De volgende aangifte begint ${last ? '' : 'uiterlijk '}op ${expected}`, `The next return starts on ${expected}${last ? '' : ' at the latest'}`,
        409, { expected_from: expected })
    if (r.unmapped_lines)
      throw err('TAX_LINES_UNMAPPED', 'Er staan belastingregels in deze periode die in geen enkel vak van de aangifte vallen', 'This period has tax lines that fall in no box of the return',
        422, { lines: r.unmapped_lines })

    const moved = all<{ account_id: number; amount: number }>(db,
      "SELECT account_id, SUM(amount_cents) AS amount FROM gl WHERE tax_kind IN ('tax', 'deduct') AND date BETWEEN ? AND ? GROUP BY account_id", from, to)
    const lines = [
      ...moved.map((m) => debit(m.account_id, -m.amount)),
      debit(accountByRole(db, 'vat_settlement').id, -r.payable_cents),
      debit(accountByRole(db, 'rounding').id, r.payable_cents - r.raw_payable_cents),
    ]
    // a nil return has nothing to settle and therefore no entry
    const entryId = lines.some((l) => l.debit_cents || l.credit_cents)
      ? postEntry(db, { date: to, description: `Aangifte / tax return ${from} - ${to}`, source_type: 'tax_return', origin, lines })
      : null
    const sha256 = taxReturnHash(r)
    const id = run(db, 'INSERT INTO tax_returns(jurisdiction, period_start, period_end, boxes, payable_cents, due_date, journal_entry_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      r.jurisdiction, from, to, JSON.stringify({ boxes: r.boxes, raw_payable_cents: r.raw_payable_cents, sha256 }), r.payable_cents, r.due_date, entryId)
    if (entryId) run(db, 'UPDATE journal_entries SET source_id = ? WHERE id = ?', id, entryId)
    if (to > getSetting(db, 'lock_date', '')) setSetting(db, 'lock_date', to)
    audit(db, origin, 'tax_return.file', 'tax_return', id, { from, to, payable_cents: r.payable_cents, sha256 })
    const warnings: InvoiceIssue[] = to < today() ? [] : [{
      severity: 'warning', code: 'PERIOD_NOT_ELAPSED',
      text: { nl: 'Deze periode is nog niet voorbij; latere boekingen in deze periode zijn niet meer mogelijk', en: 'This period is not over yet; nothing more can be booked in it' },
    }]
    return { ...filed(get<TaxReturnRow>(db, 'SELECT * FROM tax_returns WHERE id = ?', id)!), warnings }
  })
}

/**
 * Sales to businesses abroad on which the customer accounts for the tax, per customer VAT id (EU: the EC sales list).
 * Goods are the lines whose tax code has e-invoice category K (intra-Community supply); the rest are services.
 * shortcut: lines without a contact are left out, so the total can be lower than the return box they are in.
 */
export function ecSalesList(db: DB, from: ISODate, to: ISODate): { rows: EcSalesRow[]; goods_cents: number; services_cents: number } {
  checkPeriod(from, to)
  const rows = all<EcSalesRow>(db,
    `SELECT c.vat_id, MIN(c.name) AS name, c.country,
            -SUM(CASE WHEN t.einvoice_category = 'K' THEN g.amount_cents ELSE 0 END) AS goods_cents,
            -SUM(CASE WHEN t.einvoice_category = 'K' THEN 0 ELSE g.amount_cents END) AS services_cents
       FROM gl g JOIN tax_codes t ON t.id = g.tax_code_id JOIN contacts c ON c.id = g.contact_id
      WHERE g.tax_kind = 'base' AND t.direction = 'sale' AND t.treatment = 'reverse_charge' AND c.country <> ? AND g.date BETWEEN ? AND ?
      GROUP BY COALESCE(c.vat_id, '#' || c.id) ORDER BY name`, getCompany(db).country, from, to)
  return { rows, goods_cents: rows.reduce((s, r) => s + r.goods_cents, 0), services_cents: rows.reduce((s, r) => s + r.services_cents, 0) }
}

/**
 * What is owed to or expected from the tax office, oldest first: filed returns that are not settled yet, then every
 * period since the last return up to and including the running one, with the figures in the books today.
 */
export function upcomingTaxObligations(db: DB): TaxObligation[] {
  const out: TaxObligation[] = []
  const returns = listTaxReturns(db).reverse()
  // shortcut: a payment is not linked to a return, so the oldest return is taken to be settled first; link them when partial payments matter
  let { paid, received } = get<{ paid: number; received: number }>(db,
    `SELECT COALESCE(SUM(debit_cents), 0) AS paid, COALESCE(SUM(credit_cents), 0) AS received FROM gl
      WHERE account_id = ? AND source_type NOT IN ('tax_return', 'reversal')
        AND entry_id NOT IN (SELECT reverses_id FROM journal_entries WHERE reverses_id IS NOT NULL)`, accountByRole(db, 'vat_settlement').id)!
  for (const r of returns) {
    const settled = r.payable_cents > 0 ? Math.min(paid, r.payable_cents) : -Math.min(received, -r.payable_cents)
    if (settled > 0) paid -= settled
    else received += settled
    if (settled !== r.payable_cents) out.push({ from: r.from, to: r.to, due_date: r.due_date, amount_cents: r.payable_cents - settled, status: 'filed' })
  }
  const now = today()
  let start = returns.length
    ? addDays(returns[returns.length - 1].to, 1)
    : taxPeriod(db, get<{ d: ISODate | null }>(db, 'SELECT MIN(date) AS d FROM gl WHERE tax_kind IS NOT NULL')!.d ?? now).from
  while (start <= now) {
    const { to, due_date } = taxPeriod(db, start)
    out.push({ from: start, to, due_date, amount_cents: computeTaxReturn(db, start, to).payable_cents, status: to < now ? 'open' : 'current' })
    start = addDays(to, 1)
  }
  return out
}
