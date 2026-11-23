// Smoke test without a browser: render every route and every design-system component to HTML on the server.
// It proves they render (also without /api/settings/meta and /api/insights/counts) and that no text key leaks.
import { createElement as h, type ReactNode } from 'react'
import { Eye } from 'lucide-react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import type { Counts, Meta } from '../shared/types'
import { AppRoutes } from './App'
import * as ui from './components/ui'
import { ApiFailure } from './lib/api'
import { LanguageProvider } from './lib/i18n'

afterEach(() => vi.unstubAllGlobals())

function render(node: ReactNode, { path = '/', lang = 'nl', client = new QueryClient() } = {}): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: [path] }, node))))
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '')
}

const RAW_KEY = /\b(common|overview|inbox|sales|purchases|inventory|bank|forecast|books|tax|contacts|settings|command)\.[a-z]/

test('every route renders its own title inside the shell', () => {
  const routes: [string, string][] = [
    ['/', 'Overzicht'],
    ['/inbox', 'Inbox'],
    ['/sales', 'Facturen'],
    ['/sales/new', 'Nieuwe factuur'],
    ['/sales/12', 'Factuur 12'],
    ['/purchases', 'Inkoopfacturen'],
    ['/purchases?tab=reorder', 'Besteladvies'],
    ['/purchases/new', 'Nieuwe inkoopfactuur'],
    ['/purchases/7', 'Inkoopfactuur 7'],
    ['/inventory', 'Voorraad'],
    ['/inventory/3', 'animate-pulse'], // the product page shows a placeholder until its data is in
    ['/bank', 'Bank'],
    ['/forecast', 'Prognose'],
    ['/books', 'Grootboekrekeningen'],
    ['/books?tab=integrity', 'Controle'],
    ['/tax', 'Btw-aangifte'],
    ['/contacts', 'Contacten'],
    ['/contacts/5', 'Contact 5'],
    ['/settings', 'Instellingen'],
    ['/_kitchen', 'animate-pulse'], // lazy page: the server renders its loading placeholder
    ['/bestaat-niet', 'Deze pagina bestaat niet'],
  ]
  for (const [path, text] of routes) {
    const html = render(h(AppRoutes), { path })
    const page = html.slice(html.indexOf('<main'), html.indexOf('</main>'))
    expect(page, path).toContain(text)
    expect(html, path).not.toMatch(RAW_KEY)
    expect(html, path).toContain('Zoek of vraag iets…')
  }
})

test('the shell works without meta and counts, and shows them when they load', () => {
  const bare = render(h(AppRoutes))
  for (const label of ['Overzicht', 'Inbox', 'Facturen', 'Inkoop', 'Voorraad', 'Bank', 'Prognose', 'Boekhouding', 'Btw-aangifte', 'Contacten', 'Instellingen', 'Meer']) expect(bare).toContain(`>${label}<`)
  expect(bare).not.toContain('AI: lokaal')
  expect(bare).not.toContain('AI uit')

  const client = new QueryClient()
  client.setQueryData<Counts>(['counts'], { checked: 412, proposals: 7, bank_open: 123, drafts: 2, reorder: 0, overdue_receivables: 4 })
  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null, ai: { available: true, engine: 'ollama', model: 'qwen3:8b' } })
  const full = render(h(AppRoutes), { client })
  expect(full).toContain('AI: lokaal · qwen3:8b')
  expect(full).toMatch(/>7<\/span>/)
  expect(full).toMatch(/>99\+<\/span>/)

  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null, ai: { available: false, engine: 'rules', model: null } })
  expect(render(h(AppRoutes), { client })).toContain('AI uit · regels actief')
})

test('English is one switch away', () => {
  const html = render(h(AppRoutes), { path: '/tax', lang: 'en' })
  for (const text of ['VAT return', 'Invoices', 'Purchasing', 'Stock', 'Books', 'Search or ask something…']) expect(html).toContain(text)
  expect(html).not.toContain('Btw-aangifte')
})

test('the design-system components render with real data', () => {
  interface Row { id: number; no: string; due: string; gross: number; qty: number }
  const rows: Row[] = [
    { id: 1, no: '2026-0002', due: '2026-11-30', gross: 121000, qty: 1500 },
    { id: 2, no: '2026-0001', due: '2026-10-01', gross: -1250, qty: 12000 },
  ]
  const html = render(
    h('div', null, [
      h(ui.PageHeader, { key: 'ph', title: 'Facturen', subtitle: '2 openstaand', back: '/', actions: h(ui.Button, { variant: 'primary' }, 'Nieuwe factuur') }),
      h(ui.Card, { key: 'card', title: 'Openstaand', flush: true,
        children: h(ui.Table<Row>, {
          key: 't',
          rows,
          rowKey: (r) => r.id,
          csvName: 'facturen',
          onRowClick: () => {},
          columns: [
            { key: 'no', header: 'Nummer', value: (r) => r.no },
            { key: 'due', header: 'Vervalt', value: (r) => r.due, format: 'date' },
            { key: 'qty', header: 'Aantal', value: (r) => r.qty, format: 'qty' },
            { key: 'gross', header: 'Bedrag', value: (r) => r.gross, format: 'money' },
            { key: 'state', header: 'Status', cell: () => h(ui.CertaintyBadge, { level: 'controleer' }) },
          ],
        }),
      }),
      h(ui.Table<Row>, { key: 'empty', rows: [], rowKey: (r) => r.id, columns: [{ key: 'no', header: 'Nummer' }] }),
      h(ui.KpiTile, { key: 'kpi', label: 'Omzet', value: '€ 12,3K', delta: { bp: -350, goodWhen: 'down', label: 't.o.v. vorige maand' }, to: '/sales' }),
      h(ui.CertaintyBadge, { key: 'c1', level: 'zeker' }),
      h(ui.CertaintyBadge, { key: 'c2', level: 'onzeker' }),
      h(ui.AutoBadge, { key: 'auto' }),
      h(ui.Tabs, { key: 'tabs', tabs: [{ id: 'a', label: 'Open', count: 3 }, { id: 'b', label: 'Betaald' }], active: 'a', onChange: () => {} }),
      h(ui.Segmented, { key: 'seg', options: [{ value: 'all', label: 'Alle' }, { value: 'late', label: 'Te laat', count: 2 }], value: 'late', onChange: () => {} }),
      h(ui.Toggle, { key: 'tog', checked: true, onChange: () => {}, label: 'Exacte bankmatches automatisch boeken' }),
      h(ui.Field, { key: 'f1', label: 'Bedrag', required: true, error: 'Vul een bedrag in', children: h(ui.MoneyInput, { value: 121000, onChange: () => {} }) }),
      h(ui.Field, { key: 'f2', label: 'Aantal', hint: 'per stuk', children: h(ui.QtyInput, { value: 1500, onChange: () => {}, unit: 'st' }) }),
      h(ui.Field, { key: 'f3', label: 'Datum', children: h(ui.DateInput, { value: '2026-11-16', onChange: () => {} }) }),
      h(ui.Field, { key: 'f4', label: 'Naam', children: h(ui.TextInput, { defaultValue: 'Demo B.V.' }) }),
      h(ui.Field, { key: 'f5', label: 'Btw', children: h(ui.Select<number>, { options: [{ value: 1, label: '21%' }, { value: 2, label: '9%' }], value: null, onChange: () => {} }) }),
      h(ui.WhyPopover, {
        key: 'why',
        formula: 'Nog te ontvangen = factuurbedrag − ontvangen',
        terms: [{ label: 'Factuurbedrag', value: '€ 1.210,00' }, { label: 'Ontvangen', value: '€ 210,00', op: '−' }, { label: 'Nog te ontvangen', value: '€ 1.000,00', op: '=' }],
      }),
      h(ui.ConfirmStep, {
        key: 'confirm',
        summary: 'Factuur 2026-0002 aan Demo B.V.',
        confirmLabel: 'Boek € 1.210,00 op 4400 — btw € 210,00',
        onConfirm: () => {},
        onCancel: () => {},
        issues: [{ severity: 'warning', text: { nl: 'Buitenlandse klant met binnenlands tarief', en: 'Foreign customer with a domestic rate' } }],
      }),
      h(ui.ErrorState, { key: 'err', error: new ApiFailure(409, { error: { code: 'PERIOD_LOCKED', message: { nl: 'Deze datum valt in een afgesloten periode', en: 'Locked' } } }), onRetry: () => {} }),
      h(ui.EmptyState, { key: 'es', title: 'Nog geen facturen', text: 'Maak je eerste factuur.', action: h(ui.Button, null, 'Nieuwe factuur') }),
      h(ui.Skeleton, { key: 'sk' }),
      h(ui.DropZone, { key: 'dz', onFiles: () => {}, accept: '.pdf' }),
      h(ui.Dialog, { key: 'dlg', open: true, onClose: () => {}, title: 'Weet je het zeker?', footer: h(ui.Button, null, 'Sluiten'), children: 'Inhoud van het venster' }),
      h(ui.Drawer, { key: 'drw', open: false, onClose: () => {}, title: 'Details', children: 'Niet zichtbaar' }),
      h(ui.ToastProvider, { key: 'toast', children: h(ui.IconButton, { icon: Eye, label: 'Bekijken' }) }),
    ]),
  )

  // table: formatted, right-aligned figures; sortable headers; CSV; default empty text
  for (const text of ['30 nov 2026', '€ 1.210,00', '€ -12,50', '>1,5<', '>12<', 'Controleer', 'CSV', 'Niets om te tonen']) expect(html).toContain(text)
  expect(html).toMatch(/<th[^>]*text-right[^>]*><button[^>]*>Bedrag/)
  // inputs show exact, ungrouped text
  expect(html).toContain('value="1210,00"')
  expect(html).toContain('value="1,5"')
  expect(html).toContain('Vul een bedrag in')
  expect(html).not.toContain('per stukVul') // hint and error do not mix
  // a warning keeps the commit button disabled until it is ticked
  expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Boek € 1\.210,00 op 4400 — btw € 210,00/)
  expect(html).toContain('Ik heb de waarschuwingen gelezen')
  // the rest
  for (const text of ['Zeker', 'Onzeker', 'auto', '3,5%', 'Waarom?', 'Nog te ontvangen = factuurbedrag − ontvangen', 'Deze datum valt in een afgesloten periode', 'Opnieuw proberen', 'Sleep bestanden hierheen', 'Inhoud van het venster', 'Kies…', 'Jouw beslissing']) expect(html).toContain(text)
  expect(html).not.toContain('Niet zichtbaar') // a closed drawer mounts nothing
  expect(html).not.toMatch(RAW_KEY)
})

test('ux-UX-14: the change on a KPI tile carries its direction as text, not only as an icon and a colour', () => {
  expect(render(h(ui.KpiTile, { label: 'Omzet', value: '€ 73,8K', delta: { bp: 1220, label: 't.o.v. vorige maand' } }))).toContain('+12,2%')
  expect(render(h(ui.KpiTile, { label: 'Omzet', value: '€ 73,8K', delta: { bp: -350, label: 't.o.v. vorige maand' } }))).toContain('−3,5%')
  expect(render(h(ui.KpiTile, { label: 'Omzet', value: '€ 73,8K', delta: { bp: 0 } }))).toContain('>0,0%')
})

test('ux-UX-01: rejecting asks first, naming the proposal and saying that it is final', () => {
  const open = render(h(ui.RejectDialog, { what: 'Inkoopfactuur 2026-118 van Branderij Van Dijk B.V.', onClose: () => {}, onConfirm: () => {} }))
  for (const text of ['Voorstel afwijzen?', 'Inkoopfactuur 2026-118 van Branderij Van Dijk B.V.', 'Afwijzen is definitief', 'Wijs dit voorstel af', 'Annuleren']) expect(open).toContain(text)
  expect(render(h(ui.RejectDialog, { what: null, onClose: () => {}, onConfirm: () => {} }))).not.toContain('Afwijzen is definitief')
  expect(render(h(ui.RejectDialog, { what: 'x', onClose: () => {}, onConfirm: () => {} }), { lang: 'en' })).toContain('Rejecting is final')
  expect(open).not.toMatch(RAW_KEY)
})

test('ux-UX-08: a decision box that is quiet keeps its button locked without showing the errors', () => {
  const issues: ui.Issue[] = [{ severity: 'error', text: { nl: 'Geef de boeking een omschrijving', en: 'Describe the entry' } }]
  const quiet = render(h(ui.ConfirmStep, { summary: 'Nieuwe boeking', confirmLabel: 'Boek', onConfirm: () => {}, issues, quiet: true }))
  expect(quiet).not.toContain('Geef de boeking een omschrijving')
  expect(quiet).not.toContain('Los eerst')
  expect(quiet).toMatch(/<button[^>]*disabled=""[^>]*>Boek</)
  expect(render(h(ui.ConfirmStep, { summary: 'Nieuwe boeking', confirmLabel: 'Boek', onConfirm: () => {}, issues }))).toContain('Geef de boeking een omschrijving')
})
