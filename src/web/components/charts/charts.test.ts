import { createElement as h, type ReactNode } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { LanguageProvider } from '../../lib/i18n'
import { AgingBars, BarSeries, ForecastBand, Legend, Sparkline, TrendArea, forecastRows, slotColor, sparkPoints } from '.'
import { niceTicks } from './theme'

function render(node: ReactNode, lang = 'nl'): string {
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client: new QueryClient() }, h(LanguageProvider, null, node)))
  vi.unstubAllGlobals()
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '')
}

test('palette slots are fixed and never cycled', () => {
  expect(slotColor(1)).toBe('var(--color-chart-1)')
  expect(slotColor(8)).toBe('var(--color-chart-8)')
  for (const slot of [0, 9, 1.5, NaN]) expect(slotColor(slot)).toBe('var(--color-chart-muted)')
})

test('axis ticks are round, cover the data and always include zero', () => {
  expect(niceTicks([3842000, 5521000])).toEqual([0, 2000000, 4000000, 6000000]) // € 0 / 20K / 40K / 60K
  expect(niceTicks([-149000, 1619000])).toEqual([-500000, 0, 500000, 1000000, 1500000, 2000000])
  expect(niceTicks([-1480000, 6480000, null, undefined])).toEqual([-2000000, 0, 2000000, 4000000, 6000000, 8000000])
  expect(niceTicks([-300, -20])).toEqual([-300, -200, -100, 0]) // only losses: the axis ends at zero
  expect(niceTicks([1, 2, 3])).toEqual([0, 1, 2, 3]) // small counts: whole steps
  expect(niceTicks([])).toEqual([0, 1])
  expect(niceTicks([0, 0])).toEqual([0, 1])
})

test('sparkline points span the box, highest value on top', () => {
  expect(sparkPoints([10, 20, 15])).toEqual([{ x: 0, y: 100 }, { x: 50, y: 0 }, { x: 100, y: 50 }])
  expect(sparkPoints([7, 7])).toEqual([{ x: 0, y: 50 }, { x: 100, y: 50 }]) // flat: no division by zero
  expect(render(h(Sparkline, { values: [5], label: 'Omzet' }))).toBe('')
  expect(render(h(Sparkline, { values: [-300, 100], label: 'Resultaat' }))).toContain('aria-label="Resultaat"')
})

test('forecast rows carry the band as a pair and scenarios as fields', () => {
  expect(
    forecastRows([
      { date: '2026-10-31', actual: 1000 },
      { date: '2026-11-30', actual: 1200, forecast: 1200 },
      { date: '2026-12-31', forecast: 900, low: 500, high: 1300, scenarios: { groei: 1500, tegenwind: null } },
    ]),
  ).toEqual([
    { date: '2026-10-31', actual: 1000, band: null },
    { date: '2026-11-30', actual: 1200, forecast: 1200, band: null },
    { date: '2026-12-31', forecast: 900, band: [500, 1300], 's:groei': 1500, 's:tegenwind': null },
  ])
})

test('every chart names itself, shows a legend for several series and carries its figures as a table', () => {
  const trend = render(h(TrendArea, { label: 'Omzet', compareLabel: 'Vorig jaar', data: [{ x: 'okt', value: 4250000, compare: 3900000 }, { x: 'nov', value: -12550 }] }))
  for (const text of ['aria-label="Omzet"', 'Vorig jaar', 'Periode', '€ 42.500,00', '€ 39.000,00', '€ -125,50']) expect(trend).toContain(text)
  expect(render(h(TrendArea, { label: 'Omzet', data: [{ x: 'okt', value: 1 }] }))).not.toContain('<ul') // one series: no legend

  const bars = render(
    h(BarSeries<{ x: string; in: number; out: number }>, {
      label: 'Geld in en uit',
      unit: 'count',
      onBarClick: () => {},
      data: [{ x: 'wk 46', in: 12, out: 1234 }],
      series: [{ key: 'in', label: 'Bij' }, { key: 'out', label: 'Af', slot: 4 }],
    }),
  )
  for (const text of ['Geld in en uit', 'Bij', 'Af', 'wk 46', '>1.234</button>', 'var(--color-chart-4)']) expect(bars).toContain(text)

  const forecast = render(
    h(ForecastBand, {
      label: 'Banksaldo',
      today: '2026-11-16',
      scenarios: [{ key: 'groei', label: 'Groei' }],
      data: [{ date: '2026-11-15', actual: 5000000, forecast: 5000000 }, { date: '2026-12-31', forecast: 4000000, low: 3000000, high: 5500000, scenarios: { groei: 6000000 } }],
    }),
    'en',
  )
  for (const text of ['Actual', 'Expected', 'Uncertainty', 'Groei', '15 Nov 2026', '€30,000.00 – €55,000.00', '€60,000.00']) expect(forecast).toContain(text)

  const aging = render(
    h(AgingBars, {
      label: 'Nog te ontvangen',
      onBucketClick: () => {},
      buckets: [{ key: 'a', label: 'Nog niet vervallen', cents: 2000000 }, { key: 'b', label: '90+ dagen', cents: 500000, tone: 'danger' }, { key: 'c', label: 'Leeg', cents: 0 }],
    }),
  )
  for (const text of ['<button', 'Nog niet vervallen', '€ 20.000,00', 'width:25%', 'bg-danger', 'width:0']) expect(aging).toContain(text)

  expect(render(h(Legend, { items: [{ label: 'Basis', color: slotColor(1), kind: 'dash' }] }))).toContain('border-dashed')
})
