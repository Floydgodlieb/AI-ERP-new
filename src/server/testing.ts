// Shared test fixture. Every kernel, AI and route test starts from testDb(); keep it stable: add, never change.
//
// testDb() returns a fresh in-memory database plus the ids of what is in it:
//
//   company     Noordkade Koffie B.V. (fictional), NL pack, EUR, quarterly btw; KVK 81234567, btw-id NL812345678B01
//   bank        bank account 'Zakelijke rekening', IBAN NL12BANK0123456789, ledger account 1100
//   customerNl  Café De Gouden Lepel, Utrecht NL, btw-id NL801122338B01, 30 days
//   customerEu  Brasserie Lumière BV, Antwerpen BE, VAT id BE0812345603, 30 days
//   supplierNl  Branderij Van Dijk B.V., Zaandam NL, btw-id NL859988776B01, IBAN NL94BANK0502030405, 30 days
//   supplierEu  Kaffeemaschinen Müller GmbH, Hamburg DE, VAT id DE812345673, IBAN DE37999999990123456789, 30 days
//   espresso    stock ESP-1KG  9%  (NL-S-9 / NL-P-9)       sells 24.50, buys 14.00, supplier supplierNl
//   decaf       stock DEC-1KG  9%  (NL-S-9 / NL-P-9)       sells 26.50, buys 15.50, supplier supplierNl
//   grinder     stock GRND-01  21% (NL-S-21 / NL-P-EU-G)   sells 349.00, buys 210.00, supplier supplierEu
//   training    service TRAIN-HR 21% (NL-S-21), per hour   sells 85.00, revenue account 8100
//   fx          USD = 0.92 EUR from 2025-01-01
//
// Stock items use accounts 8000 / 7000 / 3000 and start with no stock. Nothing is posted: the ledger is empty,
// there is no lock date, and today() is not pinned (set process.env.HELDER_TODAY in a test that depends on it).
// All identifiers are made up but pass their checksums. taxCodeId() and accountId() look up ids by code.
import type { CompanyProfile } from '../shared/types'
import { createBankAccount, initCompany } from './core/company'
import { setRate } from './core/fx'
import { createContact, createItem } from './core/masterdata'
import { get, openDb, type DB } from './db'

export const TEST_COMPANY: CompanyProfile = {
  name: 'Noordkade Koffie B.V.', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR',
  company_no: '81234567', vat_id: 'NL812345678B01', iban: 'NL12BANK0123456789',
  email: 'administratie@noordkade.example', phone: '020 555 01 00',
  street: 'Noordkade 12', postal_code: '1013 AB', city: 'Amsterdam', country: 'NL', vat_period: 'quarter',
}

export const taxCodeId = (db: DB, code: string): number => get<{ id: number }>(db, 'SELECT id FROM tax_codes WHERE code = ?', code)!.id
export const accountId = (db: DB, code: string): number => get<{ id: number }>(db, 'SELECT id FROM accounts WHERE code = ?', code)!.id

export function testDb() {
  const db = openDb(':memory:')
  initCompany(db, TEST_COMPANY)
  const bank = createBankAccount(db, { name: 'Zakelijke rekening', iban: TEST_COMPANY.iban }).id
  const tc = (code: string) => taxCodeId(db, code)

  const customerNl = createContact(db, {
    kind: 'customer', name: 'Café De Gouden Lepel', company_no: '80112233', vat_id: 'NL801122338B01', iban: 'NL04BANK0417164300',
    email: 'inkoop@goudenlepel.example', street: 'Oudegracht 88', postal_code: '3511 AV', city: 'Utrecht',
  }).id
  const customerEu = createContact(db, {
    kind: 'customer', name: 'Brasserie Lumière BV', vat_id: 'BE0812345603', iban: 'BE44999012345645',
    email: 'compta@lumiere.example', street: 'Meir 21', postal_code: '2000', city: 'Antwerpen', country: 'BE',
  }).id
  const supplierNl = createContact(db, {
    kind: 'supplier', name: 'Branderij Van Dijk B.V.', company_no: '85998877', vat_id: 'NL859988776B01', iban: 'NL94BANK0502030405',
    email: 'facturen@branderijvandijk.example', street: 'Havenstraat 5', postal_code: '1506 PJ', city: 'Zaandam',
  }).id
  const supplierEu = createContact(db, {
    kind: 'supplier', name: 'Kaffeemaschinen Müller GmbH', vat_id: 'DE812345673', iban: 'DE37999999990123456789',
    email: 'rechnung@mueller-kaffee.example', street: 'Speicherstraße 9', postal_code: '20457', city: 'Hamburg', country: 'DE',
  }).id

  const beans = { kind: 'stock', category: 'Koffie', sales_tax_code_id: tc('NL-S-9'), purchase_tax_code_id: tc('NL-P-9'), supplier_id: supplierNl } as const
  const espresso = createItem(db, { ...beans, sku: 'ESP-1KG', name_nl: 'Espressobonen 1 kg', name_en: 'Espresso beans 1 kg', sales_price_cents: 24_50, purchase_price_cents: 14_00 }).id
  const decaf = createItem(db, { ...beans, sku: 'DEC-1KG', name_nl: 'Decafbonen 1 kg', name_en: 'Decaf beans 1 kg', sales_price_cents: 26_50, purchase_price_cents: 15_50 }).id
  const grinder = createItem(db, {
    kind: 'stock', category: 'Apparatuur', sku: 'GRND-01', name_nl: 'Koffiemolen', name_en: 'Coffee grinder', sales_price_cents: 349_00, purchase_price_cents: 210_00,
    sales_tax_code_id: tc('NL-S-21'), purchase_tax_code_id: tc('NL-P-EU-G'), supplier_id: supplierEu,
  }).id
  const training = createItem(db, {
    kind: 'service', category: 'Diensten', sku: 'TRAIN-HR', name_nl: 'Baristatraining (per uur)', name_en: 'Barista training (per hour)', unit: 'hr',
    sales_price_cents: 85_00, sales_tax_code_id: tc('NL-S-21'), revenue_account_id: accountId(db, '8100'),
  }).id

  setRate(db, 'USD', '2025-01-01', 920_000)

  return { db, bank, customerNl, customerEu, supplierNl, supplierEu, espresso, decaf, grinder, training }
}
