// The whole backend on the demo company: every GET endpoint answers, the modules agree on the numbers, the planted
// stories are found, the inbox / bank / autopilot flows keep the books sound, and the HTTP surface refuses what it must.
// One seeded in-memory database (as of 2026-11-16) is shared by the first block; its tests run in order and the later
// ones change it. The security block uses small databases of its own.
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AiSettings, ApiError, Counts, GlQuery, GlResult, Item, Meta } from '../shared/types'
import { documentQueueIdle } from './ai/pipeline'
import { createApp } from './app'
import { initCompany } from './core/company'
import { all, get, openDb, setSetting, type DB } from './db'
import { validateUbl } from './einvoice/ubl'
import type { ItemDemand } from './insights/demandInput'
import { insights as allInsights, type Insight } from './insights/detectors'
import type { Kpis } from './insights/kpis'
import type { ApproveAllResult, CommandResponse, DocumentView, ProposalView } from './routes/ai'
import type { BankAccountRow, BankTxList } from './routes/bank'
import type { CashView } from './routes/forecast'
import type { Overview } from './routes/insights'
import type { InvoiceList, InvoiceView } from './routes/invoices'
import type { AccountRow, AgedReport, BalanceSheetReport, Drill, IntegrityReport, PnlReport, TrialBalanceReport } from './routes/ledger'
import type { CurrentTaxReturn, TaxPeriodRow } from './routes/tax'
import { seedDemo, seedInboxReady, seedStories } from './seed'
import { TEST_COMPANY, testDb } from './testing'

const AS_OF = '2026-11-16'
const HOST = { host: 'localhost' }
const JSON_HEADERS = { ...HOST, 'x-helder': '1', 'content-type': 'application/json' }
const AI_OFF: AiSettings = { enabled: false, base_url: 'http://127.0.0.1:9', model: null, timeout_ms: 0 }
type App = ReturnType<typeof createApp>

const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((t) => [t.name, get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM "${t.name}"`)!.n]))

/** Every route of the app once, as Hono registered it (the catch-alls left out). */
const routesOf = (app: App) => [...new Map(app.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/') && !r.path.includes('*')).map((r) => [`${r.method} ${r.path}`, r])).values()]

function client(app: App) {
  const read = async <T>(path: string, status = 200): Promise<T> => {
    const res = await app.request(`/api${path}`, { headers: HOST })
    const body = await res.json()
    expect(res.status, `GET ${path} ${JSON.stringify(body).slice(0, 300)}`).toBe(status)
    return body as T
  }
  const send = async <T>(method: string, path: string, body?: unknown, status = 200): Promise<T> => {
    const res = await app.request(`/api${path}`, { method, headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
    const json = await res.json()
    expect(res.status, `${method} ${path} ${JSON.stringify(json).slice(0, 300)}`).toBe(status)
    return json as T
  }
  /** The universal drill-down: how many journal lines a query selects and what they add up to (debit-positive). */
  const lines = (q: GlQuery) => read<GlResult>(`/ledger/lines?limit=0&${new URLSearchParams(q as Record<string, string>)}`)
  return { read, send, lines }
}

describe('the demo company through the API', () => {
  let db: DB
  let app: App
  let api: ReturnType<typeof client>
  let saleId: number // a posted sales invoice that can go out as an e-invoice
  let stockItemId: number

  beforeAll(async () => {
    vi.stubEnv('HELDER_TODAY', AS_OF)
    db = openDb(':memory:')
    seedDemo(db, AS_OF)
    await seedInboxReady(db)
    setSetting(db, 'ai', AI_OFF) // rules only: no test here may depend on a daemon
    app = createApp({ db })
    api = client(app)
    stockItemId = (await api.read<Item[]>('/items?kind=stock'))[0].id
    for (const row of (await api.read<InvoiceList>('/invoices?kind=sale&status=posted')).rows.slice(0, 50)) {
      if ((await app.request(`/api/invoices/${row.id}/ubl`, { headers: HOST })).status !== 200) continue
      saleId = row.id
      break
    }
  }, 120_000)
  afterAll(() => vi.unstubAllEnvs())

  const integrity = async () => {
    const report = await api.read<IntegrityReport>('/ledger/integrity')
    expect(report.checks.filter((c) => !c.ok)).toEqual([])
    expect(report.ok).toBe(true)
  }

  it('answers every GET endpoint with 200 and a body that holds something', async () => {
    const Q3 = 'from=2026-07-01&to=2026-09-30'
    // one request per GET route; a route that is added without a line here fails the test
    const urls: Record<string, string> = {
      '/api/health': '/health',
      '/api/contacts': '/contacts', '/api/contacts/:id': '/contacts/1', '/api/contacts/:id/knowledge': '/contacts/1/knowledge',
      '/api/items': '/items', '/api/items/:id': `/items/${stockItemId}`,
      '/api/invoices': '/invoices?kind=sale&status=draft', '/api/invoices/defaults': '/invoices/defaults?kind=sale&contact_id=1',
      '/api/invoices/:id': `/invoices/${saleId}`, '/api/invoices/:id/ubl': `/invoices/${saleId}/ubl`,
      '/api/purchase-orders': '/purchase-orders', '/api/purchase-orders/on-order': '/purchase-orders/on-order', '/api/purchase-orders/:id': '/purchase-orders/1',
      '/api/bank/accounts': '/bank/accounts', '/api/bank/transactions': '/bank/transactions?status=open', '/api/bank/transactions/:id': '/bank/transactions/1',
      '/api/bank/transactions/:id/options': '/bank/transactions/1/options',
      '/api/ledger/lines': '/ledger/lines?limit=5', '/api/ledger/entries': '/ledger/entries', '/api/ledger/entries/:id': '/ledger/entries/1', '/api/ledger/accounts': '/ledger/accounts',
      '/api/ledger/reports/trial-balance': '/ledger/reports/trial-balance', '/api/ledger/reports/profit-loss': '/ledger/reports/profit-loss',
      '/api/ledger/reports/balance-sheet': '/ledger/reports/balance-sheet', '/api/ledger/reports/aged': '/ledger/reports/aged?kind=sale',
      '/api/ledger/integrity': '/ledger/integrity', '/api/ledger/audit': '/ledger/audit',
      '/api/tax/current': '/tax/current', '/api/tax/return': `/tax/return?${Q3}`, '/api/tax/periods': '/tax/periods', '/api/tax/returns': '/tax/returns', '/api/tax/ec-sales': `/tax/ec-sales?${Q3}`,
      '/api/ai/documents': '/ai/documents', '/api/ai/documents/:id': '/ai/documents/1', '/api/ai/documents/:id/file': '/ai/documents/1/file',
      '/api/ai/proposals': '/ai/proposals', '/api/ai/proposals/:id': '/ai/proposals/1', '/api/ai/status': '/ai/status',
      '/api/insights/counts': '/insights/counts', '/api/insights/kpis': '/insights/kpis', '/api/insights/insights': '/insights/insights', '/api/insights/overview': '/insights/overview',
      '/api/insights/briefing': '/insights/briefing?lang=nl',
      '/api/forecast/scenarios': '/forecast/scenarios', '/api/forecast/cash': '/forecast/cash', '/api/forecast/demand': '/forecast/demand', '/api/forecast/demand/:itemId': `/forecast/demand/${stockItemId}`,
      '/api/settings/meta': '/settings/meta', '/api/settings/company': '/settings/company', '/api/settings/ai': '/settings/ai', '/api/settings/ai/status': '/settings/ai/status',
      '/api/settings/autopilot': '/settings/autopilot', '/api/settings/bank-accounts': '/settings/bank-accounts', '/api/settings/fx': '/settings/fx',
    }
    const gets = routesOf(app).filter((r) => r.method === 'GET').map((r) => r.path)
    expect(gets.filter((p) => !(p in urls)), 'GET routes without a smoke request').toEqual([])
    expect(Object.keys(urls).filter((p) => !gets.includes(p)), 'smoke requests for routes that no longer exist').toEqual([])
    expect(saleId).toBeGreaterThan(0)

    const before = rowCounts(db)
    for (const [route, url] of Object.entries(urls)) {
      const res = await app.request(`/api${url}`, { headers: HOST })
      const text = await res.text()
      expect(res.status, `${route}: ${text.slice(0, 300)}`).toBe(200)
      if (!res.headers.get('content-type')?.includes('json')) {
        expect(text.length, route).toBeGreaterThan(100) // the e-invoice and the original file
        continue
      }
      const body = JSON.parse(text)
      expect(body.error, route).toBeUndefined()
      const list = Array.isArray(body) ? body : Array.isArray(body.rows) ? body.rows : null
      if (list) expect(list.length, `${route} is empty`).toBeGreaterThan(0)
      else expect(Object.keys(body).length, route).toBeGreaterThan(0)
    }
    expect(rowCounts(db), 'a read wrote something').toEqual(before)

    // a few bodies by name, so "something" is also the right thing
    const meta = await api.read<Meta>('/settings/meta')
    expect(meta).toMatchObject({ today: AS_OF, company: { name: 'De Zevende Boon Koffiebranders B.V.' }, ai: { engine: 'rules' } })
    expect(meta.accounts.length).toBeGreaterThan(30)
    expect(meta.tax_codes.length).toBeGreaterThan(5)
    expect((await api.read<{ text: string; engine: string }>('/insights/briefing?lang=en')).text.length).toBeGreaterThan(20)
    expect((await api.read<ItemDemand>(`/forecast/demand/${stockItemId}`)).item.id).toBe(stockItemId)
  })

  it('the Overzicht figures are the figures of the reports', async () => {
    const { kpis, counts, tax } = await api.read<Overview>('/insights/overview')
    expect(kpis).toEqual(await api.read<Kpis>('/insights/kpis'))
    expect(kpis).toMatchObject({ as_of: AS_OF, from: '2026-11-01' })
    const pnl = await api.read<PnlReport>(`/ledger/reports/profit-loss?from=${kpis.from}&to=${kpis.as_of}`)
    const bs = await api.read<BalanceSheetReport>('/ledger/reports/balance-sheet')
    const due = await api.read<AgedReport>('/ledger/reports/aged?kind=sale')
    const owed = await api.read<AgedReport>('/ledger/reports/aged?kind=purchase')
    expect({
      revenue: kpis.revenue.value_cents, gross_margin: kpis.gross_margin.value_cents, operating_costs: kpis.operating_costs.value_cents, result: kpis.result.value_cents,
      cash: kpis.cash.value_cents, stock: kpis.stock.value_cents, receivables: kpis.receivables.value_cents, payables: kpis.payables.value_cents,
      overdue_in: kpis.receivables.overdue_cents, overdue_out: kpis.payables.overdue_cents,
    }).toEqual({
      revenue: pnl.revenue_cents, gross_margin: pnl.gross_margin_cents, operating_costs: pnl.operating_costs_cents, result: pnl.net_result_cents,
      cash: bs.groups.cash, stock: bs.groups.inventory, receivables: due.total.total_cents, payables: owed.total.total_cents,
      overdue_in: due.total.total_cents - due.total.current_cents, overdue_out: owed.total.total_cents - owed.total.current_cents,
    })
    expect(kpis.revenue.value_cents).toBeGreaterThan(10_000_00)
    expect(kpis.charts.aged_receivables).toEqual({ ...due.total, sign: undefined, query: undefined })
    expect(bs.assets_cents).toBe(bs.liabilities_cents + bs.equity_cents)

    // the counts are what the lists behind the badges hold
    expect(counts).toEqual(await api.read<Counts>('/insights/counts'))
    const overdue = await api.read<InvoiceList>('/invoices?kind=sale&overdue=true')
    expect({
      proposals: counts.proposals, bank_open: counts.bank_open, drafts: counts.drafts, overdue_receivables: counts.overdue_receivables, reorder: counts.reorder,
    }).toEqual({
      proposals: (await api.read<ProposalView[]>('/ai/proposals?status=pending')).length,
      bank_open: (await api.read<BankTxList>('/bank/transactions?status=open')).header.open,
      drafts: (await api.read<InvoiceList>('/invoices?status=draft')).totals.count,
      overdue_receivables: overdue.totals.count,
      reorder: (await api.read<ItemDemand[]>('/forecast/demand')).filter((d) => d.reorder).length,
    })
    expect(overdue.totals.open_cents).toBe(kpis.receivables.overdue_cents)
    for (const n of [counts.proposals, counts.bank_open, counts.drafts, counts.overdue_receivables, counts.reorder]) expect(n).toBeGreaterThan(0)

    // the cash forecast starts from the money in the bank
    const cash = await api.read<CashView>('/forecast/cash')
    const accounts = await api.read<BankAccountRow[]>('/bank/accounts')
    expect(cash.opening_cash_cents).toBe(accounts.reduce((s, a) => s + a.balance_cents, 0))
    expect(cash.opening_cash_cents).toBe(bs.groups.cash)
    expect(cash).toMatchObject({ as_of: AS_OF, quality: { level: 'good' } })
    expect([cash.weeks.length, cash.months.length]).toEqual([13, 12])

    // the tax card, the tax screen and the period list tell one story
    const current = await api.read<CurrentTaxReturn>('/tax/current')
    const running = (await api.read<TaxPeriodRow[]>('/tax/periods')).find((p) => p.status === 'current')!
    expect([running.from, running.to, running.amount_cents]).toEqual([current.from, current.to, current.payable_cents])
    expect(tax).toMatchObject({ from: current.from, to: current.to, amount_cents: current.payable_cents })
    expect(current.checklist.find((c) => c.key === 'proposals')!.count).toBe(counts.proposals)
  })

  it('the running tax return is the ledger lines of each box', async () => {
    const current = await api.read<CurrentTaxReturn>('/tax/current')
    expect([current.from, current.to, current.unmapped_lines]).toEqual(['2026-10-01', '2026-12-31', 0])
    // [base, tax] sign of a box against the debit-positive ledger (as in routes/tax.test.ts)
    const sign: Record<string, [number, number]> = { '1a': [-1, -1], '1b': [-1, -1], '1e': [-1, -1], '3a': [-1, -1], '3b': [-1, -1], '4b': [1, -1], '5b': [1, 1] }
    const boxes = current.boxes.filter((b) => b.query)
    expect(boxes.length).toBeGreaterThanOrEqual(5)
    for (const b of boxes) {
      const got = await api.lines(b.query!)
      expect(sign[b.code], `box ${b.code} has no sign rule in this test`).toBeDefined()
      expect([got.count, got.total_cents], `box ${b.code}`).toEqual([b.lines, sign[b.code][0] * b.raw_base_cents + sign[b.code][1] * b.raw_tax_cents])
    }
    expect(current.boxes.filter((b) => !b.query && (b.lines || b.raw_base_cents || b.raw_tax_cents)).map((b) => b.code).every((code) => code.startsWith('5'))).toBe(true) // only totals have no lines of their own
  })

  it('every drill-down of the reports, the KPIs and the insights adds up to the figure it explains', async () => {
    const proves = async (d: Drill, amount: number, what: string) => expect((await api.lines(d.query)).total_cents, what).toBe(d.sign * amount + 0) // + 0: never -0

    const tb = await api.read<TrialBalanceReport>('/ledger/reports/trial-balance')
    expect(tb.debit_cents).toBe(tb.credit_cents)
    for (const r of tb.rows) expect((await api.lines(r.query)).total_cents, `trial balance ${r.code}`).toBe(r.debit_cents - r.credit_cents)
    for (const a of await api.read<AccountRow[]>('/ledger/accounts')) expect((await api.lines(a.query)).total_cents, `account ${a.code}`).toBe(a.balance_cents)

    const pnl = await api.read<PnlReport>('/ledger/reports/profit-loss')
    expect(pnl.sections.length).toBe(7)
    for (const s of pnl.sections) {
      await proves(s, s.amount_cents, `p&l ${s.grp}`)
      expect(s.accounts.reduce((sum, a) => sum + a.amount_cents, 0), `p&l ${s.grp} accounts`).toBe(s.amount_cents)
      for (const a of s.accounts) await proves(a, a.amount_cents, `p&l ${a.code}`)
    }

    const bs = await api.read<BalanceSheetReport>('/ledger/reports/balance-sheet')
    for (const s of bs.sections) {
      if (s.drill) await proves(s.drill, s.amount_cents, `balance sheet ${s.grp}`)
      expect(s.rows.reduce((sum, r) => sum + r.amount_cents, 0), `balance sheet ${s.grp} rows`).toBe(s.amount_cents)
      for (const r of s.rows) await proves(r, r.amount_cents, `balance sheet ${r.code ?? r.name_en}`)
    }

    for (const kind of ['sale', 'purchase']) {
      const aged = await api.read<AgedReport>(`/ledger/reports/aged?kind=${kind}`)
      await proves(aged.total, aged.total.total_cents, `aged ${kind}`)
      expect(aged.contacts.reduce((sum, c) => sum + c.total_cents, 0)).toBe(aged.total.total_cents)
      for (const c of aged.contacts) await proves(c, c.total_cents, `aged ${kind} ${c.contact_name}`)
    }

    const k = await api.read<Kpis>('/insights/kpis')
    const tiles = [k.revenue, k.gross_margin, k.operating_costs, k.result, k.cash, k.receivables, k.payables, k.stock]
    expect(tiles.filter((t) => t.drill).map((t) => t.key).sort()).toEqual(['cash', 'payables', 'receivables', 'revenue', 'stock'])
    for (const t of tiles) {
      if (t.drill) expect(Math.abs((await api.lines(t.drill)).total_cents), `kpi ${t.key}`).toBe(Math.abs(t.value_cents))
      for (const term of t.why.terms) if (term.drill) expect(Math.abs((await api.lines(term.drill)).total_cents), `kpi ${t.key} term ${term.key}`).toBe(Math.abs(term.value))
    }
    for (const slice of [...k.charts.revenue_by_group, ...k.charts.top_customers])
      if (slice.drill) expect(-(await api.lines(slice.drill)).total_cents, `slice ${slice.key}`).toBe(slice.value_cents)

    // insights: a drill always selects lines; the profit behind the tax estimate is the profit of the P&L
    const drilled = allInsights(db, Infinity).filter((i) => i.drill)
    expect(drilled.length).toBeGreaterThan(0)
    for (const i of drilled) expect((await api.lines(i.drill!)).count, i.key).toBeGreaterThan(0)
    const profitTax = drilled.find((i) => i.key.startsWith('profit-tax:'))!
    const year = await api.read<PnlReport>(`/ledger/reports/profit-loss?from=${profitTax.drill!.from}&to=${profitTax.drill!.to}`)
    expect(-(await api.lines(profitTax.drill!)).total_cents).toBe(year.net_result_cents)
  })

  it('finds the stories the seed planted', async () => {
    // the stories are checked on what the home screen gets: its eight, at most two of a kind, in under half a second
    const start = performance.now()
    const shown = (await api.read<Overview>('/insights/overview')).insights
    expect(performance.now() - start).toBeLessThan(500)
    expect(shown).toEqual(await api.read<Insight[]>('/insights/insights'))
    expect(shown.length).toBeLessThanOrEqual(8)
    const kinds = shown.map((i) => i.key.split(':')[0])
    for (const k of kinds) expect(kinds.filter((x) => x === k).length, k).toBeLessThanOrEqual(2)
    expect(await api.read<Insight[]>('/insights/insights?all=1')).toEqual(JSON.parse(JSON.stringify(allInsights(db, Infinity)))) // nothing is lost: the rest is one parameter away
    expect(allInsights(db, Infinity).length).toBeGreaterThan(shown.length)
    const contact = (name: string) => get<{ id: number }>(db, 'SELECT id FROM contacts WHERE name = ?', name)!.id
    const item = (sku: string) => get<{ id: number }>(db, 'SELECT id FROM items WHERE sku = ?', sku)!.id
    const keys = shown.map((i) => i.key)
    for (const s of seedStories) {
      const about = (prefix: string) => shown.filter((i) => i.key.startsWith(prefix) && i.title.nl.includes(s.contact!))
      switch (s.key) {
        case 'price_increase': expect(about('price:'), s.key).toHaveLength(1); break
        case 'unusual_cost': expect(about('unusual:'), s.key).toHaveLength(1); break
        case 'slow_payer': expect(keys, s.key).toContain(`slow-payer:${contact(s.contact!)}`); break
        case 'missing_subscription': expect(keys, s.key).toContain(`missing:${contact(s.contact!)}`); break
        case 'margin_erosion': expect(s.skus.filter((sku) => keys.includes(`margin:${item(sku)}`)).length, s.key).toBeGreaterThan(0); break
        case 'run_out': { // one insight for all of them, by name
          const names = s.skus.map((sku) => get<{ name_nl: string }>(db, 'SELECT name_nl FROM items WHERE sku = ?', sku)!.name_nl)
          const group = shown.find((i) => i.key === 'stockouts')!
          expect(names.filter((n) => group.body.nl.includes(n)).length, s.key).toBeGreaterThanOrEqual(3)
          expect(keys.filter((k) => k.startsWith('stockout:')), s.key).toEqual([])
          break
        }
        case 'slow_mover': expect(keys, s.key).toContain(`slow-stock:${item(s.skus[0])}`); break
        case 'bad_debt': { // no insight of its own: it is the oldest debt in the overdue insight and in the ageing report
          expect(shown.find((i) => i.key === 'overdue-receivables')!.body.nl, s.key).toContain(s.contact!)
          const aged = await api.read<AgedReport>('/ledger/reports/aged?kind=sale')
          expect(aged.contacts.find((c) => c.contact_name === s.contact)!.days_90_plus_cents, s.key).toBeGreaterThan(0)
          break
        }
        case 'duplicate_bill': { // waits in the inbox as a proposal that is not 'sure' (the detector only looks at posted bills)
          const p = (await api.read<ProposalView[]>('/ai/proposals?status=pending')).find((x) => x.dedupe_key === 'seed:duplicate-bill')!
          expect(p.title.nl, s.key).toContain(s.contact!)
          expect(p.certainty, s.key).not.toBe('sure')
          break
        }
        default: expect.fail(`seed story ${s.key} is not checked by the smoke test`)
      }
    }
  })

  it('answers "omzet deze maand" with the revenue of the profit-and-loss account', async () => {
    const before = rowCounts(db)
    const out = await api.send<CommandResponse>('POST', '/ai/command', { text: 'omzet deze maand' })
    if (out.kind !== 'answer') throw new Error(`expected an answer, got ${out.kind}`)
    expect([out.metric, out.from, out.engine]).toEqual(['revenue', '2026-11-01', 'rules'])
    const pnl = await api.read<PnlReport>(`/ledger/reports/profit-loss?from=${out.from}&to=${out.to}`)
    expect(out.value).toBe(pnl.revenue_cents)
    expect(out.value).toBe((await api.read<Kpis>('/insights/kpis')).revenue.value_cents) // nothing is dated after today
    expect('gl' in out.drill && -(await api.lines(out.drill.gl)).total_cents).toBe(out.value)
    expect(rowCounts(db)).toEqual(before)
  })

  it('exports a posted sales invoice as a valid e-invoice in both profiles', async () => {
    for (const profile of ['peppol', 'nlcius']) {
      const res = await app.request(`/api/invoices/${saleId}/ubl?profile=${profile}`, { headers: HOST })
      expect([res.status, res.headers.get('content-type')]).toEqual([200, 'application/xml; charset=utf-8'])
      const xml = await res.text()
      expect(validateUbl(xml), profile).toEqual([])
      expect(xml).toContain((await api.read<InvoiceView>(`/invoices/${saleId}`)).invoice.number)
    }
  })

  // ---- from here on the tests change the books

  it('the inbox holds the seeded proposals; the clean bill was accepted at once, and posting it keeps the books sound', async () => {
    const pending = await api.read<ProposalView[]>('/ai/proposals?status=pending')
    const read = pending.filter((p) => p.document)
    expect(pending).toHaveLength(4)
    expect(read.map((p) => `${p.kind}/${p.certainty}`).sort()).toEqual(['bill/check', 'bill/unsure', 'invoice/sure'])
    expect(pending.every((p) => p.engine === 'rules' && p.title.nl && p.title.en && p.consequence.nl)).toBe(true)
    const documents = await api.read<DocumentView[]>('/ai/documents')
    expect(documents.map((d) => [d.status, d.progress.state, d.proposal_id != null])).toEqual(Array(4).fill(['processed', 'done', true]))

    const [approved] = await api.read<ProposalView[]>('/ai/proposals?status=approved')
    const clean = approved
    expect(approved).toMatchObject({ kind: 'bill', certainty: 'sure', status: 'approved', result_type: 'invoice' })
    expect(approved.evidence.some((e) => e.field === 'auto')).toBe(true)
    expect(get<{ actor: string }>(db, "SELECT actor FROM audit_log WHERE action = 'proposal.approve' AND entity_id = ?", approved.id)?.actor).toBe('autopilot')
    const draft = await api.read<InvoiceView>(`/invoices/${approved.result_id}`)
    expect(draft).toMatchObject({ invoice: { kind: 'purchase', status: 'draft' }, source_document: { id: clean.document_id }, prepared_by: { proposal_id: clean.id } })
    expect(draft.issues.filter((i) => i.severity === 'error')).toEqual([])
    const entries = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n
    const posted = await api.send<InvoiceView>('POST', `/invoices/${approved.result_id}/post`)
    expect(posted.invoice.status).toBe('posted')
    expect(posted.journal_entry_id).toBeGreaterThan(0)
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n).toBe(entries + 1)
    expect(await api.read<ProposalView[]>('/ai/proposals?status=pending')).toHaveLength(4)
    await integrity()
  })

  it('the matcher and autopilot prepare the routine work once; approving every sure bank match keeps the books sound', async () => {
    const open = (await api.read<BankTxList>('/bank/transactions?status=open&limit=500')).rows.map((r) => r.id)
    expect(open.length).toBeGreaterThan(40)
    const matched = await api.send<{ proposals: number; auto_booked: number }>('POST', '/bank/match', {})
    expect(matched.proposals).toBeGreaterThan(20)
    expect(matched.auto_booked).toBe(0) // auto-booking is off unless the owner switches it on
    const first = await api.send<{ created: number; bank_match: number; purchase_order: number; reminder: number }>('POST', '/insights/autopilot/run')
    expect(first.bank_match).toBe(0) // the matcher just ran
    expect(first.purchase_order).toBeGreaterThan(0)
    expect(first.reminder).toBeGreaterThan(0)
    expect(await api.send('POST', '/insights/autopilot/run')).toMatchObject({ created: 0, superseded: 0 })

    const pending = await api.read<ProposalView[]>('/ai/proposals?status=pending')
    expect((await api.read<Counts>('/insights/counts')).proposals).toBe(pending.length)
    const matches = pending.filter((p) => p.kind === 'bank_match')
    expect(matches).toHaveLength(matched.proposals)
    expect(matches.every((p) => open.includes(p.bank_tx_id!))).toBe(true)
    expect(new Set(matches.map((p) => p.bank_tx_id)).size).toBe(matches.length)
    const sure = matches.filter((p) => p.certainty === 'sure')
    expect(sure.length).toBeGreaterThan(10)

    const entries = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n
    const done = await api.send<ApproveAllResult>('POST', '/ai/proposals/approve-all', { kind: 'bank_match' })
    expect(done.approved.map((p) => p.id).sort()).toEqual(sure.map((p) => p.id).sort())
    expect(done.skipped).toHaveLength(matches.length - sure.length)
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n).toBe(entries + sure.length)
    const after = await api.read<BankTxList>('/bank/transactions?status=open&limit=500')
    expect(after.header.open).toBe(open.length - sure.length)
    expect((await api.read<Counts>('/insights/counts')).bank_open).toBe(after.header.open)
    const others = (kind: string, list: ProposalView[]) => list.filter((p) => p.kind === kind).length
    const left = await api.read<ProposalView[]>('/ai/proposals?status=pending')
    for (const kind of ['bill', 'invoice', 'purchase_order', 'reminder']) expect(others(kind, left), kind).toBe(others(kind, pending)) // approve-all took only what it was asked for
    await integrity()
    // the bank account of the books still is the cash the forecast starts from
    expect((await api.read<CashView>('/forecast/cash')).opening_cash_cents).toBe((await api.read<BalanceSheetReport>('/ledger/reports/balance-sheet')).groups.cash)
  })

  it('reset-demo builds the same demo company again in the open database', async () => {
    await api.send('POST', '/settings/reset-demo', {}, 400) // not without { confirm: true }
    const meta = await api.send<Meta>('POST', '/settings/reset-demo', { confirm: true })
    expect(meta).toMatchObject({ today: AS_OF, company: { name: 'De Zevende Boon Koffiebranders B.V.' } })
    await seedInboxReady(db)
    setSetting(db, 'ai', AI_OFF)
    expect(await api.read<ProposalView[]>('/ai/proposals?status=pending')).toHaveLength(4)
    expect(await api.read<ProposalView[]>('/ai/proposals?status=approved')).toHaveLength(1) // the small clean bill, by autopilot
    expect((await api.read<Counts>('/insights/counts')).bank_open).toBeGreaterThan(40)
    await integrity()
  }, 120_000)
})

describe('the HTTP surface refuses what it must', () => {
  const setup = () => {
    const f = testDb()
    setSetting(f.db, 'ai', AI_OFF)
    const app = createApp({ db: f.db })
    return { ...f, app, ...client(app) }
  }
  const errorOf = async (res: Response) => ((await res.json()) as ApiError).error

  it('answers only this machine: a foreign Host or Origin gets 403 on every route', async () => {
    const { app } = setup()
    for (const host of ['evil.example', 'localhost.evil.example', '127.0.0.1.evil.example', 'evil.example:4680', '192.168.1.10:4680', ''])
      for (const path of ['/api/health', '/api/contacts', '/api/settings/meta', '/api/ai/documents/1/file', '/api/nothing-here'])
        expect([(await app.request(path, { headers: { host } })).status, host, path]).toEqual([403, host, path])
    for (const origin of ['https://evil.example', 'http://localhost.evil.example', 'http://evil.example:4680', 'null', 'file://'])
      expect([(await app.request('/api/contacts', { headers: { ...HOST, origin } })).status, origin]).toEqual([403, origin])
    for (const origin of ['http://localhost:5173', 'http://127.0.0.1:4680'])
      expect((await app.request('/api/contacts', { headers: { ...HOST, origin } })).status).toBe(200)
    const res = await app.request('/api/contacts', { headers: { ...HOST, origin: 'https://evil.example' } })
    expect(res.headers.get('access-control-allow-origin')).toBeNull() // no CORS grant, so the custom header can never be sent cross-site
    expect((await errorOf(res)).code).toBe('FORBIDDEN')
  })

  it('refuses every mutation without the X-Helder header, and with it from a foreign Origin', async () => {
    const { app, db } = setup()
    const before = rowCounts(db)
    const mutations = routesOf(app).filter((r) => !['GET', 'HEAD', 'OPTIONS'].includes(r.method))
    expect(mutations.length).toBeGreaterThan(35)
    for (const r of mutations) {
      const path = r.path.replace(/:\w+/g, '1')
      const body = JSON.stringify({ confirm: true })
      const plain = await app.request(path, { method: r.method, headers: { ...HOST, 'content-type': 'application/json' }, body })
      expect([plain.status, (await errorOf(plain)).code], `${r.method} ${r.path}`).toEqual([403, 'FORBIDDEN'])
      const foreign = await app.request(path, { method: r.method, headers: { ...JSON_HEADERS, origin: 'https://evil.example' }, body })
      expect(foreign.status, `${r.method} ${r.path} with a foreign origin`).toBe(403)
      const form = await app.request(path, { method: r.method, headers: { ...HOST, 'content-type': 'text/plain' }, body }) // what a cross-site form can send
      expect(form.status, `${r.method} ${r.path} as a simple request`).toBe(403)
    }
    expect(rowCounts(db)).toEqual(before)
  })

  it('caps uploads: 15 MB per document, 120 MB per drop, 5 MB per bank file', async () => {
    const { app, db } = setup()
    const upload = (path: string, field: string, file: File, headers: Record<string, string> = {}) => {
      const form = new FormData()
      form.append(field, file)
      return app.request(`/api${path}`, { method: 'POST', headers: { ...HOST, 'x-helder': '1', ...headers }, body: form })
    }
    const big = await upload('/ai/documents', 'files', new File([new Uint8Array(15 * 1024 * 1024 + 1)], 'groot.pdf'))
    expect([big.status, (await errorOf(big)).code]).toEqual([400, 'FILE_TOO_LARGE'])
    const huge = await app.request('/api/ai/documents', { method: 'POST', headers: { ...HOST, 'x-helder': '1', 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(121 * 1024 * 1024) }, body: 'x' })
    expect([huge.status, (await errorOf(huge)).code]).toEqual([400, 'FILE_TOO_LARGE'])
    const empty = await upload('/ai/documents', 'files', new File([], 'leeg.pdf'))
    expect([empty.status, (await errorOf(empty)).code]).toEqual([400, 'FILE_EMPTY'])
    const statement = await upload('/bank/import', 'file', new File([new Uint8Array(5 * 1024 * 1024 + 70 * 1024)], 'afschrift.csv'))
    expect(statement.status).toBeGreaterThanOrEqual(400)
    expect(statement.status).toBeLessThan(500)
    expect((await errorOf(statement)).code).toMatch(/TOO_LARGE/)
    expect(get<{ n: number }>(db, 'SELECT (SELECT COUNT(*) FROM documents) + (SELECT COUNT(*) FROM bank_transactions) AS n')!.n).toBe(0)
  })

  it('a file name never becomes a path, and no upload is ever served as a web page', async () => {
    const root = mkdtempSync(join(tmpdir(), 'helder-smoke-'))
    const db = openDb(join(root, 'books', 'helder.db'))
    try {
      initCompany(db, TEST_COMPANY)
      setSetting(db, 'ai', AI_OFF)
      const app = createApp({ db })
      const page = '<html><body><script>alert(document.cookie)</script></body></html>'
      const names = ['../../escape.txt', '..\\..\\escape.txt', '/etc/passwd', 'C:\\Windows\\win.ini', 'uploads/../../../up.html', '....//....//x.svg', '.htaccess', 'nul', 'a\u0000b.html']
      const form = new FormData()
      names.forEach((name, i) => form.append('files', new File([`${page}<!-- ${i} -->`], name, { type: i % 2 ? 'text/html' : 'image/svg+xml' })))
      const res = await app.request('/api/ai/documents', { method: 'POST', headers: { ...HOST, 'x-helder': '1' }, body: form })
      expect(res.status).toBe(201)
      await documentQueueIdle(db)

      // on disk: nothing outside the folder of the database, and in uploads/ only names Helder made itself
      expect(readdirSync(root)).toEqual(['books'])
      expect(readdirSync(join(root, 'books')).filter((f) => !f.startsWith('helder.db'))).toEqual(['uploads'])
      const stored = readdirSync(join(root, 'books', 'uploads'))
      expect(stored).toHaveLength(names.length)
      expect(stored.every((f) => /^[0-9a-f]{64}$/.test(f))).toBe(true)
      expect(existsSync(join(root, '..', 'escape.txt'))).toBe(false)

      const docs = (await (await app.request('/api/ai/documents', { headers: HOST })).json()) as DocumentView[]
      expect(docs).toHaveLength(names.length)
      for (const d of docs) {
        expect(d.filename, d.filename).not.toMatch(/[\\/\x00-\x1f]|^\./)
        const file = await app.request(`/api/ai/documents/${d.id}/file`, { headers: HOST })
        expect([file.status, file.headers.get('content-type'), file.headers.get('x-content-type-options')], d.filename).toEqual([200, 'text/plain; charset=utf-8', 'nosniff'])
        expect(file.headers.get('content-disposition'), d.filename).toMatch(/^inline; filename="[^"\\/]*"; filename\*=UTF-8''[\w.%~-]*$/)
        expect(await file.text()).toContain('<script>') // the bytes come back as they were, as text
      }
      // a stored row that points somewhere else is not followed
      db.prepare("UPDATE documents SET path = '../helder.db' WHERE id = ?").run(docs[0].id)
      expect((await app.request(`/api/ai/documents/${docs[0].id}/file`, { headers: HOST })).status).toBe(404)
      expect((await app.request('/api/ai/documents/..%2F..%2Fhelder.db/file', { headers: HOST })).status).toBe(400)
    } finally {
      db.close()
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('treats request text as data: SQL in a filter finds nothing and changes nothing', async () => {
    const { app, db, read } = setup()
    const before = rowCounts(db)
    const schema = get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM sqlite_master')!.n
    const attacks = ["'; DROP TABLE contacts; --", "' OR '1'='1", '" OR 1=1 --', "x' UNION SELECT value, value, value FROM settings --", '1; DELETE FROM accounts', "\\'; ATTACH DATABASE 'x.db' AS x; --"]
    // every query parameter of a GET route that takes free text
    const filters = ['/contacts?text=', '/items?text=', '/invoices?text=', '/purchase-orders?text=', '/bank/transactions?text=', '/ledger/entries?q=', '/ledger/audit?entity=', '/ledger/lines?tax_code=', '/ledger/lines?box=']
    for (const attack of attacks) {
      for (const filter of filters) {
        const res = await app.request(`/api${filter}${encodeURIComponent(attack)}`, { headers: HOST })
        const body = await res.json()
        expect([200, 400], `${filter}${attack}: ${JSON.stringify(body).slice(0, 200)}`).toContain(res.status)
        if (res.status === 200) expect((Array.isArray(body) ? body : body.rows).length, `${filter}${attack} matched rows`).toBe(0)
      }
      // enum, date and number parameters are refused, not passed on
      for (const path of [`/ledger/lines?grp=${encodeURIComponent(attack)}`, `/ledger/lines?account_id=${encodeURIComponent(attack)}`, `/invoices?from=${encodeURIComponent(attack)}`,
        `/contacts/${encodeURIComponent(attack)}`, `/tax/return?from=${encodeURIComponent(attack)}&to=2026-09-30`, `/ledger/reports/aged?kind=${encodeURIComponent(attack)}`, `/forecast/cash?scenario=${encodeURIComponent(attack)}`])
        expect((await app.request(`/api${path}`, { headers: HOST })).status, path).toBe(400)
      const cmd = await app.request('/api/ai/command', { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ text: `omzet dit jaar ${attack}` }) })
      expect(cmd.status).toBe(200)
    }
    expect((await read<unknown[]>('/contacts')).length).toBe(before.contacts)
    expect(rowCounts(db)).toEqual(before)
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM sqlite_master')!.n).toBe(schema)
  })

  it('never lets the AI address point at another computer', async () => {
    const { app, read } = setup()
    const before = await read<AiSettings>('/settings/ai')
    for (const base_url of ['http://evil.example:11434', 'https://127.0.0.1:11434', 'http://127.0.0.1.evil.example:11434', 'http://localhost.evil.example', 'http://127.0.0.1:11434@evil.example',
      'http://user:pw@127.0.0.1:11434', 'http://127.0.0.1:11434/redirect?to=http://evil.example', 'http://[::ffff:8.8.8.8]:11434', 'http://0.0.0.0:11434', 'http://192.168.1.20:11434',
      'file:///etc/passwd', '//evil.example', 'evil.example', '']) {
      const res = await app.request('/api/settings/ai', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ base_url }) })
      expect([res.status >= 400 && res.status < 500, base_url]).toEqual([true, base_url])
      expect(['AI_URL_NOT_LOCAL', 'INVALID_INPUT'], base_url).toContain((await errorOf(res)).code)
    }
    expect(await read<AiSettings>('/settings/ai')).toEqual(before)
    const ok = await app.request('/api/settings/ai', { method: 'PUT', headers: JSON_HEADERS, body: JSON.stringify({ base_url: 'http://localhost:11434' }) })
    expect(ok.status).toBe(200)
  })

  it('error answers are a code and a sentence in two languages: no stack trace, file path or SQL', async () => {
    const { app, customerNl } = setup()
    const dead = openDb(':memory:')
    const broken = createApp({ db: dead })
    dead.close() // every query now throws something that is not a DomainError
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    const post = (body: string, path: string, on = app) => on.request(`/api${path}`, { method: 'POST', headers: JSON_HEADERS, body })
    const cases: [string, Promise<Response> | Response, number][] = [
      ['unknown route', app.request('/api/nothing/here', { headers: HOST }), 404],
      ['unknown id', app.request('/api/invoices/999999', { headers: HOST }), 404],
      ['bad id', app.request('/api/invoices/abc', { headers: HOST }), 400],
      ['bad query', app.request('/api/ledger/lines?nonsense=1', { headers: HOST }), 400],
      ['broken JSON', post('{"name": ', '/contacts'), 400],
      ['wrong shape', post('{"name": 5}', '/contacts'), 400],
      ['array for an object', post('[]', '/ledger/entries'), 400],
      ['domain refusal', post(JSON.stringify({ kind: 'customer', name: 'Dubbel B.V.', vat_id: 'NL000000000B00' }), '/contacts'), 422],
      ['no header', app.request('/api/contacts', { method: 'POST', headers: HOST }), 403],
      ['e-invoice of nothing', app.request('/api/invoices/1/ubl', { headers: HOST }), 404],
      ['knowledge of a contact', app.request(`/api/contacts/${customerNl}/knowledge?x='`, { headers: HOST }), 200],
      ['crash on a read', broken.request('/api/contacts', { headers: HOST }), 500],
      ['crash on a write', post(JSON.stringify({ text: 'omzet' }), '/ai/command', broken), 500],
      ['crash on a report', broken.request('/api/ledger/reports/balance-sheet', { headers: HOST }), 500],
    ]
    for (const [what, pending, status] of cases) {
      const res = await pending
      const text = await res.text()
      expect(res.status, `${what}: ${text.slice(0, 200)}`).toBe(status)
      expect(res.headers.get('content-type'), what).toContain('application/json')
      expect(text, what).not.toMatch(/\bat\s+\S+\s+\(|\bat\s+(file|node):|node_modules|[A-Za-z]:\\\\|\/Users\/|\/src\/|\.ts\b|sqlite|SELECT |INSERT |"stack"/i)
      if (status === 200) continue
      const { error } = JSON.parse(text) as ApiError
      expect(error.code, what).toMatch(/^[A-Z][A-Z0-9_]+$/)
      expect([typeof error.message.nl, typeof error.message.en], what).toEqual(['string', 'string'])
      if (status === 500) expect(error).toEqual({ code: 'INTERNAL', message: { nl: 'Er ging iets mis', en: 'Something went wrong' } })
    }
    expect(quiet).toHaveBeenCalled() // the crash is logged on the server, not sent to the browser
    quiet.mockRestore()
  })
})
