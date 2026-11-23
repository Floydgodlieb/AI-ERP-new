import { describe, expect, it } from 'vitest'
import type { Contact } from '../../../shared/types'
import { blankContact, contactFormOf, contactProblems, fieldOfError, termOptions, toContactInput } from './form'

describe('contact form', () => {
  it('sends trimmed text and null for empty fields', () => {
    const f = { ...blankContact('supplier', 'NL', 'EUR'), name: '  Bakkerij Jansen ', city: ' ', default_account_id: 44 }
    expect(toContactInput(f)).toMatchObject({ kind: 'supplier', name: 'Bakkerij Jansen', city: null, vat_id: null, country: 'NL', payment_terms_days: 30, default_account_id: 44, active: true })
    expect(toContactInput({ ...f, kind: 'customer' }).default_account_id).toBeNull()
  })

  it('reads a stored contact', () => {
    const c = { id: 1, kind: 'both', name: 'X', vat_id: null, city: 'Utrecht', country: 'BE', payment_terms_days: 10, currency: 'EUR', default_tax_code_id: 3, default_account_id: null, active: 0 } as Contact
    expect(contactFormOf(c)).toMatchObject({ name: 'X', vat_id: '', city: 'Utrecht', country: 'BE', default_tax_code_id: 3, active: false })
  })

  it('checks what it can itself', () => {
    const f = blankContact('customer', 'NL', 'EUR')
    expect(contactProblems(f)).toEqual({ name: 'required' })
    expect(contactProblems({ ...f, name: 'X', email: 'geen-adres' })).toEqual({ email: 'email' })
    expect(contactProblems({ ...f, name: 'X', email: 'a@b.nl' })).toEqual({})
  })

  it('puts a refusal next to its field', () => {
    expect(fieldOfError('INVALID_VAT_ID', undefined)).toBe('vat_id')
    expect(fieldOfError('INVALID_IBAN', undefined)).toBe('iban')
    expect(fieldOfError('INVALID_INPUT', [{ path: ['email'], message: 'x' }])).toBe('email')
    expect(fieldOfError('INVALID_INPUT', undefined)).toBeNull()
    expect(fieldOfError('INTERNAL', undefined)).toBeNull()
  })

  it('keeps an unusual payment term in the list', () => {
    expect(termOptions(30)).toEqual([0, 7, 14, 21, 30, 45, 60, 90])
    expect(termOptions(10)).toContain(10)
  })
})
