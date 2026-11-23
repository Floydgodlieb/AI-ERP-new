import { expect, test } from 'vitest'
import { date, money, moneyCompact, percent, qty, relDays } from './format'
import { translate } from './i18n'

// Intl separates the currency sign with a no-break space; compare on plain spaces.
const plain = (s: string) => s.replace(/[\u00a0\u202f]/g, ' ')

test('money, quantity and percent follow the language', () => {
  expect(plain(money(123456, 'nl'))).toBe('€ 1.234,56')
  expect(plain(money(123456, 'en'))).toBe('€1,234.56')
  expect(plain(money(-1250, 'nl'))).toBe('€ -12,50')
  expect(plain(money(5000, 'en', 'USD'))).toBe('US$50.00')
  expect(plain(moneyCompact(1234500, 'nl'))).toBe('€ 12,3K')
  expect(plain(moneyCompact(150000000, 'en'))).toBe('€1.5m') // en-GB abbreviates millions in lower case
  expect(qty(1500, 'nl')).toBe('1,5')
  expect(qty(12000, 'en')).toBe('12')
  expect(plain(percent(2100, 'nl'))).toBe('21%')
  expect(plain(percent(-350, 'en', 1))).toBe('-3.5%')
})

test('dates: short, long, timestamps and empty values', () => {
  expect(date('2026-11-16', 'nl')).toBe('16 nov 2026')
  expect(date('2026-11-16', 'en')).toBe('16 Nov 2026')
  expect(date('2026-11-16', 'nl', 'long')).toBe('maandag 16 november 2026')
  expect(date('2026-11-16', 'en', 'long')).toBe('Monday, 16 November 2026')
  expect(date('2026-01-01T23:59:59Z', 'nl')).toBe('1 jan 2026') // no time-zone shift
  expect(date(null, 'nl')).toBe('—')
})

test('relative days count from the business date', () => {
  const today = '2026-11-16'
  expect(relDays('2026-11-16', today, 'nl')).toBe('vandaag')
  expect(relDays('2026-11-17', today, 'nl')).toBe('morgen')
  expect(relDays('2026-11-21', today, 'nl')).toBe('over 5 dagen')
  expect(relDays('2026-11-13', today, 'nl')).toBe('3 dagen geleden')
  expect(relDays('2026-11-13', today, 'en')).toBe('3 days ago')
  expect(relDays('2026-12-01', today, 'en')).toBe('in 15 days')
})

test('translate: area prefix, placeholders, fallback to the key', () => {
  expect(translate('nl', 'sales.title')).toBe('Facturen')
  expect(translate('en', 'tax.title')).toBe('VAT return')
  expect(translate('nl', 'common.ai.local', { model: 'qwen3:8b' })).toBe('AI: lokaal · qwen3:8b')
  expect(translate('en', 'common.ai.local', {})).toBe('AI: local · {model}')
  expect(translate('en', 'nope.missing')).toBe('nope.missing')
  expect(translate('nl', 'purchases.days', { n: 1 })).toBe('1 dag') // n = 1 takes the '.one' form
  expect(translate('nl', 'purchases.days', { n: 4 })).toBe('4 dagen')
})

test('every dictionary has the same keys in both languages', async () => {
  const files = import.meta.glob<{ default: Record<'nl' | 'en', Record<string, string>> }>('../i18n/*.ts', { eager: true })
  expect(Object.keys(files).length).toBe(13)
  for (const [file, mod] of Object.entries(files)) {
    expect(Object.keys(mod.default.en).sort(), file).toEqual(Object.keys(mod.default.nl).sort())
    expect(mod.default.nl.title ?? mod.default.nl['nav.overview'], file).toBeTruthy()
  }
})

test('ux-UX-04: a ledger balance is shown without a minus, with its side in words', async () => {
  const { sided } = await import('./format')
  expect(plain(sided(-126086026, 'nl'))).toBe('€ 1.260.860,26 credit')
  expect(plain(sided(16196181, 'nl'))).toBe('€ 161.961,81 debet')
  expect(plain(sided(-1800000, 'en'))).toBe('€18,000.00 credit')
  expect(plain(sided(500, 'en'))).toBe('€5.00 debit')
  expect(plain(sided(0, 'nl'))).toBe('€ 0,00')
})

test('ux-UX-12: an entry description is shown in one language, also inside a reversal', async () => {
  const { entryText } = await import('./format')
  expect(entryText('Betaling / payment 2026-1959 Mevrouw T. Windhoek', 'nl')).toBe('Betaling 2026-1959 Mevrouw T. Windhoek')
  expect(entryText('Betaling / payment 2026-1959 Mevrouw T. Windhoek', 'en')).toBe('Payment 2026-1959 Mevrouw T. Windhoek')
  expect(entryText('Tegenboeking / reversal 12: Betaling / payment 2026-1959 X', 'en')).toBe('Reversal 12: Payment 2026-1959 X')
  expect(entryText('Voorraadcorrectie / stock adjustment ESP-1', 'nl')).toBe('Voorraadcorrectie ESP-1')
  expect(entryText('Aangifte / tax return 2026-07-01 - 2026-09-30', 'en')).toBe('Tax return 2026-07-01 - 2026-09-30')
  expect(entryText('2026-1978 The Copper Kettle Coffee Rooms Ltd', 'nl')).toBe('2026-1978 The Copper Kettle Coffee Rooms Ltd')
})

test('ux-UX-09: counted texts have a singular, and the payment step and the filed-return label come from the dictionaries', () => {
  const one = (key: string) => translate('nl', key, { n: 1, proposals: 1, auto: 0, unmatched: 2 })
  expect(one('inventory.summary')).toBe('1 product of dienst · voorraadwaarde')
  expect(one('overview.coverage')).toBe('1 regel gecontroleerd in de laatste 30 dagen')
  expect(one('overview.prepared')).toBe('1 nieuw voorstel staat klaar in de Inbox')
  expect(one('inbox.all.posts.bank_match')).toContain('1 bankregel wordt direct geboekt')
  expect(one('inbox.all.posts.journal')).toContain('1 boeking wordt direct geboekt')
  expect(one('tax.file.unmapped')).toContain('1 btw-regel valt in geen enkele rubriek')
  expect(one('books.chain.ok')).toContain('De enige boeking is nagerekend')
  expect(one('bank.match.done')).toBe('Voorstellen: 1 · automatisch geboekt: 0 · zonder voorstel: 2')
  expect(translate('en', 'inventory.summary', { n: 1 })).toBe('1 product or service · stock value')
  expect(translate('en', 'overview.prepared', { n: 1 })).toBe('1 new proposal is waiting in the Inbox')
  expect(translate('nl', 'inventory.summary', { n: 2 })).toBe('2 producten en diensten · voorraadwaarde')
  for (const key of ['sales.pay.noAmount', 'sales.pay.noDate', 'sales.pay.noBank']) for (const lang of ['nl', 'en'] as const) expect(translate(lang, key)).not.toBe(key)
  for (const key of ['common.add', 'common.check', 'common.link', 'common.stub']) expect(translate('nl', key)).toBe(key) // unused: removed
})
