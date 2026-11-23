// Dutch identifier checks, invoice rules, the btw situation that fits a contact, and the Vpb estimate.
import { taxOn } from '../../../shared/money'
import { isEuCountry } from '../../../shared/validators'
import type { InvoiceIssue, InvoiceIssueDoc, TaxCodeContext } from '../types'

/** ISO 7064 mod 97-10 remainder with letters as A=10 … Z=35. */
const mod97 = (s: string) => [...s].reduce((rem, ch) => {
  const v = parseInt(ch, 36)
  return (rem * (v > 9 ? 100 : 10) + v) % 97
}, 0)

/**
 * NL + 9 digits + B + 2 digits. Legal entities carry their RSIN (11-proef); sole proprietors got a random
 * number in 2020 that only passes mod-97 over the whole string. Either check makes it valid.
 * shortcut: a pre-2020 BSN-based number also passes the 11-proef; only VIES can tell, and Helder stays offline.
 */
export function isValidBtwId(input: string): boolean {
  const s = input.replace(/[\s.]/g, '').toUpperCase()
  const m = /^NL(\d{9})B(\d{2})$/.exec(s)
  if (!m || m[1] === '000000000' || m[2] === '00') return false
  const d = [...m[1]].map(Number)
  const weighted = d.slice(0, 8).reduce((sum, digit, i) => sum + digit * (9 - i), 0)
  return (weighted - d[8]) % 11 === 0 || mod97(s) === 1
}

/** KVK number: 8 digits, leading zeros kept. It has no public checksum. */
export const isValidKvk = (s: string): boolean => /^\d{8}$/.test(s.trim())

export function invoiceIssues(doc: InvoiceIssueDoc): InvoiceIssue[] {
  if (doc.kind !== 'sale') return []
  const issues: InvoiceIssue[] = []
  const c = doc.company
  if (![c.name, c.street, c.postal_code, c.city].every((v) => v?.trim()) || !isValidBtwId(c.vat_id ?? '') || !isValidKvk(c.company_no ?? ''))
    issues.push({ severity: 'error', code: 'SELLER_INCOMPLETE', text: {
      nl: 'Vul eerst je bedrijfsgegevens volledig in: naam, adres, KVK-nummer en btw-nummer',
      en: 'Complete your company details first: name, address, KVK number and VAT number',
    } })
  const hasVatId = !!doc.contact.vat_id?.trim()
  if (!hasVatId && doc.taxCodes.some((t) => t.treatment === 'reverse_charge'))
    issues.push({ severity: 'error', code: 'CUSTOMER_VAT_ID_REQUIRED', text: {
      nl: 'Bij verlegde btw of een levering binnen de EU is het btw-nummer van de klant verplicht',
      en: "Reverse charge and supplies within the EU require the customer's VAT number",
    } })
  // a consumer in another EU country is rightly charged Dutch VAT, so only a business customer is flagged
  if (hasVatId && doc.contact.country !== 'NL' && isEuCountry(doc.contact.country) && doc.taxCodes.some((t) => t.treatment === 'standard' && t.rate_bp > 0))
    issues.push({ severity: 'warning', code: 'EU_CUSTOMER_DOMESTIC_RATE', text: {
      nl: 'Deze zakelijke klant zit in een ander EU-land: meestal reken je dan geen Nederlandse btw',
      en: 'This business customer is in another EU country: usually no Dutch VAT is charged',
    } })
  return issues
}

/**
 * shortcut: distance sales to EU consumers above the EUR 10,000 threshold (OSS), services to consumers outside
 * the EU and imports under an article 23 licence are not modelled; the user picks the situation by hand there.
 */
export function suggestTaxCode({ direction, country, hasVatId, goods, rate_bp = 2100 }: TaxCodeContext): string {
  const c = country.toUpperCase()
  const eu = isEuCountry(c) || (goods && c === 'XI') // Northern Ireland counts as EU for goods only
  const domestic = (prefix: string) => `${prefix}-${rate_bp === 0 ? '0' : rate_bp === 900 ? '9' : '21'}`
  if (direction === 'sale') {
    if (c === 'NL' || (eu && !hasVatId)) return domestic('NL-S')
    if (eu) return goods ? 'NL-S-EU-G' : 'NL-S-EU-S'
    return goods ? 'NL-S-EXP' : 'NL-S-OOS'
  }
  if (c === 'NL') return domestic('NL-P')
  if (eu && hasVatId) return goods ? (rate_bp === 900 ? 'NL-P-EU-G9' : 'NL-P-EU-G') : 'NL-P-EU-S'
  if (!eu && !goods) return 'NL-P-NEU-S'
  return 'NL-P-0' // foreign VAT on the bill is a cost; import VAT on goods is charged by customs, not the supplier
}

const VPB_STEP = 200_000_00

/** Vennootschapsbelasting 2026: 19% up to EUR 200,000, 25.8% above. Only a B.V. pays it. */
export const corporateTax = (profitCents: number, legalForm: string): number =>
  legalForm !== 'bv' || profitCents <= 0 ? 0 : taxOn(Math.min(profitCents, VPB_STEP), 1900) + taxOn(Math.max(profitCents - VPB_STEP, 0), 2580)
