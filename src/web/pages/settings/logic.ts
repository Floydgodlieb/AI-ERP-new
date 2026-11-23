// The Instellingen screen without JSX: the company form, which field an API error belongs to, exchange rates as text.
import type { CompanyProfile, L10n } from '../../../shared/types'
import { ApiFailure } from '../../lib/api'
import { decimalText } from '../../lib/format'
import type { Lang } from '../../lib/i18n'

export type CompanyField = keyof CompanyProfile
/** What the API refuses when empty. */
export const REQUIRED: CompanyField[] = ['name', 'legal_form', 'company_no', 'vat_id', 'iban', 'street', 'postal_code', 'city']
export const VAT_PERIODS = ['month', 'quarter', 'year'] as const

/** A new company for the country pack: only the essentials are left to ask. */
export const blankCompany = (pack: { code: string; base_currency: string; legal_forms: { code: string }[] }): CompanyProfile => ({
  name: '', legal_form: pack.legal_forms[0]?.code ?? '', jurisdiction: pack.code, base_currency: pack.base_currency,
  company_no: '', vat_id: '', iban: '', email: '', phone: '', street: '', postal_code: '', city: '', country: pack.code, vat_period: 'quarter',
})

export const missing = (c: CompanyProfile): CompanyField[] => REQUIRED.filter((f) => !c[f].trim())

/**
 * The form field an error is about, or null when it concerns the whole form.
 * A business refusal names it in details.field ('iban', 'bank.iban'); a refused body has zod issues whose path ends in it.
 */
export function errorField(e: unknown): string | null {
  if (!(e instanceof ApiFailure)) return null
  const d = e.body.error.details as { field?: unknown; fields?: unknown } | { path?: unknown }[] | undefined
  if (Array.isArray(d)) {
    const path = d[0]?.path
    return Array.isArray(path) && path.length ? String(path[path.length - 1]) : null
  }
  if (typeof d?.field === 'string') return d.field.split('.').pop()!
  return Array.isArray(d?.fields) && typeof d.fields[0] === 'string' ? d.fields[0] : null
}

/** The message under `field`, when the error is about that field. */
export const fieldMessage = (e: unknown, field: string, lang: Lang): string | null =>
  e instanceof ApiFailure && errorField(e) === field ? e.body.error.message[lang] : null

/** "1,0842" or "0.92" → rate_micro (millionths), exactly; null when it is not a positive rate. */
export function parseRate(text: string): number | null {
  const m = /^(\d{1,6})(?:[.,](\d{1,6}))?$/.exec(text.trim())
  if (!m) return null
  const micro = Number(m[1]) * 1_000_000 + Number((m[2] ?? '').padEnd(6, '0'))
  return micro > 0 ? micro : null
}

/** rate_micro as text with at least two decimals: 1084200 → "1,0842". */
export const rateText = (micro: number, lang: Lang): string => decimalText(micro, 6, lang).replace(/0{1,4}$/, '')

/** The word to type before the books are thrown away. */
export const CONFIRM_WORD: L10n = { nl: 'WISSEN', en: 'ERASE' }
export const typedOk = (typed: string, lang: Lang): boolean => typed.trim().toUpperCase() === CONFIRM_WORD[lang]

// Currencies offered for an exchange rate; a rate that exists for another one is listed anyway.
export const CURRENCIES = ['USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'CAD', 'AUD', 'JPY', 'CNY'] as const

// Days after the due date before Helder proposes a reminder.
export const REMINDER_DAYS = [3, 7, 14, 21, 30] as const
