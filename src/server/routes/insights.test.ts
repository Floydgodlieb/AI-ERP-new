// /api/insights on the year of insights/overview.fixture.ts (one case planted per detector).
import { afterAll, describe, expect, it } from 'vitest'
import type { Counts } from '../../shared/types'
import { createApp } from '../app'
import { agedItems, balanceSheet, profitAndLoss } from '../core/reports'
import { openDb, type DB } from '../db'
import { counts } from '../insights/counts'
import { insights, taxDue, type Insight } from '../insights/detectors'
import { kpis, type Kpis } from '../insights/kpis'
import { shopYear, TODAY } from '../insights/overview.fixture'
import { testDb } from '../testing'
import type { Overview } from './insights'

afterAll(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function client(db: DB, headers: Record<string, string> = HEADERS) {
  const app = createApp({ db })
  return async <T = unknown>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/insights${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as T }
  }
}
const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const changes = (db: DB) => db.prepare('SELECT total_changes() AS n').get()

describe('/api/insights', () => {
  const s = shopYear(true)
  const { db } = s
  const call = client(db)

  it('GET /overview gives the whole home screen in one call, in under half a second', async () => {
    await call('GET', '/overview') // the first call also compiles the statements
    const before = changes(db)
    const start = performance.now()
    const res = await call<Overview>('GET', '/overview')
    expect(performance.now() - start).toBeLessThan(500)
    expect(res.status).toBe(200)
    expect(res.body).toEqual(json({ counts: counts(db), kpis: kpis(db), insights: insights(db), tax: taxDue(db) }))
    expect(res.body.counts).toEqual({ checked: 18, proposals: 1, bank_open: 2, drafts: 1, reorder: 1, overdue_receivables: 3 })
    expect(res.body.insights).toHaveLength(8)
    expect(res.body.insights[0]).toMatchObject({ key: `stockout:${s.espresso}`, severity: 'act', action: { href: `/purchases?tab=reorder&item=${s.espresso}` } })
    expect(res.body.kpis.revenue.series).toHaveLength(12)
    expect(res.body.tax).toMatchObject({ from: '2026-04-01', to: '2026-06-30', due_date: '2026-07-31', amount_cents: 731_00, status: 'filed', days_left: -80, label: { nl: '2e kwartaal 2026' } })
    expect(changes(db)).toEqual(before) // reads never write
  })

  it('GET /counts, /kpis and /insights give the parts on their own', async () => {
    expect((await call<Counts>('GET', '/counts')).body).toEqual(counts(db))
    expect((await call<Insight[]>('GET', '/insights')).body).toEqual(json(insights(db)))
    const k = (await call<Kpis>('GET', '/kpis')).body
    expect(k).toEqual(json(kpis(db)))
    // the tiles are the reports: October so far, and the positions of today
    const [pnl, bs] = [profitAndLoss(db, '2026-10-01', TODAY), balanceSheet(db, TODAY)]
    expect([k.revenue.value_cents, k.gross_margin.value_cents, k.operating_costs.value_cents, k.result.value_cents])
      .toEqual([pnl.revenue_cents, pnl.gross_margin_cents, pnl.operating_costs_cents, pnl.net_result_cents])
    expect([k.cash.value_cents, k.stock.value_cents]).toEqual([bs.groups.cash, bs.groups.inventory])
    expect([k.receivables.value_cents, k.payables.value_cents]).toEqual([agedItems(db, 'sale', TODAY).total.total_cents, agedItems(db, 'purchase', TODAY).total.total_cents])
    expect(k.charts.aged_receivables.total_cents - k.charts.aged_receivables.current_cents).toBe(2629_00)
    const three = await call<Kpis>('GET', '/kpis?months=3')
    expect(three.body.revenue.series.map((p) => p.month)).toEqual(['2026-08', '2026-09', '2026-10'])
    for (const bad of ['0', '37', 'x', '1.5']) expect((await call<{ error: { code: string } }>('GET', `/kpis?months=${bad}`)).body.error.code, bad).toBe('INVALID_INPUT')
  })

  it('POST and DELETE /insights/:key/dismiss hide an insight until a date and bring it back', async () => {
    const keys = async () => (await call<Insight[]>('GET', '/insights')).body.map((i) => i.key)
    const key = `stockout:${s.espresso}`
    expect(await keys()).toContain(key)

    expect(await call('POST', `/insights/${encodeURIComponent(key)}/dismiss`, { until: '2026-10-26' })).toEqual({ status: 200, body: { key, dismissed_until: '2026-10-26' } })
    expect(await keys()).not.toContain(key)
    expect(await keys()).toHaveLength(8) // the ninth moves up
    expect((await call<Overview>('GET', '/overview')).body.insights.map((i) => i.key)).not.toContain(key)
    expect((await call<Counts>('GET', '/counts')).body.reorder).toBe(1) // hiding the message does not hide the work

    expect(await call('DELETE', `/insights/${key}/dismiss`)).toEqual({ status: 200, body: { key, dismissed_until: null } })
    expect(await keys()).toContain(key)
    expect(await call('DELETE', `/insights/${key}/dismiss`)).toEqual({ status: 200, body: { key, dismissed_until: null } }) // nothing to bring back is fine

    // no body: 30 days
    const res = await createApp({ db }).request('/api/insights/insights/overdue-receivables/dismiss', { method: 'POST', headers: { host: 'localhost', 'x-helder': '1' } })
    expect(await res.json()).toEqual({ key: 'overdue-receivables', dismissed_until: '2026-11-18' })
    await call('DELETE', '/insights/overdue-receivables/dismiss')
    expect(db.prepare('SELECT COUNT(*) AS n FROM insight_state').get()).toEqual({ n: 0 })
  })

  it('refuses a malformed key, date or body, and a request from another website', async () => {
    const code = async (method: string, path: string, body?: unknown) => {
      const res = await call<{ error: { code: string } }>(method, path, body)
      return [res.status, res.body.error.code]
    }
    expect(await code('POST', '/insights/overdue-receivables/dismiss', { until: 'tomorrow' })).toEqual([400, 'INVALID_INPUT'])
    expect(await code('POST', '/insights/overdue-receivables/dismiss', { until: '2026-02-30' })).toEqual([400, 'INVALID_INPUT'])
    expect(await code('POST', `/insights/${encodeURIComponent("x' OR 1=1")}/dismiss`, {})).toEqual([400, 'INVALID_INPUT'])
    expect(await code('DELETE', `/insights/${encodeURIComponent('Stock Out')}/dismiss`)).toEqual([400, 'INVALID_INPUT'])
    const raw = await createApp({ db }).request('/api/insights/insights/overdue-receivables/dismiss', { method: 'POST', headers: HEADERS, body: '{until' })
    expect([raw.status, (await raw.json()).error.code]).toEqual([400, 'INVALID_INPUT'])
    expect((await client(db, { host: 'localhost' })('POST', '/insights/overdue-receivables/dismiss', {})).status).toBe(403)
    expect(db.prepare('SELECT COUNT(*) AS n FROM insight_state').get()).toEqual({ n: 0 })
  })

  it('answers for a company that has not booked anything yet, and counts before there is a company', async () => {
    const fresh = await client(testDb().db)<Overview>('GET', '/overview')
    expect(fresh.status).toBe(200)
    expect(fresh.body.counts).toEqual({ checked: 0, proposals: 0, bank_open: 0, drafts: 0, reorder: 0, overdue_receivables: 0 })
    expect(fresh.body.insights).toEqual([])
    expect(fresh.body.tax).toMatchObject({ from: '2026-10-01', to: '2026-12-31', amount_cents: 0, status: 'current' })
    expect(fresh.body.kpis.cash.value_cents).toBe(0)

    const empty = client(openDb(':memory:'))
    expect(await empty('GET', '/counts')).toEqual({ status: 200, body: { checked: 0, proposals: 0, bank_open: 0, drafts: 0, reorder: 0, overdue_receivables: 0 } })
    expect((await empty('GET', '/overview')).status).toBeLessThan(500)
  })
})
