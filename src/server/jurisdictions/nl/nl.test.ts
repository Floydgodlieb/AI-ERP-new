import { describe, expect, it } from 'vitest'
import { ACCOUNT_ROLES, type CompanyProfile } from '../../../shared/types'
import { isValidIban } from '../../../shared/validators'
import { getPack } from '../index'
import { nl } from './index'

describe('NL chart and tax codes', () => {
  it('has 50-65 accounts with unique codes and every role exactly once', () => {
    expect(nl.accounts.length).toBeGreaterThanOrEqual(50)
    expect(nl.accounts.length).toBeLessThanOrEqual(65)
    expect(new Set(nl.accounts.map((a) => a.code)).size).toBe(nl.accounts.length)
    expect(nl.accounts.flatMap((a) => (a.role ? [a.role] : [])).sort()).toEqual([...ACCOUNT_ROLES].sort())
    expect(nl.accounts.find((a) => a.code === nl.bankAccountCode)?.grp).toBe('cash')
  })

  it('defines the contract tax codes, on existing accounts and boxes', () => {
    expect(nl.taxCodes.map((t) => t.code)).toEqual([
      'NL-S-21', 'NL-S-9', 'NL-S-0', 'NL-S-RC', 'NL-S-EU-G', 'NL-S-EU-S', 'NL-S-EXP', 'NL-S-OOS', 'NL-S-EX',
      'NL-P-21', 'NL-P-9', 'NL-P-0', 'NL-P-EU-G', 'NL-P-EU-G9', 'NL-P-EU-S', 'NL-P-NEU-S', 'NL-P-RC',
    ])
    const accounts = new Set(nl.accounts.map((a) => a.code))
    const boxes = new Set(nl.taxReturn.boxes.map((b) => b.code))
    for (const t of nl.taxCodes) {
      for (const code of [t.tax_account, t.rc_account]) if (code) expect(accounts.has(code), `${t.code} ${code}`).toBe(true)
      for (const b of [t.box_base, t.box_tax, t.box_deduct]) if (b) expect(boxes.has(b), `${t.code} ${b}`).toBe(true)
      // schema CHECK: only a standard code or a purchase may carry a rate
      expect(t.treatment === 'standard' || t.direction === 'purchase' || t.rate_bp === 0).toBe(true)
      // tax that is charged or self-assessed needs somewhere to go
      if (t.rate_bp > 0) expect(t.tax_account).toBeTruthy()
      if (t.rate_bp > 0 && t.treatment === 'reverse_charge') expect(t.rc_account).toBeTruthy()
      if (t.direction === 'sale' && t.treatment === 'reverse_charge') expect(t.note).toBeTruthy()
    }
    const byCode = Object.fromEntries(nl.taxCodes.map((t) => [t.code, t]))
    expect(byCode['NL-S-21'].tax_account).not.toBe(byCode['NL-S-9'].tax_account)
    expect(byCode['NL-P-EU-S']).toMatchObject({ box_base: '4b', box_tax: '4b', box_deduct: '5b', rate_bp: 2100 })
    expect(byCode['NL-P-NEU-S'].box_base).toBe('4a')
    expect(byCode['NL-P-RC'].box_base).toBe('2a')
    expect(byCode['NL-S-EU-G']).toMatchObject({ box_base: '3b', einvoice_category: 'K', einvoice_reason: 'VATEX-EU-IC' })
  })

  it('is registered', () => {
    expect(getPack('NL')).toBe(nl)
    expect(() => getPack('XX')).toThrowError(/UNKNOWN_JURISDICTION/)
  })
})

describe('NL identifiers', () => {
  it('accepts a btw-id on the 11-proef or on mod-97', () => {
    expect(nl.validate.vatId('NL004495445B01')).toBe(true) // RSIN: 11-proef
    expect(nl.validate.vatId('NL002455799B11')).toBe(true) // sole proprietor: mod-97 only
    expect(nl.validate.vatId('NL000099998B57')).toBe(true) // mod-97 only
    expect(nl.validate.vatId('nl 0044.95.445.b01')).toBe(true)
  })

  it('rejects a btw-id that fails both checks or the format', () => {
    for (const bad of ['NL123456789B01', 'NL002455799B12', 'NL004495445B00', 'NL000000000B01', 'NL00449544B01', 'NL004495445A01', 'DE004495445B01', '004495445B01', ''])
      expect(nl.validate.vatId(bad), bad).toBe(false)
  })

  it('checks the KVK number format', () => {
    expect(nl.validate.companyNo('01234567')).toBe(true)
    for (const bad of ['1234567', '123456789', '1234567a', '']) expect(nl.validate.companyNo(bad), bad).toBe(false)
  })

  it('validates IBANs by mod-97', () => {
    expect(isValidIban('NL04 RABO 0200 1122 44')).toBe(true) // Belastingdienst
    expect(isValidIban('NL91ABNA0417164300')).toBe(true)
    for (const bad of ['NL05RABO0200112244', 'NL04RABO0200112245', 'NL04', '', null]) expect(isValidIban(bad), String(bad)).toBe(false)
  })
})

describe('NL tax return', () => {
  it('rounds each box first, then adds up 5a and the total', () => {
    const { boxes, payable_cents } = nl.taxReturn.finalize({
      '1a': { base_cents: 1_234_56, tax_cents: 259_26 },
      '1b': { base_cents: 500_49, tax_cents: 45_04 },
      '4b': { base_cents: 1_000_50, tax_cents: 210_11 },
      '5b': { base_cents: 0, tax_cents: 300_01 },
    })
    expect(boxes['1a']).toEqual({ base_cents: 1_235_00, tax_cents: 259_00 })
    expect(boxes['1b']).toEqual({ base_cents: 500_00, tax_cents: 45_00 })
    expect(boxes['4b']).toEqual({ base_cents: 1_001_00, tax_cents: 210_00 })
    expect(boxes['5a'].tax_cents).toBe(514_00) // 259 + 45 + 210
    expect(boxes['5b'].tax_cents).toBe(301_00) // 300.01 up
    expect(boxes.total.tax_cents).toBe(213_00)
    // summing the cents first would give 514.41 - 300.01 = 214.40 -> 214
    expect(payable_cents).toBe(213_00)
    expect(Object.keys(boxes)).toEqual(nl.taxReturn.boxes.map((b) => b.code))
  })

  it('rounds negative amounts in the taxpayer\'s favour too', () => {
    const { boxes, payable_cents } = nl.taxReturn.finalize({
      '1a': { base_cents: -716_90, tax_cents: -150_50 }, // more credit notes than sales
      '5b': { base_cents: 0, tax_cents: -20_10 },
    })
    expect(boxes['1a']).toEqual({ base_cents: -717_00, tax_cents: -151_00 })
    expect(boxes['5b'].tax_cents).toBe(-20_00)
    expect(payable_cents).toBe(-131_00)
  })

  it('keeps base-only boxes free of tax and gives a nil return for no input', () => {
    const { boxes } = nl.taxReturn.finalize({ '3b': { base_cents: 999_50, tax_cents: 0 }, '1e': { base_cents: 10_49, tax_cents: 0 } })
    expect(boxes['3b']).toEqual({ base_cents: 1_000_00, tax_cents: 0 })
    expect(boxes['1e']).toEqual({ base_cents: 10_00, tax_cents: 0 })
    const nil = nl.taxReturn.finalize({})
    expect(nil.payable_cents).toBe(0)
    expect(Object.values(nil.boxes).every((b) => b.base_cents === 0 && b.tax_cents === 0)).toBe(true)
  })

  it('is due the last day of the following month', () => {
    expect(nl.taxReturn.dueDate('2026-03-31')).toBe('2026-04-30')
    expect(nl.taxReturn.dueDate('2026-09-30')).toBe('2026-10-31')
    expect(nl.taxReturn.dueDate('2026-12-31')).toBe('2027-01-31')
    expect(nl.taxReturn.dueDate('2026-01-31', 'month')).toBe('2026-02-28')
    expect(nl.taxReturn.dueDate('2026-12-31', 'year')).toBe('2027-03-31')
    expect(nl.taxReturn.period).toBe('quarter')
  })
})

describe('NL suggestTaxCode', () => {
  const sale = (country: string, hasVatId: boolean, goods: boolean, rate_bp?: number) => nl.suggestTaxCode({ direction: 'sale', country, hasVatId, goods, rate_bp })
  const purchase = (country: string, hasVatId: boolean, goods: boolean, rate_bp?: number) => nl.suggestTaxCode({ direction: 'purchase', country, hasVatId, goods, rate_bp })

  it('sales', () => {
    expect(sale('NL', true, true)).toBe('NL-S-21')
    expect(sale('NL', false, true, 900)).toBe('NL-S-9')
    expect(sale('NL', false, false, 0)).toBe('NL-S-0')
    expect(sale('DE', true, true)).toBe('NL-S-EU-G')
    expect(sale('DE', true, false)).toBe('NL-S-EU-S')
    expect(sale('BE', false, true, 900)).toBe('NL-S-9') // consumer in the EU: Dutch VAT
    expect(sale('BE', false, false)).toBe('NL-S-21')
    expect(sale('US', false, true)).toBe('NL-S-EXP')
    expect(sale('US', true, false)).toBe('NL-S-OOS')
    expect(sale('GB', true, true)).toBe('NL-S-EXP')
    expect(sale('XI', true, true)).toBe('NL-S-EU-G') // Northern Ireland: EU for goods
    expect(sale('XI', true, false)).toBe('NL-S-OOS') // ... not for services
  })

  it('purchases', () => {
    expect(purchase('NL', true, true)).toBe('NL-P-21')
    expect(purchase('NL', true, true, 900)).toBe('NL-P-9')
    expect(purchase('NL', false, false, 0)).toBe('NL-P-0')
    expect(purchase('DE', true, true)).toBe('NL-P-EU-G')
    expect(purchase('DE', true, true, 900)).toBe('NL-P-EU-G9')
    expect(purchase('DE', true, false)).toBe('NL-P-EU-S')
    expect(purchase('DE', false, false)).toBe('NL-P-0')
    expect(purchase('US', false, false)).toBe('NL-P-NEU-S')
    expect(purchase('US', false, true)).toBe('NL-P-0')
    expect(purchase('XI', true, true)).toBe('NL-P-EU-G')
    expect(purchase('XI', true, false)).toBe('NL-P-NEU-S')
  })

  it('only suggests codes that exist', () => {
    const codes = new Set(nl.taxCodes.map((t) => t.code))
    for (const direction of ['sale', 'purchase'] as const)
      for (const country of ['NL', 'DE', 'XI', 'US'])
        for (const hasVatId of [true, false])
          for (const goods of [true, false])
            for (const rate_bp of [2100, 900, 0]) expect(codes.has(nl.suggestTaxCode({ direction, country, hasVatId, goods, rate_bp }))).toBe(true)
  })
})

describe('NL invoice rules and corporate tax', () => {
  const company: CompanyProfile = {
    name: 'Voorbeeld B.V.', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR', company_no: '81234567', vat_id: 'NL812345678B01',
    iban: 'NL12BANK0123456789', email: 'info@voorbeeld.example', phone: '', street: 'Kade 1', postal_code: '1011 AB', city: 'Amsterdam', country: 'NL', vat_period: 'quarter',
  }
  const std = { code: 'NL-S-21', treatment: 'standard', rate_bp: 2100 } as const
  const euGoods = { code: 'NL-S-EU-G', treatment: 'reverse_charge', rate_bp: 0 } as const
  const codes = (doc: Parameters<typeof nl.invoiceIssues>[0]) => nl.invoiceIssues(doc).map((i) => `${i.severity}:${i.code}`)

  it('passes a plain domestic sale', () => {
    expect(codes({ kind: 'sale', company, contact: { country: 'NL', vat_id: null }, taxCodes: [std] })).toEqual([])
  })

  it('blocks a sale when the seller identity is incomplete', () => {
    for (const patch of [{ street: ' ' }, { vat_id: 'NL123456789B01' }, { company_no: '123' }])
      expect(codes({ kind: 'sale', company: { ...company, ...patch }, contact: { country: 'NL', vat_id: null }, taxCodes: [std] })).toEqual(['error:SELLER_INCOMPLETE'])
  })

  it('needs the customer VAT id for reverse charge and intra-EU supplies', () => {
    expect(codes({ kind: 'sale', company, contact: { country: 'BE', vat_id: null }, taxCodes: [euGoods] })).toEqual(['error:CUSTOMER_VAT_ID_REQUIRED'])
    expect(codes({ kind: 'sale', company, contact: { country: 'BE', vat_id: 'BE0812345603' }, taxCodes: [euGoods] })).toEqual([])
  })

  it('warns about Dutch VAT for a business in another EU country', () => {
    expect(codes({ kind: 'sale', company, contact: { country: 'BE', vat_id: 'BE0812345603' }, taxCodes: [std] })).toEqual(['warning:EU_CUSTOMER_DOMESTIC_RATE'])
    expect(codes({ kind: 'sale', company, contact: { country: 'BE', vat_id: null }, taxCodes: [std] })).toEqual([])
    expect(codes({ kind: 'sale', company, contact: { country: 'US', vat_id: 'US-1' }, taxCodes: [std] })).toEqual([])
  })

  it('has no rules for purchase bills', () => {
    expect(codes({ kind: 'purchase', company: { ...company, vat_id: '' }, contact: { country: 'DE', vat_id: null }, taxCodes: [] })).toEqual([])
  })

  it('estimates corporate tax in two brackets, for a B.V. only', () => {
    expect(nl.corporateTax!(100_000_00, 'bv')).toBe(19_000_00)
    expect(nl.corporateTax!(300_000_00, 'bv')).toBe(38_000_00 + 25_800_00)
    expect(nl.corporateTax!(-5_000_00, 'bv')).toBe(0)
    expect(nl.corporateTax!(100_000_00, 'vof')).toBe(0)
  })

  it('exports Peppol BIS identifiers', () => {
    expect(nl.einvoice).toEqual({
      customizationId: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
      profileId: 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0', companyScheme: '0106', vatScheme: '9944',
    })
  })
})
