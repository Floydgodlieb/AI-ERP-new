// The btw-aangifte: its boxes (rubrieken), the rounding the Belastingdienst allows, and the deadline.
import { addMonths, endOfMonth, type ISODate } from '../../../shared/dates'
import { mulDiv } from '../../../shared/money'
import type { CompanyProfile } from '../../../shared/types'
import type { BoxAmounts, ReturnBox } from '../types'

const S1 = { nl: 'Prestaties binnenland', en: 'Domestic supplies' }
const S2 = { nl: 'Verleggingsregelingen binnenland', en: 'Domestic reverse charge' }
const S3 = { nl: 'Prestaties naar of in het buitenland', en: 'Supplies to or in other countries' }
const S4 = { nl: 'Prestaties vanuit het buitenland aan u verricht', en: 'Supplies to you from other countries' }
const S5 = { nl: 'Voorbelasting en eindtotaal', en: 'Input VAT and total' }

const box = (code: string, section: ReturnBox['section'], nl: string, en: string, hasBase: boolean, hasTax: boolean): ReturnBox =>
  ({ code, label: { nl, en }, section, hasBase, hasTax })

// The whole official form, so the screen can be copied box by box; 1c, 1d and 3c stay 0 (no tax code maps to them).
export const boxes: ReturnBox[] = [
  box('1a', S1, 'Leveringen/diensten belast met hoog tarief', 'Supplies/services taxed at the standard rate', true, true),
  box('1b', S1, 'Leveringen/diensten belast met laag tarief', 'Supplies/services taxed at the reduced rate', true, true),
  box('1c', S1, 'Leveringen/diensten belast met overige tarieven, behalve 0%', 'Supplies/services taxed at other rates, except 0%', true, true),
  box('1d', S1, 'Privégebruik', 'Private use', true, true),
  box('1e', S1, 'Leveringen/diensten belast met 0% of niet bij u belast', 'Supplies/services taxed at 0% or not taxed with you', true, false),
  box('2a', S2, 'Leveringen/diensten waarbij de btw naar u is verlegd', 'Supplies/services with VAT reverse-charged to you', true, true),
  box('3a', S3, 'Leveringen naar landen buiten de EU (uitvoer)', 'Supplies to countries outside the EU (export)', true, false),
  box('3b', S3, 'Leveringen naar of diensten in landen binnen de EU', 'Supplies to or services in EU countries', true, false),
  box('3c', S3, 'Installatie/afstandsverkopen binnen de EU', 'Installation/distance sales within the EU', true, false),
  box('4a', S4, 'Leveringen/diensten uit landen buiten de EU', 'Supplies/services from countries outside the EU', true, true),
  box('4b', S4, 'Leveringen/diensten uit landen binnen de EU', 'Supplies/services from EU countries', true, true),
  box('5a', S5, 'Verschuldigde btw (rubrieken 1 t/m 4)', 'VAT due (sections 1 to 4)', false, true),
  box('5b', S5, 'Voorbelasting', 'Input VAT', false, true),
  box('total', S5, 'Totaal te betalen of terug te vragen', 'Total to pay or to reclaim', false, true),
]

const COMPUTED = ['5a', '5b', 'total']
const floorEuro = (cents: number) => cents - (((cents % 100) + 100) % 100)
const ceilEuro = (cents: number) => -floorEuro(-cents)

/**
 * Whole euros, each box rounded on its own in the taxpayer's favour: tax due down, input tax up (a negative
 * amount therefore still moves the favourable way), turnover to the nearest euro. Only then 5a and the total
 * are added up; summing the cents first and rounding once gives a different, wrong figure.
 */
export function finalize(raw: BoxAmounts): { boxes: BoxAmounts; payable_cents: number } {
  const out: BoxAmounts = {}
  let due = 0
  for (const b of boxes) {
    if (COMPUTED.includes(b.code)) continue
    const r = raw[b.code]
    out[b.code] = {
      base_cents: b.hasBase && r ? mulDiv(r.base_cents, 1, 100) * 100 : 0,
      tax_cents: b.hasTax && r ? floorEuro(r.tax_cents) : 0,
    }
    due += out[b.code].tax_cents
  }
  const deductible = ceilEuro(raw['5b']?.tax_cents ?? 0)
  out['5a'] = { base_cents: 0, tax_cents: due }
  out['5b'] = { base_cents: 0, tax_cents: deductible }
  out.total = { base_cents: 0, tax_cents: due - deductible }
  return { boxes: out, payable_cents: due - deductible }
}

/** Return and payment are due the last day of the month after the period; a yearly return before 1 April. */
export function dueDate(periodEnd: ISODate, period: CompanyProfile['vat_period'] = 'quarter'): ISODate {
  return period === 'year' ? `${Number(periodEnd.slice(0, 4)) + 1}-03-31` : endOfMonth(addMonths(`${periodEnd.slice(0, 7)}-01`, 1))
}
