import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { Briefing } from '../../../server/insights/briefing'
import type { Kpi } from '../../../server/insights/kpis'
import type { Overview } from '../../../server/routes/insights'
import type { CashBucket } from '../../../shared/forecast/cash'
import { term, type Formula } from '../../../shared/forecast/explain'
import type { Counts, Meta } from '../../../shared/types'
import { LanguageProvider } from '../../lib/i18n'
import OverviewPage from '.'
import { cashPoints, changeBp, periodLabel, termValue, todayQueues, whyProps } from './model'

const plain = (s: string) => s.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '')
const l = (nl: string, en = nl) => ({ nl, en })

test('a plain chain formula gets an operator per row, anything else lists its terms', () => {
  const margin: Formula = {
    key: 'gross_margin', title: l('Brutomarge', 'Gross margin'), expression: 'revenue - cogs',
    terms: [term('revenue', 'Omzet', 'Revenue', 4893500, 'cents'), term('cogs', 'Inkoopwaarde', 'Cost of sales', 2100000, 'cents')],
    result: term('gross_margin', 'Brutomarge', 'Gross margin', 2793500, 'cents'), date: '2026-11-16',
  }
  const why = whyProps(margin, 'nl')
  expect(plain(why.formula)).toBe('Brutomarge = Omzet − Inkoopwaarde')
  expect(why.terms.map((t) => [t.op, t.label, plain(t.value)])).toEqual([[undefined, 'Omzet', '€ 48.935,00'], ['−', 'Inkoopwaarde', '€ 21.000,00'], ['=', 'Brutomarge', '€ 27.935,00']])
  expect(why.note).toBe('16 nov 2026')

  const order: Formula = {
    key: 'suggested', title: l('Besteladvies'), expression: 'ceil((reorder_point - on_hand) / min_order_qty) * min_order_qty',
    terms: [term('reorder_point', 'Bestelpunt', 'Reorder point', 120000, 'milli'), term('on_hand', 'Op voorraad', 'In stock', 40000, 'milli'), term('min_order_qty', 'Minimale bestelling', 'Minimum order', 50000, 'milli')],
    result: term('suggested', 'Besteladvies', 'Suggested', 100000, 'milli'),
  }
  const complex = whyProps(order, 'nl')
  expect(complex.formula).toBe('Besteladvies = naar boven afgerond ((Bestelpunt − Op voorraad) ÷ Minimale bestelling) × Minimale bestelling')
  // the engine's function names and powers never reach the screen
  const fn = (expression: string, lang: 'nl' | 'en') => whyProps({ ...order, expression }, lang).formula
  expect(fn('sqrt(on_hand^2 + min_order_qty^2)', 'nl')).toBe('Besteladvies = de wortel van (Op voorraad² + Minimale bestelling²)')
  expect(fn('median(on_hand, on_hand)', 'en')).toBe('Besteladvies = the middle one of (In stock, In stock)')
  expect(complex.terms.map((t) => t.op)).toEqual([undefined, undefined, undefined, '='])
  // account codes are keys too
  expect(whyProps({ key: 'cash', title: l('Geld'), expression: '1100 + 1110', terms: [term('1100', 'Bank', 'Bank', 5, 'cents'), term('1110', 'Spaarrekening', 'Savings', 7, 'cents')], result: term('cash', 'Geld', 'Money', 12, 'cents') }, 'nl').terms.map((t) => t.op)).toEqual([undefined, '+', '='])
})

test('terms are shown in their own unit, in the language', () => {
  expect(termValue({ value: 1250, unit: 'bp' }, 'nl')).toBe('12,5%')
  expect(termValue({ value: 1, unit: 'days' }, 'nl')).toBe('1 dag')
  expect(termValue({ value: 14, unit: 'days' }, 'en')).toBe('14 days')
  expect(termValue({ value: 3.5, unit: 'months' }, 'nl')).toBe('3,5 maanden')
  expect(termValue({ value: 1500, unit: 'milli' }, 'nl')).toBe('1,5')
  expect(termValue({ value: 8571, unit: 'milli_per_day' }, 'en')).toBe('8.571 per day')
  expect(termValue({ value: 1.65, unit: 'factor' }, 'nl')).toBe('1,65')
})

test('change in basis points; nothing to compare with is no change', () => {
  expect(changeBp(110, 100)).toBe(1000)
  expect(changeBp(-50, -100)).toBe(5000) // a smaller loss is an improvement
  expect(changeBp(100, 0)).toBeNull()
})

test('the Today card links at most four queues that have work', () => {
  const counts: Counts = { checked: 412, proposals: 7, bank_open: 123, drafts: 2, reorder: 3, overdue_receivables: 4 }
  const all = todayQueues(counts)
  expect(all.waiting).toBe(139)
  expect(all.queues.map((q) => [q.key, q.count, q.href])).toEqual([['proposals', 7, '/inbox'], ['bank_open', 123, '/bank?status=open'], ['overdue_receivables', 4, '/sales?filter=overdue'], ['reorder', 3, '/purchases?tab=reorder']])
  expect(todayQueues({ ...counts, proposals: 0, reorder: 0 }).queues.map((q) => q.key)).toEqual(['bank_open', 'overdue_receivables', 'drafts'])
  expect(todayQueues({ checked: 9, proposals: 0, bank_open: 0, drafts: 0, reorder: 0, overdue_receivables: 0 })).toEqual({ waiting: 0, queues: [] })
})

test('period labels', () => {
  expect(periodLabel('2026-W47', 'nl')).toBe('wk 47')
  expect(periodLabel('2026-11', 'nl')).toBe('nov')
  expect(periodLabel('2027-03', 'en', true)).toBe('Mar 2027')
})

const split = (known_cents: number, projected_cents = 0) => ({ known_cents, projected_cents })
const bucket = (to: string, closing: number, receivables: number, payables: number): CashBucket => ({
  label: to.slice(0, 7), from: to, to, inflow_cents: 0, outflow_cents: 0, closing_cents: closing, lower_cents: closing - 100, upper_cents: closing + 100,
  inflows: { receivables: split(receivables), sales: split(0, 900), tax_refund: split(0) } as CashBucket['inflows'],
  outflows: { payables: split(payables) } as CashBucket['outflows'],
})

test('cash points join history and forecast today and follow what is already certain', () => {
  const points = cashPoints({ date: '2026-11-16', cents: 1000 }, [bucket('2026-11-16', 990, 50, 0), bucket('2026-11-22', 1500, 300, 100)], [{ date: '2026-11-09', balance_cents: 800 }, { date: '2026-11-16', balance_cents: 1000 }])
  expect(points).toEqual([
    { date: '2026-11-09', actual: 800 },
    { date: '2026-11-16', actual: 1000, forecast: 1000, low: 1000, high: 1000, scenarios: { known: 1000 } },
    { date: '2026-11-22', forecast: 1500, low: 1400, high: 1600, scenarios: { known: 1250 } }, // the one-day period before it still counts
  ])
})

const formula = (key: string, value: number): Formula => ({ key, title: l(key), expression: 'a', terms: [term('a', 'Deel', 'Part', value, 'cents')], result: term(key, key, key, value, 'cents') })
const kpi = (key: string, nl: string, value: number): Kpi => ({
  key, label: l(nl), value_cents: value, prev_month_cents: Math.round(value * 0.9), prev_year_cents: 0,
  series: [{ month: '2026-10', value_cents: value - 5 }, { month: '2026-11', value_cents: value }], why: formula(key, value), drill: { grp: 'revenue' },
})
const aged = { current_cents: 100000, days_1_30_cents: 50000, days_31_60_cents: 0, days_61_90_cents: 0, days_90_plus_cents: 25000, total_cents: 175000 }
const overview: Overview = {
  counts: { checked: 412, proposals: 7, bank_open: 0, drafts: 2, reorder: 0, overdue_receivables: 4 },
  kpis: {
    as_of: '2026-11-16', from: '2026-11-01',
    revenue: kpi('revenue', 'Omzet', 4893500),
    gross_margin: { ...kpi('gross_margin', 'Brutomarge', 2000000), margin_bp: 4087, prev_month_bp: 4000, prev_year_bp: null },
    operating_costs: kpi('operating_costs', 'Kosten', 1500000),
    result: { ...kpi('result', 'Resultaat', 500000), drill: null },
    cash: kpi('cash', 'Geld op de bank', 5836000),
    receivables: { ...kpi('receivables', 'Nog te ontvangen', 175000), overdue_cents: 75000, avg_days_to_pay: 23 },
    payables: { ...kpi('payables', 'Nog te betalen', 90000), overdue_cents: 0 },
    stock: kpi('stock', 'Voorraadwaarde', 640000),
    charts: {
      months: [{ month: '2026-10', revenue_cents: 5521000, costs_cents: 3902000, result_cents: 1619000 }, { month: '2026-11', revenue_cents: 4893500, costs_cents: 3688000, result_cents: 1205500 }],
      cash_weeks: [{ date: '2026-11-09', balance_cents: 6071000 }, { date: '2026-11-16', balance_cents: 5836000 }],
      revenue_by_group: [{ key: 'koffie', label: l('koffie'), value_cents: 4000000 }],
      top_customers: [{ key: '3', label: l('Bakkerij Jansen'), value_cents: 3000000, drill: { grp: 'revenue', contact_id: 3 } }],
      aged_receivables: aged,
    },
  },
  insights: [{
    key: 'stockout:12', severity: 'act', title: l('Espresso raakt op', 'Espresso is running out'), body: l('Nog 40 kg, genoeg voor 5 dagen.'), amount_cents: 98000, due: '2026-11-18',
    figures: [term('on_hand', 'Op voorraad', 'In stock', 40000, 'milli')], why: formula('cover', 500), action: { label: l('Bestel 280 kg bij Brander'), href: '/purchases?tab=reorder&item=12' },
  }],
  tax: { from: '2026-07-01', to: '2026-09-30', due_date: '2026-10-31', amount_cents: 412300, status: 'open', label: l('3e kwartaal 2026', 'Q3 2026'), days_left: -16 },
}

function page(client: QueryClient, lang = 'nl'): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, null, h(OverviewPage)))))
  vi.unstubAllGlobals()
  return plain(html)
}

test('the home screen shows today, the briefing, tiles, insights and the tax card', () => {
  expect(page(new QueryClient())).toContain('animate-pulse') // loading

  const client = new QueryClient()
  client.setQueryData<Partial<Meta>>(['meta'], { today: '2026-11-16', company: null, ai: { available: false, engine: 'rules', model: null } })
  client.setQueryData<Overview>(['/insights/overview', null], overview)
  client.setQueryData<Partial<Briefing>>(['/insights/briefing', { lang: 'nl' }], { text: 'Espresso raakt op. Er wacht op je: 7 voorstellen.', engine: 'ollama:qwen3:8b' })
  const html = page(client)
  for (const text of [
    'maandag 16 november 2026', '412 regels gecontroleerd in de laatste 30 dagen', '13 wachten op jou', 'href="/inbox"', 'href="/sales?filter=overdue"', 'href="/sales?status=draft"',
    'Er wacht op je: 7 voorstellen.', 'lokale AI (qwen3:8b)',
    'Omzet', 'Brutomarge · 40,9%', '€ 48,9K', '11,1%', 't.o.v. vorige maand', 'Waarom?',
    'Actie nodig', 'Espresso raakt op', 'Op voorraad: 40', 'Bestel 280 kg bij Brander', 'Verbergen voor 30 dagen',
    '3e kwartaal 2026', 'Nog indienen', '€ 4.123,00', 'Uiterlijk 31 okt 2026', '16 dagen geleden',
    'Omzet en kosten per maand', 'Nog te ontvangen · ', '€ 1.750,00', 'Ouder dan 90 dagen', 'Klanten betalen gemiddeld 23 dagen',
  ]) expect(html).toContain(text)
  expect(html).not.toMatch(/\b(common|overview|forecast)\.[a-z]/)
  expect(html).not.toContain('href="/bank?status=open"') // an empty queue is not shown

  const en = page(client, 'en')
  for (const text of ['412 lines checked in the last 30 days', 'Action needed', 'Espresso is running out', 'Q3 2026', 'To be filed', 'vs last month']) expect(en).toContain(text)
})

test('ux-UX-13: a figure with nothing behind it yet says so instead of showing an empty sum', () => {
  const empty = { key: 'cash', title: { nl: 'Geld op de bank', en: 'Money in the bank' }, expression: '', terms: [], result: { key: 'cash', label: { nl: 'Geld op de bank', en: 'Money in the bank' }, value: 0, unit: 'cents' } } as Parameters<typeof whyProps>[0]
  expect(whyProps(empty, 'nl')).toMatchObject({ formula: 'Geld op de bank: nog niets geboekt', terms: [{ label: 'Geld op de bank', op: '=' }] })
  expect(whyProps(empty, 'en').formula).toBe('Money in the bank: nothing posted yet')
})
