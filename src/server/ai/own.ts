// The user's own company on a document from someone else: it is the customer, and readers (the model above all) keep
// taking it for the sender. So its details are taken off the page before anyone reads it.
import type { CompanyProfile } from '../../shared/types'

/** What stands where the own company's name was. */
export const CUSTOMER = '(customer)'

/** Matches the text whatever spaces, dots and capitals are used: "NOORDKADE KOFFIE BV" is "Noordkade Koffie B.V." */
const loose = (s: string, alone = false) => {
  const chars = s.match(/[\p{L}\d]/gu) ?? []
  // alone: only where an address stands by itself (start of a line, its own column, after a comma), not inside a name
  const before = alone ? '(?<=^|[ \\t]{2}|\\t|[,;:|]\\s*)' : '(?<![\\p{L}\\d])'
  return chars.length < 4 ? null : new RegExp(`${before}${chars.join('[ .,&\'-]{0,3}')}(?![\\p{L}\\d])\\.?`, alone ? 'gimu' : 'giu')
}

const LEGAL_FORM = /[\s,]+(?:b\.?\s?v|v\.?\s?o\.?\s?f|n\.?\s?v|c\.?\s?v|u\.?\s?a)\.?\s*$/i

/**
 * The page without the own name, address and numbers; columns keep their place. Null when the page is the user's own
 * sales invoice: only the sender prints both its company number and the account to pay on.
 */
export function withoutOwn(text: string, own: Pick<CompanyProfile, 'name' | 'street' | 'postal_code' | 'city' | 'company_no' | 'vat_id'>, ibans: string[]): string | null {
  const has = (s: string) => loose(s)?.test(text) ?? false
  if (has(own.company_no) && ibans.some(has)) return null
  const blank = (s: string, by = '', alone = false) => {
    const re = loose(s, alone)
    if (!re) return
    // the same width, so the columns to the right stay where they were: a longer stand-in eats spaces after it
    const wide = new RegExp(`(?:${re.source})(?<pad>[ \\t]*)`, re.flags)
    text = text.replace(wide, (...a) => {
      const pad: string = a[a.length - 1].pad
      const out = by.padEnd(a[0].length - pad.length)
      return out + ' '.repeat(Math.max(Math.min(pad.length, 2), a[0].length - out.length))
    })
  }
  // A name of one word without a legal form ("Jansen") is too often part of another company's name ("Jansen Transport
  // B.V."): it stays, and the own numbers still give the customer away. A name with a legal form is also written without.
  const core = own.name.replace(LEGAL_FORM, '').trim()
  const words = core.split(/\s+/).length
  if (words >= 2 || core !== own.name.trim()) blank(own.name, CUSTOMER)
  if (words >= 2) blank(core, CUSTOMER)
  for (const s of [own.street, `${own.postal_code} ${own.city}`]) blank(s, '', true)
  for (const s of [own.vat_id, own.company_no]) blank(s)
  for (const iban of ibans) blank(iban) // a direct debit names the account it is taken from
  return text
}
