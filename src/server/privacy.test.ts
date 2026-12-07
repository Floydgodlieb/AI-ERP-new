// "Your data stays on your computer", as a test: every read address and every AI function is used on the demo year,
// while each network (TCP) connection this process tries to make is recorded. Only the local AI may be contacted.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import net, { type AddressInfo } from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { documentQueueIdle } from './ai/pipeline'
import { createApp } from './app'
import { openDb, setSetting } from './db'
import { seedDemo, seedInboxReady } from './seed'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

/** Records every outgoing connection; one to another computer is refused, so a leak cannot really happen in a test. */
function watchConnections(): string[] {
  const seen: string[] = []
  const connect = net.Socket.prototype.connect
  vi.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (this: net.Socket, ...args: any[]) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0]
    const to = typeof first === 'object' ? first : { port: first, host: args[1] }
    const target = `${to.host ?? 'localhost'}:${to.port}`
    seen.push(target)
    if (!/^(127\.0\.0\.1|localhost):/.test(target)) throw new Error(`connection to ${target} refused by the test`)
    return (connect as any).apply(this, args)
  })
  return seen
}

it('notices a connection to another computer (the watch itself works)', async () => {
  const seen = watchConnections()
  await expect(fetch('http://192.0.2.1:81/')).rejects.toThrow()
  expect(seen).toContain('192.0.2.1:81')
})

it('contacts nothing but the local AI while every read address and AI function is used', async () => {
  vi.stubEnv('HELDER_TODAY', '2026-11-17')
  const db = openDb(':memory:')
  seedDemo(db, '2026-11-17')
  await seedInboxReady(db)

  let asked = 0
  const daemon = createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'llama3.1:latest', size: 1000, capabilities: ['completion'] }] }))
    asked++
    req.resume().on('end', () => res.end(JSON.stringify({ message: { content: '{}' }, done_reason: 'stop', prompt_eval_count: 9999 })))
  }).listen(0, '127.0.0.1')
  await once(daemon, 'listening')
  const ai = `127.0.0.1:${(daemon.address() as AddressInfo).port}`
  setSetting(db, 'ai', { enabled: true, base_url: `http://${ai}`, model: null, timeout_ms: 0 })

  const seen = watchConnections()
  const app = createApp({ db })
  const headers = { host: 'localhost', 'x-helder': '1' }
  const post = (path: string, body: unknown) => app.request(path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const upload = (path: string, field: string, name: string) => {
    const form = new FormData()
    form.append(field, new File([readFileSync(`samples/${name}`)], name))
    return app.request(path, { method: 'POST', headers, body: form })
  }

  const query: Record<string, string> = { '/api/invoices/defaults': '?kind=sale', '/api/ledger/reports/aged': '?kind=sale', '/api/insights/briefing': '?lang=nl',
    '/api/tax/return': '?from=2026-07-01&to=2026-09-30', '/api/tax/ec-sales': '?from=2026-07-01&to=2026-09-30' }
  for (const path of new Set(app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/') && !r.path.includes('*')).map((r) => r.path)))
    expect((await app.request(path.replace(/:\w+/g, '1') + (query[path] ?? ''), { headers })).status, path).toBeLessThan(500)
  for (const name of ['2-factuur-nieuwe-leverancier.pdf', '5-invoice-usd.pdf', '6-bestelling-espressobar.eml', '7-e-factuur-lindhout.xml'])
    expect((await upload('/api/ai/documents', 'files', name)).status, name).toBeLessThan(300)
  await documentQueueIdle(db)
  expect((await upload('/api/bank/import', 'file', '8-bankafschrift-camt053.xml')).status).toBeLessThan(300)
  expect((await post('/api/bank/match', { use_model: true })).status).toBeLessThan(300)
  expect((await post('/api/ai/command', { text: 'maak iets moois voor de grootste klant', lang: 'nl' })).status).toBeLessThan(300)
  expect((await post('/api/insights/autopilot/run', {})).status).toBeLessThan(300)

  expect(asked).toBeGreaterThan(3) // the AI really was used: the result is not empty by accident
  expect([...new Set(seen)]).toEqual([ai])
  daemon.closeAllConnections()
  daemon.close()
}, 120_000)

it('lets the app page load from and send to this server only', async () => {
  const app = createApp({ db: openDb(':memory:') })
  app.get('/', (c) => c.html('<p>app</p>'))
  const policy = (await app.request('/')).headers.get('content-security-policy')!
  expect(policy).toContain("default-src 'self'")
  expect(policy).not.toMatch(/https?:|\*/)
})
