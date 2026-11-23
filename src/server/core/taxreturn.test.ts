import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import { all, get, getSetting, setSetting, type DB } from '../db'
import { TEST_COMPANY, accountId, taxCodeId, testDb } from '../testing'
import { unreconcile } from './bank'
import { createInvoice, postInvoice } from './documents'
import { accountBalance, postManualEntry, verifyChain } from './ledger'
import { bankLine, quarterScenario } from './scenario.fixture'
import { computeTaxReturn, ecSalesList, fileTaxReturn, listTaxReturns, taxPeriod, taxReturnHash, upcomingTaxObligations, type TaxReturn } from './taxreturn'

let db: DB
let s: ReturnType<typeof quarterScenario>
beforeAll(() => {
  process.env.HELDER_TODAY = '2026-11-16'
})
afterAll(() => {
  delete process.env.HELDER_TODAY
})
beforeEach(() => {
  s = quarterScenario()
  db = s.db
})

const Q2 = ['2026-04-01', '2026-06-30'] as const
const Q3 = ['2026-07-01', '2026-09-30'] as const
const Q4 = ['2026-10-01', '2026-12-31'] as const

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : `not a DomainError: ${e}`
  }
  return 'no error'
}
const bal = (account: string) => accountBalance(db, accountId(db, account))
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
const trace = () => ['journal_entries', 'journal_lines', 'tax_returns', 'audit_log'].map(count)
/** [account, debit, credit, tax code] per line of an entry. */
const booked = (entryId: number | null) => all<{ a: string; d: number; c: number; t: number | null }>(db,
  'SELECT a.code AS a, l.debit_cents AS d, l.credit_cents AS c, l.tax_code_id AS t FROM journal_lines l JOIN accounts a ON a.id = l.account_id WHERE l.entry_id = ? ORDER BY a.code', entryId)
  .map((r) => [r.a, r.d, r.c, r.t])
/** Per box that is not empty: [exact base, exact tax, filed base, filed tax, lines]. */
const boxes = (r: TaxReturn) => Object.fromEntries(r.boxes
  .filter((b) => b.base_cents || b.tax_cents || b.raw_base_cents || b.raw_tax_cents || b.lines)
  .map((b) => [b.code, [b.raw_base_cents, b.raw_tax_cents, b.base_cents, b.tax_cents, b.lines]]))

describe('taxPeriod', () => {
  it('follows the filing frequency of the company and takes the due date from the pack', () => {
    expect(taxPeriod(db, '2026-08-15')).toEqual({ from: '2026-07-01', to: '2026-09-30', due_date: '2026-10-31' })
    setSetting(db, 'company', { ...TEST_COMPANY, vat_period: 'month' })
    expect(taxPeriod(db, '2026-02-10')).toEqual({ from: '2026-02-01', to: '2026-02-28', due_date: '2026-03-31' })
    setSetting(db, 'company', { ...TEST_COMPANY, vat_period: 'year' })
    expect(taxPeriod(db, '2026-02-10')).toEqual({ from: '2026-01-01', to: '2026-12-31', due_date: '2027-03-31' })
    expect(code(() => taxPeriod(db, '2026-02-30'))).toBe('INVALID_PERIOD')
  })
})

describe('computeTaxReturn', () => {
  it('gives the hand-computed boxes of a full quarter, exact and as filed', () => {
    const r = computeTaxReturn(db, ...Q3)
    expect(boxes(r)).toEqual({
      '1a': [1170_55, 245_82, 1171_00, 245_00, 4], // training 170.00 + advice 1000.55; tax 35.70 + 210.12
      '1b': [245_00, 22_05, 245_00, 22_00, 4], // espresso 490.00 less the credit note 245.00; tax 44.10 - 22.05
      '1e': [50_00, 0, 50_00, 0, 1],
      '3a': [736_00, 0, 736_00, 0, 1], // 800.00 USD at 0.92
      '3b': [604_00, 0, 604_00, 0, 2],
      '4b': [1040_00, 218_40, 1040_00, 218_00, 4], // self-assessed 176.40 + 42.00
      '5a': [0, 0, 0, 485_00, 0], // 245 + 22 + 218
      '5b': [0, 249_90, 0, 250_00, 4], // 21.00 + 176.40 + 42.00 + 10.50, rounded up
      total: [0, 0, 0, 235_00, 0],
    })
    expect(r).toMatchObject({ jurisdiction: 'NL', from: Q3[0], to: Q3[1], due_date: '2026-10-31', payable_cents: 235_00, raw_payable_cents: 236_37, unmapped_lines: 0 })
    expect(r.boxes.map((b) => b.code)).toEqual(['1a', '1b', '1c', '1d', '1e', '2a', '3a', '3b', '3c', '4a', '4b', '5a', '5b', 'total'])
  })

  it('reports a quarter with more input tax than tax due as a refund', () => {
    const r = computeTaxReturn(db, ...Q2)
    expect(boxes(r)).toEqual({ '1b': [245_00, 22_05, 245_00, 22_00, 2], '5a': [0, 0, 0, 22_00, 0], '5b': [0, 126_00, 0, 126_00, 1], total: [0, 0, 0, -104_00, 0] })
    expect([r.payable_cents, r.raw_payable_cents, r.due_date]).toEqual([-104_00, -103_95, '2026-07-31'])
  })

  it('is empty for a period without tax lines and refuses a period that is not one', () => {
    const r = computeTaxReturn(db, '2025-01-01', '2025-03-31')
    expect([boxes(r), r.payable_cents, r.raw_payable_cents]).toEqual([{}, 0, 0])
    expect(code(() => computeTaxReturn(db, '2026-07-01', '2026-06-30'))).toBe('INVALID_PERIOD')
    expect(code(() => computeTaxReturn(db, '2026-07-01', 'x'))).toBe('INVALID_PERIOD')
  })
})

describe('fileTaxReturn', () => {
  it('settles the tax accounts, books the rounding, locks the period and stores what was filed', () => {
    const before = computeTaxReturn(db, ...Q2)
    const q2 = fileTaxReturn(db, ...Q2)
    expect(q2).toMatchObject({ from: Q2[0], to: Q2[1], due_date: '2026-07-31', payable_cents: -104_00, raw_payable_cents: -103_95, warnings: [] })
    expect(q2.boxes).toEqual(before.boxes)
    expect(booked(q2.journal_entry_id)).toEqual([['1510', 22_05, 0, null], ['1530', 0, 126_00, null], ['1590', 104_00, 0, null], ['4595', 0, 5, null]])
    expect(get(db, 'SELECT date, source_type, source_id FROM journal_entries WHERE id = ?', q2.journal_entry_id)).toEqual({ date: Q2[1], source_type: 'tax_return', source_id: q2.id })
    expect(getSetting(db, 'lock_date', '')).toBe(Q2[1])
    // the refund arrives: the settlement account is clear again
    expect(bal('1590')).toBe(104_00)
    bankLine(db, s.bank, '2026-07-20', 104_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 104_00 }])
    expect(bal('1590')).toBe(0)

    const q3 = fileTaxReturn(db, ...Q3)
    expect(q3.payable_cents).toBe(235_00)
    expect(booked(q3.journal_entry_id)).toEqual([
      ['1500', 245_82, 0, null], ['1510', 22_05, 0, null], ['1520', 218_40, 0, null], ['1530', 0, 249_90, null], ['1590', 0, 235_00, null], ['4595', 0, 1_37, null],
    ])
    expect(['1500', '1510', '1520', '1530'].map(bal)).toEqual([0, 0, 0, 0])
    expect([bal('1590'), bal('4595')]).toEqual([-235_00, -1_42]) // the rounded amount to pay; 0.05 + 1.37 rounded off in our favour
    expect(getSetting(db, 'lock_date', '')).toBe(Q3[1])
    expect(code(() => postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: s.customerNl, issue_date: Q3[1],
      lines: [{ description: 'Te laat', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] }).invoice.id))).toBe('PERIOD_LOCKED')
    // paying it from the bank clears the settlement account
    bankLine(db, s.bank, '2026-10-28', -235_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 235_00 }])
    expect(bal('1590')).toBe(0)

    // the untagged settlement lines leave the figures of the filed period as they were
    expect(computeTaxReturn(db, ...Q3).boxes).toEqual(q3.boxes)
    const { warnings: _, ...stored } = q3
    expect(listTaxReturns(db)).toEqual([stored, expect.objectContaining({ id: q2.id })])
    expect(q3.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(taxReturnHash(listTaxReturns(db)[0])).toBe(q3.sha256)
    expect(get(db, "SELECT actor, entity_id FROM audit_log WHERE action = 'tax_return.file' ORDER BY id DESC")).toEqual({ actor: 'user', entity_id: q3.id })
    expect(code(() => db.exec('UPDATE tax_returns SET payable_cents = 0'))).toBe('TAX_RETURN_IMMUTABLE')
    expect(code(() => db.exec('DELETE FROM tax_returns'))).toBe('TAX_RETURN_IMMUTABLE')
    expect(get<{ s: number }>(db, 'SELECT SUM(amount_cents) AS s FROM gl')!.s).toBe(0)
    expect(verifyChain(db).ok).toBe(true)
  })

  it('accepts only the period that follows the last return, and writes nothing when it refuses', () => {
    let t = trace()
    expect(code(() => fileTaxReturn(db, ...Q3))).toBe('TAX_PERIOD_NOT_CONTIGUOUS') // the tax of June would never be filed
    expect(trace()).toEqual(t)
    fileTaxReturn(db, '2026-06-10', '2026-06-30') // a first return may start anywhere up to the first tax line
    t = trace()
    expect(code(() => fileTaxReturn(db, '2026-06-10', '2026-06-30'))).toBe('TAX_PERIOD_NOT_CONTIGUOUS') // again
    expect(code(() => fileTaxReturn(db, '2026-06-01', '2026-09-30'))).toBe('TAX_PERIOD_NOT_CONTIGUOUS') // overlap
    expect(code(() => fileTaxReturn(db, '2026-08-01', '2026-09-30'))).toBe('TAX_PERIOD_NOT_CONTIGUOUS') // gap
    expect(code(() => fileTaxReturn(db, '2026-07-01', '2026-06-30'))).toBe('INVALID_PERIOD')
    expect(trace()).toEqual(t)
    fileTaxReturn(db, ...Q3)
    expect(listTaxReturns(db).map((r) => [r.from, r.to])).toEqual([[...Q3], ['2026-06-10', '2026-06-30']])
  })

  it('files a nil return without an entry and warns when the period is still running', () => {
    fileTaxReturn(db, ...Q2)
    fileTaxReturn(db, ...Q3)
    const entries = count('journal_entries')
    const q4 = fileTaxReturn(db, ...Q4) // today is 2026-11-16
    expect(q4).toMatchObject({ payable_cents: 0, journal_entry_id: null, due_date: '2027-01-31' })
    expect(q4.warnings.map((w) => [w.severity, w.code])).toEqual([['warning', 'PERIOD_NOT_ELAPSED']])
    expect(count('journal_entries')).toBe(entries)
    expect(getSetting(db, 'lock_date', '')).toBe(Q4[1])
  })

  it('takes a period to be over the day after its last day', () => {
    fileTaxReturn(db, ...Q2)
    process.env.HELDER_TODAY = '2026-09-30'
    try {
      expect(fileTaxReturn(db, ...Q3).warnings.map((w) => w.code)).toEqual(['PERIOD_NOT_ELAPSED'])
      process.env.HELDER_TODAY = '2027-01-01'
      expect(fileTaxReturn(db, ...Q4).warnings).toEqual([])
    } finally {
      process.env.HELDER_TODAY = '2026-11-16'
    }
  })

  it('never lowers a lock date that is already later', () => {
    setSetting(db, 'lock_date', '2026-05-31')
    fileTaxReturn(db, '2026-01-01', '2026-03-31') // nothing to settle, so no entry has to get past the lock
    expect(getSetting(db, 'lock_date', '')).toBe('2026-05-31')
    setSetting(db, 'lock_date', '2026-06-30')
    expect(code(() => fileTaxReturn(db, ...Q2))).toBe('PERIOD_LOCKED')
    expect(count('tax_returns')).toBe(1)
  })

  it('refuses to file while a tax line falls in no box', () => {
    fileTaxReturn(db, ...Q2)
    // input tax tagged as tax due: the purchase code has no box for that
    postManualEntry(db, { date: '2026-09-29', description: 'Fout getagd', lines: [
      { account_id: accountId(db, '1530'), debit_cents: 10_00, tax_code_id: taxCodeId(db, 'NL-P-21'), tax_kind: 'tax' },
      { account_id: accountId(db, '4599'), credit_cents: 10_00 },
    ] })
    expect(computeTaxReturn(db, ...Q3)).toMatchObject({ unmapped_lines: 1, payable_cents: 235_00, raw_payable_cents: 226_37 })
    const t = trace()
    expect(code(() => fileTaxReturn(db, ...Q3))).toBe('TAX_LINES_UNMAPPED')
    expect(trace()).toEqual(t)
  })
})

describe('ecSalesList', () => {
  it('lists sales to foreign businesses per VAT id, goods and services apart, and equals box 3b', () => {
    // a domestic reverse-charge sale is in box 1e and not on the list
    postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: s.customerNl, issue_date: '2026-09-28',
      lines: [{ description: 'Onderaanneming', qty_milli: 1000, unit_price_fc: 300_00, tax_code_id: taxCodeId(db, 'NL-S-RC') }] }).invoice.id)
    const list = ecSalesList(db, ...Q3)
    expect(list).toEqual({
      rows: [{ vat_id: 'BE0812345603', name: 'Brasserie Lumière BV', country: 'BE', goods_cents: 349_00, services_cents: 255_00 }],
      goods_cents: 349_00, services_cents: 255_00,
    })
    const r = computeTaxReturn(db, ...Q3)
    expect(r.boxes.find((b) => b.code === '3b')!.raw_base_cents).toBe(list.goods_cents + list.services_cents)
    expect(r.boxes.find((b) => b.code === '1e')!.raw_base_cents).toBe(350_00)
    expect(ecSalesList(db, ...Q2).rows).toEqual([])
  })
})

describe('upcomingTaxObligations', () => {
  it('lists unfiled periods up to the running one, then what is filed and not settled', () => {
    expect(upcomingTaxObligations(db)).toEqual([
      { from: Q2[0], to: Q2[1], due_date: '2026-07-31', amount_cents: -104_00, status: 'open' },
      { from: Q3[0], to: Q3[1], due_date: '2026-10-31', amount_cents: 235_00, status: 'open' },
      { from: Q4[0], to: Q4[1], due_date: '2027-01-31', amount_cents: 0, status: 'current' },
    ])
    fileTaxReturn(db, ...Q2)
    fileTaxReturn(db, ...Q3)
    const q4 = { from: Q4[0], to: Q4[1], due_date: '2027-01-31', amount_cents: 0, status: 'current' }
    expect(upcomingTaxObligations(db)).toEqual([
      { from: Q2[0], to: Q2[1], due_date: '2026-07-31', amount_cents: -104_00, status: 'filed' },
      { from: Q3[0], to: Q3[1], due_date: '2026-10-31', amount_cents: 235_00, status: 'filed' },
      q4,
    ])
    // part of Q3 is paid, which leaves the refund of Q2 as it was
    const q2 = { from: Q2[0], to: Q2[1], due_date: '2026-07-31', amount_cents: -104_00, status: 'filed' }
    const q3 = { from: Q3[0], to: Q3[1], due_date: '2026-10-31', status: 'filed' }
    const part = bankLine(db, s.bank, '2026-10-20', -100_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 100_00 }])
    expect(upcomingTaxObligations(db)).toEqual([q2, { ...q3, amount_cents: 135_00 }, q4])
    unreconcile(db, part) // an undone payment counts neither as paid nor as a refund received
    expect(upcomingTaxObligations(db)).toEqual([q2, { ...q3, amount_cents: 235_00 }, q4])
    bankLine(db, s.bank, '2026-10-28', 104_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 104_00 }])
    expect(upcomingTaxObligations(db)).toEqual([{ ...q3, amount_cents: 235_00 }, q4])
    bankLine(db, s.bank, '2026-10-30', -235_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 235_00 }])
    expect(upcomingTaxObligations(db)).toEqual([q4])
  })

  it('starts at the running period in empty books; a period runs up to and including its last day', () => {
    const periods = (today: string) => {
      process.env.HELDER_TODAY = today
      return upcomingTaxObligations(testDb().db).map((o) => [o.from, o.status])
    }
    try {
      expect(upcomingTaxObligations(testDb().db)).toEqual([{ from: Q4[0], to: Q4[1], due_date: '2027-01-31', amount_cents: 0, status: 'current' }])
      expect(periods('2026-10-01')).toEqual([[Q4[0], 'current']])
      expect(periods('2026-12-31')).toEqual([[Q4[0], 'current']])
      expect(periods('2027-01-01')).toEqual([['2027-01-01', 'current']])
      process.env.HELDER_TODAY = '2027-01-01'
      expect(upcomingTaxObligations(db).map((o) => [o.from, o.status])).toEqual([[Q2[0], 'open'], [Q3[0], 'open'], [Q4[0], 'open'], ['2027-01-01', 'current']])
    } finally {
      process.env.HELDER_TODAY = '2026-11-16'
    }
  })

  it('stops once the running period is filed and takes the oldest return to be paid first', () => {
    // 100.00 at 21% in October
    postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: s.customerNl, issue_date: '2026-10-10',
      lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] }).invoice.id)
    fileTaxReturn(db, ...Q2)
    fileTaxReturn(db, ...Q3)
    fileTaxReturn(db, ...Q4)
    const open = () => upcomingTaxObligations(db).map((o) => [o.from, o.amount_cents, o.status])
    expect(open()).toEqual([[Q2[0], -104_00, 'filed'], [Q3[0], 235_00, 'filed'], [Q4[0], 21_00, 'filed']])
    // Q4 was filed early, so the bank module books this payment on the first open day; it still counts
    bankLine(db, s.bank, '2026-10-30', -235_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 235_00 }])
    expect(open()).toEqual([[Q2[0], -104_00, 'filed'], [Q4[0], 21_00, 'filed']])
  })
})
