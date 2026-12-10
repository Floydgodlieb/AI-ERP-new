import { describe, expect, it } from 'vitest'
import { CUSTOMER, withoutOwn } from './own'

const OWN = { name: 'Noordkade Koffie B.V.', street: 'Noordkade 12', postal_code: '1013 AB', city: 'Amsterdam', company_no: '12345678', vat_id: 'NL123456789B01' }
const IBAN = 'NL02ABNA0123456789'

describe('withoutOwn', () => {
  it('blanks the own name, address and numbers, and keeps the columns', () => {
    const page = 'Aan: Noordkade Koffie B.V.\n     Noordkade 12\n     1013 AB Amsterdam\nBTW: NL123456789B01   Totaal 10,00'
    const out = withoutOwn(page, OWN, [IBAN])!
    expect(out).toContain(CUSTOMER)
    expect(out).not.toMatch(/Noordkade|1013 AB|NL123456789B01/)
    expect(out.split('\n').map((l) => l.length)).toEqual(page.split('\n').map((l) => l.length))
  })

  it('also the name written without its legal form', () => {
    expect(withoutOwn('Aan: Noordkade Koffie\nAmsterdam', OWN, [])).toContain(CUSTOMER)
  })

  it('leaves a supplier whose name holds the own street, or a one-word own name, alone', () => {
    expect(withoutOwn('Bakkerij Noordkade 12 B.V.\nKvK 87654321', OWN, [])).toContain('Bakkerij Noordkade 12 B.V.')
    expect(withoutOwn('Jansen Transport B.V.\nKvK 87654321', { ...OWN, name: 'Jansen' }, [])).toContain('Jansen Transport B.V.')
  })

  it('is null on the own sales invoice: own company number and own IBAN', () => {
    expect(withoutOwn(`Noordkade Koffie B.V.\nKvK 12345678\nIBAN ${IBAN}`, OWN, [IBAN])).toBeNull()
  })
})

describe('found in the third review', () => {
  it('a short own name keeps the next column in place', () => {
    const own = { ...OWN, name: 'Acme BV' }
    const page = 'Acme BV                              Factuurnummer\nDorpsweg 2                           2026-0042'
    const out = withoutOwn(page, own, [])!.split('\n')
    expect(out[0].indexOf('Factuurnummer')).toBe(page.indexOf('Factuurnummer'))
    expect(out[0]).toContain(CUSTOMER)
  })
})
