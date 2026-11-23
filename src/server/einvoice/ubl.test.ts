import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DomainError, type L10n } from '../../shared/errors'
import { lineNet, mulDiv, QTY_SCALE, taxOn } from '../../shared/money'
import type { CompanyProfile, Contact, TaxCode } from '../../shared/types'
import { buildUbl, parseUbl, validateUbl, type UblDocument } from './ubl'

// ------------------------------------------------------------------ demo data

const seller: CompanyProfile = {
  name: 'Helder Demo B.V.', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR',
  company_no: '12345678', vat_id: 'NL001234567B01', iban: 'NL91 ABNA 0417 1643 00', email: 'info@helder-demo.example', phone: '',
  street: 'Keizersgracht 1', postal_code: '1015 CJ', city: 'Amsterdam', country: 'NL', vat_period: 'quarter',
}

const contact = (over: Partial<Contact>): Contact => ({
  id: 1, kind: 'customer', name: 'Bakkerij Jansen B.V.', company_no: '87654321', vat_id: 'NL009876543B01', iban: null, email: null, phone: null,
  street: 'Dorpsstraat 5', postal_code: '3511 AB', city: 'Utrecht', country: 'NL', payment_terms_days: 30, currency: 'EUR',
  default_tax_code_id: null, default_account_id: null, einvoice_id: null, notes: null, active: 1, created_at: '2026-01-01 00:00:00',
  ...over,
})
const nlBuyer = contact({})
const deBuyer = contact({ name: 'Müller Backwaren GmbH', company_no: 'HRB 4711', vat_id: 'DE 123456789', street: 'Hauptstraße 3', postal_code: '10115', city: 'Berlin', country: 'DE', einvoice_id: '9930:DE123456789' })
const usBuyer = contact({ name: 'Acme Bakery Inc.', company_no: null, vat_id: null, street: '1 Main Street', postal_code: null, city: 'Springfield', country: 'US', einvoice_id: '0060:123456789' })

let nextId = 0
const taxCode = (code: string, rate_bp: number, treatment: TaxCode['treatment'], category: string | null, reason: string | null = null): TaxCode => ({
  id: ++nextId, code, jurisdiction: 'NL', direction: code.startsWith('NL-P') ? 'purchase' : 'sale', name_nl: code, name_en: code, rate_bp, treatment,
  tax_account_id: null, rc_account_id: null, box_base: null, box_tax: null, box_deduct: null,
  einvoice_category: category, einvoice_reason: reason, note_nl: null, note_en: null, active: 1,
})
const TC = {
  s21: taxCode('NL-S-21', 2100, 'standard', 'S'),
  s9: taxCode('NL-S-9', 900, 'standard', 'S'),
  s0: taxCode('NL-S-0', 0, 'standard', 'Z'),
  rc: taxCode('NL-S-RC', 0, 'reverse_charge', 'AE', 'VATEX-EU-AE'),
  euGoods: taxCode('NL-S-EU-G', 0, 'reverse_charge', 'K', 'VATEX-EU-IC'),
  euServices: taxCode('NL-S-EU-S', 0, 'reverse_charge', 'AE', 'VATEX-EU-AE'),
  exportG: taxCode('NL-S-EXP', 0, 'standard', 'G', 'VATEX-EU-G'),
  outOfScope: taxCode('NL-S-OOS', 0, 'out_of_scope', 'O', 'VATEX-EU-O'),
  exempt: taxCode('NL-S-EX', 0, 'exempt', 'E'),
  purchase: taxCode('NL-P-21', 2100, 'standard', null),
}

type LineSpec = { d: string; qty: number; price: number; tc: TaxCode; disc?: number; unit?: UblDocument['lines'][number]['unit']; item_name?: string }

/** A posted sales invoice with totals computed the way the core does: tax per tax code on the summed base. */
function makeDoc(buyer: Contact, specs: LineSpec[], over: Partial<UblDocument> = {}): UblDocument {
  const lines = specs.map((s, i) => ({
    id: i + 1, invoice_id: 1, line_no: i + 1, item_id: null, description: s.d, qty_milli: s.qty, unit_price_fc: s.price, discount_bp: s.disc ?? 0,
    tax_code_id: s.tc.id, account_id: 1, net_fc: lineNet(s.qty, s.price, s.disc ?? 0), unit: s.unit, item_name: s.item_name,
  }))
  const taxLines = [...new Set(specs.map((s) => s.tc))].map((t) => {
    const base_fc = lines.filter((l) => l.tax_code_id === t.id).reduce((sum, l) => sum + l.net_fc, 0)
    return { tax_code_id: t.id, code: t.code, rate_bp: t.rate_bp, base_fc, tax_fc: t.treatment === 'standard' ? taxOn(base_fc, t.rate_bp) : 0 }
  })
  const net = lines.reduce((sum, l) => sum + l.net_fc, 0)
  const tax = taxLines.reduce((sum, t) => sum + t.tax_fc, 0)
  return {
    invoice: {
      id: 1, kind: 'sale', status: 'posted', number: '2026-0001', external_ref: null, contact_id: buyer.id, issue_date: '2026-11-02', due_date: '2026-12-02',
      currency: 'EUR', fx_rate_micro: 1_000_000, credit_of_id: null, net_fc: net, tax_fc: tax, gross_fc: net + tax, net_cents: net, tax_cents: tax,
      gross_cents: net + tax, paid_fc: 0, journal_entry_id: 1, document_id: null, po_id: null, notes: null, origin: 'user',
      created_at: '2026-11-02 09:00:00', posted_at: '2026-11-02 09:00:00',
    },
    lines, taxLines, taxCodes: Object.values(TC), seller, buyer, ...over,
  }
}

/** The full credit note the core makes: every quantity and amount negated, pointing at the original. */
function creditOf(doc: UblDocument): UblDocument {
  const i = doc.invoice
  return {
    ...doc,
    invoice: {
      ...i, id: 2, number: '2026-0002', issue_date: '2026-11-10', due_date: '2026-11-10', credit_of_id: i.id,
      net_fc: -i.net_fc, tax_fc: -i.tax_fc, gross_fc: -i.gross_fc, net_cents: -i.net_cents, tax_cents: -i.tax_cents, gross_cents: -i.gross_cents,
    },
    lines: doc.lines.map((l) => ({ ...l, invoice_id: 2, qty_milli: -l.qty_milli, net_fc: -l.net_fc })),
    taxLines: doc.taxLines.map((t) => ({ ...t, base_fc: -t.base_fc, tax_fc: -t.tax_fc })),
    credit_of: { number: i.number!, issue_date: i.issue_date },
  }
}

const domestic = () =>
  makeDoc(nlBuyer, [
    { d: 'Advies', qty: 1500, price: 9500, tc: TC.s21, unit: 'hr' },
    { d: 'Roggebrood', qty: 12_000, price: 349, tc: TC.s9, disc: 1000 },
    { d: 'Machine', qty: 1000, price: 123_456_789, tc: TC.s21, item_name: 'Deegkneder DK-200' },
    { d: 'Meel 25 kg', qty: 333, price: 1999, tc: TC.s9, unit: 'kg' },
  ])
const intraEuGoods = () => makeDoc(deBuyer, [{ d: 'Deegkneder', qty: 2000, price: 450_000, tc: TC.euGoods }])
const reverseChargeServices = () => makeDoc(deBuyer, [{ d: 'Consultancy', qty: 7500, price: 11_000, tc: TC.euServices, unit: 'hr' }])
const exportGoods = () => makeDoc(usBuyer, [{ d: 'Oven', qty: 1000, price: 899_900, tc: TC.exportG }])

const count = (xml: string, tag: string) => xml.split(`<${tag}>`).length - 1

/** The problems an EINVOICE_INVALID error lists, in English. */
function problems(fn: () => unknown): string[] {
  try {
    fn()
  } catch (e) {
    if (!(e instanceof DomainError) || e.code !== 'EINVOICE_INVALID') throw e
    expect(e.status).toBe(422)
    expect(e.text.nl).toBeTruthy()
    return (e.details as (L10n | string)[]).map((p) => (typeof p === 'string' ? p : p.en))
  }
  throw new Error('buildUbl did not throw')
}

// ------------------------------------------------------------------ build -> validate -> parse

describe('buildUbl', () => {
  const cases: [string, () => UblDocument][] = [
    ['domestic 21% + 9%', domestic],
    ['intra-EU goods (K)', intraEuGoods],
    ['reverse-charge services (AE)', reverseChargeServices],
    ['export (G)', exportGoods],
    ['credit note', () => creditOf(domestic())],
    ['credit note of an intra-EU supply', () => creditOf(intraEuGoods())],
    ['domestic 0% (Z)', () => makeDoc(nlBuyer, [{ d: 'Nultarief', qty: 1000, price: 5000, tc: TC.s0 }])],
    ['exempt (E)', () => makeDoc(nlBuyer, [{ d: 'Cursus', qty: 1000, price: 25_000, tc: TC.exempt }])],
    ['outside scope (O)', () => makeDoc(usBuyer, [{ d: 'Advies', qty: 4000, price: 12_000, tc: TC.outOfScope, unit: 'hr' }])],
    ['mixed S + AE', () => makeDoc(nlBuyer, [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.s21 }, { d: 'Onderaanneming', qty: 1000, price: 50_000, tc: TC.rc }])],
    ['a return line on an invoice', () => makeDoc(nlBuyer, [{ d: 'Brood', qty: 10_000, price: 250, tc: TC.s9 }, { d: 'Retour', qty: -2000, price: 250, tc: TC.s9 }])],
  ]

  it.each(cases)('%s: passes the self-check and round-trips every amount to the cent', (_name, make) => {
    const doc = make()
    const credit = doc.invoice.credit_of_id != null
    const pos = (n: number) => (credit ? -n : n) + 0 // + 0: never -0
    const xml = buildUbl(doc)
    expect(validateUbl(xml)).toEqual([])
    for (const m of xml.matchAll(/currencyID="EUR">([^<]*)</g)) expect(m[1]).toMatch(/^-?\d+\.\d{2}$/)

    expect(parseUbl(xml)).toEqual({
      doc_type: credit ? 'credit_note' : 'purchase_invoice',
      party: {
        name: 'Helder Demo B.V.', vat_id: doc.taxLines.some((t) => t.code === 'NL-S-OOS') ? null : 'NL001234567B01', company_no: '12345678',
        iban: 'NL91ABNA0417164300', email: null, street: 'Keizersgracht 1', postal_code: '1015 CJ', city: 'Amsterdam', country: 'NL',
      },
      number: doc.invoice.number,
      issue_date: doc.invoice.issue_date,
      due_date: doc.invoice.due_date,
      currency: 'EUR',
      lines: doc.lines.map((l) => ({
        description: l.item_name ?? l.description,
        qty_milli: pos(l.qty_milli),
        // a discounted line comes back at the price one unit ended up costing (ExtractedInvoice has no discount field)
        unit_price_cents: l.discount_bp ? mulDiv(l.net_fc, QTY_SCALE, l.qty_milli) : l.unit_price_fc,
        net_cents: pos(l.net_fc),
        vat_rate_bp: doc.taxCodes.find((t) => t.id === l.tax_code_id)!.rate_bp,
      })),
      net_cents: pos(doc.invoice.net_fc),
      vat_cents: pos(doc.invoice.tax_fc),
      gross_cents: pos(doc.invoice.gross_fc),
    })
  })

  it('domestic invoice: every element Peppol BIS and the Dutch rules make mandatory', () => {
    const doc = domestic()
    const xml = buildUbl(doc)
    expect(doc.invoice).toMatchObject({ net_fc: 123_475_474, tax_fc: 25_929_317, gross_fc: 149_404_791 }) // the fixture itself
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"/)
    for (const part of [
      '<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>',
      '<cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>',
      '<cbc:ID>2026-0001</cbc:ID><cbc:IssueDate>2026-11-02</cbc:IssueDate><cbc:DueDate>2026-12-02</cbc:DueDate><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode>',
      '<cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode><cbc:BuyerReference>2026-0001</cbc:BuyerReference>',
      // a Dutch party without a Peppol id is addressed by its KVK number
      '<cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0106">12345678</cbc:EndpointID>',
      '<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0106">87654321</cbc:EndpointID>',
      '<cac:PostalAddress><cbc:StreetName>Dorpsstraat 5</cbc:StreetName><cbc:CityName>Utrecht</cbc:CityName><cbc:PostalZone>3511 AB</cbc:PostalZone><cac:Country><cbc:IdentificationCode>NL</cbc:IdentificationCode></cac:Country></cac:PostalAddress>',
      '<cac:PartyTaxScheme><cbc:CompanyID>NL001234567B01</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>',
      '<cac:PartyLegalEntity><cbc:RegistrationName>Helder Demo B.V.</cbc:RegistrationName><cbc:CompanyID schemeID="0106">12345678</cbc:CompanyID></cac:PartyLegalEntity>',
      '<cac:PartyLegalEntity><cbc:RegistrationName>Bakkerij Jansen B.V.</cbc:RegistrationName><cbc:CompanyID schemeID="0106">87654321</cbc:CompanyID></cac:PartyLegalEntity>',
      '<cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentID>2026-0001</cbc:PaymentID><cac:PayeeFinancialAccount><cbc:ID>NL91ABNA0417164300</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>',
      '<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">259293.17</cbc:TaxAmount>',
      // exactly the TaxLine values given
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">1234710.39</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">259289.18</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>',
      '<cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">44.35</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">3.99</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>9</cbc:Percent>',
      '<cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="EUR">1234754.74</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">1234754.74</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">1494047.91</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">1494047.91</cbc:PayableAmount></cac:LegalMonetaryTotal>',
      '<cac:InvoiceLine><cbc:ID>1</cbc:ID><cbc:InvoicedQuantity unitCode="HUR">1.5</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">142.50</cbc:LineExtensionAmount><cac:Item><cbc:Name>Advies</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">95.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine>',
      // a line discount is an allowance: quantity x price - allowance = net
      '<cbc:InvoicedQuantity unitCode="C62">12</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">37.69</cbc:LineExtensionAmount><cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReasonCode>95</cbc:AllowanceChargeReasonCode><cbc:Amount currencyID="EUR">4.19</cbc:Amount></cac:AllowanceCharge>',
      '<cac:Item><cbc:Description>Machine</cbc:Description><cbc:Name>Deegkneder DK-200</cbc:Name>',
      '<cbc:InvoicedQuantity unitCode="KGM">0.333</cbc:InvoicedQuantity>',
    ])
      expect(xml).toContain(part)
    expect(count(xml, 'cac:TaxSubtotal')).toBe(2)
    expect(count(xml, 'cac:InvoiceLine')).toBe(4)
    expect(xml).not.toContain('TaxExemptionReason')
    expect(xml).not.toContain('cac:Delivery')
  })

  it("uses the customer's own reference and Peppol id when given", () => {
    const xml = buildUbl(makeDoc(contact({ einvoice_id: '0190:00000001234567890000' }), [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.s21 }], { buyer_reference: ' PO-77 ', seller_endpoint: '9944:NL001234567B01' }))
    expect(xml).toContain('<cbc:BuyerReference>PO-77</cbc:BuyerReference>')
    expect(xml).toContain('<cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="9944">NL001234567B01</cbc:EndpointID>')
    expect(xml).toContain('<cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0190">00000001234567890000</cbc:EndpointID>')
  })

  it('intra-EU goods: category K with its reason, both VAT ids and the delivery', () => {
    const xml = buildUbl(intraEuGoods())
    expect(xml).toContain('<cbc:TaxableAmount currencyID="EUR">9000.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">0.00</cbc:TaxAmount><cac:TaxCategory><cbc:ID>K</cbc:ID><cbc:Percent>0</cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-EU-IC</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Intra-community supply</cbc:TaxExemptionReason>')
    expect(xml).toContain('<cac:Delivery><cbc:ActualDeliveryDate>2026-11-02</cbc:ActualDeliveryDate><cac:DeliveryLocation><cac:Address><cac:Country><cbc:IdentificationCode>DE</cbc:IdentificationCode></cac:Country></cac:Address></cac:DeliveryLocation></cac:Delivery>')
    expect(xml).toContain('<cbc:EndpointID schemeID="9930">DE123456789</cbc:EndpointID>')
    expect(xml).toContain('<cbc:CompanyID>DE123456789</cbc:CompanyID>') // spaces removed
    expect(xml).toContain('<cbc:CompanyID>NL001234567B01</cbc:CompanyID>')
    // a foreign legal entity id is not a KVK number
    expect(xml).toContain('<cbc:RegistrationName>Müller Backwaren GmbH</cbc:RegistrationName><cbc:CompanyID>HRB 4711</cbc:CompanyID>')
    expect(xml).toContain('<cac:ClassifiedTaxCategory><cbc:ID>K</cbc:ID><cbc:Percent>0</cbc:Percent><cac:TaxScheme>')
  })

  it('reverse charge: category AE; two reverse-charge tax codes share one TaxSubtotal', () => {
    const xml = buildUbl(reverseChargeServices())
    expect(xml).toContain('<cbc:ID>AE</cbc:ID><cbc:Percent>0</cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-EU-AE</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Reverse charge</cbc:TaxExemptionReason>')
    const both = buildUbl(makeDoc(deBuyer, [{ d: 'Consultancy', qty: 1000, price: 10_000, tc: TC.euServices }, { d: 'Onderaanneming', qty: 1000, price: 20_000, tc: TC.rc }]))
    expect(count(both, 'cac:TaxSubtotal')).toBe(1)
    expect(both).toContain('<cbc:TaxableAmount currencyID="EUR">300.00</cbc:TaxableAmount>')
  })

  it("the tax code's own wording is the exemption reason, in the customer's language", () => {
    const withNote = { ...TC.rc, note_nl: 'Btw verlegd', note_en: 'VAT reverse charged' }
    const line = [{ d: 'Onderaanneming', qty: 1000, price: 20_000, tc: TC.rc }]
    expect(buildUbl(makeDoc(nlBuyer, line, { taxCodes: [withNote] }))).toContain('<cbc:TaxExemptionReason>Btw verlegd</cbc:TaxExemptionReason>')
    expect(buildUbl(makeDoc(deBuyer, line, { taxCodes: [withNote] }))).toContain('<cbc:TaxExemptionReason>VAT reverse charged</cbc:TaxExemptionReason>')
  })

  it('export: category G; the customer needs no VAT id, KVK or postal code', () => {
    const xml = buildUbl(exportGoods())
    expect(xml).toContain('<cbc:ID>G</cbc:ID><cbc:Percent>0</cbc:Percent><cbc:TaxExemptionReasonCode>VATEX-EU-G</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Export outside the EU</cbc:TaxExemptionReason>')
    expect(xml).toContain('<cbc:EndpointID schemeID="0060">123456789</cbc:EndpointID><cac:PostalAddress><cbc:StreetName>1 Main Street</cbc:StreetName><cbc:CityName>Springfield</cbc:CityName><cac:Country>')
    expect(xml).toContain('<cac:PartyLegalEntity><cbc:RegistrationName>Acme Bakery Inc.</cbc:RegistrationName></cac:PartyLegalEntity>')
    expect(count(xml, 'cac:PartyTaxScheme')).toBe(1)
  })

  it('exempt: a reason text without a code', () => {
    const xml = buildUbl(makeDoc(nlBuyer, [{ d: 'Cursus', qty: 1000, price: 25_000, tc: TC.exempt }]))
    expect(xml).toContain('<cbc:ID>E</cbc:ID><cbc:Percent>0</cbc:Percent><cbc:TaxExemptionReason>Exempt from VAT</cbc:TaxExemptionReason>')
    expect(xml).not.toContain('TaxExemptionReasonCode')
  })

  it('outside scope: no VAT id of either party and no rate anywhere', () => {
    const xml = buildUbl(makeDoc(contact({ ...deBuyer }), [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.outOfScope }]))
    expect(xml).not.toContain('PartyTaxScheme')
    expect(xml).not.toContain('cbc:Percent')
    expect(xml).toContain('<cac:TaxCategory><cbc:ID>O</cbc:ID><cbc:TaxExemptionReasonCode>VATEX-EU-O</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Not subject to VAT</cbc:TaxExemptionReason>')
    // and the seller needs no VAT id for it
    expect(validateUbl(buildUbl(makeDoc(usBuyer, [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.outOfScope }], { seller: { ...seller, vat_id: '' } })))).toEqual([])
  })

  it('credit note: a CreditNote document with positive amounts and a reference to the original', () => {
    const xml = buildUbl(creditOf(domestic()))
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?><CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"/)
    expect(xml).toMatch(/<\/CreditNote>$/)
    expect(xml).toContain('<cbc:ID>2026-0002</cbc:ID><cbc:IssueDate>2026-11-10</cbc:IssueDate><cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode><cbc:DocumentCurrencyCode>')
    expect(xml).toContain('<cac:BillingReference><cac:InvoiceDocumentReference><cbc:ID>2026-0001</cbc:ID><cbc:IssueDate>2026-11-02</cbc:IssueDate></cac:InvoiceDocumentReference></cac:BillingReference>')
    expect(xml).toContain('<cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cbc:PaymentDueDate>2026-11-10</cbc:PaymentDueDate>')
    expect(xml).toContain('<cac:PaymentTerms><cbc:Note>Te verrekenen met factuur 2026-0001</cbc:Note></cac:PaymentTerms><cac:TaxTotal>')
    expect(xml).toContain('<cac:CreditNoteLine><cbc:ID>1</cbc:ID><cbc:CreditedQuantity unitCode="HUR">1.5</cbc:CreditedQuantity><cbc:LineExtensionAmount currencyID="EUR">142.50</cbc:LineExtensionAmount>')
    expect(xml).toContain('<cbc:PayableAmount currencyID="EUR">1494047.91</cbc:PayableAmount>')
    expect(xml).toContain('<cbc:Amount currencyID="EUR">4.19</cbc:Amount>')
    for (const absent of ['InvoiceTypeCode', '<cbc:DueDate>', 'InvoiceLine', 'InvoicedQuantity']) expect(xml).not.toContain(absent)
    expect(xml).not.toMatch(/>-\d/) // nothing negative
  })

  it('the profile switch changes only the CustomizationID', () => {
    for (const doc of [domestic(), creditOf(intraEuGoods())]) {
      const peppol = buildUbl(doc)
      const nlcius = buildUbl(doc, 'nlcius')
      expect(buildUbl(doc, 'peppol')).toBe(peppol)
      expect(nlcius).not.toBe(peppol)
      expect(nlcius).toContain('<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:nen.nl:nlcius:v1.0</cbc:CustomizationID>')
      expect(nlcius).not.toContain('urn:fdc:peppol.eu:2017:poacc:billing:3.0')
      expect(nlcius.replace('urn:fdc:nen.nl:nlcius:v1.0', 'urn:fdc:peppol.eu:2017:poacc:billing:3.0')).toBe(peppol)
      expect(validateUbl(nlcius)).toEqual([])
    }
  })

  it('escapes all text', () => {
    const name = `Smit & Zonen <"De Bakker's"> B.V.`
    const description = `Taart <vers> & "Ø 24 cm" d'Or`
    const doc = makeDoc(contact({ name: 'A&B </cbc:RegistrationName>', street: 'Laan "1" <b>', einvoice_id: '0106:8765"4321' }), [{ d: `${description}\u0007`, qty: 1000, price: 1000, tc: TC.s21 }], {
      seller: { ...seller, name },
      buyer_reference: 'PO<1>&2',
    })
    const xml = buildUbl(doc)
    expect(validateUbl(xml)).toEqual([])
    expect(xml).toContain('<cbc:RegistrationName>Smit &amp; Zonen &lt;&quot;De Bakker&apos;s&quot;&gt; B.V.</cbc:RegistrationName>')
    expect(xml).toContain('<cbc:RegistrationName>A&amp;B &lt;/cbc:RegistrationName&gt;</cbc:RegistrationName>')
    expect(xml).toContain('<cbc:StreetName>Laan &quot;1&quot; &lt;b&gt;</cbc:StreetName>')
    expect(xml).toContain('<cbc:BuyerReference>PO&lt;1&gt;&amp;2</cbc:BuyerReference>')
    expect(xml).toContain('<cbc:EndpointID schemeID="0106">8765&quot;4321</cbc:EndpointID>')
    expect(xml).not.toContain('\u0007') // control characters cannot be written in XML 1.0
    const parsed = parseUbl(xml)
    expect(parsed.party.name).toBe(name)
    expect(parsed.lines[0].description).toBe(description)
  })

  describe('refuses a document that cannot be a valid e-invoice', () => {
    const line = [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.s21 }]

    it('no customer address', () => {
      expect(problems(() => buildUbl(makeDoc(contact({ street: null }), line)))).toEqual(['customer address (street, postal code, city)'])
      expect(problems(() => buildUbl(makeDoc(contact({ postal_code: null }), line)))).toEqual(['customer address (street, postal code, city)'])
      expect(problems(() => buildUbl(makeDoc(contact({ city: '' }), line)))).toEqual(['customer address (street, postal code, city)'])
    })

    it('lists everything that is missing at once, in both languages', () => {
      const doc = makeDoc(contact({ name: '', street: null, company_no: null }), line, { seller: { ...seller, iban: 'NL00 ABNA 0000 0000 00', company_no: '', street: '', vat_id: '001234567B01' } })
      doc.invoice.number = null
      try {
        buildUbl(doc)
        expect.unreachable()
      } catch (e) {
        expect(e).toBeInstanceOf(DomainError)
        const err = e as DomainError
        expect(err.code).toBe('EINVOICE_INVALID')
        expect((err.details as L10n[]).map((p) => p.en)).toEqual([
          'invoice number (post the invoice first)',
          'your company address (street, postal code, city)',
          'your company registration (KVK) number',
          'your company VAT id, with country prefix',
          'a valid IBAN for your company',
          'your company e-invoice address (Peppol ID), e.g. 0106:12345678',
          'customer name',
          'customer address (street, postal code, city)',
          'customer e-invoice address (Peppol ID), e.g. 0106:12345678',
        ])
        expect(err.text.nl).toContain('adres van de klant (straat, postcode, plaats)')
        expect(err.text.nl).toContain('geldig IBAN van uw bedrijf')
        expect(err.text.en).toContain('customer address (street, postal code, city); customer e-invoice address')
      }
    })

    it('category O mixed with another category', () => {
      const doc = makeDoc(usBuyer, [{ d: 'Advies', qty: 1000, price: 10_000, tc: TC.outOfScope }, { d: 'Oven', qty: 1000, price: 10_000, tc: TC.exportG }])
      expect(problems(() => buildUbl(doc))).toEqual(["'not subject to VAT' cannot be combined with other VAT situations on one e-invoice"])
    })

    it('reverse charge or intra-EU supply without the customer VAT id', () => {
      const noVat = contact({ ...deBuyer, vat_id: null })
      expect(problems(() => buildUbl(makeDoc(noVat, [{ d: 'Consultancy', qty: 1000, price: 10_000, tc: TC.euServices }])))).toEqual(['customer VAT id, with country prefix'])
      expect(problems(() => buildUbl(makeDoc(noVat, [{ d: 'Deegkneder', qty: 1000, price: 10_000, tc: TC.euGoods }])))).toEqual(['customer VAT id, with country prefix'])
      // BR-CO-09: a VAT id is only written with its country prefix
      expect(problems(() => buildUbl(makeDoc(contact({ vat_id: '009876543B01' }), line)))).toEqual(['customer VAT id, with country prefix'])
    })

    it('a foreign customer without a Peppol id, or a malformed one', () => {
      expect(problems(() => buildUbl(makeDoc(contact({ ...usBuyer, einvoice_id: null }), [{ d: 'Oven', qty: 1000, price: 10_000, tc: TC.exportG }])))).toEqual(['customer e-invoice address (Peppol ID), e.g. 0106:12345678'])
      expect(problems(() => buildUbl(makeDoc(contact({ einvoice_id: '87654321' }), line)))).toEqual(['customer e-invoice address (Peppol ID), e.g. 0106:12345678'])
    })

    it('a credit note without the original invoice', () => {
      expect(problems(() => buildUbl({ ...creditOf(domestic()), credit_of: null }))).toEqual(['number of the original invoice'])
    })

    it('a purchase bill, a draft, no lines, a tax code without an e-invoice category', () => {
      const bill = makeDoc(nlBuyer, line)
      bill.invoice.kind = 'purchase'
      expect(problems(() => buildUbl(bill))).toEqual(['only sales invoices can be sent as an e-invoice'])
      const draft = makeDoc(nlBuyer, line)
      draft.invoice.number = null
      expect(problems(() => buildUbl(draft))).toEqual(['invoice number (post the invoice first)'])
      expect(problems(() => buildUbl({ ...makeDoc(nlBuyer, line), lines: [], taxLines: [] }))).toEqual(['invoice lines'])
      expect(problems(() => buildUbl(makeDoc(nlBuyer, [{ d: 'Inkoop', qty: 1000, price: 10_000, tc: TC.purchase }])))).toEqual(['e-invoice category of tax code NL-P-21'])
      expect(problems(() => buildUbl(makeDoc(nlBuyer, line, { taxCodes: [] })))).toEqual([`e-invoice category of tax code #${TC.s21.id}`])
    })

    it('totals that do not tie to the lines and tax lines given', () => {
      const tax = domestic()
      tax.invoice.tax_fc += 1
      expect(problems(() => buildUbl(tax)).join('\n')).toContain('BR-CO-14')
      const net = domestic()
      net.lines[0].net_fc += 100
      expect(problems(() => buildUbl(net)).join('\n')).toContain('BR-CO-10')
      const noTaxLines = { ...domestic(), taxLines: [] }
      expect(problems(() => buildUbl(noTaxLines))).toContain('missing TaxTotal/TaxSubtotal')
    })
  })
})

// ------------------------------------------------------------------ parse

describe('parseUbl', () => {
  it('reads a third-party invoice with another prefix layout', () => {
    const xml = readFileSync(new URL('./fixtures/third-party-invoice.xml', import.meta.url), 'utf8')
    const parsed = parseUbl(xml)
    expect(parsed).toEqual({
      doc_type: 'purchase_invoice',
      party: {
        name: 'Groothandel De Vries & Zn B.V. Caféservice', vat_id: 'NL998877665B01', company_no: '99887766', iban: 'NL91ABNA0417164300',
        email: 'facturen@devries-horeca.example', street: 'Industrieweg 12', postal_code: '1506 AB', city: 'Zaandam', country: 'NL',
      },
      number: 'VF-2026-00417',
      issue_date: '2026-11-03',
      due_date: '2026-12-03',
      currency: 'EUR',
      lines: [
        { description: 'Koffiebonen 1 kg', qty_milli: 12_000, unit_price_cents: 1450, net_cents: 17_400, vat_rate_bp: 900 },
        { description: 'Papieren bekers 200 ml', qty_milli: 250_000, unit_price_cents: 40, net_cents: 9975, vat_rate_bp: 2100 }, // 39.90 per 100
        { description: 'Verzendkosten', qty_milli: 1000, unit_price_cents: 1250, net_cents: 1250, vat_rate_bp: 2100 }, // document-level charge
      ],
      net_cents: 28_625,
      vat_cents: 3923,
      gross_cents: 32_548,
    })
    expect(parsed.lines.reduce((sum, l) => sum + l.net_cents!, 0)).toBe(parsed.net_cents)
  })

  it('reads a credit note without any prefix, a legacy 381 invoice and a document-level allowance', () => {
    const cbc = 'xmlns="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"'
    const cac = 'xmlns="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"'
    const body = (line: string, qty: string) => `
      <ID ${cbc}>CN-9</ID><IssueDate ${cbc}>2026-10-01</IssueDate><DocumentCurrencyCode ${cbc}>USD</DocumentCurrencyCode>
      <AccountingSupplierParty ${cac}><Party><PartyName><Name ${cbc}>Acme Supplies</Name></PartyName></Party></AccountingSupplierParty>
      <PaymentMeans ${cac}><PaymentDueDate ${cbc}>2026-10-15</PaymentDueDate></PaymentMeans>
      <AllowanceCharge ${cac}><ChargeIndicator ${cbc}>false</ChargeIndicator><Amount ${cbc} currencyID="USD">1.005</Amount></AllowanceCharge>
      <TaxTotal ${cac}><TaxAmount ${cbc} currencyID="USD">0</TaxAmount></TaxTotal>
      <LegalMonetaryTotal ${cac}><TaxExclusiveAmount ${cbc}>18.99</TaxExclusiveAmount><TaxInclusiveAmount ${cbc}>18.99</TaxInclusiveAmount></LegalMonetaryTotal>
      <${line} ${cac}><${qty} ${cbc} unitCode="EA">2</${qty}><LineExtensionAmount ${cbc}>20</LineExtensionAmount>
        <Item><Description ${cbc}>Widget</Description></Item><Price><PriceAmount ${cbc}>10</PriceAmount></Price></${line}>`
    const expected = {
      party: { name: 'Acme Supplies', vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null },
      number: 'CN-9', issue_date: '2026-10-01', due_date: '2026-10-15', currency: 'USD',
      lines: [
        { description: 'Widget', qty_milli: 2000, unit_price_cents: 1000, net_cents: 2000, vat_rate_bp: null },
        { description: 'Korting / Discount', qty_milli: -1000, unit_price_cents: 101, net_cents: -101, vat_rate_bp: null },
      ],
      net_cents: 1899, vat_cents: 0, gross_cents: 1899,
    }
    expect(parseUbl(`<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2">${body('CreditNoteLine', 'CreditedQuantity')}</CreditNote>`)).toEqual({ doc_type: 'credit_note', ...expected })
    const legacy = `<n1:Invoice xmlns:n1="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><InvoiceTypeCode ${cbc}>381</InvoiceTypeCode>${body('InvoiceLine', 'InvoicedQuantity')}</n1:Invoice>`
    expect(parseUbl(legacy)).toEqual({ doc_type: 'credit_note', ...expected })
  })

  it('folds a line allowance into the unit price, so quantity x price stays the line total', () => {
    // 12 x 3.49 less 10% = 37.69
    expect(parseUbl(buildUbl(domestic())).lines[1]).toEqual({ description: 'Roggebrood', qty_milli: 12_000, unit_price_cents: 314, net_cents: 3769, vat_rate_bp: 900 })
  })

  it('rejects anything that is not a UBL invoice or credit note', () => {
    for (const bad of ['', 'not xml', '<html><body/></html>', '<Invoice><ID>1</ID>', '<Order xmlns="urn:oasis:names:specification:ubl:schema:xsd:Order-2"><ID>1</ID></Order>'])
      expect(() => parseUbl(bad)).toThrow(expect.objectContaining({ code: 'UBL_UNREADABLE', status: 422 }))
  })
})

// ------------------------------------------------------------------ self-check

describe('validateUbl', () => {
  const good = buildUbl(domestic())
  const errorsAfter = (from: string | RegExp, to: string, xml = good) => {
    const changed = xml.replace(from, to)
    expect(changed).not.toBe(xml)
    return validateUbl(changed).join('\n')
  }

  it('reports an unreadable file instead of throwing', () => {
    expect(validateUbl('<html/>')).toEqual(['This file is not a UBL invoice or credit note'])
    expect(validateUbl(good.slice(0, -5))).toEqual(['This file is not a UBL invoice or credit note'])
  })

  it('finds missing mandatory elements', () => {
    expect(errorsAfter(/<cbc:BuyerReference>.*?<\/cbc:BuyerReference>/, '')).toContain('PEPPOL-EN16931-R003')
    expect(errorsAfter(/<cbc:CustomizationID>.*?<\/cbc:CustomizationID>/, '')).toContain('missing CustomizationID')
    expect(errorsAfter('billing:3.0', 'billing:4.0')).toContain('PEPPOL-EN16931-R004')
    expect(errorsAfter('<cbc:InvoiceTypeCode>380', '<cbc:InvoiceTypeCode>381')).toContain('PEPPOL-EN16931-P0100')
    expect(errorsAfter(/<cbc:DueDate>.*?<\/cbc:DueDate>/, '')).toContain('BR-CO-25')
    expect(errorsAfter('<cbc:EndpointID schemeID="0106">87654321', '<cbc:EndpointID>87654321')).toContain('AccountingCustomerParty/Party/EndpointID has no schemeID')
    expect(errorsAfter('<cbc:PostalZone>3511 AB</cbc:PostalZone>', '')).toContain('missing AccountingCustomerParty/Party/PostalAddress/PostalZone')
    expect(errorsAfter('<cbc:CompanyID schemeID="0106">12345678', '<cbc:CompanyID schemeID="9944">12345678')).toContain('NL-R-003')
    expect(errorsAfter('<cbc:CompanyID>NL001234567B01', '<cbc:CompanyID>001234567B01')).toContain('BR-CO-09')
    expect(errorsAfter(/<cac:PaymentMeans>.*?<\/cac:PaymentMeans>/, '')).toContain('NL-R-007')
    expect(errorsAfter('<cbc:PaymentMeansCode>30', '<cbc:PaymentMeansCode>10')).toContain('NL-R-008')
    expect(errorsAfter(/<cac:PayeeFinancialAccount>.*?<\/cac:PayeeFinancialAccount>/, '')).toContain('missing PaymentMeans/PayeeFinancialAccount/ID')
    expect(errorsAfter('unitCode="HUR"', '')).toContain('InvoiceLine[1]/InvoicedQuantity has no unitCode')
    expect(errorsAfter('<cbc:Name>Advies</cbc:Name>', '')).toContain('missing InvoiceLine[1]/Item/Name')

    const credit = buildUbl(creditOf(domestic()))
    expect(errorsAfter(/<cac:BillingReference>.*?<\/cac:BillingReference>/, '', credit)).toContain('missing BillingReference/InvoiceDocumentReference/ID')
    expect(errorsAfter(/<cac:PaymentTerms>.*?<\/cac:PaymentTerms>/, '', credit)).toContain('BR-CO-25')
    const k = buildUbl(intraEuGoods())
    expect(errorsAfter(/<cac:Delivery>.*?<\/cac:Delivery>/, '', k)).toContain('BR-IC-11')
    expect(errorsAfter('<cbc:TaxExemptionReasonCode>VATEX-EU-IC</cbc:TaxExemptionReasonCode><cbc:TaxExemptionReason>Intra-community supply</cbc:TaxExemptionReason>', '', k)).toContain('an exemption reason is required')
    expect(errorsAfter('<cac:PartyTaxScheme><cbc:CompanyID>DE123456789</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>', '', k)).toContain('BR-IC-02')
  })

  it('finds arithmetic that does not tie', () => {
    expect(errorsAfter('<cbc:PayableAmount currencyID="EUR">1494047.91', '<cbc:PayableAmount currencyID="EUR">1494047.92')).toContain('BR-CO-16')
    expect(errorsAfter('<cbc:TaxInclusiveAmount currencyID="EUR">1494047.91', '<cbc:TaxInclusiveAmount currencyID="EUR">1494047.90')).toContain('BR-CO-15')
    expect(errorsAfter('<cbc:TaxAmount currencyID="EUR">259293.17', '<cbc:TaxAmount currencyID="EUR">259293.18')).toContain('BR-CO-14')
    expect(errorsAfter('<cbc:TaxAmount currencyID="EUR">3.99', '<cbc:TaxAmount currencyID="EUR">9.39')).toContain('BR-CO-17')
    expect(errorsAfter('<cbc:TaxableAmount currencyID="EUR">44.35', '<cbc:TaxableAmount currencyID="EUR">44.53')).toContain('TaxableAmount is not the sum of the lines in that category')
    const line = errorsAfter('<cbc:LineExtensionAmount currencyID="EUR">142.50', '<cbc:LineExtensionAmount currencyID="EUR">152.50')
    expect(line).toContain('PEPPOL-EN16931-R120')
    expect(line).toContain('BR-CO-10')
    expect(errorsAfter('<cbc:PriceAmount currencyID="EUR">95.00', '<cbc:PriceAmount currencyID="EUR">96.00')).toContain('PEPPOL-EN16931-R120')
    expect(errorsAfter('<cbc:Amount currencyID="EUR">4.19', '<cbc:Amount currencyID="EUR">4.20')).toContain('PEPPOL-EN16931-R120')
    expect(errorsAfter('<cbc:PayableAmount currencyID="EUR">1494047.91', '<cbc:PayableAmount currencyID="USD">1494047.91')).toContain('is not in the document currency')
    expect(errorsAfter('<cbc:PayableAmount currencyID="EUR">1494047.91', '<cbc:PayableAmount currencyID="EUR">1494047.910')).toContain('BR-DEC')
  })
})
