import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import books from '../../i18n/books'
import { translate } from '../../lib/i18n'
import { auditDetail, checkDraft, localStamp, emptyLine, monthQuery, presetAsOf, presetPeriod, toJournalInput, type Draft } from './logic'

test('period presets: a running period ends today, a past one is whole', () => {
  const today = '2026-11-16'
  expect(presetPeriod('this_year', today)).toEqual({ from: '2026-01-01', to: today })
  expect(presetPeriod('this_quarter', today)).toEqual({ from: '2026-10-01', to: today })
  expect(presetPeriod('last_month', today)).toEqual({ from: '2026-10-01', to: '2026-10-31' })
  expect(presetPeriod('last_quarter', today)).toEqual({ from: '2026-07-01', to: '2026-09-30' })
  expect(presetPeriod('last_year', today)).toEqual({ from: '2025-01-01', to: '2025-12-31' })
  expect(presetPeriod('last_month', '2026-01-10')).toEqual({ from: '2025-12-01', to: '2025-12-31' })
  expect(presetAsOf('today', today)).toBe(today)
  expect(presetAsOf('last_quarter', today)).toBe('2026-09-30')
})

test('a month column drills to that month, clipped to the report period', () => {
  const period = { from: '2026-01-15', to: '2026-11-16' }
  expect(monthQuery({ grp: 'revenue' }, '2026-03', period)).toEqual({ grp: 'revenue', from: '2026-03-01', to: '2026-03-31' })
  expect(monthQuery({ grp: 'revenue' }, '2026-01', period).from).toBe('2026-01-15')
  expect(monthQuery({ grp: 'revenue' }, '2026-11', period).to).toBe('2026-11-16')
})

test('manual entry: the live check and the API input', () => {
  const draft: Draft = {
    date: '2026-11-16', description: ' Correctie ',
    lines: [{ account_id: 5, debit_cents: 12100, credit_cents: null, memo: ' x ' }, { account_id: 9, debit_cents: null, credit_cents: 12100, memo: '' }, emptyLine()],
  }
  expect(checkDraft(draft, null)).toEqual({ debit_cents: 12100, credit_cents: 12100, problems: [] })
  expect(toJournalInput(draft)).toEqual({
    date: '2026-11-16', description: 'Correctie',
    lines: [{ account_id: 5, debit_cents: 12100, credit_cents: 0, memo: 'x' }, { account_id: 9, debit_cents: 0, credit_cents: 12100, memo: null }],
  })
  expect(checkDraft(draft, '2026-11-16').problems).toEqual(['locked'])
  expect(checkDraft({ ...draft, lines: [draft.lines[0], { ...draft.lines[1], credit_cents: 12000 }] }, null).problems).toEqual(['unbalanced'])
  expect(checkDraft({ date: null, description: '', lines: [emptyLine(), emptyLine()] }, null).problems).toEqual(['date', 'description', 'lines'])
  // both sides on one line, and a line without an account
  expect(checkDraft({ ...draft, lines: [{ account_id: null, debit_cents: 100, credit_cents: 100, memo: '' }, draft.lines[1]] }, null).problems).toEqual(['account', 'amount', 'unbalanced'])
})

test('audit detail is one line in the reader\'s words: amounts and dates formatted, internal ids left out', () => {
  const f = { money: (c: number) => `€${c / 100}`, qty: (m: number) => `${m / 1000}x`, date: (d: string) => d.split('-').reverse().join('-') }
  const label = (k: string) => ({ from: 'van', to: 't/m', changed: 'velden gewijzigd', true: 'ja' } as Record<string, string>)[k] ?? null
  expect(auditDetail(null, f, label)).toBe('')
  expect(auditDetail({ from: '2026-07-01', to: '2026-09-30', note: null, changed: ['name', 'iban'], sha256: 'abc', invoice_id: 7 }, f, label)).toBe('van: 01-07-2026 · t/m: 30-09-2026 · velden gewijzigd: 2')
  expect(auditDetail({ qty_milli: -1000, value_cents: -1120, entry_id: 5, edited: true }, f, label)).toBe('qty_milli: -1x · value_cents: €-11.2 · entry_id: 5 · edited: ja')
})

test('a log timestamp is shown on the local clock', () => {
  const at = '2026-11-17T18:06:50.131Z'
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  expect(localStamp(at)).toEqual({ date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` })
})

test('every text key used on the screen exists, in both languages', () => {
  expect(Object.keys(books.en).sort()).toEqual(Object.keys(books.nl).sort())
  for (const file of readdirSync(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')))
    for (const [, key] of readFileSync(`${__dirname}/${file}`, 'utf8').matchAll(/['`]((?:books|common)\.[\w.]+)['`]/g)) expect(translate('nl', key), `${file}: ${key}`).not.toBe(key)
})

test('ux-UX-08: a new entry nobody typed in yet is untouched, so its errors wait', async () => {
  const { untouched } = await import('./logic')
  const blank: Draft = { date: '2026-11-17', description: '', lines: [emptyLine(), emptyLine()] }
  expect(checkDraft(blank, null).problems.length).toBeGreaterThan(0) // it is incomplete, but nothing was done wrong yet
  expect(untouched(blank)).toBe(true)
  expect(untouched({ ...blank, description: 'a' })).toBe(false)
  expect(untouched({ ...blank, lines: [emptyLine(), { ...emptyLine(), debit_cents: 100 }] })).toBe(false)
  expect(untouched({ ...blank, lines: [emptyLine(), { ...emptyLine(), account_id: 4 }] })).toBe(false)
})
