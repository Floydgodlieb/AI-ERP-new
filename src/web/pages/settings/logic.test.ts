import { readFileSync, readdirSync } from 'node:fs'
import { expect, test } from 'vitest'
import settings from '../../i18n/settings'
import { ApiFailure } from '../../lib/api'
import { translate } from '../../lib/i18n'
import { blankCompany, errorField, fieldMessage, missing, parseRate, rateText, typedOk } from './logic'

const failure = (status: number, code: string, details?: unknown) => new ApiFailure(status, { error: { code, message: { nl: 'Dit klopt niet', en: 'This is not valid' }, details } })

test('exchange rates are read and shown exactly', () => {
  expect(parseRate('0,92')).toBe(920_000)
  expect(parseRate(' 1.0842 ')).toBe(1_084_200)
  expect(parseRate('7')).toBe(7_000_000)
  expect(parseRate('0,000001')).toBe(1)
  for (const bad of ['', '0', '0,0', '-1', '1,2,3', 'abc', '1,0000001', '1e3']) expect(parseRate(bad), bad).toBeNull()
  expect(rateText(1_084_200, 'nl')).toBe('1,0842')
  expect(rateText(920_000, 'en')).toBe('0.92')
  expect(rateText(7_000_000, 'nl')).toBe('7,00')
  expect(parseRate(rateText(1_234_567, 'nl'))).toBe(1_234_567)
})

test('an API refusal lands under its field', () => {
  expect(errorField(failure(422, 'INVALID_IBAN', { field: 'iban' }))).toBe('iban')
  expect(errorField(failure(422, 'INVALID_IBAN', { field: 'bank.iban' }))).toBe('iban')
  expect(errorField(failure(400, 'INVALID_INPUT', [{ path: ['company', 'email'], message: 'x' }]))).toBe('email')
  expect(errorField(failure(409, 'COMPANY_LOCKED', { fields: ['legal_form'] }))).toBe('legal_form')
  expect(errorField(failure(500, 'INTERNAL'))).toBeNull()
  expect(errorField(new Error('x'))).toBeNull()
  expect(fieldMessage(failure(422, 'INVALID_VAT_ID', { field: 'vat_id' }), 'vat_id', 'en')).toBe('This is not valid')
  expect(fieldMessage(failure(422, 'INVALID_VAT_ID', { field: 'vat_id' }), 'iban', 'nl')).toBeNull()
})

test('a new company asks only what the API requires', () => {
  const c = blankCompany({ code: 'NL', base_currency: 'EUR', legal_forms: [{ code: 'bv' }, { code: 'vof' }] })
  expect(c).toMatchObject({ jurisdiction: 'NL', country: 'NL', base_currency: 'EUR', legal_form: 'bv', vat_period: 'quarter' })
  expect(missing(c)).toEqual(['name', 'company_no', 'vat_id', 'iban', 'street', 'postal_code', 'city'])
  expect(missing({ ...c, name: 'A', company_no: '1', vat_id: '2', iban: '3', street: '4', postal_code: '5', city: ' ' })).toEqual(['city'])
})

test('the typed confirmation is the word of the language, whatever the case', () => {
  expect(typedOk(' wissen ', 'nl')).toBe(true)
  expect(typedOk('ERASE', 'en')).toBe(true)
  expect(typedOk('ERASE', 'nl')).toBe(false)
  expect(typedOk('', 'nl')).toBe(false)
})

test('every text key used on the screen exists, in both languages', () => {
  expect(Object.keys(settings.en).sort()).toEqual(Object.keys(settings.nl).sort())
  for (const file of readdirSync(__dirname).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.')))
    for (const [, key] of readFileSync(`${__dirname}/${file}`, 'utf8').matchAll(/['`]((?:settings|common)\.[\w.]+)['`]/g)) expect(translate('nl', key), `${file}: ${key}`).not.toBe(key)
  // keys built at run time
  for (const key of ['period.month', 'period.quarter', 'period.year', 'name', 'company_no', 'vat_id', 'iban', 'email', 'phone', 'street', 'postal_code', 'city']) expect(settings.nl).toHaveProperty([`company.${key}`])
})
