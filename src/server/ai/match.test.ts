import { beforeEach, describe, expect, it } from 'vitest'
import type { ExtractedInvoice } from '../../shared/types'
import { createInvoice, postInvoice } from '../core/documents'
import { createContact, createItem, updateContact } from '../core/masterdata'
import type { DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { findDuplicate, guessCostAccount, isOwnCompany, matchCustomer, matchItem, matchSupplier, normName, taxCodeFor, usualCostAccount } from './match'

type Party = ExtractedInvoice['party']
const NOBODY: Party = { name: null, vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null }
const party = (p: Partial<Party>): Party => ({ ...NOBODY, ...p })

let db: DB
let f: ReturnType<typeof testDb>
beforeEach(() => {
  f = testDb()
  db = f.db
})

describe('matchSupplier / matchCustomer', () => {
  it('recognises a contact by VAT id, company number, IBAN, e-mail address and name, in that order', () => {
    const by = (p: Partial<Party>) => {
      const m = matchSupplier(db, party(p))
      return [m.contact?.id ?? null, m.by, m.evidence[0]?.kind]
    }
    expect(by({ name: 'Iemand anders', vat_id: 'nl 8599.88.776 b01' })).toEqual([f.supplierNl, 'vat_id', 'check_ok'])
    expect(by({ name: 'Iemand anders', company_no: '85998877' })).toEqual([f.supplierNl, 'company_no', 'check_ok'])
    expect(by({ name: 'Iemand anders', iban: 'NL94 BANK 0502 0304 05' })).toEqual([f.supplierNl, 'iban', 'check_ok'])
    expect(by({ name: 'Iemand anders', email: 'Facturen@BranderijVanDijk.example' })).toEqual([f.supplierNl, 'email', 'check_ok'])
    expect(by({ name: 'BRANDERIJ VAN DIJK BV' })).toEqual([f.supplierNl, 'name', 'check_ok'])
    expect(by({ name: 'Kaffeemaschinen Muller GmbH' })).toEqual([f.supplierEu, 'name', 'check_ok'])
    // the VAT id decides, whatever name is printed; the IBAN of another contact does not outvote it
    expect(by({ name: 'Kaffeemaschinen Müller GmbH', vat_id: 'NL859988776B01', iban: 'DE37999999990123456789' })).toEqual([f.supplierNl, 'vat_id', 'check_ok'])
    expect(matchSupplier(db, party({ vat_id: 'NL859988776B01' })).evidence[0]).toMatchObject({ field: 'invoice.contact_id', text: { nl: 'Leverancier herkend aan btw-nummer: Branderij Van Dijk B.V.' } })
  })

  it('asks for a look when only the name fits and an identifier on the document says otherwise', () => {
    const m = matchSupplier(db, party({ name: 'Branderij Van Dijk B.V.', vat_id: 'NL001234567B01' }))
    expect(m.contact?.id).toBe(f.supplierNl)
    expect(m.evidence).toMatchObject([{ kind: 'warning', field: 'invoice.contact_id' }])
    expect(m.evidence[0].text.en).toContain('VAT number on the document differs')
  })

  it('prefers a contact of the asked kind when two share a name, and falls back to the other kind', () => {
    const twin = createContact(db, { kind: 'supplier', name: 'Cafe de Gouden Lepel' }).id
    expect(matchSupplier(db, party({ name: 'Café De Gouden Lepel' })).contact?.id).toBe(twin)
    expect(matchCustomer(db, party({ name: 'Café De Gouden Lepel' })).contact?.id).toBe(f.customerNl)
    expect(matchSupplier(db, party({ name: 'Brasserie Lumière' })).contact?.id).toBe(f.customerEu) // a customer can send a bill too
    updateContact(db, twin, { active: false })
    expect(matchSupplier(db, party({ name: 'Café De Gouden Lepel' })).contact?.id).toBe(f.customerNl) // archived contacts come last
  })

  it('drafts a new contact from what was read, leaving out identifiers the core would refuse', () => {
    const m = matchSupplier(db, party({
      name: 'Groothandel De Linde B.V.', vat_id: 'NL001234567B01', company_no: '30123456', iban: 'NL91 ABNA 0417 1643 00',
      email: 'info@delinde.example', street: 'Industrieweg 14', postal_code: '3542 AD', city: 'Utrecht', country: 'NL',
    }))
    expect(m).toMatchObject({ contact: null, by: null })
    expect(m.new_contact).toMatchObject({
      kind: 'supplier', name: 'Groothandel De Linde B.V.', vat_id: null, company_no: '30123456', iban: 'NL91ABNA0417164300',
      email: 'info@delinde.example', street: 'Industrieweg 14', postal_code: '3542 AD', city: 'Utrecht', country: 'NL', currency: 'EUR', payment_terms_days: 30,
    })
    expect(m.evidence.map((e) => [e.kind, e.field])).toEqual([['warning', 'new_contact'], ['warning', 'new_contact']])
    expect(m.evidence[0].text.nl).toContain('Nieuwe leverancier: Groothandel De Linde B.V.')
    expect(m.evidence[1].text.nl).toBe('Het btw-nummer NL001234567B01 klopt niet en is niet overgenomen')
    expect(createContact(db, m.new_contact!).name).toBe('Groothandel De Linde B.V.') // approval cannot fail on it

    // foreign identifiers cannot be checked offline and are kept; a bad IBAN and an odd country are dropped
    const foreign = matchSupplier(db, party({ name: 'Northwind Supplies Ltd', vat_id: 'GB 123 456 789', company_no: '08123456', iban: 'GB00NWBK60161331926819', country: 'GB' }))
    expect(foreign.new_contact).toMatchObject({ vat_id: 'GB123456789', company_no: '08123456', iban: null, country: 'GB' })
    expect(matchSupplier(db, party({ name: 'Acme', country: 'Nederland' })).new_contact).toMatchObject({ country: 'NL' })
    expect(matchCustomer(db, party({ name: 'Café De Brug' })).new_contact).toMatchObject({ kind: 'customer', name: 'Café De Brug' })
    expect(matchCustomer(db, party({ name: 'Café De Brug' })).evidence[0].text.en).toContain('New customer')
  })

  it('has nothing to create without a name', () => {
    expect(matchSupplier(db, party({ iban: 'NL91ABNA0417164300' }))).toMatchObject({ contact: null, new_contact: null, evidence: [{ kind: 'warning', field: 'invoice.contact_id' }] })
  })

  it('normalises names', () => {
    expect(normName('Branderij Van Dijk B.V.')).toBe('branderij van dijk')
    expect(normName('  Müller   GmbH ')).toBe('muller')
    expect(normName('Installatiebedrijf Van Dijk V.O.F.')).toBe('installatiebedrijf van dijk')
    expect(normName(null)).toBe('')
  })
})

describe('isOwnCompany', () => {
  it('recognises the own company by VAT id, company number, any own IBAN or name', () => {
    expect(isOwnCompany(db, party({ name: 'x', vat_id: 'NL 8123.45.678 B01' }))).toBe(true)
    expect(isOwnCompany(db, party({ name: 'x', company_no: '81234567' }))).toBe(true)
    expect(isOwnCompany(db, party({ name: 'x', iban: 'NL12 BANK 0123 4567 89' }))).toBe(true)
    expect(isOwnCompany(db, party({ name: 'NOORDKADE KOFFIE BV' }))).toBe(true)
    expect(isOwnCompany(db, party({ name: 'Branderij Van Dijk B.V.', vat_id: 'NL859988776B01', iban: 'NL94BANK0502030405' }))).toBe(false)
    expect(isOwnCompany(db, party({}))).toBe(false)
  })
})

describe('matchItem', () => {
  const m = (text: string, kind?: 'stock' | 'service') => {
    const r = matchItem(db, text, kind)
    return [r.item?.id ?? null, r.by]
  }

  it('finds a product by article number, exact name in either language, then by its words', () => {
    expect(m('Bonen esp-1kg zak')).toEqual([f.espresso, 'sku'])
    expect(m('GRND-01')).toEqual([f.grinder, 'sku'])
    expect(m('Espressobonen 1kg')).toEqual([f.espresso, 'name']) // "1kg" = "1 kg"
    expect(m('decaf beans 1 KG')).toEqual([f.decaf, 'name'])
    expect(m('Koffiemolen, zwart')).toEqual([f.grinder, 'similar'])
    expect(m('Espressobonen 500 g')).toEqual([f.espresso, 'similar']) // another size: a guess to check, never 'name'
    expect(m('Baristatraining')).toEqual([f.training, 'similar'])
  })

  it('matches nothing when no word is shared, when the overlap is thin, or when two products come equally close', () => {
    expect(m('Biologische koffiebonen 1kg')).toEqual([null, null]) // only "1 kg" in common
    expect(m('Papieren bekers 250 st.')).toEqual([null, null])
    expect(m('Koffiemolen onderhoud en reparatie ter plaatse')).toEqual([null, null]) // 1 of 5 words
    const large = createItem(db, { sku: 'POT-L', name_nl: 'Theepot groot', name_en: 'Teapot large', kind: 'stock' }).id
    createItem(db, { sku: 'POT-S', name_nl: 'Theepot klein', name_en: 'Teapot small', kind: 'stock' })
    expect(m('Theepot')).toEqual([null, null]) // both pots are as close
    expect(m('Theepot groot (wit)')).toEqual([large, 'similar'])
    expect(m('')).toEqual([null, null])
  })

  it('can be limited to stock or service items and skips archived ones', () => {
    expect(m('Baristatraining (per uur)', 'stock')).toEqual([null, null])
    expect(m('Baristatraining (per uur)', 'service')).toEqual([f.training, 'name'])
    db.exec(`UPDATE items SET active = 0 WHERE id = ${f.grinder}`)
    expect(m('GRND-01 Koffiemolen')).toEqual([null, null])
  })
})

describe('taxCodeFor', () => {
  const nl = { country: 'NL', vat_id: 'NL859988776B01' }
  const de = { country: 'DE', vat_id: 'DE812345673' }
  const code = (...args: Parameters<typeof taxCodeFor> extends [DB, ...infer R] ? R : never) => taxCodeFor(db, ...args).code

  it('follows the printed rate for a Dutch supplier', () => {
    expect(code('purchase', 2100, nl)).toBe('NL-P-21')
    expect(code('purchase', 900, nl)).toBe('NL-P-9')
    expect(code('purchase', 0, nl)).toBe('NL-P-0')
    expect(code('purchase', null, nl, true, 900)).toBe('NL-P-9') // nothing printed: the product's usual rate
    expect(code('purchase', null, nl)).toBe('NL-P-21')
  })

  it('reverse-charges an EU supplier that charges no VAT, and treats charged foreign VAT as a cost', () => {
    expect(code('purchase', 0, de)).toBe('NL-P-EU-G')
    expect(code('purchase', null, de, true, 900)).toBe('NL-P-EU-G9')
    expect(code('purchase', 0, de, false)).toBe('NL-P-EU-S')
    expect(code('purchase', 1900, de)).toBe('NL-P-0') // German VAT on the bill: nothing to declare or deduct here
    expect(code('purchase', 0, { country: 'DE', vat_id: null })).toBe('NL-P-0')
    expect(code('purchase', 2000, { country: 'GB', vat_id: 'GB123456789' })).toBe('NL-P-0')
    expect(code('purchase', 2000, { country: 'GB', vat_id: 'GB123456789' }, false)).toBe('NL-P-0')
    expect(code('purchase', 0, { country: 'US', vat_id: null }, false)).toBe('NL-P-NEU-S')
  })

  it('picks the sales situation from the customer and the usual rate of the product', () => {
    expect(code('sale', null, nl, true, 900)).toBe('NL-S-9')
    expect(code('sale', null, nl)).toBe('NL-S-21')
    expect(code('sale', null, { country: 'BE', vat_id: 'BE0812345603' }, true, 900)).toBe('NL-S-EU-G')
    expect(code('sale', null, { country: 'BE', vat_id: 'BE0812345603' }, false)).toBe('NL-S-EU-S')
    expect(code('sale', null, { country: 'BE', vat_id: ' ' }, true, 900)).toBe('NL-S-9') // a consumer
    expect(code('sale', null, { country: 'US', vat_id: null })).toBe('NL-S-EXP')
    expect(taxCodeFor(db, 'sale', null, nl).id).toBe(taxCodeId(db, 'NL-S-21'))
  })
})

describe('cost account', () => {
  const supplier = () => db.prepare('SELECT * FROM contacts WHERE id = ?').get(f.supplierNl) as any

  it('uses the account set on the contact, else the posted history, else nothing', () => {
    expect(usualCostAccount(db, supplier())).toBeNull()

    const bill = (n: number, account: string) => postInvoice(db, createInvoice(db, {
      kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-03-01', external_ref: `B-${n}`,
      lines: [{ description: 'Advertentie', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(db, 'NL-P-21'), account_id: accountId(db, account) }],
    }).invoice.id)
    bill(1, '4400')
    expect(usualCostAccount(db, supplier())).toMatchObject({ account: { code: '4400' }, certainty: 'check' })
    bill(2, '4400')
    bill(3, '4400')
    const usual = usualCostAccount(db, supplier())!
    expect(usual).toMatchObject({ account: { id: accountId(db, '4400'), code: '4400', name_nl: 'Marketing en reclame' }, certainty: 'sure', engine: 'rules' })
    expect(usual.reason.nl).toContain('3 van de 3')

    updateContact(db, f.supplierNl, { default_account_id: accountId(db, '4530') })
    expect(usualCostAccount(db, supplier())).toMatchObject({ account: { code: '4530' }, certainty: 'sure', reason: { nl: 'Vaste kostenrekening van Branderij Van Dijk B.V.: 4530 Kantoorartikelen' } })
  })

  it('guesses from keywords without a model, and falls back to the default cost account', async () => {
    expect(await guessCostAccount(db, { description: 'Bezorgkosten DHL', counterparty: 'Groothandel De Linde B.V.' }, null))
      .toMatchObject({ account: { id: accountId(db, '4300'), code: '4300' }, certainty: 'check', engine: 'rules' })
    expect(await guessCostAccount(db, { description: 'Menukaarten A4 gevouwen' }, null)).toMatchObject({ account: { code: '4599' }, certainty: 'unsure' })
    // an account the core refuses on a bill line (stock, VAT, payables) is never offered
    expect(await guessCostAccount(db, { description: 'Voorraad handelsgoederen crediteuren btw' }, null)).toMatchObject({ account: { code: '4599' } })
  })
})

describe('findDuplicate', () => {
  it('finds a bill of the same supplier by number, else by total and date; drafts count too', () => {
    const line = { description: 'Vracht', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(db, 'NL-P-21') }
    const draft = createInvoice(db, { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-11-03', external_ref: 'VD-2026-77', lines: [line] }).invoice.id
    const credit = createInvoice(db, { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-11-05', lines: [{ ...line, qty_milli: -1000 }] }).invoice.id
    createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-03', lines: [{ ...line, tax_code_id: taxCodeId(db, 'NL-S-21') }] })

    expect(findDuplicate(db, { contact_id: f.supplierNl, number: ' vd-2026-77 ' })).toMatchObject({ by: 'number', invoice: { id: draft, status: 'draft', external_ref: 'VD-2026-77' } })
    expect(findDuplicate(db, { contact_id: f.supplierNl, number: 'OTHER', gross_fc: 121_00, issue_date: '2026-11-03' })).toMatchObject({ by: 'amount_date', invoice: { id: draft } })
    expect(findDuplicate(db, { contact_id: f.supplierNl, gross_fc: -121_00, issue_date: '2026-11-05' })).toMatchObject({ by: 'amount_date', invoice: { id: credit } })

    expect(findDuplicate(db, { contact_id: f.supplierNl, number: 'OTHER', gross_fc: 121_00, issue_date: '2026-11-04' })).toBeNull() // another day
    expect(findDuplicate(db, { contact_id: f.supplierNl, number: 'OTHER', gross_fc: 121_01, issue_date: '2026-11-03' })).toBeNull()
    expect(findDuplicate(db, { contact_id: f.supplierEu, number: 'VD-2026-77', gross_fc: 121_00, issue_date: '2026-11-03' })).toBeNull() // another supplier
    expect(findDuplicate(db, { contact_id: f.customerNl, gross_fc: 121_00, issue_date: '2026-11-03' })).toBeNull() // a sales invoice is no bill
    expect(findDuplicate(db, { contact_id: f.supplierNl })).toBeNull()
  })
})
