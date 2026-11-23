import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiFailure, api, errorMessage, useApiMutation, useApiQuery } from './api'

const respond = (status: number, body: string) => vi.fn(async (_url: string, _init: RequestInit) => new Response(body, { status }))
const stub = (f: ReturnType<typeof respond>) => {
  vi.stubGlobal('fetch', f)
  return f
}
afterEach(() => vi.unstubAllGlobals())

test('get: prefixes /api, adds the query without empty values, sends X-Helder', async () => {
  const f = stub(respond(200, '{"rows":[]}'))
  expect(await api.get('/ledger/lines', { account_id: 3, from: undefined, box: '1a', to: null })).toEqual({ rows: [] })
  const [url, init] = f.mock.calls[0]
  expect(url).toBe('/api/ledger/lines?account_id=3&box=1a')
  expect((init.headers as Record<string, string>)['X-Helder']).toBe('1')
  expect(init.body).toBeUndefined()
})

test('post sends JSON; upload leaves the content type to the browser', async () => {
  const f = stub(respond(200, '{"id":7}'))
  await api.post('/contacts', { name: 'Demo B.V.' })
  let init = f.mock.calls[0][1]
  expect(init.method).toBe('POST')
  expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json')
  expect(init.body).toBe('{"name":"Demo B.V."}')

  const form = new FormData()
  await api.upload('/ai/documents', form)
  init = f.mock.calls[1][1]
  expect(init.body).toBe(form)
  expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined()
  expect((init.headers as Record<string, string>)['X-Helder']).toBe('1')
})

test('non-2xx throws ApiFailure carrying the ApiError body', async () => {
  stub(respond(409, '{"error":{"code":"PERIOD_LOCKED","message":{"nl":"Afgesloten","en":"Locked"},"details":{"x":1}}}'))
  const e = (await api.put('/invoices/1', {}).catch((x) => x)) as ApiFailure
  expect(e).toBeInstanceOf(ApiFailure)
  expect(e.status).toBe(409)
  expect(e.code).toBe('PERIOD_LOCKED')
  expect(e.body.error.details).toEqual({ x: 1 })
  expect(errorMessage(e)).toEqual({ nl: 'Afgesloten', en: 'Locked' })
})

test('a non-JSON error body and a dead server still give a bilingual failure', async () => {
  stub(respond(502, '<html>Bad gateway</html>'))
  const e = (await api.del('/contacts/1').catch((x) => x)) as ApiFailure
  expect(e.code).toBe('HTTP_502')
  expect(e.body.error.message.nl).toBeTruthy()

  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))))
  const n = (await api.get('/health').catch((x) => x)) as ApiFailure
  expect(n).toBeInstanceOf(ApiFailure)
  expect([n.status, n.code]).toEqual([0, 'NETWORK'])
  expect(errorMessage(new Error('boom')).en).toBe('Something went wrong')
})

test('useApiQuery caches under [path, query]; useApiMutation refreshes every query on success', async () => {
  const client = new QueryClient()
  client.setQueryData(['/contacts', { kind: 'customer' }], [{ id: 1 }])
  client.setQueryData(['/items', null], [{ id: 2 }])
  let save!: ReturnType<typeof useApiMutation<number, number>>
  const Probe = () => {
    save = useApiMutation(async (n: number) => n * 2)
    const contacts = useApiQuery<{ id: number }[]>('/contacts', { kind: 'customer' })
    const items = useApiQuery<{ id: number }[]>('/items')
    return h('p', null, `${contacts.data?.[0].id}-${items.data?.[0].id}`)
  }
  expect(renderToString(h(QueryClientProvider, { client }, h(Probe)))).toContain('1-2')
  expect(client.getQueryState(['/items', null])?.isInvalidated).toBe(false)
  expect(await save.mutateAsync(21)).toBe(42)
  expect(client.getQueryState(['/items', null])?.isInvalidated).toBe(true)
  expect(client.getQueryState(['/contacts', { kind: 'customer' }])?.isInvalidated).toBe(true)
})
