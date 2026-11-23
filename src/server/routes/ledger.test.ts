// The books API through the HTTP layer, on the worked example of core/scenario.fixture.ts (June - September 2026:
// sales at 21% and 9%, an intra-EU purchase with reverse charge, an intra-EU sale, bank payments). Figures in the
// comments of that file are the ones asserted here.
import { beforeAll, describe, expect, it } from 'vitest'
import type { EntryDetail, GlQuery, GlResult } from '../../shared/types'
import { createApp } from '../app'
import { getInvoice } from '../core/documents'
import { TYPE_GROUPS, listAccounts } from '../core/masterdata'
import { quarterScenario } from '../core/scenario.fixture'
import { computeTaxReturn } from '../core/taxreturn'
import { accountId } from '../testing'
import type { AccountRow, AgedReport, AuditRow, BalanceSheetReport, Drill, IntegrityReport, JournalRow, Page, PnlReport, TrialBalanceReport } from './ledger'

type Scenario = ReturnType<typeof quarterScenario>
const END = '2026-09-30'

function client(s: Scenario) {
  const app = createApp({ db: s.db })
  const url = (path: string, q: object = {}) =>
    `/api/ledger${path}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)]))}`
  const read = async <T>(path: string, q?: object, status = 200): Promise<T> => {
    const res = await app.request(url(path, q), { headers: { host: 'localhost' } })
    expect(res.status, `${path} ${JSON.stringify(q)}`).toBe(status)
    return (await res.json()) as T
  }
  const send = async <T>(method: 'POST' | 'PATCH', path: string, body: unknown, status: number): Promise<T> => {
    const res = await app.request(url(path), { method, headers: { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const json = await res.json()
    expect(res.status, `${method} ${path} ${JSON.stringify(json)}`).toBe(status)
    return json as T
  }
  /** The lines behind a figure add up to it. */
  const proves = async (d: Drill, amount: number, what: string) =>
    expect((await read<GlResult>('/lines', { ...d.query, limit: 0 })).total_cents * d.sign + 0, what).toBe(amount)
  const code = async (r: Promise<{ error: { code: string } }>) => (await r).error.code
  return { app, read, send, proves, code }
}

let s: Scenario
let api: ReturnType<typeof client>
const acc = (code: string) => accountId(s.db, code)
const entryOf = (invoiceId: number) => getInvoice(s.db, invoiceId).invoice.journal_entry_id!

beforeAll(() => {
  process.env.HELDER_TODAY = '2026-11-16'
  s = quarterScenario()
  api = client(s)
})

describe('GET /lines and /entries/:id (drill-down)', () => {
  it('filters on an account and a date', async () => {
    const r = await api.read<GlResult>('/lines', { account_id: acc('1300'), to: END })
    expect(r.total_cents).toBe(1364_67)
    expect(r.rows).toHaveLength(r.count)
    expect(r.rows.reduce((sum, l) => sum + l.amount_cents, 0)).toBe(1364_67)
    expect(r.rows[0]).toMatchObject({ account_code: '1300', account_name_en: 'Accounts receivable' })
  })

  it('accepts every GlQuery field at once and finds exactly that line', async () => {
    const all: Required<GlQuery> = {
      account_id: acc('8000'), grp: 'revenue', type: 'revenue', from: '2026-07-15', to: '2026-07-15', contact_id: s.customerNl, item_id: s.espresso,
      tax_code: 'NL-S-9', box: '1b', source_type: 'invoice', statement: 'pnl', entry_id: entryOf(s.s1), limit: 10, offset: 0,
    }
    const r = await api.read<GlResult>('/lines', all)
    expect(r).toMatchObject({ count: 1, total_cents: -490_00 })
    expect(r.rows[0]).toMatchObject({ tax_code: 'NL-S-9', tax_kind: 'base', contact_name: 'Café De Gouden Lepel', credit_cents: 490_00 })
    // each filter really narrows: one wrong value and the line is gone
    for (const wrong of [{ grp: 'opex' }, { type: 'expense' }, { tax_code: 'NL-S-21' }, { box: '1a' }, { source_type: 'bank' }, { statement: 'balance' }, { item_id: s.grinder }, { contact_id: s.customerEu }])
      expect((await api.read<GlResult>('/lines', { ...all, ...wrong })).count, JSON.stringify(wrong)).toBe(0)
  })

  it('lists the lines behind a tax-return box', async () => {
    const q3 = computeTaxReturn(s.db, '2026-07-01', END)
    const box = (code: string) => q3.boxes.find((b) => b.code === code)!
    const lines = (code: string) => api.read<GlResult>('/lines', { box: code, from: '2026-07-01', to: END })
    // sales and tax due are credits, purchases and deductible tax debits
    expect(await lines('1a')).toMatchObject({ count: box('1a').lines, total_cents: -(1170_55 + 245_82) })
    expect(await lines('3b')).toMatchObject({ count: box('3b').lines, total_cents: -604_00 })
    expect(await lines('4b')).toMatchObject({ count: box('4b').lines, total_cents: 1040_00 - 218_40 })
    expect(await lines('5b')).toMatchObject({ count: box('5b').lines, total_cents: 249_90 })
    expect((await lines('1a')).rows.every((l) => l.tax_code === 'NL-S-21' && l.tax_kind != null)).toBe(true)
  })

  it('splits the ledger into profit-and-loss and balance-sheet lines', async () => {
    const pnl = await api.read<GlResult>('/lines', { statement: 'pnl', to: END, limit: 0 })
    const balance = await api.read<GlResult>('/lines', { statement: 'balance', to: END, limit: 0 })
    expect(pnl.total_cents).toBe(-1776_56)
    expect(balance.total_cents).toBe(1776_56)
    expect(pnl.count + balance.count).toBe((await api.read<GlResult>('/lines', { to: END, limit: 0 })).count)
  })

  it('pages without losing the totals', async () => {
    const full = await api.read<GlResult>('/lines', { account_id: acc('1300') })
    const part = await api.read<GlResult>('/lines', { account_id: acc('1300'), limit: 2, offset: 1 })
    expect(part.rows.map((l) => l.line_id)).toEqual(full.rows.slice(1, 3).map((l) => l.line_id))
    expect(part).toMatchObject({ count: full.count, total_cents: full.total_cents })
  })

  it('opens an entry with its lines and its source document', async () => {
    const e = await api.read<EntryDetail>(`/entries/${entryOf(s.s1)}`)
    expect(e.entry).toMatchObject({ source_type: 'invoice', date: '2026-07-15', status: 'posted' })
    expect(e.source).toMatchObject({ type: 'invoice', id: s.s1, href: `/sales/${s.s1}` })
    expect(e.lines.reduce((sum, l) => sum + l.debit_cents - l.credit_cents, 0)).toBe(0)
    expect(e.lines.find((l) => l.account_code === '1300')).toMatchObject({ debit_cents: 739_80, contact_name: 'Café De Gouden Lepel' })
    expect(await api.code(api.read('/entries/999999', {}, 404))).toBe('NOT_FOUND')
  })
})

describe('GET /entries (journal)', () => {
  it('is newest first and pages to the end', async () => {
    const total = (s.db.prepare("SELECT COUNT(*) AS n FROM journal_entries WHERE status = 'posted'").get() as { n: number }).n
    const seen: JournalRow[] = []
    for (let offset: number | null = 0; offset != null;) {
      const p: Page<JournalRow> = await api.read('/entries', { limit: 5, offset })
      expect(p.rows.length).toBeLessThanOrEqual(5)
      seen.push(...p.rows)
      offset = p.next_offset
    }
    expect(seen).toHaveLength(total)
    expect(new Set(seen.map((e) => e.id)).size).toBe(total)
    expect(seen.map((e) => e.date)).toEqual([...seen.map((e) => e.date)].sort().reverse())
    // S4 paid: bank 750.00 against receivables 736.00 and 14.00 exchange gain
    expect(seen[0]).toMatchObject({ date: '2026-09-25', source_type: 'payment', amount_cents: 750_00, lines: 3, reversed_by_id: null })
  })

  it('filters on dates, text, origin and source', async () => {
    const july = await api.read<Page<JournalRow>>('/entries', { from: '2026-07-01', to: '2026-07-31' })
    expect(july.rows.map((e) => e.date)).toEqual(['2026-07-30', '2026-07-28', '2026-07-15', '2026-07-10', '2026-07-03'])
    expect(july.next_offset).toBeNull()
    const lepel = await api.read<Page<JournalRow>>('/entries', { q: 'gouden lepel', source_type: 'invoice' })
    expect(lepel.rows.map((e) => e.source_id).sort()).toEqual([s.s0, s.s1, s.s3, s.c0].sort())
    expect((await api.read<Page<JournalRow>>('/entries', { source_type: 'bank' })).rows).toHaveLength(2)
    expect((await api.read<Page<JournalRow>>('/entries', { origin: 'ai_approved' })).rows).toHaveLength(0)
    // typed text is text, not a pattern
    expect((await api.read<Page<JournalRow>>('/entries', { q: '%' })).rows).toHaveLength(0)
  })
})

describe('reports', () => {
  it('trial balance sums to zero and every row is proven by its lines', async () => {
    const tb = await api.read<TrialBalanceReport>('/reports/trial-balance', { to: END })
    expect(tb.rows.reduce((sum, r) => sum + r.closing_cents, 0)).toBe(0)
    expect(tb.debit_cents).toBe(tb.credit_cents)
    expect(tb.rows.find((r) => r.code === '1300')).toMatchObject({ opening_cents: 0, closing_cents: 1364_67 })
    for (const r of tb.rows) await api.proves({ sign: 1, query: r.query }, r.debit_cents - r.credit_cents, r.code)

    const q3 = await api.read<TrialBalanceReport>('/reports/trial-balance', { from: '2026-07-01', to: END })
    expect(q3).toMatchObject({ from: '2026-07-01', to: END })
    expect(q3.rows.find((r) => r.code === '1300')).toMatchObject({ opening_cents: 267_05, closing_cents: 1364_67 })
    expect(q3.rows.reduce((sum, r) => sum + r.opening_cents, 0)).toBe(0)
    for (const r of q3.rows) {
      expect(r.opening_cents + r.debit_cents - r.credit_cents, r.code).toBe(r.closing_cents)
      await api.proves({ sign: 1, query: r.query }, r.debit_cents - r.credit_cents, r.code)
    }
  })

  it('profit and loss equals the result on the balance sheet, and both balance', async () => {
    const pnl = await api.read<PnlReport>('/reports/profit-loss', { from: '2026-01-01', to: END })
    const bs = await api.read<BalanceSheetReport>('/reports/balance-sheet', { as_of: END })
    expect(pnl.net_result_cents).toBe(1776_56)
    expect(bs.current_result_cents).toBe(pnl.net_result_cents)
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)
    const side = (type: string) => bs.sections.filter((x) => x.type === type).reduce((sum, x) => sum + x.amount_cents, 0)
    expect([side('asset'), side('liability'), side('equity')]).toEqual([bs.assets_cents, bs.liabilities_cents, bs.equity_cents])
  })

  it('profit and loss: sections add up, months add up, every figure is proven by its lines', async () => {
    const pnl = await api.read<PnlReport>('/reports/profit-loss', { from: '2026-01-01', to: END })
    expect(pnl.sections.map((x) => x.grp)).toEqual(['revenue', 'cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax'])
    expect(Object.fromEntries(pnl.sections.map((x) => [x.grp, x.amount_cents]))).toEqual({ revenue: 3050_55, cogs: 938_00, personnel: 0, opex: 349_99, depreciation: 0, financial: -14_00, tax: 0 })
    expect(pnl.sections[0]).toMatchObject({ label: { nl: 'Omzet', en: 'Revenue' }, previous_cents: null })
    expect(pnl.sections[0].accounts.map((a) => [a.code, a.amount_cents])).toEqual([['8000', 2625_55], ['8100', 425_00]])
    expect(pnl.previous).toBeNull() // the books begin in June 2026
    expect(pnl.months).toHaveLength(9)
    expect(pnl.months.reduce((sum, m) => sum + m.net_result_cents, 0)).toBe(pnl.net_result_cents)
    for (const x of pnl.sections) {
      expect(x.accounts.reduce((sum, a) => sum + a.amount_cents, 0), x.grp).toBe(x.amount_cents)
      await api.proves(x, x.amount_cents, x.grp)
      for (const a of x.accounts) await api.proves(a, a.amount_cents, a.code)
    }
  })

  it('profit and loss defaults to this year so far', async () => {
    expect(await api.read<PnlReport>('/reports/profit-loss')).toMatchObject({ from: '2026-01-01', to: '2026-11-16', net_result_cents: 1776_56 })
  })

  it('puts the same period one year earlier next to it once the books go back that far', async () => {
    const pnl = await api.read<PnlReport>('/reports/profit-loss', { from: '2027-06-01', to: '2027-09-30' })
    expect(pnl.previous).toMatchObject({ from: '2026-06-01', to: END, net_result_cents: 1776_56 })
    expect(pnl.previous!.months.map((m) => m.month)).toEqual(['2026-06', '2026-07', '2026-08', '2026-09'])
    expect(pnl.sections[0]).toMatchObject({ amount_cents: 0, previous_cents: 3050_55 })
    expect(pnl.sections[0].accounts.map((a) => [a.code, a.amount_cents, a.previous_cents])).toEqual([['8000', 0, 2625_55], ['8100', 0, 425_00]])
    // a month end stays a month end: 29 February 2028 is compared with 28 February 2027
    expect((await api.read<PnlReport>('/reports/profit-loss', { from: '2028-02-01', to: '2028-02-29' })).previous).toMatchObject({ from: '2027-02-01', to: '2027-02-28' })
  })

  it('balance sheet: every row and every group is proven by its lines', async () => {
    const bs = await api.read<BalanceSheetReport>('/reports/balance-sheet', { as_of: END })
    const rows = bs.sections.flatMap((x) => x.rows)
    expect(Object.fromEntries(rows.map((r) => [r.code ?? r.name_en, r.amount_cents]))).toEqual({
      1100: 403_30, 1300: 1364_67, 1530: 375_90, 3000: 1302_00, 1500: 245_82, 1510: 44_10, 1520: 218_40, 1600: 1160_99, 'Result this year': 1776_56,
    })
    for (const x of bs.sections) {
      expect(x.label.nl.length, x.grp).toBeGreaterThan(0)
      for (const r of x.rows) await api.proves(r, r.amount_cents, r.code ?? r.name_en)
      if (x.drill) await api.proves(x.drill, x.amount_cents, x.grp)
      else expect(x.grp).toBe('equity')
    }
  })

  it('balance sheet of a later year shows the earlier result as a row of its own', async () => {
    const bs = await api.read<BalanceSheetReport>('/reports/balance-sheet', { as_of: '2027-03-31' })
    const equity = bs.sections.find((x) => x.grp === 'equity')!
    expect(equity.rows.map((r) => [r.id, r.name_en, r.amount_cents])).toEqual([[null, 'Result of earlier years', 1776_56], [null, 'Result this year', 0]])
    expect(equity.amount_cents).toBe(bs.equity_cents)
    expect(bs.retained_earnings_cents).toBe(1776_56)
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)
    for (const r of equity.rows) await api.proves(r, r.amount_cents, r.name_en)
  })

  it('ageing equals the control account and every contact is proven by its lines', async () => {
    const accounts = await api.read<AccountRow[]>('/accounts', { as_of: END })
    const balance = (code: string) => accounts.find((a) => a.code === code)!.balance_cents
    const sale = await api.read<AgedReport>('/reports/aged', { kind: 'sale', as_of: END })
    expect(sale.total.total_cents).toBe(1364_67)
    expect(sale.total.total_cents).toBe(balance('1300'))
    expect(sale.contacts.map((c) => [c.contact_name, c.total_cents])).toEqual([['Brasserie Lumière BV', 604_00], ['Café De Gouden Lepel', 760_67]])
    const purchase = await api.read<AgedReport>('/reports/aged', { kind: 'purchase', as_of: END })
    expect(purchase.total.total_cents).toBe(1160_99)
    expect(purchase.total.total_cents).toBe(-balance('1600'))
    for (const aged of [sale, purchase]) {
      await api.proves(aged.total, aged.total.total_cents, aged.kind)
      for (const c of aged.contacts) await api.proves(c, c.total_cents, c.contact_name)
    }
    // on an earlier date too
    const july = await api.read<AgedReport>('/reports/aged', { kind: 'sale', as_of: '2026-07-20' })
    expect(july.total.total_cents).toBe(267_05 + 739_80)
    await api.proves(july.total, july.total.total_cents, 'july')
  })
})

describe('GET /accounts', () => {
  it('gives every account with balance, movement this year, postings and its control marker', async () => {
    const accounts = await api.read<AccountRow[]>('/accounts', { as_of: END })
    expect(accounts).toHaveLength(listAccounts(s.db).length)
    const row = (code: string) => accounts.find((a) => a.code === code)!
    expect(row('1300')).toMatchObject({ balance_cents: 1364_67, ytd_cents: 1364_67, control: 'ar', locked: true, role: 'ar' })
    expect(row('8000')).toMatchObject({ balance_cents: -2625_55, ytd_cents: -2625_55, control: null, locked: true })
    expect(row('1000')).toMatchObject({ balance_cents: 0, ytd_cents: 0, postings: 0, control: null, locked: false })
    expect(['1100', '1600', '3000', '1500', '1530'].map((c) => row(c).control)).toEqual(['bank', 'ap', 'inventory', 'tax', 'tax'])
    for (const a of accounts.filter((x) => x.postings)) {
      const lines = await api.read<GlResult>('/lines', { ...a.query, limit: 0 })
      expect([lines.total_cents, lines.count], a.code).toEqual([a.balance_cents, a.postings])
    }
    // a later year starts its movement at zero and keeps the balance; without a date it is today
    expect((await api.read<AccountRow[]>('/accounts', { as_of: '2027-01-31' })).find((a) => a.code === '1300')).toMatchObject({ balance_cents: 1364_67, ytd_cents: 0 })
    expect((await api.read<AccountRow[]>('/accounts'))[0].query.to).toBe('2026-11-16')
  })

  it('the chart keeps every account in a group of its own type, which the report sections rely on', () => {
    for (const a of listAccounts(s.db)) expect(TYPE_GROUPS[a.type] as readonly string[], a.code).toContain(a.grp)
  })
})

describe('GET /integrity', () => {
  it('reports sound books with a label for every check', async () => {
    const r = await api.read<IntegrityReport>('/integrity')
    expect(r.ok).toBe(true)
    expect(r.checks).toHaveLength(14)
    expect(r.checks.every((c) => c.ok && c.label.nl && c.label.en && c.detail === '')).toBe(true)
    expect(r.chain).toMatchObject({ ok: true, broken: [] })
    expect(r.chain.entries).toBeGreaterThan(10)
    expect(r.label.nl).toContain('De boeken kloppen')
    expect(r.label.en).toContain(`${r.chain.entries} entries`)
  })
})

describe('bad input', () => {
  it('refuses bad query values with 400', async () => {
    const bad: [string, object][] = [
      ['/lines', { account_id: 'abc' }], ['/lines', { account_id: 0 }], ['/lines', { from: '2026-13-01' }], ['/lines', { to: 'yesterday' }], ['/lines', { grp: 'nope' }],
      ['/lines', { type: 'income' }], ['/lines', { source_type: 'magic' }], ['/lines', { statement: 'both' }], ['/lines', { limit: 5000 }], ['/lines', { offset: -1 }],
      ['/lines', { acount_id: 3 }], ['/lines', { entry_id: 1.5 }], ['/entries', { limit: 0 }], ['/entries', { origin: 'me' }], ['/entries', { from: '01-07-2026' }],
      ['/entries/abc', {}], ['/accounts', { as_of: '2026-02-30' }], ['/reports/trial-balance', { to: 'x' }], ['/reports/trial-balance', { from: END, to: '2026-01-01' }],
      ['/reports/profit-loss', { from: END, to: '2026-01-01' }], ['/reports/balance-sheet', { as_of: 'today' }], ['/reports/aged', {}], ['/reports/aged', { kind: 'both' }],
      ['/audit', { entity_id: -1 }], ['/audit', { limit: 1000 }],
    ]
    for (const [path, q] of bad) {
      const body = await api.read<{ error: { code: string; message: { nl: string; en: string } } }>(path, q, 400)
      expect(['INVALID_INPUT', 'INVALID_PERIOD'], `${path} ${JSON.stringify(q)}`).toContain(body.error.code)
      expect(body.error.message.nl.length).toBeGreaterThan(0)
    }
  })
})

describe('writing: manual entries and the chart', () => {
  let w: ReturnType<typeof client>
  let ws: Scenario
  const rent = (amount = 500_00) => ({ date: '2026-10-05', description: 'Huur oktober', lines: [{ account_id: accountId(ws.db, '4530'), debit_cents: amount }, { account_id: accountId(ws.db, '1000'), credit_cents: 500_00 }] })
  beforeAll(() => {
    ws = quarterScenario()
    w = client(ws)
  })

  it('posts a manual entry, reverses it once, and refuses what the kernel refuses', async () => {
    const posted = await w.send<EntryDetail>('POST', '/entries', rent(), 201)
    expect(posted.entry).toMatchObject({ source_type: 'manual', origin: 'user', status: 'posted', description: 'Huur oktober' })
    expect(posted.lines.map((l) => [l.account_code, l.debit_cents, l.credit_cents])).toEqual([['4530', 500_00, 0], ['1000', 0, 500_00]])

    const undone = await w.send<EntryDetail>('POST', `/entries/${posted.entry.id}/reverse`, { date: '2026-10-06' }, 201)
    expect(undone.entry).toMatchObject({ source_type: 'reversal', reverses_id: posted.entry.id, date: '2026-10-06' })
    expect(undone.source).toMatchObject({ type: 'reversal', id: posted.entry.id })
    expect((await w.read<Page<JournalRow>>('/entries', { q: 'Huur oktober', source_type: 'manual' })).rows[0]).toMatchObject({ id: posted.entry.id, reversed_by_id: undone.entry.id })

    expect(await w.code(w.send('POST', `/entries/${posted.entry.id}/reverse`, {}, 409))).toBe('ALREADY_REVERSED')
    expect(await w.code(w.send('POST', `/entries/${getInvoice(ws.db, ws.s1).invoice.journal_entry_id}/reverse`, {}, 409))).toBe('NOT_REVERSIBLE')
    expect(await w.code(w.send('POST', '/entries/999999/reverse', {}, 404))).toBe('NOT_FOUND')
    expect(await w.code(w.send('POST', '/entries', rent(499_99), 422))).toBe('LEDGER_UNBALANCED')
    expect(await w.code(w.send('POST', '/entries', { ...rent(), lines: [{ account_id: accountId(ws.db, '1300'), debit_cents: 500_00 }, { account_id: accountId(ws.db, '1000'), credit_cents: 500_00 }] }, 422))).toBe('CONTROL_ACCOUNT')
    expect(await w.code(w.send('POST', '/entries', { ...rent(), date: 'soon' }, 400))).toBe('INVALID_INPUT')
    expect(await w.code(w.send('POST', `/entries/${posted.entry.id}/reverse`, { date: 'soon' }, 400))).toBe('INVALID_INPUT')
  })

  it('reverses on today without a body, and refuses a request without the local header', async () => {
    const posted = await w.send<EntryDetail>('POST', '/entries', rent(), 201)
    const undone = await w.send<EntryDetail>('POST', `/entries/${posted.entry.id}/reverse`, undefined, 201)
    expect(undone.entry.date).toBe('2026-11-16')
    const res = await w.app.request('/api/ledger/entries', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(rent()) })
    expect(res.status).toBe(403)
    expect((await w.read<IntegrityReport>('/integrity')).ok).toBe(true)
  })

  it('adds an account, changes it while unused, then locks type and group once it is in the books', async () => {
    const made = await w.send<AccountRow>('POST', '/accounts', { code: '4999', name_nl: 'Diverse kosten', type: 'expense', grp: 'opex', role: 'ar' }, 201)
    expect(made).toMatchObject({ code: '4999', name_nl: 'Diverse kosten', name_en: 'Diverse kosten', type: 'expense', grp: 'opex', role: null, active: 1 })
    expect(await w.code(w.send('POST', '/accounts', { code: '4999', name_nl: 'Nog een', type: 'expense', grp: 'opex' }, 409))).toBe('ACCOUNT_CODE_EXISTS')
    expect(await w.code(w.send('POST', '/accounts', { code: '4998', name_nl: 'Fout', type: 'asset', grp: 'opex' }, 422))).toBe('ACCOUNT_GROUP_INVALID')
    expect(await w.code(w.send('POST', '/accounts', { code: '4998', type: 'expense', grp: 'opex' }, 400))).toBe('INVALID_INPUT')

    const path = `/accounts/${made.id}`
    expect(await w.send('PATCH', path, { name_en: 'Sundry costs', type: 'asset', grp: 'other_assets' }, 200)).toMatchObject({ name_nl: 'Diverse kosten', name_en: 'Sundry costs', type: 'asset', grp: 'other_assets' })
    expect(await w.code(w.send('PATCH', path, { grp: 'opex' }, 422))).toBe('ACCOUNT_GROUP_INVALID')
    expect(await w.code(w.send('PATCH', path, { role: 'ar' }, 400))).toBe('INVALID_INPUT')
    expect(await w.code(w.send('PATCH', path, { code: '5000' }, 400))).toBe('INVALID_INPUT')
    expect(await w.code(w.send('PATCH', '/accounts/999999', { name_nl: 'x' }, 404))).toBe('NOT_FOUND')
    expect((await w.read<AccountRow[]>('/accounts')).find((a) => a.id === made.id)).toMatchObject({ locked: false, postings: 0, control: null })

    await w.send('POST', '/entries', { date: '2026-10-07', description: 'Borg', lines: [{ account_id: made.id, debit_cents: 100_00 }, { account_id: accountId(ws.db, '1000'), credit_cents: 100_00 }] }, 201)
    expect(await w.code(w.send('PATCH', path, { type: 'expense', grp: 'opex' }, 409))).toBe('ACCOUNT_LOCKED')
    expect((await w.read<AccountRow[]>('/accounts')).find((a) => a.id === made.id)).toMatchObject({ locked: true, postings: 1, balance_cents: 100_00, type: 'asset' })
    // names and archiving stay possible; an archived account takes no new postings
    expect(await w.send('PATCH', path, { name_nl: 'Waarborgsommen', type: 'asset', active: false }, 200)).toMatchObject({ name_nl: 'Waarborgsommen', active: 0 })
    expect(await w.code(w.send('POST', '/entries', { date: '2026-10-08', description: 'Borg', lines: [{ account_id: made.id, debit_cents: 1_00 }, { account_id: accountId(ws.db, '1000'), credit_cents: 1_00 }] }, 422))).toBe('ACCOUNT_INACTIVE')
    expect(await w.send('PATCH', path, { active: true }, 200)).toMatchObject({ active: 1 })
  })

  it('never switches off or regroups an account the system books on', async () => {
    for (const code of ['1300', '1100', '1500', '3000', '0840']) {
      const path = `/accounts/${accountId(ws.db, code)}`
      expect(await w.code(w.send('PATCH', path, { active: false }, 409)), code).toBe('ACCOUNT_REQUIRED')
      expect(await w.code(w.send('PATCH', path, { type: 'asset', grp: 'other_assets' }, 409)), code).toBe('ACCOUNT_LOCKED')
    }
    expect(await w.send('PATCH', `/accounts/${accountId(ws.db, '1300')}`, { name_en: 'Trade debtors' }, 200)).toMatchObject({ name_en: 'Trade debtors', role: 'ar', active: 1 })
  })

  it('shows what happened in the audit log, newest first, by entity', async () => {
    const log = await w.read<Page<AuditRow>>('/audit', { entity: 'account' })
    expect(log.rows.map((r) => r.action)).toEqual(['account.update', 'account.update', 'account.update', 'account.update', 'account.create'])
    expect(log.rows[4]).toMatchObject({ actor: 'user', entity: 'account', detail: { code: '4999' } })
    expect(log.rows[3].detail).toEqual({ changed: ['name_en', 'type', 'grp'] })
    const one = await w.read<Page<AuditRow>>('/audit', { entity: 'account', entity_id: accountId(ws.db, '1300') })
    expect(one.rows.map((r) => r.detail)).toEqual([{ changed: ['name_en'] }])
    const first = await w.read<Page<AuditRow>>('/audit', { limit: 3 })
    const next = await w.read<Page<AuditRow>>('/audit', { limit: 3, offset: first.next_offset })
    expect(first.next_offset).toBe(3)
    expect(next.rows[0].id).toBeLessThan(first.rows[2].id)
    expect(first.rows.map((r) => r.id)).toEqual([...first.rows.map((r) => r.id)].sort((a, b) => b - a))
  })
})
