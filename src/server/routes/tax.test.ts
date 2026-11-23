// The tax return API through the HTTP layer, on the worked example of core/scenario.fixture.ts (June - September 2026:
// sales at 21% and 9%, an intra-EU purchase with reverse charge, an intra-EU sale, bank payments). Nothing is filed
// when a scenario starts; the figures in the comments of that file are the ones asserted here.
import { beforeEach, describe, expect, it } from 'vitest'
import type { EntryDetail, GlResult } from '../../shared/types'
import { createApp } from '../app'
import { importBankTransactions } from '../core/bank'
import { getCompany } from '../core/company'
import { createInvoice } from '../core/documents'
import { postManualEntry } from '../core/ledger'
import { updateContact } from '../core/masterdata'
import { createProposal } from '../core/proposals'
import { bankLine, quarterScenario } from '../core/scenario.fixture'
import type { EcSalesRow, FiledTaxReturn } from '../core/taxreturn'
import { setSetting } from '../db'
import type { InvoiceIssue } from '../jurisdictions'
import { accountId, taxCodeId } from '../testing'
import type { IntegrityReport } from './ledger'
import type { CurrentTaxReturn, TaxPeriodRow, TaxReturnView } from './tax'

type Scenario = ReturnType<typeof quarterScenario>
type Filed = FiledTaxReturn & { warnings: InvoiceIssue[] }
type Failure = { error: { code: string; message: { nl: string; en: string }; details?: unknown } }
const Q2 = { from: '2026-04-01', to: '2026-06-30' }
const Q3 = { from: '2026-07-01', to: '2026-09-30' }
const Q4 = { from: '2026-10-01', to: '2026-12-31' }

let s: Scenario
let app: ReturnType<typeof createApp>
const read = async <T>(path: string, q: object = {}, status = 200): Promise<T> => {
  const res = await app.request(`/api${path}?${new URLSearchParams(q as Record<string, string>)}`, { headers: { host: 'localhost' } })
  expect(res.status, `${path} ${JSON.stringify(q)}`).toBe(status)
  return (await res.json()) as T
}
const send = async <T>(path: string, body: unknown, status: number): Promise<T> => {
  const res = await app.request(`/api${path}`, { method: 'POST', headers: { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const json = await res.json()
  expect(res.status, `${path} ${JSON.stringify(json)}`).toBe(status)
  return json as T
}
const code = async (r: Promise<Failure>) => (await r).error.code

beforeEach(() => {
  process.env.HELDER_TODAY = '2026-11-16'
  s = quarterScenario()
  app = createApp({ db: s.db })
})

describe('GET /current', () => {
  it('gives the running period with labelled boxes, what is to pay, the deadline and a clean checklist', async () => {
    process.env.HELDER_TODAY = '2026-09-28'
    const r = await read<CurrentTaxReturn>('/tax/current')
    expect(r).toMatchObject({
      jurisdiction: 'NL', ...Q3, due_date: '2026-10-31', days_left: 33, label: { nl: '3e kwartaal 2026', en: 'Q3 2026' },
      payable_cents: 235_00, raw_payable_cents: 236_37, outcome: { kind: 'payable', amount_cents: 235_00, label: { nl: 'Te betalen', en: 'To pay' } },
      unmapped_lines: 0, filed_at: null, ready: true,
    })
    expect(r.boxes.map((b) => b.code)).toEqual(['1a', '1b', '1c', '1d', '1e', '2a', '3a', '3b', '3c', '4a', '4b', '5a', '5b', 'total'])
    expect(r.boxes.every((b) => b.label.nl && b.label.en && b.section.nl && b.section.en)).toBe(true)
    expect(r.boxes.find((b) => b.code === '1a')).toMatchObject({ raw_base_cents: 1170_55, raw_tax_cents: 245_82, base_cents: 1171_00, tax_cents: 245_00 })
    expect(r.boxes.find((b) => b.code === 'total')).toMatchObject({ tax_cents: 235_00, query: null })
    expect(r.checklist.map((i) => [i.key, i.count, i.ok, i.href])).toEqual([
      ['bank_open', 0, true, '/bank?status=open'], ['draft_sales', 0, true, '/sales?status=draft'], ['draft_purchases', 0, true, '/purchases?tab=bills&status=draft'],
      ['proposals', 0, true, '/inbox'], ['unmapped_tax', 0, true, '/books?tab=journal'], ['eu_no_vat_id', 0, true, '/contacts'],
    ])
    expect(r.checklist.every((i) => i.label.nl && i.label.en)).toBe(true)
  })

  it('every box drills down to its journal lines', async () => {
    process.env.HELDER_TODAY = '2026-09-28'
    const r = await read<CurrentTaxReturn>('/tax/current')
    // sales and tax due are credits, purchases and deductible tax debits
    const sign: Record<string, [number, number]> = { '1a': [-1, -1], '1b': [-1, -1], '1e': [-1, -1], '3a': [-1, -1], '3b': [-1, -1], '4b': [1, -1], '5b': [1, 1] }
    expect(r.boxes.filter((b) => b.query).map((b) => b.code)).toEqual(Object.keys(sign))
    for (const b of r.boxes.filter((x) => x.query)) {
      const lines = await read<GlResult>('/ledger/lines', { ...b.query, limit: 0 })
      expect([lines.count, lines.total_cents], b.code).toEqual([b.lines, sign[b.code][0] * b.raw_base_cents + sign[b.code][1] * b.raw_tax_cents])
    }
  })

  it('counts what is still to do before filing', async () => {
    process.env.HELDER_TODAY = '2026-09-28'
    importBankTransactions(s.db, [
      { bank_account_id: s.bank, date: '2026-08-20', amount_cents: -45_00, description: 'Parkeren' },
      { bank_account_id: s.bank, date: '2026-06-28', amount_cents: -12_00, description: 'Van voor deze periode' },
      { bank_account_id: s.bank, date: '2026-10-02', amount_cents: -9_00, description: 'Na deze periode' },
    ])
    const draft = (kind: 'sale' | 'purchase', contact_id: number, issue_date: string, code: string) => createInvoice(s.db, { kind, contact_id, issue_date,
      lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(s.db, code) }] })
    draft('sale', s.customerNl, '2026-09-10', 'NL-S-21')
    draft('sale', s.customerNl, '2026-10-01', 'NL-S-21') // the next period
    draft('purchase', s.supplierNl, '2026-09-11', 'NL-P-21')
    draft('purchase', s.supplierNl, '2026-09-12', 'NL-P-21')
    createProposal(s.db, { kind: 'contact', title: { nl: 'Nieuwe klant', en: 'New customer' }, payload: { kind: 'customer', name: 'Lunchroom De Brug' }, engine: 'rules' })
    postManualEntry(s.db, { date: '2026-09-27', description: 'Btw zonder vak', lines: [
      { account_id: accountId(s.db, '1530'), debit_cents: 10_00, tax_code_id: taxCodeId(s.db, 'NL-P-21'), tax_kind: 'tax' },
      { account_id: accountId(s.db, '4599'), credit_cents: 10_00 },
    ] })
    updateContact(s.db, s.customerEu, { vat_id: null })

    const r = await read<CurrentTaxReturn>('/tax/current')
    expect(Object.fromEntries(r.checklist.map((i) => [i.key, i.count]))).toEqual({ bank_open: 2, draft_sales: 1, draft_purchases: 2, proposals: 1, unmapped_tax: 1, eu_no_vat_id: 1 })
    expect(r.checklist.some((i) => i.ok)).toBe(false)
    expect(r).toMatchObject({ ready: false, unmapped_lines: 1 })
    expect(await code(send('/tax/file', Q3, 409))).toBe('TAX_PERIOD_NOT_CONTIGUOUS') // Q2 comes first
  })

  it('a running quarter without postings is a nil return', async () => {
    expect(await read<CurrentTaxReturn>('/tax/current')).toMatchObject({
      ...Q4, due_date: '2027-01-31', days_left: 76, label: { nl: '4e kwartaal 2026', en: 'Q4 2026' }, payable_cents: 0,
      outcome: { kind: 'nil', amount_cents: 0 }, filed_at: null, ready: true,
    })
  })
})

describe('GET /return and /ec-sales', () => {
  it('computes any range; a quarter with more input tax is a refund', async () => {
    expect(await read<TaxReturnView>('/tax/return', Q2)).toMatchObject({
      ...Q2, due_date: '2026-07-31', payable_cents: -104_00, raw_payable_cents: -103_95, label: { nl: '2e kwartaal 2026', en: 'Q2 2026' },
      outcome: { kind: 'refund', amount_cents: 104_00, label: { nl: 'Terug te ontvangen', en: 'To receive' } },
    })
    expect((await read<TaxReturnView>('/tax/return', { from: '2026-07-01', to: '2026-07-31' })).label).toEqual({ nl: 'juli 2026', en: 'July 2026' })
    expect((await read<TaxReturnView>('/tax/return', { from: '2026-01-01', to: '2026-12-31' })).label).toEqual({ nl: '2026', en: '2026' })
    expect((await read<TaxReturnView>('/tax/return', { from: '2026-06-10', to: '2026-09-30' })).label).toEqual({ nl: '2026-06-10 t/m 2026-09-30', en: '2026-06-10 to 2026-09-30' })
  })

  it('lists the sales to businesses abroad per VAT id, equal to box 3b', async () => {
    const list = await read<{ rows: EcSalesRow[]; goods_cents: number; services_cents: number }>('/tax/ec-sales', Q3)
    expect(list).toEqual({ rows: [{ vat_id: 'BE0812345603', name: 'Brasserie Lumière BV', country: 'BE', goods_cents: 349_00, services_cents: 255_00 }], goods_cents: 349_00, services_cents: 255_00 })
    const box3b = (await read<TaxReturnView>('/tax/return', Q3)).boxes.find((b) => b.code === '3b')!
    expect(list.goods_cents + list.services_cents).toBe(box3b.raw_base_cents)
  })

  it('refuses bad query values with 400', async () => {
    const bad: object[] = [{}, { from: Q3.from }, { to: Q3.to }, { from: '2026-13-01', to: Q3.to }, { from: Q3.from, to: 'soon' }, { from: Q3.to, to: Q3.from }, { ...Q3, extra: 1 }]
    for (const path of ['/tax/return', '/tax/ec-sales'])
      for (const q of bad) {
        const body = await read<Failure>(path, q, 400)
        expect(['INVALID_INPUT', 'INVALID_PERIOD'], `${path} ${JSON.stringify(q)}`).toContain(body.error.code)
        expect(body.error.message.nl.length).toBeGreaterThan(0)
      }
  })
})

describe('POST /file, GET /periods and /returns', () => {
  it('lists what is to file oldest first, with deadlines and the figures in the books', async () => {
    expect(await read<TaxPeriodRow[]>('/tax/periods')).toEqual([
      { ...Q2, due_date: '2026-07-31', label: { nl: '2e kwartaal 2026', en: 'Q2 2026' }, days_left: -108, status: 'open', amount_cents: -104_00, outstanding_cents: -104_00, return_id: null, filed_at: null },
      { ...Q3, due_date: '2026-10-31', label: { nl: '3e kwartaal 2026', en: 'Q3 2026' }, days_left: -16, status: 'open', amount_cents: 235_00, outstanding_cents: 235_00, return_id: null, filed_at: null },
      { ...Q4, due_date: '2027-01-31', label: { nl: '4e kwartaal 2026', en: 'Q4 2026' }, days_left: 76, status: 'current', amount_cents: 0, outstanding_cents: 0, return_id: null, filed_at: null },
    ])
    expect(await read<FiledTaxReturn[]>('/tax/returns')).toEqual([])
  })

  it('files a period once, locks it, and keeps the books sound', async () => {
    const before = await read<TaxReturnView>('/tax/return', Q2)
    const filed = await send<Filed>('/tax/file', Q2, 201)
    expect(filed).toMatchObject({ ...Q2, due_date: '2026-07-31', payable_cents: -104_00, raw_payable_cents: -103_95, warnings: [] })
    expect(filed.boxes).toEqual(before.boxes.map(({ query: _q, ...b }) => b))
    expect(filed.sha256).toMatch(/^[0-9a-f]{64}$/)

    // a second filing of the same period is refused, and nothing can be booked in it any more
    expect(await code(send('/tax/file', Q2, 409))).toBe('TAX_PERIOD_NOT_CONTIGUOUS')
    const entry = (date: string) => ({ date, description: 'Huur', lines: [{ account_id: accountId(s.db, '4530'), debit_cents: 500_00 }, { account_id: accountId(s.db, '1000'), credit_cents: 500_00 }] })
    expect(await code(send('/ledger/entries', entry('2026-06-30'), 409))).toBe('PERIOD_LOCKED')
    await send('/ledger/entries', entry('2026-07-01'), 201)

    // the settlement entry: 126.00 input tax and 22.05 output tax to the settlement account, 0.05 rounded away
    const settlement = await read<EntryDetail>(`/ledger/entries/${filed.journal_entry_id}`)
    expect(settlement.entry).toMatchObject({ date: Q2.to, source_type: 'tax_return', source_id: filed.id })
    expect(settlement.lines.find((l) => l.account_code === '1590')).toMatchObject({ debit_cents: 104_00, credit_cents: 0 })
    expect(await read<FiledTaxReturn[]>('/tax/returns')).toEqual([{ ...filed, warnings: undefined }])
    expect((await read<IntegrityReport>('/ledger/integrity')).ok).toBe(true)

    // the return itself does not change by being filed
    expect(await read<TaxReturnView>('/tax/return', Q2)).toEqual(before)
    const rows = await read<TaxPeriodRow[]>('/tax/periods')
    expect(rows.map((r) => [r.label.en, r.status, r.amount_cents, r.outstanding_cents, r.return_id])).toEqual([
      ['Q3 2026', 'open', 235_00, 235_00, null], ['Q4 2026', 'current', 0, 0, null], ['Q2 2026', 'filed', -104_00, -104_00, filed.id],
    ])
    expect(rows[2].filed_at).toBe(filed.filed_at)

    // the refund arrives: nothing is outstanding on that return any more
    bankLine(s.db, s.bank, '2026-11-10', 104_00, [{ type: 'account', account_id: accountId(s.db, '1590'), amount_cents: 104_00 }])
    expect((await read<TaxPeriodRow[]>('/tax/periods'))[2]).toMatchObject({ status: 'filed', amount_cents: -104_00, outstanding_cents: 0 })
    expect((await read<IntegrityReport>('/ledger/integrity')).ok).toBe(true)
  })

  it('files up to the running period with a warning, and nothing beyond it', async () => {
    await send('/tax/file', Q2, 201)
    expect(await send<Filed>('/tax/file', Q3, 201)).toMatchObject({ payable_cents: 235_00, raw_payable_cents: 236_37, warnings: [] })
    const q4 = await send<Filed>('/tax/file', Q4, 201)
    expect(q4.warnings.map((w) => w.code)).toEqual(['PERIOD_NOT_ELAPSED'])
    expect(q4.journal_entry_id).toBeNull() // a nil return has nothing to settle
    expect(await read<CurrentTaxReturn>('/tax/current')).toMatchObject({ ...Q4, filed_at: q4.filed_at })
    expect(await code(send('/tax/file', { from: '2027-01-01', to: '2027-03-31' }, 422))).toBe('TAX_PERIOD_IN_FUTURE')
    expect((await read<TaxPeriodRow[]>('/tax/periods')).map((r) => [r.label.en, r.status])).toEqual([['Q4 2026', 'filed'], ['Q3 2026', 'filed'], ['Q2 2026', 'filed']])
    expect((await read<IntegrityReport>('/ledger/integrity')).ok).toBe(true)
  })

  it('refuses a range that is not a period of the filing frequency, and bad input', async () => {
    for (const range of [{ from: '2026-04-01', to: '2026-05-31' }, { from: '2026-05-01', to: '2026-06-30' }, { from: '2026-04-01', to: '2026-09-30' }, { from: '2026-06-30', to: '2026-04-01' }]) {
      const body = await send<Failure>('/tax/file', range, 422)
      expect(body.error.code, JSON.stringify(range)).toBe('NOT_A_TAX_PERIOD')
      expect(body.error.message.nl).toContain('t/m')
    }
    expect((await send<Failure>('/tax/file', { from: '2026-04-01', to: '2026-05-31' }, 422)).error.details).toEqual(Q2)
    for (const body of [{}, { from: Q2.from }, { ...Q2, to: '30-06-2026' }, { ...Q2, origin: 'seed' }, 'Q2']) expect(await code(send('/tax/file', body, 400)), JSON.stringify(body)).toBe('INVALID_INPUT')
    const res = await app.request('/api/tax/file', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(Q2) })
    expect(res.status).toBe(403)
    expect(await read<FiledTaxReturn[]>('/tax/returns')).toEqual([])
  })

  it('after a change of filing frequency the next period starts where the last return ended', async () => {
    const frequency = (vat_period: 'month' | 'quarter') => setSetting(s.db, 'company', { ...getCompany(s.db), vat_period })
    frequency('month')
    await send('/tax/file', { from: '2026-06-01', to: '2026-06-30' }, 201)
    await send('/tax/file', { from: '2026-07-01', to: '2026-07-31' }, 201)
    frequency('quarter')
    const rest = { from: '2026-08-01', to: '2026-09-30' }
    expect((await read<TaxPeriodRow[]>('/tax/periods'))[0]).toMatchObject({ ...rest, status: 'open', label: { nl: '2026-08-01 t/m 2026-09-30' } })
    expect((await send<Failure>('/tax/file', Q3, 422)).error.details).toEqual(rest)
    expect(await send<Filed>('/tax/file', rest, 201)).toMatchObject(rest)
    expect((await read<IntegrityReport>('/ledger/integrity')).ok).toBe(true)
  })
})
