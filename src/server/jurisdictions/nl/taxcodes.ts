// The btw situations Helder knows (docs/ARCHITECTURE.md section 8). Seed data, AI and UI rely on these exact codes.
// The return box always comes from the tax code on the line, never from the account.
import type { TaxCodeSeed } from '../types'

const OUT_21 = '1500'
const OUT_9 = '1510'
const SELF_ASSESSED = '1520'
const INPUT = '1530'

const verlegd = { nl: 'Btw verlegd', en: 'VAT reverse charged' }

/** Purchase where the buyer accounts for the VAT: payable and deductible at once, neither is on the bill. */
const selfAssessed = (code: string, nl: string, en: string, rate_bp: number, box: string): TaxCodeSeed => ({
  code, direction: 'purchase', name: { nl, en }, rate_bp, treatment: 'reverse_charge',
  tax_account: INPUT, rc_account: SELF_ASSESSED, box_base: box, box_tax: box, box_deduct: '5b',
})

export const taxCodes: TaxCodeSeed[] = [
  { code: 'NL-S-21', direction: 'sale', name: { nl: '21%', en: '21%' }, rate_bp: 2100, treatment: 'standard',
    tax_account: OUT_21, box_base: '1a', box_tax: '1a', einvoice_category: 'S' },
  { code: 'NL-S-9', direction: 'sale', name: { nl: '9%', en: '9%' }, rate_bp: 900, treatment: 'standard',
    tax_account: OUT_9, box_base: '1b', box_tax: '1b', einvoice_category: 'S' },
  { code: 'NL-S-0', direction: 'sale', name: { nl: '0% binnenland', en: '0% domestic' }, rate_bp: 0, treatment: 'standard',
    box_base: '1e', einvoice_category: 'Z' },
  { code: 'NL-S-RC', direction: 'sale', name: { nl: 'Btw verlegd (binnenland)', en: 'Reverse charge (domestic)' }, rate_bp: 0, treatment: 'reverse_charge',
    box_base: '1e', einvoice_category: 'AE', einvoice_reason: 'VATEX-EU-AE', note: verlegd },
  { code: 'NL-S-EU-G', direction: 'sale', name: { nl: 'Levering goederen binnen EU', en: 'Goods to another EU country' }, rate_bp: 0, treatment: 'reverse_charge',
    box_base: '3b', einvoice_category: 'K', einvoice_reason: 'VATEX-EU-IC',
    note: { nl: 'Intracommunautaire levering, 0% btw', en: 'Intra-Community supply, 0% VAT' } },
  { code: 'NL-S-EU-S', direction: 'sale', name: { nl: 'Diensten binnen EU (verlegd)', en: 'Services to another EU country (reverse charge)' }, rate_bp: 0, treatment: 'reverse_charge',
    box_base: '3b', einvoice_category: 'AE', einvoice_reason: 'VATEX-EU-AE', note: verlegd },
  { code: 'NL-S-EXP', direction: 'sale', name: { nl: 'Export buiten EU', en: 'Export outside the EU' }, rate_bp: 0, treatment: 'standard',
    box_base: '3a', einvoice_category: 'G', einvoice_reason: 'VATEX-EU-G',
    note: { nl: 'Uitvoer buiten de EU, 0% btw', en: 'Export outside the EU, 0% VAT' } },
  { code: 'NL-S-OOS', direction: 'sale', name: { nl: 'Diensten buiten EU', en: 'Services outside the EU' }, rate_bp: 0, treatment: 'out_of_scope',
    einvoice_category: 'O', einvoice_reason: 'VATEX-EU-O',
    note: { nl: 'Niet onderworpen aan Nederlandse btw', en: 'Not subject to Dutch VAT' } },
  { code: 'NL-S-EX', direction: 'sale', name: { nl: 'Vrijgesteld', en: 'Exempt' }, rate_bp: 0, treatment: 'exempt',
    einvoice_category: 'E', note: { nl: 'Vrijgesteld van btw', en: 'Exempt from VAT' } },

  { code: 'NL-P-21', direction: 'purchase', name: { nl: 'Inkoop 21%', en: 'Purchase 21%' }, rate_bp: 2100, treatment: 'standard',
    tax_account: INPUT, box_deduct: '5b', einvoice_category: 'S' },
  { code: 'NL-P-9', direction: 'purchase', name: { nl: 'Inkoop 9%', en: 'Purchase 9%' }, rate_bp: 900, treatment: 'standard',
    tax_account: INPUT, box_deduct: '5b', einvoice_category: 'S' },
  { code: 'NL-P-0', direction: 'purchase', name: { nl: 'Inkoop zonder btw', en: 'Purchase without VAT' }, rate_bp: 0, treatment: 'out_of_scope' },
  selfAssessed('NL-P-EU-G', 'Inkoop goederen binnen EU 21%', 'Goods from another EU country 21%', 2100, '4b'),
  selfAssessed('NL-P-EU-G9', 'Inkoop goederen binnen EU 9%', 'Goods from another EU country 9%', 900, '4b'),
  selfAssessed('NL-P-EU-S', 'Diensten uit EU', 'Services from another EU country', 2100, '4b'),
  selfAssessed('NL-P-NEU-S', 'Diensten van buiten EU', 'Services from outside the EU', 2100, '4a'),
  selfAssessed('NL-P-RC', 'Btw naar u verlegd (binnenland)', 'VAT reverse-charged to you (domestic)', 2100, '2a'),
]
