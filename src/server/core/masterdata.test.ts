import { describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import { all } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { postEntry } from './ledger'
import { createContact, createItem, getContact, getItem, listAccounts, listContacts, listItems, listTaxCodes, updateContact, updateItem } from './masterdata'

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : `not a DomainError: ${e}`
  }
  return 'no error'
}

describe('the shared fixture', () => {
  it('holds what its header promises', () => {
    const f = testDb()
    expect(getContact(f.db, f.customerNl)).toMatchObject({ kind: 'customer', country: 'NL', vat_id: 'NL801122338B01', payment_terms_days: 30, currency: 'EUR', active: 1 })
    expect(getContact(f.db, f.customerEu)).toMatchObject({ kind: 'customer', country: 'BE', vat_id: 'BE0812345603' })
    expect(getContact(f.db, f.supplierNl)).toMatchObject({ kind: 'supplier', country: 'NL', iban: 'NL94BANK0502030405' })
    expect(getContact(f.db, f.supplierEu)).toMatchObject({ kind: 'supplier', country: 'DE', vat_id: 'DE812345673' })
    const stock = { kind: 'stock', revenue_account_id: accountId(f.db, '8000'), cogs_account_id: accountId(f.db, '7000'), inventory_account_id: accountId(f.db, '3000'), on_hand_milli: 0, stock_value_cents: 0 }
    expect(getItem(f.db, f.espresso)).toMatchObject({ ...stock, sku: 'ESP-1KG', sales_tax_code_id: taxCodeId(f.db, 'NL-S-9'), purchase_tax_code_id: taxCodeId(f.db, 'NL-P-9'), sales_price_cents: 24_50, supplier_id: f.supplierNl })
    expect(getItem(f.db, f.decaf)).toMatchObject({ ...stock, sku: 'DEC-1KG', sales_tax_code_id: taxCodeId(f.db, 'NL-S-9') })
    expect(getItem(f.db, f.grinder)).toMatchObject({ ...stock, sku: 'GRND-01', sales_tax_code_id: taxCodeId(f.db, 'NL-S-21'), purchase_tax_code_id: taxCodeId(f.db, 'NL-P-EU-G'), supplier_id: f.supplierEu })
    expect(getItem(f.db, f.training)).toMatchObject({ kind: 'service', unit: 'hr', revenue_account_id: accountId(f.db, '8100'), cogs_account_id: null, inventory_account_id: null })
    expect(all(f.db, 'SELECT * FROM journal_entries')).toHaveLength(0)
    // every fixture database hands out the same ids
    expect({ ...testDb(), db: null }).toEqual({ ...f, db: null })
  })
})

describe('contacts', () => {
  it('creates with defaults, normalises identifiers and writes an audit row', () => {
    const { db } = testDb()
    const c = createContact(db, { kind: 'both', name: '  Bakkerij Zon  ', vat_id: 'nl 0044.95.445.b01', iban: 'nl91 abna 0417 1643 00', company_no: '01234567', email: '' })
    expect(c).toMatchObject({ name: 'Bakkerij Zon', vat_id: 'NL004495445B01', iban: 'NL91ABNA0417164300', country: 'NL', payment_terms_days: 30, currency: 'EUR', email: null, default_tax_code_id: null, active: 1 })
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'contact.create' AND entity_id = ?", c.id)).toMatchObject([{ actor: 'user' }])
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'contact.create'").length).toBe(5)
  })

  it('checks IBAN everywhere and VAT id / KVK for domestic contacts only', () => {
    const { db } = testDb()
    expect(code(() => createContact(db, { kind: 'customer', name: 'x', iban: 'NL00BANK0123456789' }))).toBe('INVALID_IBAN')
    expect(code(() => createContact(db, { kind: 'customer', name: 'x', vat_id: 'NL123456789B01' }))).toBe('INVALID_VAT_ID')
    expect(code(() => createContact(db, { kind: 'customer', name: 'x', company_no: '1234' }))).toBe('INVALID_COMPANY_NO')
    expect(createContact(db, { kind: 'customer', name: 'x', country: 'FR', vat_id: 'fr 12 345678901', company_no: '1234' }).vat_id).toBe('FR12345678901')
    expect(() => createContact(db, { kind: 'customer', name: '' })).toThrow() // schema
    expect(code(() => getContact(db, 999_999))).toBe('NOT_FOUND')
  })

  it('updates only the given fields, re-checks them and can archive', () => {
    const { db, customerNl } = testDb()
    const before = getContact(db, customerNl)
    const after = updateContact(db, customerNl, { payment_terms_days: 14, phone: '030 555 01 23' })
    expect(after).toEqual({ ...before, payment_terms_days: 14, phone: '030 555 01 23' })
    expect(code(() => updateContact(db, customerNl, { iban: 'NL00BANK0123456789' }))).toBe('INVALID_IBAN')
    expect(code(() => updateContact(db, customerNl, { country: 'NL', vat_id: 'BE0812345603' }))).toBe('INVALID_VAT_ID')
    expect(updateContact(db, customerNl, { active: false }).active).toBe(0)
    expect(updateContact(db, customerNl, { notes: 'vaste klant' })).toMatchObject({ active: 0, notes: 'vaste klant', payment_terms_days: 14 })
    expect(code(() => updateContact(db, 999_999, { name: 'x' }))).toBe('NOT_FOUND')
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'contact.update'")).toHaveLength(3)
  })

  it('lists by name, optionally one side', () => {
    const { db, customerNl, customerEu, supplierNl, supplierEu } = testDb()
    const both = createContact(db, { kind: 'both', name: 'aannemer Jansen' }).id
    expect(listContacts(db).map((c) => c.id)).toEqual([both, supplierNl, customerEu, customerNl, supplierEu])
    expect(listContacts(db, 'customer').map((c) => c.id)).toEqual([both, customerEu, customerNl])
    expect(listContacts(db, 'supplier').map((c) => c.id)).toEqual([both, supplierNl, supplierEu])
  })
})

describe('items', () => {
  it('defaults the accounts from the roles', () => {
    const { db } = testDb()
    const stock = createItem(db, { sku: 'CUP-01', name_nl: 'Kopje', name_en: 'Cup', kind: 'stock' })
    expect(stock).toMatchObject({
      revenue_account_id: accountId(db, '8000'), cogs_account_id: accountId(db, '7000'), inventory_account_id: accountId(db, '3000'),
      unit: 'pc', category: '', sales_price_cents: 0, lead_time_days: 7, min_order_qty_milli: 1000, on_hand_milli: 0, stock_value_cents: 0, active: 1,
      sales_tax_code_id: null, supplier_id: null,
    })
    const service = createItem(db, { sku: 'ADV-HR', name_nl: 'Advies', name_en: 'Advice', kind: 'service', unit: 'hr' })
    expect(service).toMatchObject({ revenue_account_id: accountId(db, '8000'), cogs_account_id: null, inventory_account_id: null })
    const own = createItem(db, { sku: 'CUP-02', name_nl: 'Kopje', name_en: 'Cup', kind: 'stock', revenue_account_id: accountId(db, '8010'), cogs_account_id: accountId(db, '7100') })
    expect(own).toMatchObject({ revenue_account_id: accountId(db, '8010'), cogs_account_id: accountId(db, '7100'), inventory_account_id: accountId(db, '3000') })
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'item.create'")).toHaveLength(7)
  })

  it('refuses a duplicate code and bad input', () => {
    const { db, espresso } = testDb()
    expect(code(() => createItem(db, { sku: 'ESP-1KG', name_nl: 'x', name_en: 'x', kind: 'stock' }))).toBe('SKU_EXISTS')
    expect(code(() => updateItem(db, espresso, { sku: 'DEC-1KG' }))).toBe('SKU_EXISTS')
    expect(() => createItem(db, { sku: 'NEG', name_nl: 'x', name_en: 'x', kind: 'stock', sales_price_cents: -1 })).toThrow()
    expect(code(() => getItem(db, 999_999))).toBe('NOT_FOUND')
  })

  it('updates only the given fields and can archive', () => {
    const { db, espresso } = testDb()
    const before = getItem(db, espresso)
    expect(updateItem(db, espresso, { sales_price_cents: 25_00, name_en: 'Espresso beans, 1 kg' })).toEqual({ ...before, sales_price_cents: 25_00, name_en: 'Espresso beans, 1 kg' })
    expect(updateItem(db, espresso, { sku: 'ESP-1KG' }).sku).toBe('ESP-1KG') // its own code is not a duplicate
    expect(updateItem(db, espresso, { active: false }).active).toBe(0)
    expect(code(() => updateItem(db, 999_999, { name_nl: 'x' }))).toBe('NOT_FOUND')
  })

  it('locks kind and inventory account once the item has stock movements', () => {
    const { db, espresso, decaf } = testDb()
    const entry = postEntry(db, { date: '2026-05-10', description: 'Beginvoorraad', source_type: 'opening', lines: [
      { account_id: accountId(db, '3000'), debit_cents: 140_00, credit_cents: 0 }, { account_id: accountId(db, '0840'), debit_cents: 0, credit_cents: 140_00 },
    ] })
    db.prepare("INSERT INTO stock_moves(item_id, date, qty_milli, value_cents, reason, journal_entry_id) VALUES (?, '2026-05-10', 10000, 14000, 'opening', ?)").run(espresso, entry)
    expect(code(() => updateItem(db, espresso, { kind: 'service' }))).toBe('ITEM_LOCKED')
    expect(code(() => updateItem(db, espresso, { inventory_account_id: accountId(db, '1390') }))).toBe('ITEM_LOCKED')
    // the trigger-maintained stock state is never written by an update
    expect(updateItem(db, espresso, { sales_price_cents: 25_00 })).toMatchObject({ on_hand_milli: 10_000, stock_value_cents: 140_00, sales_price_cents: 25_00 })
    expect(updateItem(db, decaf, { kind: 'service' }).kind).toBe('service')
  })

  it('lists by code, optionally one kind', () => {
    const { db, espresso, decaf, grinder, training } = testDb()
    expect(listItems(db).map((i) => i.id)).toEqual([decaf, espresso, grinder, training])
    expect(listItems(db, 'service').map((i) => i.id)).toEqual([training])
    expect(listItems(db, 'stock')).toHaveLength(3)
  })
})

describe('chart and tax codes', () => {
  it('lists accounts by code and tax codes in pack order', () => {
    const { db } = testDb()
    const accounts = listAccounts(db).map((a) => a.code)
    expect(accounts).toEqual([...accounts].sort())
    expect(accounts).toContain('1100')
    expect(listTaxCodes(db).map((t) => t.code).slice(0, 3)).toEqual(['NL-S-21', 'NL-S-9', 'NL-S-0'])
    expect(listTaxCodes(db)).toHaveLength(17)
  })
})
