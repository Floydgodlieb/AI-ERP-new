import { useMemo } from 'react'
import { daysBetween, localToday } from '../../shared/dates'
import { formatMoney, formatPercentBp, formatQty } from '../../shared/money'
import { useI18n, type Lang } from './i18n'
import { useMeta } from './meta'

export const LOCALE = { nl: 'nl-NL', en: 'en-GB' } as const

export const money = (cents: number, lang: Lang, currency = 'EUR'): string => formatMoney(cents, currency, LOCALE[lang])
/** For tiles and chart axes: € 12,3K / € 1,2 mln. */
export const moneyCompact = (cents: number, lang: Lang, currency = 'EUR'): string => formatMoney(cents, currency, LOCALE[lang], { compact: true })
export const qty = (milli: number, lang: Lang): string => formatQty(milli, LOCALE[lang])
export const percent = (bp: number, lang: Lang, digits = 0): string => formatPercentBp(bp, LOCALE[lang], digits)

/** Exact text of a scaled integer without grouping, for inputs and CSV: decimalText(-123456, 2, 'nl') = "-1234,56". */
export function decimalText(n: number, digits: number, lang: Lang): string {
  const s = String(Math.abs(n)).padStart(digits + 1, '0')
  return (n < 0 ? '-' : '') + s.slice(0, -digits) + (lang === 'nl' ? ',' : '.') + s.slice(-digits)
}

/** Editable text of a quantity in thousandths: exact, no grouping, no trailing zeros ("1,5"). */
export const qtyText = (milli: number, lang: Lang): string => decimalText(milli, 3, lang).replace(/[.,]?0+$/, '')

const DATE_STYLE = {
  short: { day: 'numeric', month: 'short', year: 'numeric' },
  long: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
} as const

/** 'YYYY-MM-DD' (or a timestamp starting with it) → "16 nov 2026" / "maandag 16 november 2026". Null → "—". */
export function date(iso: string | null | undefined, lang: Lang, style: 'short' | 'long' = 'short'): string {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)
  return new Intl.DateTimeFormat(LOCALE[lang], { ...DATE_STYLE[style], timeZone: 'UTC' }).format(Date.UTC(y, m - 1, d))
}

/** Whole days from `today` to `iso` in words: "vandaag", "morgen", "over 5 dagen", "3 dagen geleden". */
export const relDays = (iso: string, today: string, lang: Lang): string =>
  new Intl.RelativeTimeFormat(LOCALE[lang], { numeric: 'auto' }).format(daysBetween(today, iso.slice(0, 10)), 'day')

/** A ledger balance for people who are not bookkeepers: no minus sign, the side in words ("€ 1.260,00 credit"). */
export const sided = (cents: number, lang: Lang, currency = 'EUR'): string =>
  cents === 0 ? money(0, lang, currency) : `${money(Math.abs(cents), lang, currency)} ${cents < 0 ? 'credit' : lang === 'nl' ? 'debet' : 'debit'}`

// the kernel writes these entry descriptions in both languages at once (research/foundation-notes.md): the screens show one
const MIXED: [string, string][] = [['Betaling', 'Payment'], ['Tegenboeking', 'Reversal'], ['Voorraadcorrectie', 'Stock adjustment'], ['Aangifte', 'Tax return']]
/** A journal entry's description in the reader's language. */
export const entryText = (description: string, lang: Lang): string =>
  MIXED.reduce((s, [nl, en]) => s.replaceAll(`${nl} / ${en.toLowerCase()} `, `${lang === 'nl' ? nl : en} `), description)

/** The formatters bound to the current language, the company's currency and the server's business date. */
export function useFmt() {
  const { lang } = useI18n()
  const meta = useMeta().data
  const base = meta?.company?.base_currency ?? 'EUR'
  const today = meta?.today ?? localToday()
  return useMemo(
    () => ({
      money: (cents: number, currency = base) => money(cents, lang, currency),
      sided: (cents: number) => sided(cents, lang, base),
      entryText: (description: string) => entryText(description, lang),
      moneyCompact: (cents: number, currency = base) => moneyCompact(cents, lang, currency),
      qty: (milli: number) => qty(milli, lang),
      percent: (bp: number, digits = 0) => percent(bp, lang, digits),
      date: (iso: string | null | undefined, style: 'short' | 'long' = 'short') => date(iso, lang, style),
      relDays: (iso: string) => relDays(iso, today, lang),
    }),
    [lang, base, today],
  )
}
