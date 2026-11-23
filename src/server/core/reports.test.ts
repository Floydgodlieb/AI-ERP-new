import { beforeAll, describe, expect, it } from 'vitest'
import { DomainError } from '../../shared/errors'
import { all, get, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { importBankTransactions, reconcile, unreconcile } from './bank'
import { createInvoice, deleteInvoice, getInvoice, postInvoice } from './documents'
import { accountBalance, postManualEntry } from './ledger'
import { approveProposal, createProposal } from './proposals'
import { agedItems, balanceSheet, entryDetail, glLines, profitAndLoss, trialBalance } from './reports'
import { bankLine, quarterScenario } from './scenario.fixture'
import { computeTaxReturn, fileTaxReturn } from './taxreturn'

// The reports only read, so one scenario serves every test; tests that write build their own.
let db: DB
let s: ReturnType<typeof quarterScenario>
beforeAll(() => {
  s = quarterScenario()
  db = s.db
})

const END = '2026-09-30'
const bal = (account: string, asOf?: string) => accountBalance(db, accountId(db, account), asOf)
const entryOf = (invoiceId: number) => getInvoice(db, invoiceId).invoice.journal_entry_id!
const aged = (current = 0, d30 = 0, d60 = 0, d90 = 0, older = 0) =>
  ({ current_cents: current, days_1_30_cents: d30, days_31_60_cents: d60, days_61_90_cents: d90, days_90_plus_cents: older, total_cents: current + d30 + d60 + d90 + older })

describe('trialBalance', () => {
  it('gives the hand-computed closing balance of every account and sums to zero', () => {
    const tb = trialBalance(db, { to: END })
    expect(Object.fromEntries(tb.rows.map((r) => [r.code, r.closing_cents]))).toEqual({
      1100: 403_30, 1300: 1364_67, 1500: -245_82, 1510: -44_10, 1520: -218_40, 1530: 375_90, 1600: -1160_99, 3000: 1302_00,
      4510: 50_00, 4530: 99_99, 4599: 200_00, 7000: 910_00, 7300: 28_00, 8000: -2625_55, 8100: -425_00, 9020: -14_00,
    })
    expect(tb.rows.reduce((sum, r) => sum + r.closing_cents, 0)).toBe(0)
    expect(tb.debit_cents).toBe(tb.credit_cents)
    expect(tb.rows.every((r) => r.opening_cents === 0 && r.debit_cents - r.credit_cents === r.closing_cents)).toBe(true)
    expect(tb.rows[0]).toMatchObject({ code: '1100', name_en: 'Bank current account', type: 'asset', grp: 'cash' })
  })

  it('splits opening balance and movements at the start date', () => {
    const tb = trialBalance(db, { from: '2026-07-01', to: END })
    const row = (code: string) => tb.rows.find((r) => r.code === code)!
    expect(row('1300')).toMatchObject({ opening_cents: 267_05, closing_cents: 1364_67 }) // S0 was open at the end of June
    expect(row('3000')).toMatchObject({ opening_cents: 1260_00, closing_cents: 1302_00 })
    expect(row('1600')).toMatchObject({ opening_cents: -1526_00, debit_cents: 1526_00, credit_cents: 1160_99, closing_cents: -1160_99 })
    expect(tb.rows.every((r) => r.opening_cents + r.debit_cents - r.credit_cents === r.closing_cents)).toBe(true)
    expect(tb.debit_cents).toBe(tb.credit_cents)
    expect(trialBalance(db, { to: '2026-06-30' }).rows.map((r) => r.code)).toEqual(['1300', '1510', '1530', '1600', '3000', '7000', '8000'])
    // both dates are inclusive: P0 is of 10 June, S0 of 20 June
    expect(trialBalance(db, { to: '2026-06-10' }).rows.map((r) => r.code)).toEqual(['1530', '1600', '3000'])
    const june = trialBalance(db, { from: '2026-06-20', to: '2026-06-30' }).rows
    expect(june.find((r) => r.code === '1300')).toMatchObject({ opening_cents: 0, debit_cents: 267_05, credit_cents: 0 })
    expect(june.find((r) => r.code === '1600')).toMatchObject({ opening_cents: -1526_00, debit_cents: 0, credit_cents: 0 })
  })
})

describe('profitAndLoss', () => {
  it('gives the hand-computed result of the year so far', () => {
    const pl = profitAndLoss(db, '2026-01-01', END)
    expect(pl).toMatchObject({
      groups: { revenue: 3050_55, cogs: 938_00, personnel: 0, opex: 349_99, depreciation: 0, financial: -14_00, tax: 0 },
      revenue_cents: 3050_55, cost_of_sales_cents: 938_00, gross_margin_cents: 2112_55,
      operating_costs_cents: 349_99, operating_result_cents: 1762_56, net_result_cents: 1776_56,
    })
    expect(Object.fromEntries(pl.accounts.map((a) => [a.code, a.amount_cents]))).toEqual({
      4510: 50_00, 4530: 99_99, 4599: 200_00, 7000: 910_00, 7300: 28_00, 8000: 2625_55, 8100: 425_00, 9020: -14_00,
    })
  })

  it('gives the same figures per month, empty months included, adding up to the total', () => {
    const pl = profitAndLoss(db, '2026-05-01', END)
    expect(pl.months.map((m) => [m.month, m.revenue_cents, m.cost_of_sales_cents, m.operating_costs_cents, m.net_result_cents])).toEqual([
      ['2026-05', 0, 0, 0, 0],
      ['2026-06', 245_00, 140_00, 0, 105_00],
      ['2026-07', 660_00, 280_00, 299_99, 80_01],
      ['2026-08', 1654_55, 210_00, 0, 1444_55],
      ['2026-09', 491_00, 308_00, 50_00, 147_00], // credit note -245.00 and -140.00 cost; 14.00 exchange gain
    ])
    for (const key of ['revenue_cents', 'cost_of_sales_cents', 'gross_margin_cents', 'operating_costs_cents', 'operating_result_cents', 'net_result_cents'] as const)
      expect(pl.months.reduce((sum, m) => sum + m[key], 0)).toBe(pl[key])
    expect(profitAndLoss(db, '2026-07-01', '2026-07-31').net_result_cents).toBe(80_01)
    expect(profitAndLoss(db, '2026-07-03', '2026-07-15').net_result_cents).toBe(80_01) // first and last day count
    expect(profitAndLoss(db, '2026-07-04', '2026-07-14').net_result_cents).toBe(-99_99)
    expect(() => profitAndLoss(db, END, '2026-01-01')).toThrow(DomainError)
  })
})

describe('balanceSheet', () => {
  it('balances and agrees with the profit and loss account', () => {
    const bs = balanceSheet(db, END)
    expect(bs).toMatchObject({
      as_of: END, assets_cents: 3445_87, liabilities_cents: 1669_31, equity_cents: 1776_56, current_result_cents: 1776_56, retained_earnings_cents: 0,
      groups: {
        fixed_assets: 0, inventory: 1302_00, receivables: 1364_67 + 375_90, cash: 403_30, other_assets: 0,
        equity: 0, long_term_debt: 0, payables: 1160_99, tax_liabilities: 245_82 + 44_10 + 218_40, other_liabilities: 0,
      },
    })
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)
    expect(bs.current_result_cents).toBe(profitAndLoss(db, '2026-01-01', END).net_result_cents)
    expect(bs.accounts.map((a) => [a.code, a.amount_cents])).toEqual([
      ['1100', 403_30], ['1300', 1364_67], ['1500', 245_82], ['1510', 44_10], ['1520', 218_40], ['1530', 375_90], ['1600', 1160_99], ['3000', 1302_00],
    ])
  })

  it('balances at any date', () => {
    for (const asOf of ['2026-06-09', '2026-06-30', '2026-07-28', '2026-09-01', '2026-09-24', '2027-06-30']) {
      const bs = balanceSheet(db, asOf)
      expect([asOf, bs.assets_cents]).toEqual([asOf, bs.liabilities_cents + bs.equity_cents])
    }
    expect(balanceSheet(db, '2026-06-30')).toMatchObject({ assets_cents: 1653_05, liabilities_cents: 1548_05, equity_cents: 105_00 })
    expect([balanceSheet(db, '2026-06-09').assets_cents, balanceSheet(db, '2026-06-10').assets_cents]).toEqual([0, 1526_00])
  })

  it('carries the result of earlier years in retained earnings without a closing entry', () => {
    const bs = balanceSheet(db, '2027-01-15')
    expect(bs).toMatchObject({ current_result_cents: 0, retained_earnings_cents: 1776_56, equity_cents: 1776_56, assets_cents: 3445_87 })
    expect(bs.groups.equity).toBe(1776_56)
    expect(bs.accounts.find((a) => a.code === '0840')).toMatchObject({ amount_cents: 1776_56, type: 'equity' })
  })
})

describe('agedItems', () => {
  it('ages receivables by days past the due date and equals the receivables account', () => {
    // 15 August: S0 (due 20 July) is 26 days late; S2 and S3 are not due; the credit note and the part payment come later
    expect(agedItems(db, 'sale', '2026-08-15')).toEqual({
      kind: 'sale', as_of: '2026-08-15',
      contacts: [
        { contact_id: s.customerEu, contact_name: 'Brasserie Lumière BV', ...aged(604_00) },
        { contact_id: s.customerNl, contact_name: 'Café De Gouden Lepel', ...aged(1260_67, 267_05) },
      ],
      total: aged(1864_67, 267_05),
    })
    // 8 October: S2 (due 4 September) 34 days, S3 (due 11 September, 500.00 paid) 27 days
    expect(agedItems(db, 'sale', '2026-10-08').total).toEqual(aged(0, 760_67, 604_00))
    // the edges of the buckets: S0 was due 20 July, S2 4 September
    expect(agedItems(db, 'sale', '2026-07-20').total).toEqual(aged(1006_85))
    expect(agedItems(db, 'sale', '2026-07-21').total).toEqual(aged(739_80, 267_05))
    expect(agedItems(db, 'sale', '2026-08-19').total).toEqual(aged(1864_67, 267_05)) // 30 days
    expect(agedItems(db, 'sale', '2026-08-20').total).toEqual(aged(1864_67, 0, 267_05))
    expect(agedItems(db, 'sale', '2026-11-03').total).toEqual(aged(0, 0, 1364_67)) // 60 days
    expect(agedItems(db, 'sale', '2026-11-04').total).toEqual(aged(0, 0, 760_67, 604_00))
    expect(agedItems(db, 'sale', '2026-12-03').total).toEqual(aged(0, 0, 0, 1364_67)) // 90 days
    expect(agedItems(db, 'sale', '2026-12-04').total).toEqual(aged(0, 0, 0, 760_67, 604_00))
    for (const asOf of ['2026-06-19', '2026-06-20', '2026-07-30', '2026-08-15', '2026-09-01', '2026-09-20', '2026-09-25', END])
      expect([asOf, agedItems(db, 'sale', asOf).total.total_cents]).toEqual([asOf, bal('1300', asOf)])
  })

  it('ages payables the same way and equals the payables account', () => {
    expect(agedItems(db, 'purchase', '2026-07-12')).toMatchObject({
      contacts: [
        { contact_id: s.supplierNl, ...aged(120_99, 1526_00) }, // P0 was due 10 July
        { contact_id: s.supplierEu, ...aged(1040_00) },
      ],
      total: aged(1160_99, 1526_00),
    })
    expect(agedItems(db, 'purchase', END).total).toEqual(aged(0, 0, 1160_99))
    for (const asOf of ['2026-06-10', '2026-07-12', '2026-07-28', END]) expect([asOf, agedItems(db, 'purchase', asOf).total.total_cents]).toEqual([asOf, -bal('1600', asOf)])
  })
})

describe('glLines', () => {
  const lines = () => get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM gl')!.n

  it('returns every posted line, newest first, with totals over all matches', () => {
    const r = glLines(db)
    expect([r.count, r.total_cents, r.rows.length]).toEqual([lines(), 0, lines()])
    expect(r.rows.map((x) => x.date)).toEqual(r.rows.map((x) => x.date).sort().reverse())
    const page = glLines(db, { limit: 5, offset: 5 })
    expect([page.count, page.total_cents]).toEqual([r.count, 0])
    expect(page.rows).toEqual(r.rows.slice(5, 10))
    expect(glLines(db, { limit: 0, account_id: accountId(db, '1300') })).toEqual({ rows: [], count: 9, total_cents: 1364_67 }) // 6 documents and 3 payments
  })

  it('returns a line with its account, contact and tax code', () => {
    const [ar, grinder, training] = glLines(db, { entry_id: entryOf(s.s2) }).rows
    expect(ar).toEqual({
      line_id: expect.any(Number), entry_id: entryOf(s.s2), entry_no: expect.any(Number), date: '2026-08-05', description: expect.stringContaining('Brasserie Lumière BV'),
      source_type: 'invoice', source_id: s.s2, origin: 'user', account_id: accountId(db, '1300'), account_code: '1300',
      account_name_nl: 'Debiteuren', account_name_en: 'Accounts receivable', debit_cents: 604_00, credit_cents: 0, amount_cents: 604_00,
      contact_id: s.customerEu, contact_name: 'Brasserie Lumière BV', item_id: null, tax_code: null, tax_kind: null, memo: null,
    })
    expect(grinder).toMatchObject({ account_code: '8000', amount_cents: -349_00, item_id: s.grinder, tax_code: 'NL-S-EU-G', tax_kind: 'base' })
    expect(training).toMatchObject({ account_code: '8100', amount_cents: -255_00, item_id: s.training, tax_code: 'NL-S-EU-S', tax_kind: 'base' })
  })

  it('filters on every field of the query, combined with AND', () => {
    const total = (q: Parameters<typeof glLines>[1]) => glLines(db, q).total_cents
    expect(total({ account_id: accountId(db, '3000') })).toBe(1302_00)
    expect(total({ grp: 'revenue' })).toBe(-3050_55)
    expect(total({ grp: 'revenue', from: '2026-08-01', to: '2026-08-31' })).toBe(-1654_55)
    expect(total({ type: 'expense' })).toBe(938_00 + 349_99 - 14_00)
    expect(total({ type: 'expense', to: '2026-06-20' })).toBe(140_00) // the dates are inclusive
    expect(total({ type: 'expense', to: '2026-06-19' })).toBe(0)
    expect(total({ grp: 'revenue', from: '2026-09-12' })).toBe(-736_00)
    expect(total({ grp: 'revenue', from: '2026-09-13' })).toBe(0)
    expect(total({ contact_id: s.customerEu })).toBe(0) // receivable against revenue
    expect(total({ contact_id: s.customerEu, type: 'asset' })).toBe(604_00)
    expect(total({ item_id: s.grinder, account_id: accountId(db, '7000') })).toBe(210_00 + 420_00)
    expect(total({ tax_code: 'NL-S-21' })).toBe(-(1170_55 + 245_82))
    expect(glLines(db, { tax_code: 'NL-S-21' }).rows.map((r) => r.tax_kind).sort()).toEqual(['base', 'base', 'tax', 'tax'])
    expect(total({ source_type: 'stock' })).toBe(0)
    expect(glLines(db, { source_type: 'stock' }).rows.map((r) => [r.account_code, r.amount_cents])).toEqual([['7300', 28_00], ['3000', -28_00]])
    expect(glLines(db, { source_type: 'payment', from: '2026-09-25' }).rows.map((r) => [r.account_code, r.amount_cents, r.contact_id])).toEqual([
      ['1100', 750_00, null], ['1300', -736_00, s.customerUs], ['9020', -14_00, null],
    ])
    expect(glLines(db, { account_id: accountId(db, '0800') })).toEqual({ rows: [], count: 0, total_cents: 0 })
  })

  it('finds the lines behind every box of the tax return', () => {
    const q3 = { from: '2026-07-01', to: END }
    const r = computeTaxReturn(db, q3.from, q3.to)
    for (const b of r.boxes) expect([b.code, glLines(db, { ...q3, box: b.code }).count]).toEqual([b.code, b.lines])
    expect(glLines(db, { ...q3, box: '1a' }).total_cents).toBe(-(1170_55 + 245_82))
    expect(glLines(db, { ...q3, box: '4b' }).total_cents).toBe(1040_00 - 218_40) // base is a debit, the self-assessed tax a credit
    expect(glLines(db, { ...q3, box: '5b' }).total_cents).toBe(249_90)
    expect(glLines(db, { ...q3, box: '5b' }).rows.every((x) => x.tax_kind === 'deduct' && x.account_code === '1530')).toBe(true)
    expect(glLines(db, { box: '1b' }).count).toBe(6) // without dates: Q2 as well
    expect(glLines(db, { ...q3, box: 'total' }).count).toBe(0)
  })
})

describe('entryDetail', () => {
  const number = (id: number) => getInvoice(db, id).invoice.number

  it('returns the entry with enriched lines', () => {
    const d = entryDetail(db, entryOf(s.s1))
    expect(d.entry).toMatchObject({ id: entryOf(s.s1), date: '2026-07-15', source_type: 'invoice', source_id: s.s1, status: 'posted' })
    expect(d.lines.map((l) => [l.line_no, l.account_code, l.debit_cents, l.credit_cents, l.contact_name])).toEqual([
      [1, '1300', 739_80, 0, 'Café De Gouden Lepel'], [2, '8000', 0, 490_00, 'Café De Gouden Lepel'], [3, '8100', 0, 170_00, 'Café De Gouden Lepel'],
      [4, '1510', 0, 44_10, null], [5, '1500', 0, 35_70, null], [6, '7000', 280_00, 0, null], [7, '3000', 0, 280_00, null],
    ])
    expect(d.lines[1]).toMatchObject({ account_name_nl: 'Omzet goederen binnenland', account_name_en: 'Goods revenue Netherlands', item_id: s.espresso, tax_kind: 'base' })
    expect(d.prepared_by).toBeNull()
    expect(() => entryDetail(db, 999_999)).toThrow(DomainError)
  })

  it('links every kind of entry to where it came from', () => {
    const source = (entryId: number) => entryDetail(db, entryId).source
    const entry = (where: string) => get<{ id: number }>(db, `SELECT id FROM journal_entries WHERE ${where}`)!.id
    expect(source(entryOf(s.s2))).toEqual({ type: 'invoice', id: s.s2, label: { nl: `Verkoopfactuur ${number(s.s2)}`, en: `Sales invoice ${number(s.s2)}` }, href: `/sales/${s.s2}` })
    expect(source(entryOf(s.p1))).toEqual({ type: 'invoice', id: s.p1, label: { nl: `Inkoopfactuur ${number(s.p1)}`, en: `Purchase bill ${number(s.p1)}` }, href: `/purchases/${s.p1}` })
    expect(source(entryOf(s.c0))).toEqual({ type: 'invoice', id: s.c0, label: { nl: `Creditfactuur ${number(s.c0)}`, en: `Credit note ${number(s.c0)}` }, href: `/sales/${s.c0}` })

    const payment = get<{ id: number; journal_entry_id: number }>(db, "SELECT id, journal_entry_id FROM payments WHERE invoice_id = ? AND method = 'bank'", s.s1)!
    expect(source(payment.journal_entry_id)).toEqual({ type: 'payment', id: payment.id, label: { nl: `Betaling ${number(s.s1)}`, en: `Payment ${number(s.s1)}` }, href: `/sales/${s.s1}` })

    const phone = get<{ id: number; journal_entry_id: number }>(db, 'SELECT id, journal_entry_id FROM bank_transactions WHERE amount_cents = -6050')!
    expect(source(phone.journal_entry_id)).toEqual({ type: 'bank', id: phone.id, label: { nl: 'Bankregel 2026-09-05 test 2026-09-05 -6050', en: 'Bank line 2026-09-05 test 2026-09-05 -6050' }, href: `/bank?tx=${phone.id}` })

    expect(source(entry("source_type = 'stock'"))).toEqual({ type: 'stock', id: s.espresso, label: { nl: 'Voorraadcorrectie ESP-1KG', en: 'Stock adjustment ESP-1KG' }, href: null })
  })

  it('links a tax return, a reversal and nothing for a manual entry', () => {
    const w = quarterScenario()
    const q2 = fileTaxReturn(w.db, '2026-04-01', '2026-06-30')
    expect(entryDetail(w.db, q2.journal_entry_id!).source).toEqual({ type: 'tax_return', id: q2.id, label: { nl: 'Aangifte 2026-04-01 - 2026-06-30', en: 'Tax return 2026-04-01 - 2026-06-30' }, href: '/tax' })

    const tx = bankLine(w.db, w.bank, '2026-10-02', -40_00, [{ type: 'account', account_id: accountId(w.db, '4580'), amount_cents: 40_00 }])
    const original = get<{ id: number; entry_no: number }>(w.db, "SELECT id, entry_no FROM journal_entries WHERE source_type = 'bank' AND source_id = ?", tx)!
    unreconcile(w.db, tx)
    const reversal = get<{ id: number }>(w.db, 'SELECT id FROM journal_entries WHERE reverses_id = ?', original.id)!.id
    expect(entryDetail(w.db, reversal).source).toEqual({ type: 'reversal', id: original.id, label: { nl: `Tegenboeking van boeking ${original.entry_no}`, en: `Reversal of entry ${original.entry_no}` }, href: null })

    const manual = postManualEntry(w.db, { date: '2026-10-03', description: 'Huur', lines: [{ account_id: accountId(w.db, '4100'), debit_cents: 900_00 }, { account_id: accountId(w.db, '1650'), credit_cents: 900_00 }] })
    expect(entryDetail(w.db, manual)).toMatchObject({ source: null, prepared_by: null })
  })

  it('names the engine behind an entry that came from an approved proposal', () => {
    const w = quarterScenario()
    const title = { nl: 'Voorstel', en: 'Proposal' }
    const rent = { date: '2026-10-03', description: 'Huur', lines: [{ account_id: accountId(w.db, '4100'), debit_cents: 900_00 }, { account_id: accountId(w.db, '1650'), credit_cents: 900_00 }] }
    const journal = approveProposal(w.db, createProposal(w.db, { kind: 'journal', title, payload: rent, engine: 'rules' }).id)
    expect(entryDetail(w.db, journal.result_id!).prepared_by).toEqual({ engine: 'rules', decided_at: journal.decided_at })

    // a bill drafted by the AI and posted by the user
    const bill = approveProposal(w.db, createProposal(w.db, { kind: 'bill', title, engine: 'ollama:test', payload: { invoice: {
      kind: 'purchase', contact_id: w.supplierNl, issue_date: '2026-10-05', external_ref: 'VD-2001',
      lines: [{ description: 'Verpakking', qty_milli: 1000, unit_price_fc: 80_00, tax_code_id: get<{ id: number }>(w.db, "SELECT id FROM tax_codes WHERE code = 'NL-P-21'")!.id }],
    } } }).id)
    const posted = postInvoice(w.db, bill.result_id!).invoice
    expect(entryDetail(w.db, posted.journal_entry_id!).prepared_by).toEqual({ engine: 'ollama:test', decided_at: bill.decided_at })

    // a bank line matched by the AI, undone, then explained by hand: only the first entry was prepared
    importBankTransactions(w.db, [{ bank_account_id: w.bank, date: '2026-10-06', amount_cents: -25_00, description: 'Bankkosten' }])
    const tx = get<{ id: number }>(w.db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
    const match = { bank_tx_id: tx, allocations: [{ type: 'account' as const, account_id: accountId(w.db, '4580'), amount_cents: 25_00 }] }
    approveProposal(w.db, createProposal(w.db, { kind: 'bank_match', title, payload: match, engine: 'autopilot' }).id)
    const first = get<{ journal_entry_id: number }>(w.db, 'SELECT journal_entry_id FROM bank_transactions WHERE id = ?', tx)!.journal_entry_id
    unreconcile(w.db, tx)
    const second = reconcile(w.db, match).journal_entry_id!
    expect(entryDetail(w.db, first).prepared_by).toMatchObject({ engine: 'autopilot' })
    expect(entryDetail(w.db, second).prepared_by).toBeNull()
    expect(all(w.db, "SELECT 1 FROM proposals WHERE status = 'approved'")).toHaveLength(3)
  })

  it('names no engine behind a hand-made invoice that took the id of a deleted AI draft', () => {
    const w = testDb()
    const lines = [{ description: 'Verpakking', qty_milli: 1000, unit_price_fc: 80_00, tax_code_id: taxCodeId(w.db, 'NL-P-21') }]
    const draft = approveProposal(w.db, createProposal(w.db, { kind: 'bill', title: { nl: 'Voorstel', en: 'Proposal' }, engine: 'ollama:test',
      payload: { invoice: { kind: 'purchase', contact_id: w.supplierNl, issue_date: '2026-10-05', lines } } }).id)
    deleteInvoice(w.db, draft.result_id!)
    const own = createInvoice(w.db, { kind: 'purchase', contact_id: w.supplierNl, issue_date: '2026-10-06', lines }).invoice
    expect(own.id).toBe(draft.result_id) // the database gives a freed id out again
    expect(entryDetail(w.db, postInvoice(w.db, own.id).invoice.journal_entry_id!).prepared_by).toBeNull()
  })
})
