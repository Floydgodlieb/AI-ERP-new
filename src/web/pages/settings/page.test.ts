// Renders the three screens to HTML with data in the cache (no browser, no server): nothing throws and no text key leaks.
import { createElement as h, type ComponentType } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { AiSettings, CompanyProfile } from '../../../shared/types'
import type { AiStatusView, AutopilotSettings, BankAccountView, CompanyView, FxRate } from '../../../server/routes/settings'
import { LanguageProvider } from '../../lib/i18n'
import BooksPage from '../books'
import TaxPage from '../tax'
import SettingsPage from '.'

const RAW_KEY = /\b(common|books|tax|settings)\.[a-z]/

function render(page: ComponentType, path: string, lang: 'nl' | 'en', client = new QueryClient()): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: [path] }, h(page)))))
  vi.unstubAllGlobals()
  return html.replaceAll('<!-- -->', '')
}

const company: CompanyProfile = {
  name: 'Demo Handel B.V.', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR', company_no: '12345678', vat_id: 'NL123456789B01', iban: 'NL00DEMO0123456789',
  email: '', phone: '', street: 'Voorbeeldstraat 1', postal_code: '1234 AB', city: 'Utrecht', country: 'NL', vat_period: 'quarter',
}

test('settings shows every section from the API data, in both languages', () => {
  const client = new QueryClient()
  client.setQueryData(['/settings/company', null], { company, locked: true, pack: { code: 'NL', name: { nl: 'Nederland', en: 'Netherlands' }, base_currency: 'EUR', legal_forms: [{ code: 'bv', name: { nl: 'B.V.', en: 'B.V.' } }] } } satisfies CompanyView)
  client.setQueryData(['/settings/ai', null], { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 60000 } satisfies AiSettings)
  client.setQueryData(['/settings/ai/status', null], {
    available: true, engine: 'ollama', model: 'gemma4:12b', models: [{ name: 'gemma4:12b', size: 1, vision: true }], enabled: true, reachable: true, vision: true,
    features: [{ key: 'scans', label: { nl: 'Scans lezen', en: 'Reading scans' }, without_model: { nl: 'Niet mogelijk', en: 'Not possible' } }],
  } satisfies AiStatusView)
  client.setQueryData(['/settings/autopilot', null], { auto_book_exact: false, auto_book_max_cents: 250000, reminder_after_days: 10, auto_accept_bills: true, bill_auto_max_cents: 50000, bill_high_cents: 500000 } satisfies AutopilotSettings)
  client.setQueryData(['/settings/bank-accounts', null], [{ id: 1, name: 'Zakelijke rekening', iban: 'NL00DEMO0123456789', currency: 'EUR', account_id: 11, account_code: '1100' }] satisfies BankAccountView[])
  client.setQueryData(['/settings/fx', null], [{ currency: 'USD', date: '2026-11-01', rate_micro: 920000 }] satisfies FxRate[])

  const nl = render(SettingsPage, '/settings', 'nl', client)
  for (const text of ['Bedrijfsgegevens', 'Demo Handel B.V.', 'Ligt vast: er is al geboekt', 'In gebruik: gemma4:12b', 'Niet mogelijk', 'Automatisch boeken', '10 dagen te laat', '€ 2.500,00', 'NL00DEMO0123456789', '1 USD = 0,92 EUR', 'Demo opnieuw laden', 'Begin met mijn eigen bedrijf'])
    expect(nl.replaceAll(String.fromCharCode(160), ' '), text).toContain(text)
  expect(nl).not.toMatch(RAW_KEY)
  const en = render(SettingsPage, '/settings', 'en', client)
  for (const text of ['Company details', 'Automatic booking', '1 USD = 0.92 EUR', 'Start with my own company']) expect(en, text).toContain(text)
  expect(en).not.toMatch(RAW_KEY)
})

test('every screen renders its loading state without data', () => {
  for (const [page, path] of [[SettingsPage, '/settings'], [TaxPage, '/tax'], [BooksPage, '/books'], [BooksPage, '/books?tab=journal'], [BooksPage, '/books?tab=accounts'], [BooksPage, '/books?tab=integrity']] as const)
    for (const lang of ['nl', 'en'] as const) expect(render(page, path, lang), `${path} ${lang}`).not.toMatch(RAW_KEY)
})
