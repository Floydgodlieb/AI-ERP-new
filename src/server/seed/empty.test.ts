// A new database starts as an empty company: every screen's data must load without the demo year behind it.
import { describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { verifyBooks } from '../core/integrity'
import { get, openDb, setSetting } from '../db'
import { setupEmpty } from './empty'

describe('an empty company', () => {
  it('answers every GET endpoint without a server error and holds no data', async () => {
    const db = openDb(':memory:')
    setupEmpty(db)
    setSetting(db, 'ai', { enabled: false, base_url: 'http://127.0.0.1:9', model: null, timeout_ms: 0 })
    const app = createApp({ db })
    const paths = app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('*')).map((r) => r.path)
    const query: Record<string, string> = {
      '/api/invoices/defaults': '?kind=sale', '/api/ledger/reports/aged': '?kind=sale',
      '/api/tax/return': '?from=2026-07-01&to=2026-09-30', '/api/tax/ec-sales': '?from=2026-07-01&to=2026-09-30',
      '/api/insights/briefing': '?lang=nl',
    }
    for (const path of new Set(paths)) {
      const res = await app.request(path.replace(/:\w+/g, '1') + (query[path] ?? ''), { headers: { host: 'localhost' } })
      expect(res.status, `${path}: ${(await res.text()).slice(0, 200)}`).toBeLessThan(500)
      if (!path.includes(':')) expect(res.status, path).toBe(200) // only lookups of a missing id may say 404
    }
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n).toBe(0)
    expect(get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM contacts')!.n).toBe(0)
    expect(verifyBooks(db).ok).toBe(true)
  })
})
