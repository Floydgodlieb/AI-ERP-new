// Orders, reorder advice and stock rendered to HTML with seeded queries: no browser, no server.
import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ProposalView } from '../../../server/routes/ai'
import type { ItemDetail, ItemRow } from '../../../server/routes/items'
import type { PurchaseOrderRow, PurchaseOrderView } from '../../../server/routes/purchasing'
import type { Formula } from '../../../shared/forecast/explain'
import { LanguageProvider } from '../../lib/i18n'
import InventoryPage from '../inventory'
import InventoryDetail from '../inventory/Detail'
import PurchasesPage from '.'

const RAW_KEY = /\b(common|purchases|inventory)\.[a-z]/

const item = (over: Partial<ItemRow>): ItemRow => ({
  id: 3, sku: 'KOF-250', name_nl: 'Koffiebonen 250 g', name_en: 'Coffee beans 250 g', kind: 'stock', category: 'Koffie', unit: 'pc', sales_price_cents: 895, purchase_price_cents: 450,
  sales_tax_code_id: 1, purchase_tax_code_id: 2, revenue_account_id: 80, cogs_account_id: 70, inventory_account_id: 30, supplier_id: 10, lead_time_days: 7, min_order_qty_milli: 24000,
  on_hand_milli: 12000, stock_value_cents: 5400, active: 1, avg_cost_cents: 450, on_order_milli: 0, supplier_name: 'Branderij Noord', ...over,
})
const term = (key: string, value: number, unit: string) => ({ key, label: { nl: key, en: key }, value, unit })
const formula = { key: 'suggested', title: { nl: 'Besteladvies', en: 'Suggested order' }, expression: 'a', terms: [term('Verwachte vraag', 3000, 'milli_per_day')], result: term('Advies', 48000, 'milli') } as Formula
const demand = (i: ItemRow, over: Partial<ItemDemand> = {}): ItemDemand => ({
  item: i, supplier: { id: 10, name: 'Branderij Noord' }, on_hand_milli: i.on_hand_milli, on_order: [], on_order_milli: 0, history: [], sold_milli: 900000,
  demand: { class: 'smooth', confidence: 'ok', per_period_milli: 21000 } as unknown as ItemDemand['demand'],
  advice: {
    safety_stock_milli: 9000, reorder_point_milli: 30000, suggested_qty_milli: 48000, comfortable_qty_milli: 72000, days_of_cover: 4, stockout_date: '2026-11-20', order_by_date: '2026-11-17', alert: true,
    explain: { safety_stock: formula, reorder_point: formula, suggested: formula, comfortable: formula },
  },
  status: { status: 'ok', days_since_sale: 1, days_since_receipt: 30 }, reorder: true, ...over,
})
const beans = item({})
const filters = item({ id: 4, sku: 'FIL-100', name_nl: 'Filters', name_en: 'Filters', on_hand_milli: 0, stock_value_cents: 0, avg_cost_cents: null })
const advice = item({ id: 5, sku: 'ADV', name_nl: 'Advies', name_en: 'Advice', kind: 'service', unit: 'hr', supplier_id: null, supplier_name: null, on_hand_milli: 0, stock_value_cents: 0, avg_cost_cents: null })
const order = (over: Partial<PurchaseOrderRow>): PurchaseOrderRow => ({
  id: 7, number: 'PO-2026-0007', supplier_id: 10, status: 'ordered', order_date: '2026-11-10', expected_date: '2026-11-18', currency: 'EUR', notes: null, supplier_name: 'Branderij Noord', total_fc: 21600, ...over,
} as PurchaseOrderRow)
const proposal = {
  id: 9, kind: 'purchase_order', status: 'pending', consequence: { nl: 'Maak een concept-inkooporder van € 216,00 bij Branderij Noord.', en: 'Create a draft purchase order of € 216.00 with Branderij Noord.' },
  display: { type: 'purchase_order', supplier: { id: 10, name: 'Branderij Noord' }, currency: 'EUR', total_fc: 21600, lines: [{ item: { id: 3 }, qty_milli: 48000, unit_price_fc: 450, net_fc: 21600 }] },
} as unknown as ProposalView

function render(path: string, seed: (client: QueryClient) => void, lang = 'nl'): string {
  const client = new QueryClient()
  client.setQueryData(['meta'], { today: '2026-11-17', lock_date: null, company: null, accounts: [], tax_codes: [] })
  client.setQueryData(['counts'], { reorder: 2 })
  seed(client)
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const routes = h(Routes, null, h(Route, { path: 'purchases', element: h(PurchasesPage) }), h(Route, { path: 'inventory', element: h(InventoryPage) }), h(Route, { path: 'inventory/:id', element: h(InventoryDetail) }))
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: [path] }, routes))))
  vi.unstubAllGlobals()
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '').replaceAll('&#x27;', "'")
}

test('orders: list by status, and a placed order shows its next steps', () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(['/purchase-orders', null], [order({}), order({ id: 8, number: null, status: 'draft', total_fc: 5000 })])
    client.setQueryData(['/purchase-orders/7', null], {
      order: order({}), supplier: { id: 10, name: 'Branderij Noord', currency: 'EUR' }, total_fc: 21600, bills: [], bill: null,
      lines: [{ id: 1, po_id: 7, line_no: 1, item_id: 3, description: 'Koffiebonen 250 g', qty_milli: 48000, unit_price_fc: 450, sku: 'KOF-250', unit: 'pc' }],
    } as unknown as PurchaseOrderView)
  }
  const nl = render('/purchases?tab=orders&order=7', seed)
  for (const text of ['Inkoopfacturen', 'Bestellingen', 'Besteladvies', 'PO-2026-0007', 'Nog geen nummer', 'Branderij Noord', '€ 216,00', 'Besteld', 'Concept', '48 stuks', 'Markeer als ontvangen', 'Bestelling annuleren', 'Maak inkoopfactuur (concept)'])
    expect(nl).toContain(text)
  expect(nl).not.toContain('Concept opslaan') // a placed order is read-only
  expect(nl).not.toMatch(RAW_KEY)
  expect(render('/purchases?tab=orders&status=draft', seed)).not.toContain('PO-2026-0007')
  const en = render('/purchases?tab=orders&order=7', seed, 'en')
  for (const text of ['Purchase orders', 'Mark as received', 'Make purchase invoice (draft)']) expect(en).toContain(text)
  expect(en).not.toMatch(RAW_KEY)
})

test('reorder advice: per supplier, order-by date, the prepared order to approve, the deep-linked item marked', () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(['/forecast/demand', null], [demand(beans), demand(filters, { supplier: null })])
    client.setQueryData(['/ai/proposals', { status: 'pending', kind: 'purchase_order' }], [proposal])
    client.setQueryData(['/purchase-orders', null], [])
  }
  const nl = render('/purchases?tab=reorder&item=3', seed)
  for (const text of [
    'Bestel uiterlijk', '17 nov 2026', 'vandaag', '48 stuks', 'Klaargezet', '4 dagen', '20 nov 2026', 'Waarom?', 'bg-warn-soft',
    'Maak een concept-inkooporder van € 216,00 bij Branderij Noord.', 'Keur goed: conceptbestelling van 1 product, € 216,00', 'Zonder vaste leverancier',
  ]) expect(nl).toContain(text)
  expect(nl.indexOf('Branderij Noord')).toBeLessThan(nl.indexOf('Zonder vaste leverancier'))
  expect(nl).not.toMatch(RAW_KEY)
  expect(render('/purchases?tab=reorder', seed, 'en')).not.toMatch(RAW_KEY)
  // without a prepared order the button makes a draft itself
  const bare = render('/purchases?tab=reorder', (client) => { seed(client); client.setQueryData(['/ai/proposals', { status: 'pending', kind: 'purchase_order' }], []) })
  expect(bare).toContain('Maak conceptbestelling (1 product)')
})

test('stock: list with status chips and filters, detail with moves, forecast and count', () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(['/items', null], [beans, filters, advice])
    client.setQueryData(['/forecast/demand', null], [demand(beans), demand(filters, { reorder: false })])
    client.setQueryData(['/items/3', null], {
      item: beans, moves_total: 1, sold: [{ month: '2026-10', qty_milli: 80000 }, { month: '2026-11', qty_milli: 40000 }],
      moves: [{ id: 1, item_id: 3, date: '2026-11-12', qty_milli: -2000, value_cents: -900, reason: 'sale', journal_entry_id: 55, description: 'Factuur 2026-0187', source_type: 'invoice', source_id: 187 }],
    } as unknown as ItemDetail)
    client.setQueryData(['/forecast/demand/3', null], demand(beans))
  }
  const list = render('/inventory', seed)
  for (const text of ['Voorraad', '3 producten en diensten', '€ 54,00', 'Koffiebonen 250 g', 'KOF-250', '12 stuks', 'Bijna op', 'Niet op voorraad', 'Dienst', 'Nieuw'])
    expect(list).toContain(text)
  expect(list).not.toMatch(RAW_KEY)
  expect(render('/inventory?status=out', seed)).not.toContain('Koffiebonen')
  expect(render('/inventory?kind=service&q=adv', seed)).not.toContain('Filters')
  expect(render('/inventory', seed, 'en')).not.toMatch(RAW_KEY)

  const detail = render('/inventory/3', seed)
  for (const text of ['Koffiebonen 250 g', 'Branderij Noord', 'Bijna op', 'Voorraad tellen', '€ 4,50', 'Verkoop', 'Factuur 2026-0187', '-2', 'Bestel uiterlijk', '17 nov 2026', '48 stuks', 'Waarom?'])
    expect(detail).toContain(text)
  expect(detail).not.toMatch(RAW_KEY)
  expect(render('/inventory/3', seed, 'en')).not.toMatch(RAW_KEY)
})
