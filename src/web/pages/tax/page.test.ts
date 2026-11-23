// Renders the screen to HTML with data in the cache (no browser, no server).
import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { FiledTaxReturn } from '../../../server/core/taxreturn'
import type { CurrentTaxReturn, TaxPeriodRow } from '../../../server/routes/tax'
import { LanguageProvider } from '../../lib/i18n'
import TaxPage from '.'

const box = (code: string, section: string, hasBase: boolean, base_cents: number, tax_cents: number, lines: number) => ({
  code, label: { nl: `Rubriek ${code}`, en: `Box ${code}` }, section: { nl: section, en: section }, hasBase, hasTax: true,
  base_cents, tax_cents, raw_base_cents: base_cents, raw_tax_cents: tax_cents, lines, query: lines ? { box: code, from: '2026-10-01', to: '2026-12-31' } : null,
})
const period = { from: '2026-10-01', to: '2026-12-31', due_date: '2027-01-31' }
const current: CurrentTaxReturn = {
  ...period, jurisdiction: 'NL', label: { nl: '4e kwartaal 2026', en: 'Q4 2026' }, payable_cents: 123400, raw_payable_cents: 123412, unmapped_lines: 0,
  boxes: [box('1a', 'Binnenland', true, 1000000, 210000, 12), box('5b', 'Voorbelasting', false, 0, 86600, 7)],
  outcome: { kind: 'payable', amount_cents: 123400, label: { nl: 'Te betalen', en: 'To pay' } },
  days_left: 76, filed_at: null, ready: false,
  checklist: [{ key: 'bank_open', label: { nl: 'Bankregels verwerken', en: 'Process bank lines' }, count: 2, ok: false, href: '/bank?status=open' }],
}
const periods: TaxPeriodRow[] = [
  { from: '2026-07-01', to: '2026-09-30', due_date: '2026-10-31', label: { nl: '3e kwartaal 2026', en: 'Q3 2026' }, status: 'filed', amount_cents: 98700, outstanding_cents: 0, days_left: -16, return_id: 1, filed_at: '2026-10-12T09:00:00.000Z' },
  { ...period, label: current.label, status: 'current', amount_cents: 123400, outstanding_cents: 123400, days_left: 76, return_id: null, filed_at: null },
]
const filed: FiledTaxReturn = { ...periods[0], jurisdiction: 'NL', boxes: [], payable_cents: 98700, raw_payable_cents: 98700, id: 1, journal_entry_id: 900, filed_at: '2026-10-12T09:00:00.000Z', sha256: 'ab'.repeat(32) }

test('the running period: form, outcome, deadline, checklist, the file button and the filed returns', () => {
  const client = new QueryClient()
  client.setQueryData(['/tax/current', null], current)
  client.setQueryData(['/tax/periods', null], periods)
  client.setQueryData(['/tax/returns', null], [filed])
  client.setQueryData(['/tax/ec-sales', { from: period.from, to: period.to }], { rows: [{ vat_id: 'BE0123456789', name: 'Klant BV', country: 'BE', goods_cents: 50000, services_cents: 0 }], goods_cents: 50000, services_cents: 0 })
  vi.stubGlobal('localStorage', { getItem: () => 'nl', setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: ['/tax'] }, h(TaxPage))))).replaceAll('<!-- -->', '').replaceAll(String.fromCharCode(160), ' ')
  vi.unstubAllGlobals()
  for (const text of ['4e kwartaal 2026', 'Rubriek 1a', '€ 10.000,00', '€ 2.100,00', 'Te betalen', '€ 1.234,00', '31 jan 2027', 'Bankregels verwerken', 'href="/bank?status=open"', '2 oplossen', 'Aangifte vastleggen', 'Klant BV', 'BE0123456789', '3e kwartaal 2026', 'Indienen bij de Belastingdienst doe je zelf'])
    expect(html, text).toContain(text)
  expect(html).not.toMatch(/\b(common|tax)\.[a-z]/)
})

test('ux-UX-13 / ux-UX-14: a checklist line that is done says so in words; when all are done only the conclusion is shown', () => {
  const page = (data: typeof current) => {
    const client = new QueryClient()
    client.setQueryData(['/tax/current', null], data)
    client.setQueryData(['/tax/periods', null], periods)
    client.setQueryData(['/tax/returns', null], [])
    vi.stubGlobal('localStorage', { getItem: () => 'nl', setItem: () => {} })
    const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: ['/tax'] }, h(TaxPage))))).replaceAll('<!-- -->', '').replaceAll(String.fromCharCode(160), ' ')
    vi.unstubAllGlobals()
    return html
  }
  const done = { key: 'draft_sales', label: { nl: 'Facturen die nog in concept staan', en: 'Invoices that are still a draft' }, count: 0, ok: true, href: '/sales?status=draft' } as (typeof current)['checklist'][number]
  expect(page({ ...current, checklist: [...current.checklist, done] })).toContain('Facturen die nog in concept staan: geen')
  const ready = page({ ...current, ready: true, checklist: [done] })
  expect(ready).toContain('Er staat niets meer open voor deze periode.')
  expect(ready).not.toContain('Facturen die nog in concept staan')
})
