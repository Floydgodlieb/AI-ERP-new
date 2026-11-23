import { describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import type { Account, AiSettings, TaxCode } from '../../shared/types'
import { all, get, getSetting, openDb } from '../db'
import { registerPack } from '../jurisdictions'
import { nl } from '../jurisdictions/nl'
import { accountId, TEST_COMPANY, testDb } from '../testing'
import { audit } from './audit'
import { createBankAccount, getCompany, initCompany, packOf } from './company'
import { rateOn, setRate } from './fx'

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : `not a DomainError: ${e}`
  }
  return 'no error'
}

describe('initCompany', () => {
  it('loads the pack: chart, tax codes with resolved accounts, default settings', () => {
    const { db } = testDb()
    expect(getCompany(db)).toEqual(TEST_COMPANY)
    expect(packOf(db)).toBe(nl)
    expect(getSetting<AiSettings | null>(db, 'ai', null)).toEqual({ enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 180_000 })
    expect(getSetting(db, 'lock_date', null)).toBeNull()
    expect(all(db, 'SELECT * FROM accounts')).toHaveLength(nl.accounts.length)
    expect(get<Account>(db, "SELECT * FROM accounts WHERE code = '1300'")).toMatchObject({ name_nl: 'Debiteuren', name_en: 'Accounts receivable', type: 'asset', grp: 'receivables', role: 'ar', ref_code: 'BVorDebHad', active: 1 })
    const codes = all<TaxCode & { tax: string | null; rc: string | null }>(db,
      'SELECT t.*, a.code AS tax, r.code AS rc FROM tax_codes t LEFT JOIN accounts a ON a.id = t.tax_account_id LEFT JOIN accounts r ON r.id = t.rc_account_id ORDER BY t.id')
    expect(codes.map((t) => t.code)).toEqual(nl.taxCodes.map((t) => t.code))
    const byCode = Object.fromEntries(codes.map((t) => [t.code, t]))
    expect(byCode['NL-S-21']).toMatchObject({ jurisdiction: 'NL', direction: 'sale', rate_bp: 2100, treatment: 'standard', tax: '1500', rc: null, box_base: '1a', box_tax: '1a', box_deduct: null, einvoice_category: 'S' })
    expect(byCode['NL-S-9'].tax).toBe('1510')
    expect(byCode['NL-P-21']).toMatchObject({ tax: '1530', rc: null, box_deduct: '5b' })
    expect(byCode['NL-P-EU-G']).toMatchObject({ treatment: 'reverse_charge', tax: '1530', rc: '1520', box_base: '4b', box_tax: '4b', box_deduct: '5b' })
    expect(byCode['NL-S-RC']).toMatchObject({ note_nl: 'Btw verlegd', einvoice_reason: 'VATEX-EU-AE' })
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'company.init'")).toHaveLength(1)
  })

  it('refuses a second company, an unknown country and a profile that does not fit the pack', () => {
    const { db } = testDb()
    expect(code(() => initCompany(db, TEST_COMPANY))).toBe('COMPANY_EXISTS')
    const empty = openDb(':memory:')
    expect(code(() => getCompany(empty))).toBe('NO_COMPANY')
    expect(code(() => initCompany(empty, { ...TEST_COMPANY, jurisdiction: 'XX' }))).toBe('UNKNOWN_JURISDICTION')
    expect(code(() => initCompany(empty, { ...TEST_COMPANY, base_currency: 'USD' }))).toBe('INVALID_COMPANY')
    expect(code(() => initCompany(empty, { ...TEST_COMPANY, legal_form: 'gmbh' }))).toBe('INVALID_COMPANY')
    expect(all(empty, 'SELECT * FROM accounts')).toHaveLength(0)
  })

  it('fails loudly, leaving nothing behind, when a pack names an account it does not have', () => {
    registerPack({ ...nl, code: 'ZZ', taxCodes: [{ ...nl.taxCodes[0], tax_account: '9999' }] })
    const db = openDb(':memory:')
    expect(() => initCompany(db, { ...TEST_COMPANY, jurisdiction: 'ZZ' })).toThrow(/unknown account 9999/)
    expect(all(db, 'SELECT * FROM accounts')).toHaveLength(0)
    expect(all(db, 'SELECT * FROM settings')).toHaveLength(0)
  })
})

describe('createBankAccount', () => {
  it('links the first account to the pack bank account and gives later ones their own ledger account', () => {
    const { db, bank } = testDb()
    expect(get(db, 'SELECT * FROM bank_accounts WHERE id = ?', bank)).toMatchObject({ name: 'Zakelijke rekening', iban: 'NL12BANK0123456789', currency: 'EUR', account_id: accountId(db, '1100') })
    const savings = createBankAccount(db, { name: 'Spaarrekening', iban: 'nl77 bank 0698 7654 32' })
    expect(savings.iban).toBe('NL77BANK0698765432')
    expect(get<Account>(db, 'SELECT * FROM accounts WHERE id = ?', savings.account_id)).toMatchObject({ code: '1101', name_nl: 'Spaarrekening', type: 'asset', grp: 'cash', role: null })
    const cash = createBankAccount(db, { name: 'Kasrekening', iban: 'NL04BANK0417164300', account_code: '1000' })
    expect(cash.account_id).toBe(accountId(db, '1000'))
    const fresh = createBankAccount(db, { name: 'Deposito', iban: 'NL94BANK0502030405', account_code: '1150' })
    expect(get<Account>(db, 'SELECT * FROM accounts WHERE id = ?', fresh.account_id)).toMatchObject({ code: '1150', grp: 'cash' })
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'bank_account.create'")).toHaveLength(4)
  })

  it('refuses a bad or duplicate IBAN and a ledger account that is not a free bank account', () => {
    const { db } = testDb()
    expect(code(() => createBankAccount(db, { name: 'x', iban: 'NL13BANK0123456789' }))).toBe('INVALID_IBAN')
    expect(code(() => createBankAccount(db, { name: 'x', iban: 'NL12 BANK 0123 4567 89' }))).toBe('IBAN_EXISTS')
    expect(code(() => createBankAccount(db, { name: 'x', iban: 'NL77BANK0698765432', account_code: '1100' }))).toBe('ACCOUNT_NOT_AVAILABLE')
    expect(code(() => createBankAccount(db, { name: 'x', iban: 'NL77BANK0698765432', account_code: '1300' }))).toBe('ACCOUNT_NOT_AVAILABLE')
    expect(code(() => createBankAccount(db, { name: ' ', iban: 'NL77BANK0698765432' }))).toBe('INVALID_INPUT')
    expect(all(db, 'SELECT * FROM bank_accounts')).toHaveLength(1)
  })
})

describe('fx', () => {
  it('uses the latest rate on or before the date; the base currency is 1', () => {
    const { db } = testDb()
    expect(rateOn(db, 'EUR', '2020-01-01')).toBe(1_000_000)
    expect(rateOn(db, 'USD', '2026-05-10')).toBe(920_000)
    setRate(db, 'USD', '2026-05-01', 910_000)
    setRate(db, 'USD', '2026-06-01', 900_000)
    expect(rateOn(db, 'USD', '2026-04-30')).toBe(920_000)
    expect(rateOn(db, 'USD', '2026-05-01')).toBe(910_000)
    expect(rateOn(db, 'USD', '2026-05-31')).toBe(910_000)
    expect(rateOn(db, 'USD', '2026-12-31')).toBe(900_000)
    setRate(db, 'USD', '2026-06-01', 905_000) // same day: replaced
    expect(rateOn(db, 'USD', '2026-06-01')).toBe(905_000)
  })

  it('says so when there is no rate, and refuses nonsense', () => {
    const { db } = testDb()
    expect(code(() => rateOn(db, 'USD', '2024-12-31'))).toBe('FX_RATE_MISSING')
    expect(code(() => rateOn(db, 'GBP', '2026-05-10'))).toBe('FX_RATE_MISSING')
    for (const [currency, date, rate] of [['EUR', '2026-01-01', 1_000_000], ['usd', '2026-01-01', 900_000], ['USD', '2026-13-01', 900_000], ['USD', '2026-01-01', 0], ['USD', '2026-01-01', 0.92]] as const)
      expect(code(() => setRate(db, currency, date, rate)), `${currency} ${date} ${rate}`).toBe('INVALID_FX_RATE')
  })
})

describe('audit', () => {
  it('appends rows that cannot be changed or removed', () => {
    const { db } = testDb()
    audit(db, 'user', 'invoice.post', 'invoice', 12, { number: '2026-0001' })
    audit(db, 'system', 'autopilot.run', 'proposal', null)
    const rows = all<{ id: number; actor: string; entity_id: number | null; detail: string | null; at: string }>(db, "SELECT * FROM audit_log WHERE action IN ('invoice.post', 'autopilot.run') ORDER BY id")
    expect(rows).toMatchObject([{ actor: 'user', entity_id: 12, detail: '{"number":"2026-0001"}' }, { actor: 'system', entity_id: null, detail: null }])
    expect(rows[0].at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    expect(code(() => db.prepare('UPDATE audit_log SET actor = ?').run('x'))).toBe('AUDIT_IMMUTABLE')
    expect(code(() => db.prepare('DELETE FROM audit_log').run())).toBe('AUDIT_IMMUTABLE')
  })
})
