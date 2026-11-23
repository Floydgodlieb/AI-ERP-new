import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { Bucket, CashView } from '../../../server/routes/forecast'
import { NEUTRAL_LEVERS } from '../../../shared/forecast/cash'
import { term, type Formula } from '../../../shared/forecast/explain'
import { SCENARIOS } from '../../../shared/forecast/scenarios'
import type { Meta } from '../../../shared/types'
import { LanguageProvider } from '../../lib/i18n'
import ForecastPage from '.'
import { demandPoints, leversFromQuery, leversToQuery, sameLevers } from './model'

const l = (nl: string, en = nl) => ({ nl, en })

test('levers come from the query string, pulled inside the range the API accepts', () => {
  expect(leversFromQuery(new URLSearchParams(''))).toEqual(NEUTRAL_LEVERS)
  expect(leversFromQuery(new URLSearchParams('revenue_growth_bp=1000&customer_delay_days=14&lose_largest_customer=true&tab=cash'))).toEqual({ ...NEUTRAL_LEVERS, revenue_growth_bp: 1000, customer_delay_days: 14, lose_largest_customer: true })
  // too large, too small, not a number, not whole, empty
  expect(leversFromQuery(new URLSearchParams('revenue_growth_bp=999999&supplier_delay_days=-99&price_change_bp=abc&hire_monthly_cents=1.5&investment_cents='))).toEqual({ ...NEUTRAL_LEVERS, revenue_growth_bp: 5000, supplier_delay_days: -15 })
})

test('levers go back into the query string without the neutral ones, next to what was there', () => {
  const growth = { ...NEUTRAL_LEVERS, revenue_growth_bp: -1500, lose_largest_customer: true }
  const q = leversToQuery(growth, new URLSearchParams('tab=cash&price_change_bp=500'))
  expect(q.toString()).toBe('tab=cash&revenue_growth_bp=-1500&lose_largest_customer=true')
  expect(sameLevers(leversFromQuery(q), growth)).toBe(true)
  expect(leversToQuery(NEUTRAL_LEVERS, q).toString()).toBe('tab=cash')
  // the named scenarios survive the round trip, so their card shows as chosen
  for (const s of SCENARIOS) expect(sameLevers(leversFromQuery(leversToQuery(s.levers, new URLSearchParams())), s.levers)).toBe(true)
})

test('demand points: sold weeks, then the flat expectation', () => {
  expect(demandPoints([], 500)).toEqual([])
  expect(demandPoints([{ period: '2026-11-02', qty_milli: 60000 }, { period: '2026-11-09', qty_milli: 45000 }], 52000, 2)).toEqual([
    { date: '2026-11-02', actual: 60000 },
    { date: '2026-11-09', actual: 45000, forecast: 45000 },
    { date: '2026-11-16', forecast: 52000 },
    { date: '2026-11-23', forecast: 52000 },
  ])
})

const formula = (key: string, value: number, unit: 'cents' | 'milli' = 'cents'): Formula => ({ key, title: l(key), expression: 'a', terms: [term('a', 'Deel', 'Part', value, unit)], result: term(key, key, key, value, unit) })
const split = { known_cents: 0, projected_cents: 0 }
const bucket = (label: string, from: string, to: string, closing: number): Bucket => ({
  label, from, to, inflow_cents: 250000, outflow_cents: 310000, closing_cents: closing, lower_cents: closing - 50000, upper_cents: closing + 50000,
  inflows: { receivables: { known_cents: 250000, projected_cents: 0 }, sales: split, tax_refund: split } as Bucket['inflows'],
  outflows: { payables: split } as Bucket['outflows'],
  drivers: [{ category: 'receivables', label: l('Openstaande facturen', 'Open invoices'), direction: 'in', cents: 250000, known_cents: 250000, projected_cents: 0, items: [{ label: '2026-0187 · Bakkerij Jansen', amount_cents: 151250, date: to, href: '/sales/187' }] }],
})
const scenarios = SCENARIOS.map((s, i) => ({ ...s, runwayMonths: i === 2 ? 2.4 : null, minBalance: { cents: i === 2 ? -148000 : 3655000, date: '2027-01-31' }, zeroDate: i === 2 ? '2027-01-28' : null, delta: { minBalance_cents: i === 2 ? -3803000 : 0, zeroDate_days: null } }))
const cash = {
  as_of: '2026-11-16', scenario: 'basis', levers: NEUTRAL_LEVERS, quality: { level: 'good', history_months: 12, note: l('Gebaseerd op 12 maanden historie.') }, opening_cash_cents: 5836000,
  weeks: [bucket('2026-W47', '2026-11-16', '2026-11-22', 5510000), bucket('2026-W48', '2026-11-23', '2026-11-29', 4985000)],
  months: [bucket('2026-11', '2026-11-16', '2026-11-30', 4985000)],
  runway_months: null, min_balance: { cents: 3655000, date: '2027-01-31' }, zero_date: null,
  explain: { runway: formula('runway', 3655000), minBalance: formula('min', 3655000), drivers: formula('drivers', 4000000) },
  scenarios, backtest: { months: [], mean_abs_error_cents: 81200, revenue_wape: 0.08, sentence: l('Getest op je eigen cijfers: gemiddeld € 812 ernaast.') },
} as unknown as CashView

const demand = [{
  item: { id: 12, sku: 'ESP-1', name_nl: 'Espresso bonen', name_en: 'Espresso beans', unit: 'kg' }, supplier: { id: 4, name: 'Brander' }, on_hand_milli: 40000,
  on_order: [{ po_id: 3, number: 'IO-2026-014', date: '2026-11-20', qty_milli: 280000 }], on_order_milli: 280000,
  history: [{ period: '2026-11-02', qty_milli: 60000 }, { period: '2026-11-09', qty_milli: 60000 }], sold_milli: 3120000,
  demand: { class: 'smooth', method: 'ses_20', confidence: 'low', per_period_milli: 60000, daily_milli: 8571, daily_sd_milli: 900, outliers: [{ period: '2026-06-01', qty_milli: 400000, used_milli: 90000 }], series: [], period_days: 7 },
  advice: {
    safety_stock_milli: 20000, reorder_point_milli: 140000, suggested_qty_milli: 280000, comfortable_qty_milli: 560000, days_of_cover: 4, stockout_date: '2026-11-20', order_by_date: '2026-11-17', alert: true,
    explain: { safety_stock: formula('safety', 20000, 'milli'), reorder_point: formula('point', 140000, 'milli'), suggested: formula('suggested', 280000, 'milli'), comfortable: formula('comfortable', 560000, 'milli') },
  },
  status: { status: 'ok', days_since_sale: 2, days_since_receipt: 14 }, reorder: true,
}] as unknown as ItemDemand[]

function page(path: string, client: QueryClient, lang = 'nl'): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: [path] }, h(ForecastPage)))))
  vi.unstubAllGlobals()
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '').replaceAll('&#x27;', "'")
}

test('the money tab shows scenarios side by side, levers from the URL, periods and their drivers', () => {
  const client = new QueryClient()
  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null })
  client.setQueryData(['/forecast/cash', null], cash)
  const html = page('/forecast', client)
  for (const text of [
    'Basis', 'Groei', 'Tegenwind', 'Getoond', 'Geen tekort verwacht in de komende 12 maanden', 'Het geld is op rond 28 jan 2027 (over 2,4 maanden)', '€ -38.030,00 t.o.v. Basis',
    'Omzetgroei (meer of minder verkopen)', 'max="5000"', 'Grootste klant valt weg', 'Terug naar Basis',
    'wk 47', '€ 55.100,00', 'Grootste bedragen in wk 47', 'Openstaande facturen', 'href="/sales/187"', 'Staat al vast: € 2.500,00',
    'Gebaseerd op 12 maanden historie.', 'gemiddeld € 812 ernaast', 'CSV',
  ]) expect(html).toContain(text)
  expect(html).not.toContain('Eigen scenario')
  expect(html).not.toMatch(/\b(common|overview|forecast)\.[a-z]/)

  // a what-if from the command bar: the sliders show it and no named scenario is marked
  const growth = { ...NEUTRAL_LEVERS, revenue_growth_bp: 1000 }
  client.setQueryData(['/forecast/cash', growth], cash)
  const whatIf = page('/forecast?revenue_growth_bp=1000', client)
  for (const text of ['Eigen scenario', '+10%', 'value="1000"']) expect(whatIf).toContain(text)
  expect(page('/forecast', client, 'en')).toContain('No shortfall expected in the next 12 months')
})

test('ux-UX-05 / ux-UX-13: a scenario card states the balance in 12 months against Basis; without history the presets are not shown', () => {
  const client = new QueryClient()
  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null })
  const ends = [23519987, 26294004, 11011266]
  client.setQueryData(['/forecast/cash', null], { ...cash, scenarios: scenarios.map((s, i) => ({ ...s, endBalance_cents: ends[i] })) })
  const html = page('/forecast', client)
  for (const text of ['Saldo over 12 maanden', '€ 235.199,87', '€ 262.940,04', '(+€ 27.740,17 t.o.v. Basis)', '(€ -125.087,21 t.o.v. Basis)']) expect(html).toContain(text)
  client.setQueryData(['/forecast/cash', null], { ...cash, quality: { ...cash.quality, history_months: 0 } })
  const fresh = page('/forecast', client)
  for (const text of ['Groei', 'Tegenwind', 'Saldo over 12 maanden']) expect(fresh).not.toContain(text)
})

test('the stock tab shows the date to act by, the quantity with its arithmetic and the way to the order proposal', () => {
  const client = new QueryClient()
  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null })
  expect(page('/forecast?tab=stock', client)).toContain('animate-pulse')
  client.setQueryData(['/forecast/demand', null], demand)
  const html = page('/forecast?tab=stock', client)
  for (const text of [
    'Espresso bonen', 'Nu bestellen', '4 dagen', '17 nov 2026', 'morgen', '280 kg', 'Waarom?', '8,571 per dag', 'Bestelpunt', '140 kg',
    'Bestelling IO-2026-014: 280 kg, verwacht op 20 nov 2026.', 'weinig verkoophistorie', 'Eenmalige grote orders niet meegeteld als normale vraag: 1.', 'Bestelvoorstel maken', 'Verkocht per week (kg)',
  ]) expect(html).toContain(text)
  expect(html).not.toMatch(/\b(common|overview|forecast)\.[a-z]/)
  client.setQueryData(['/forecast/demand', null], [])
  expect(page('/forecast?tab=stock', client)).toContain('Nog geen producten op voorraad')
})
