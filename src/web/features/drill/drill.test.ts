import { createElement as h, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { EntryDetail, GlQuery, GlResult, GlRow, JournalEntry } from '../../../shared/types'
import { ApiFailure } from '../../lib/api'
import { LanguageProvider } from '../../lib/i18n'
import { Drillable, DrillProvider, EntryView, LinesView } from '.'

function render(node: ReactNode, client = new QueryClient(), lang = 'nl'): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, null, node))))
  vi.unstubAllGlobals()
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '')
}

const line = (over: Partial<GlRow>): GlRow => ({
  line_id: 1, entry_id: 7, entry_no: 1042, date: '2026-10-14', description: 'Factuur 2026-0187', source_type: 'invoice', source_id: 187, origin: 'user',
  account_id: 80, account_code: '8000', account_name_nl: 'Omzet 21%', account_name_en: 'Revenue 21%', debit_cents: 0, credit_cents: 125000, amount_cents: -125000,
  contact_id: 3, contact_name: 'Bakkerij Jansen', item_id: null, tax_code: 'NL-S-21', tax_kind: 'base', memo: null, ...over,
})

test('lines view lists the lines with count, server total and a way to load the rest', () => {
  const query: GlQuery = { grp: 'revenue', from: '2026-10-01', to: '2026-10-31' }
  const client = new QueryClient()
  const page: GlResult = { rows: [line({}), line({ line_id: 2, account_code: '1300', account_name_nl: 'Debiteuren', debit_cents: 151250, credit_cents: 0 })], count: 312, total_cents: -4250000 }
  client.setQueryData(['ledger', 'lines', query], { pages: [page], pageParams: [0] })
  const html = render(h(LinesView, { query }), client)
  for (const text of ['14 okt 2026', '>1042<', 'Factuur 2026-0187', 'Bakkerij Jansen', '8000 Omzet 21%', '€ 1.250,00', '€ 1.512,50', '2 van 312 regels', 'Meer laden', 'Totaal', '€ 42.500,00 credit', 'CSV']) expect(html).toContain(text)

  // everything loaded: nothing more to fetch
  client.setQueryData(['ledger', 'lines', query], { pages: [{ ...page, count: 2 }], pageParams: [0] })
  expect(render(h(LinesView, { query }), client)).not.toContain('Meer laden')
})

test('entry view shows balanced totals, who prepared it, the source link and the seal', () => {
  const entry: JournalEntry = {
    id: 7, entry_no: 1042, date: '2026-10-14', description: 'Inkoopfactuur KPN', source_type: 'invoice', source_id: 55, reverses_id: null,
    origin: 'ai_approved', status: 'posted', posted_at: '2026-10-14 09:42:00', prev_hash: 'aa', hash: 'c0ffee',
  }
  const jl = { entry_id: 7, currency: null, amount_fc: null, contact_id: null, item_id: null, tax_code_id: null, tax_kind: null, memo: null, contact_name: null }
  const detail: EntryDetail = {
    entry,
    lines: [
      { ...jl, id: 1, line_no: 1, account_id: 44, account_code: '4400', account_name_nl: 'Telefoon en internet', account_name_en: 'Phone and internet', debit_cents: 100000, credit_cents: 0, memo: 'Abonnement oktober' },
      { ...jl, id: 2, line_no: 2, account_id: 15, account_code: '1520', account_name_nl: 'Voorbelasting', account_name_en: 'Input VAT', debit_cents: 21000, credit_cents: 0 },
      { ...jl, id: 3, line_no: 3, account_id: 16, account_code: '1600', account_name_nl: 'Crediteuren', account_name_en: 'Creditors', debit_cents: 0, credit_cents: 121000, contact_name: 'KPN B.V.' },
    ],
    source: { type: 'invoice', id: 55, label: { nl: 'Inkoopfactuur INK-2026-0055', en: 'Bill INK-2026-0055' }, href: '/purchases/55' },
    prepared_by: { engine: 'qwen3:8b', decided_at: '2026-10-14 09:42:00' },
  }
  const client = new QueryClient()
  client.setQueryData(['ledger', 'entry', 7], detail)
  const html = render(h(EntryView, { id: 7 }), client)
  for (const text of ['Boeking 1042', 'Inkoopfactuur KPN', 'woensdag 14 oktober 2026', 'Opgesteld door Helder (lokale AI: qwen3:8b)', 'goedgekeurd door jou op 14 okt 2026', 'In evenwicht', '4400', 'Telefoon en internet', 'Abonnement oktober', 'KPN B.V.', 'href="/purchases/55"', 'Inkoopfactuur INK-2026-0055', 'c0ffee']) expect(html).toContain(text)
  expect(html.match(/€ 1\.210,00/g)).toHaveLength(3) // the credit line and both totals

  // a hand-made entry that does not balance says so, in English too
  client.setQueryData(['ledger', 'entry', 8], { ...detail, entry: { ...entry, id: 8, origin: 'user' }, lines: detail.lines.slice(0, 2), source: null, prepared_by: null })
  const en = render(h(EntryView, { id: 8 }), client, 'en')
  for (const text of ['Entered by you', 'Not balanced', 'Phone and internet']) expect(en).toContain(text)
  expect(en).not.toContain('Source')
})

test('a drillable figure is a button and works without a provider; the provider renders its children', () => {
  const html = render(h(DrillProvider, null, h(Drillable, { query: { account_id: 80 }, title: 'Omzet oktober', children: '€ 42.500,00' })))
  expect(html).toMatch(/<button[^>]*title="Toon de boekingen achter: Omzet oktober"[^>]*>€ 42\.500,00<\/button>/)
  expect(render(h(Drillable, { query: {}, title: 'x', children: '1' }))).toContain('<button')
})

test('a missing endpoint or entry (404) is an empty state; any other failure shows the server message with a retry', async () => {
  // retryOnMount off: the first render then shows the cached failure instead of "loading again"
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } })
  const fail = (status: number, nl: string) => () => Promise.reject(new ApiFailure(status, { error: { code: 'X', message: { nl, en: nl } } }))
  await client.prefetchInfiniteQuery({ queryKey: ['ledger', 'lines', { box: '1a' }], queryFn: fail(404, 'Niet gevonden'), initialPageParam: 0 })
  await client.prefetchInfiniteQuery({ queryKey: ['ledger', 'lines', { box: '5b' }], queryFn: fail(500, 'Er ging iets mis'), initialPageParam: 0 })
  await client.prefetchQuery({ queryKey: ['ledger', 'entry', 404], queryFn: fail(404, 'Boeking niet gevonden') })

  const missing = render(h(LinesView, { query: { box: '1a' } }), client)
  expect(missing).toContain('Deze uitsplitsing is nog niet beschikbaar')
  expect(missing).not.toContain('Opnieuw proberen')
  const broken = render(h(LinesView, { query: { box: '5b' } }), client)
  for (const text of ['Er ging iets mis', 'Opnieuw proberen']) expect(broken).toContain(text)
  expect(render(h(EntryView, { id: 404 }), client)).toContain('Deze boeking is niet gevonden')
})
