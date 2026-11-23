import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import type { FiledTaxReturn, TaxReturnBox } from '../../../server/core/taxreturn'
import type { TaxPeriodRow } from '../../../server/routes/tax'
import tax from '../../i18n/tax'
import { translate } from '../../lib/i18n'
import { boxSections, filedBoxes, filedLabel, nextToFile, outcomeOf, periodKey } from './logic'

const box = (code: string, section: string, lines: number) => ({ code, section: { nl: section, en: section }, lines }) as unknown as TaxReturnBox
const period = (from: string, to: string, status: TaxPeriodRow['status'], return_id: number | null = null) =>
  ({ from, to, status, return_id, label: { nl: `${from} nl`, en: `${from} en` } }) as TaxPeriodRow

test('outcome follows the sign of the amount', () => {
  expect([outcomeOf(1), outcomeOf(-1), outcomeOf(0)]).toEqual(['payable', 'refund', 'nil'])
})

test('boxes are grouped under the headings of the form, in form order', () => {
  const sections = boxSections([box('1a', 'Binnenland', 3), box('1b', 'Binnenland', 0), box('3b', 'Buitenland', 1), box('5a', 'Totaal', 0)])
  expect(sections.map((s) => [s.section.nl, s.boxes.map((b) => b.code)])).toEqual([['Binnenland', ['1a', '1b']], ['Buitenland', ['3b']], ['Totaal', ['5a']]])
})

test('a filed box drills to the lines of its own period; a box without lines does not drill', () => {
  const filed = { id: 4, from: '2026-07-01', to: '2026-09-30', boxes: [box('1a', 'x', 3), box('5a', 'y', 0)] } as unknown as FiledTaxReturn
  expect(filedBoxes(filed).map((b) => b.query)).toEqual([{ box: '1a', from: '2026-07-01', to: '2026-09-30' }, null])
})

test('the oldest period that is not filed is the one to file; a filed return finds its label', () => {
  const periods = [period('2026-04-01', '2026-06-30', 'filed', 4), period('2026-07-01', '2026-09-30', 'open'), period('2026-10-01', '2026-12-31', 'current')]
  expect(periodKey(nextToFile(periods)!)).toBe('2026-07-01|2026-09-30')
  expect(nextToFile([periods[0]])).toBeUndefined()
  expect(filedLabel({ id: 4, from: '2026-04-01', to: '2026-06-30' } as FiledTaxReturn, periods).nl).toBe('2026-04-01 nl')
  expect(filedLabel({ id: 9, from: '2025-01-01', to: '2025-03-31' } as FiledTaxReturn, periods).en).toBe('2025-01-01 to 2025-03-31')
})

test('every text key used on the screen exists, in both languages', () => {
  expect(Object.keys(tax.en).sort()).toEqual(Object.keys(tax.nl).sort())
  for (const file of readdirSync(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')))
    for (const [, key] of readFileSync(`${__dirname}/${file}`, 'utf8').matchAll(/['`]((?:tax|common)\.[\w.]+)['`]/g)) expect(translate('nl', key), `${file}: ${key}`).not.toBe(key)
  // keys built at run time
  for (const key of ['outcome.payable', 'outcome.refund', 'outcome.nil', 'status.open', 'status.current', 'status.filed']) expect(tax.nl).toHaveProperty([key])
})
