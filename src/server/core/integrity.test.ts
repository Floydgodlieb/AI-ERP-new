import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { run, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { unreconcile } from './bank'
import { createInvoice } from './documents'
import { verifyBooks } from './integrity'
import { postEntry } from './ledger'
import { bankLine, quarterScenario } from './scenario.fixture'
import { fileTaxReturn } from './taxreturn'

let db: DB
let s: ReturnType<typeof quarterScenario>
beforeAll(() => {
  process.env.HELDER_TODAY = '2026-11-16'
})
afterAll(() => {
  delete process.env.HELDER_TODAY
})
/** Documents in two currencies, a credit note, a draft, stock, payments, bank lines, an undo and two filed returns of which one is settled. */
beforeEach(() => {
  s = quarterScenario()
  db = s.db
  fileTaxReturn(db, '2026-04-01', '2026-06-30')
  fileTaxReturn(db, '2026-07-01', '2026-09-30')
  bankLine(db, s.bank, '2026-10-05', 104_00, [{ type: 'account', account_id: accountId(db, '1590'), amount_cents: 104_00 }])
  unreconcile(db, bankLine(db, s.bank, '2026-10-06', -18_15, [{ type: 'account', account_id: accountId(db, '4580'), amount_cents: 18_15, tax_code_id: null }]))
  createInvoice(db, { kind: 'sale', contact_id: s.customerNl, issue_date: '2026-10-07', lines: [{ description: 'Concept', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] })
})

const failed = () => verifyBooks(db).checks.filter((c) => !c.ok).map((c) => c.key)
const detail = (key: string) => verifyBooks(db).checks.find((c) => c.key === key)!.detail

describe('verifyBooks', () => {
  it('passes every check on empty books and after a rich scenario', () => {
    const KEYS = ['entries_balance', 'trial_balance', 'balance_sheet', 'chain', 'no_building', 'invoice_numbers', 'ar', 'ap',
      'stock_moves', 'inventory', 'invoices', 'bank', 'tax_accounts', 'tax_returns']
    for (const books of [testDb().db, quarterScenario().db, db]) {
      const report = verifyBooks(books)
      expect(report.checks.map((c) => [c.key, c.ok, c.detail])).toEqual(KEYS.map((k) => [k, true, '']))
      expect(report.ok).toBe(true)
      expect(report.checks.every((c) => c.label.nl && c.label.en)).toBe(true)
    }
  })

  // Each case puts one sub-ledger out of step with a write the database allows, and names the checks that must notice.
  it.each<[string, () => unknown, string[]]>([
    ['stock value of an item', () => run(db, 'UPDATE items SET stock_value_cents = stock_value_cents + 100 WHERE id = ?', s.espresso), ['stock_moves', 'inventory']],
    ['stock quantity of an item', () => run(db, 'UPDATE items SET on_hand_milli = on_hand_milli + 1000 WHERE id = ?', s.grinder), ['stock_moves']],
    ['paid amount of an invoice', () => run(db, 'UPDATE invoices SET paid_fc = paid_fc - 100 WHERE id = ?', s.s3), ['invoices']],
    ['total of a draft invoice', () => db.exec("UPDATE invoices SET net_fc = net_fc + 1, gross_fc = gross_fc + 1 WHERE status = 'draft'"), ['invoices']],
    ['a payment without an entry', () => run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (?, '2026-10-01', 100, 100, 'bank')", s.s3), ['ar']],
    ['a payment on a bill without an entry', () => run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (?, '2026-10-01', 100, 100, 'bank')", s.p2), ['ap']],
    ['amount of a reconciled bank line', () => db.exec("UPDATE bank_transactions SET amount_cents = amount_cents + 1 WHERE status = 'reconciled' AND amount_cents = -6050"), ['bank']],
    ['an entry left half posted', () => db.exec("INSERT INTO journal_entries(date, description, source_type) VALUES ('2026-10-01', 'half', 'manual')"), ['no_building']],
    ['an invoice number given out and not used', () => db.exec("UPDATE sequences SET next = next + 1 WHERE name = 'sale:2026'"), ['invoice_numbers']],
    ['untagged amount on a tax account', () => postEntry(db, { date: '2026-10-01', description: 'btw los', source_type: 'manual', lines: [
      { account_id: accountId(db, '1500'), debit_cents: 5_00, credit_cents: 0 }, { account_id: accountId(db, '4599'), debit_cents: 0, credit_cents: 5_00 }] }), ['tax_accounts']],
    ['manual amount on the receivables account', () => postEntry(db, { date: '2026-10-01', description: 'los', source_type: 'manual', lines: [
      { account_id: accountId(db, '1300'), debit_cents: 5_00, credit_cents: 0 }, { account_id: accountId(db, '4599'), debit_cents: 0, credit_cents: 5_00 }] }), ['ar']],
    ['manual amount on the bank and inventory accounts', () => postEntry(db, { date: '2026-10-01', description: 'los', source_type: 'manual', lines: [
      { account_id: accountId(db, '1100'), debit_cents: 5_00, credit_cents: 0 }, { account_id: accountId(db, '3000'), debit_cents: 0, credit_cents: 5_00 }] }), ['inventory', 'bank']],
  ])('notices a change to the %s', (_, desync, keys) => {
    desync()
    expect(failed()).toEqual(keys)
    expect(verifyBooks(db).ok).toBe(false)
  })

  it('says what is wrong', () => {
    run(db, 'UPDATE items SET stock_value_cents = stock_value_cents + 100 WHERE id = ?', s.espresso)
    expect([detail('stock_moves'), detail('inventory')]).toEqual(['ESP-1KG', '3000: 1302.00 <> 1303.00'])
    run(db, "INSERT INTO payments(invoice_id, date, amount_fc, amount_cents, method) VALUES (?, '2026-10-01', 100, 100, 'bank')", s.s3)
    expect(detail('ar')).toBe('1300: 1364.67 <> 1363.67')
  })

  it('notices history that was changed behind the triggers', () => {
    db.exec('DROP TRIGGER jl_immutable_update; DROP TRIGGER tax_returns_immutable_update')
    db.exec("UPDATE journal_lines SET memo = 'x' WHERE id = 3")
    expect(failed()).toEqual(['chain'])
    db.exec('UPDATE journal_lines SET debit_cents = debit_cents + 1 WHERE id = (SELECT MIN(id) FROM journal_lines WHERE debit_cents > 0 AND account_id = ' + accountId(db, '7000') + ')')
    expect(failed()).toEqual(['entries_balance', 'trial_balance', 'balance_sheet', 'chain'])
    db.exec("UPDATE tax_returns SET payable_cents = payable_cents - 100 WHERE period_start = '2026-07-01'")
    expect(failed()).toEqual(['entries_balance', 'trial_balance', 'balance_sheet', 'chain', 'tax_returns'])
    expect(detail('tax_returns')).toBe('2026-07-01 - 2026-09-30')
    // box 1b of the second quarter: 245.00 turned into 145.00 inside the stored snapshot
    db.exec(`UPDATE tax_returns SET boxes = replace(boxes, '"base_cents":24500', '"base_cents":14500') WHERE period_start = '2026-04-01'`)
    expect(detail('tax_returns')).toBe('2026-07-01 - 2026-09-30, 2026-04-01 - 2026-06-30')
  })

  it('accepts an opening balance on a bank account', () => {
    postEntry(db, { date: '2026-10-01', description: 'Beginbalans', source_type: 'opening', lines: [
      { account_id: accountId(db, '1100'), debit_cents: 2500_00, credit_cents: 0 }, { account_id: accountId(db, '0800'), debit_cents: 0, credit_cents: 2500_00 }] })
    expect(failed()).toEqual([])
  })
})
