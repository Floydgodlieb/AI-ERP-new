// The contact form as data: state, conversion to the API input, and which field an error belongs to.
import type { Contact } from '../../../shared/types'

export type ContactKind = Contact['kind']
const TEXT = ['name', 'company_no', 'vat_id', 'iban', 'email', 'phone', 'street', 'postal_code', 'city', 'einvoice_id', 'notes'] as const
type TextField = (typeof TEXT)[number]
export type ContactField = TextField | 'country' | 'payment_terms_days' | 'currency' | 'default_tax_code_id' | 'default_account_id' | 'kind'

export type ContactFormState = Record<TextField, string> & {
  kind: ContactKind; country: string; payment_terms_days: number; currency: string
  default_tax_code_id: number | null; default_account_id: number | null; active: boolean
}

export const blankContact = (kind: ContactKind, country: string, currency: string): ContactFormState => ({
  ...(Object.fromEntries(TEXT.map((f) => [f, ''])) as Record<TextField, string>),
  kind, country, payment_terms_days: 30, currency, default_tax_code_id: null, default_account_id: null, active: true,
})

export const contactFormOf = (c: Contact): ContactFormState => ({
  ...(Object.fromEntries(TEXT.map((f) => [f, c[f] ?? ''])) as Record<TextField, string>),
  kind: c.kind, country: c.country, payment_terms_days: c.payment_terms_days, currency: c.currency,
  default_tax_code_id: c.default_tax_code_id, default_account_id: c.default_account_id, active: !!c.active,
})

/** Body of POST and PUT /contacts: trimmed, empty text as null. */
export const toContactInput = (f: ContactFormState) => ({
  ...(Object.fromEntries(TEXT.map((k) => [k, f[k].trim() || null])) as Record<TextField, string | null>),
  name: f.name.trim(), kind: f.kind, country: f.country, payment_terms_days: f.payment_terms_days, currency: f.currency,
  // a supplier's usual cost account means nothing on a customer
  default_tax_code_id: f.default_tax_code_id, default_account_id: f.kind === 'customer' ? null : f.default_account_id, active: f.active,
})

/** What can be said before asking the server: field -> key of the message ('contacts.error.<key>'). */
export function contactProblems(f: ContactFormState): Partial<Record<ContactField, 'required' | 'email'>> {
  const out: Partial<Record<ContactField, 'required' | 'email'>> = {}
  if (!f.name.trim()) out.name = 'required'
  if (f.email.trim() && !/^\S+@\S+\.\S+$/.test(f.email.trim())) out.email = 'email'
  return out
}

const BY_CODE: Record<string, ContactField> = { INVALID_IBAN: 'iban', INVALID_VAT_ID: 'vat_id', INVALID_COMPANY_NO: 'company_no' }

/** The field a refusal of the server is about (its message goes next to that field), or null for the form as a whole. */
export function fieldOfError(code: string, details: unknown): ContactField | null {
  if (BY_CODE[code]) return BY_CODE[code]
  const path = code === 'INVALID_INPUT' && Array.isArray(details) ? (details[0] as { path?: unknown[] } | undefined)?.path?.[0] : null
  return typeof path === 'string' ? (path as ContactField) : null
}

/** The fixed payment terms on offer, plus the contact's own when it is none of them. */
export const termOptions = (current: number): number[] => [...new Set([0, 7, 14, 21, 30, 45, 60, 90, current])].sort((a, b) => a - b)

// EU member states first-class (they decide the btw situation), then the usual trading partners
export const COUNTRIES = ['NL', 'BE', 'DE', 'FR', 'LU', 'AT', 'BG', 'CY', 'CZ', 'DK', 'EE', 'ES', 'FI', 'GR', 'HR', 'HU', 'IE', 'IT', 'LT', 'LV', 'MT', 'PL', 'PT', 'RO', 'SE', 'SI', 'SK', 'GB', 'CH', 'NO', 'US', 'CA', 'CN', 'TR']
export const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'DKK', 'NOK', 'PLN']
