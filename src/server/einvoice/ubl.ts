// UBL 2.1 e-invoices: build an outgoing Invoice / CreditNote, read an incoming one, and a structural self-check.
// Pure functions, no database.
// shortcut: the Dutch scheme id (KVK 0106) and both profile ids are constants here because the Dutch rules are part
// of Peppol BIS itself; take them from the jurisdiction pack once a second country exports e-invoices.
import { XMLParser } from 'fast-xml-parser'
import { isISODate } from '../../shared/dates'
import { DomainError, type L10n } from '../../shared/errors'
import { lineNet, mulDiv, QTY_SCALE, taxOn } from '../../shared/money'
import { ExtractedInvoice, type CompanyProfile, type Contact, type Invoice, type InvoiceLine, type TaxCode, type TaxLine, type UNITS } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'

/** Which network the file is for. The two ids are mutually exclusive: a file is never valid as both. */
export type UblProfile = 'peppol' | 'nlcius'

/** Everything one e-invoice needs. `invoice`, `lines`, `taxLines` and `buyer` are what core getInvoice returns. */
export interface UblDocument {
  invoice: Invoice // a posted sales invoice; credit_of_id set = credit note (Helder stores it with negative amounts)
  lines: (InvoiceLine & {
    unit?: (typeof UNITS)[number] | null // default 'pc'
    item_name?: string | null // default: the line description
  })[]
  taxLines: TaxLine[] // written as given, never recomputed
  taxCodes: TaxCode[] // must contain every tax code used on the lines
  seller: CompanyProfile
  buyer: Contact // electronic address = einvoice_id ('scheme:value'); a Dutch customer without one gets 0106:<KVK>
  seller_endpoint?: string | null // 'scheme:value'; a Dutch company without one gets 0106:<KVK>
  buyer_reference?: string | null // the customer's own reference; default: the invoice number
  credit_of?: { number: string; issue_date: string } | null // the credited invoice; required for a credit note
}

const CUSTOMIZATION_ID: Record<UblProfile, string> = {
  peppol: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0',
  nlcius: 'urn:cen.eu:en16931:2017#compliant#urn:fdc:nen.nl:nlcius:v1.0',
}
const PROFILE_ID = 'urn:fdc:peppol.eu:2017:poacc:billing:01:1.0'

/** UN/ECE Recommendation 20 unit codes (box is a Recommendation 21 package code, hence the X prefix). */
export const UNIT_CODES: Record<(typeof UNITS)[number], string> = { pc: 'C62', hr: 'HUR', kg: 'KGM', box: 'XBX', day: 'DAY', mo: 'MON' }

/** Categories that must say why no VAT is charged, with the text used when the tax code has no wording of its own. */
const EXEMPTION: Record<string, string> = {
  AE: 'Reverse charge',
  K: 'Intra-community supply',
  G: 'Export outside the EU',
  E: 'Exempt from VAT',
  O: 'Not subject to VAT',
}
const CATEGORIES = ['S', 'Z', ...Object.keys(EXEMPTION)]

// ------------------------------------------------------------------ writing

const ENTITY: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }
// control characters are not allowed in XML 1.0 at all, escaped or not
const esc = (s: string) => s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '').replace(/[&<>"']/g, (c) => ENTITY[c])

/** Text element; '' when there is no value, so optional elements simply vanish. */
const leaf = (name: string, value: string | null | undefined, attrs: Record<string, string> = {}) =>
  value ? `<${name}${Object.entries(attrs).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')}>${esc(value)}</${name}>` : ''

/** Container of already-built XML. */
const node = (name: string, ...children: string[]) => `<${name}>${children.join('')}</${name}>`

/** Integer with `digits` implied decimals -> exact decimal text. Amounts keep both decimals; quantities and rates drop trailing zeros. */
function dec(n: number, digits: number, trim = true): string {
  const abs = Math.abs(n)
  const scale = 10 ** digits
  const s = `${(abs - (abs % scale)) / scale}.${String(abs % scale).padStart(digits, '0')}`
  return (n < 0 ? '-' : '') + (trim ? s.replace(/\.?0+$/, '') : s)
}

const VAT_SCHEME = node('cac:TaxScheme', leaf('cbc:ID', 'VAT'))

const taxCategory = (name: string, tc: TaxCode, reason = '') =>
  node(
    name,
    leaf('cbc:ID', tc.einvoice_category),
    tc.einvoice_category === 'O' ? '' : leaf('cbc:Percent', dec(tc.rate_bp, 2)), // BR-O-05: category O states no rate
    reason,
    VAT_SCHEME,
  )

type PartyData = Pick<Contact, 'name' | 'street' | 'postal_code' | 'city' | 'country' | 'company_no'>
type Endpoint = { scheme: string; value: string }

/** 'scheme:value' -> EndpointID parts. A Dutch party without one is addressed by its KVK number. */
function endpoint(id: string | null | undefined, p: PartyData): Endpoint | null {
  const m = /^(\d{4}|[A-Za-z]{2}):(\S+)$/.exec(id?.trim() ?? '')
  if (m) return { scheme: m[1].toUpperCase(), value: m[2] }
  return !id?.trim() && p.country === 'NL' && p.company_no?.trim() ? { scheme: '0106', value: p.company_no.trim() } : null
}

const hasAddress = (p: PartyData) => !!(p.street && p.city && p.country && (p.postal_code || p.country !== 'NL'))
const vatId = (s: string | null) => (s ?? '').replace(/[\s.]/g, '').toUpperCase()
const hasCountryPrefix = (vat: string) => /^[A-Z]{2}[A-Z0-9]{2,}$/.test(vat) // BR-CO-09

function party(role: 'Supplier' | 'Customer', p: PartyData, ep: Endpoint, vat: string): string {
  return node(
    `cac:Accounting${role}Party`,
    node(
      'cac:Party',
      leaf('cbc:EndpointID', ep.value, { schemeID: ep.scheme }),
      node(
        'cac:PostalAddress',
        leaf('cbc:StreetName', p.street),
        leaf('cbc:CityName', p.city),
        leaf('cbc:PostalZone', p.postal_code),
        node('cac:Country', leaf('cbc:IdentificationCode', p.country)),
      ),
      vat ? node('cac:PartyTaxScheme', leaf('cbc:CompanyID', vat), VAT_SCHEME) : '',
      // NL-R-003/005: a Dutch legal entity id is the KVK number (0106), never the VAT number
      // shortcut: government bodies identified by OIN (0190) are not recognised; add when B2G customers lack a KVK number
      node('cac:PartyLegalEntity', leaf('cbc:RegistrationName', p.name), leaf('cbc:CompanyID', p.company_no?.trim(), p.country === 'NL' ? { schemeID: '0106' } : {})),
    ),
  )
}

/**
 * UBL 2.1 Invoice, or CreditNote when `invoice.credit_of_id` is set (amounts and quantities are then written positive).
 * Throws EINVOICE_INVALID (details: what to fix) rather than writing a file a receiver would reject.
 */
export function buildUbl(doc: UblDocument, profile: UblProfile = 'peppol'): string {
  const { invoice: inv, seller, buyer } = doc
  const credit = inv.credit_of_id != null
  const sign = credit ? -1 : 1
  const codes = new Map(doc.taxCodes.filter((t) => CATEGORIES.includes(t.einvoice_category ?? '')).map((t) => [t.id, t]))
  const used = [...new Set([...doc.lines, ...doc.taxLines].map((x) => x.tax_code_id))]
  const cats = new Set(used.map((id) => codes.get(id)?.einvoice_category))
  // BR-O-02..04: "not subject to VAT" forbids every VAT id on the document
  const outOfScope = cats.has('O')
  const sellerVat = outOfScope ? '' : vatId(seller.vat_id)
  const buyerVat = outOfScope ? '' : vatId(buyer.vat_id)
  const sellerEndpoint = endpoint(doc.seller_endpoint, seller)
  const buyerEndpoint = endpoint(buyer.einvoice_id, buyer)

  const problems: L10n[] = []
  const need = (ok: unknown, nl: string, en: string) => void (ok || problems.push({ nl, en }))
  need(inv.kind === 'sale', 'alleen verkoopfacturen kunnen als e-factuur worden verstuurd', 'only sales invoices can be sent as an e-invoice')
  need(inv.number, 'factuurnummer (boek de factuur eerst)', 'invoice number (post the invoice first)')
  need(!credit || doc.credit_of?.number, 'nummer van de oorspronkelijke factuur', 'number of the original invoice')
  need(seller.name, 'naam van uw bedrijf', 'your company name')
  need(hasAddress(seller), 'adres van uw bedrijf (straat, postcode, plaats)', 'your company address (street, postal code, city)')
  need(seller.company_no?.trim(), 'KVK-nummer van uw bedrijf', 'your company registration (KVK) number')
  need(outOfScope || hasCountryPrefix(sellerVat), 'btw-id van uw bedrijf, met landcode', 'your company VAT id, with country prefix')
  need(isValidIban(seller.iban), 'geldig IBAN van uw bedrijf', 'a valid IBAN for your company')
  need(sellerEndpoint, 'e-factuuradres (Peppol-ID) van uw bedrijf, bijvoorbeeld 0106:12345678', 'your company e-invoice address (Peppol ID), e.g. 0106:12345678')
  need(buyer.name, 'naam van de klant', 'customer name')
  need(hasAddress(buyer), 'adres van de klant (straat, postcode, plaats)', 'customer address (street, postal code, city)')
  need(buyerEndpoint, 'e-factuuradres (Peppol-ID) van de klant, bijvoorbeeld 0106:12345678', 'customer e-invoice address (Peppol ID), e.g. 0106:12345678')
  // BR-AE-02 / BR-IC-02, and Dutch invoice law: reverse charge and intra-EU supplies name the customer's VAT id
  need(buyerVat ? hasCountryPrefix(buyerVat) : !cats.has('AE') && !cats.has('K'), 'btw-id van de klant, met landcode', 'customer VAT id, with country prefix')
  need(doc.lines.length, 'factuurregels', 'invoice lines')
  for (const id of used.filter((id) => !codes.has(id))) {
    const code = doc.taxCodes.find((t) => t.id === id)?.code ?? `#${id}`
    need(false, `e-factuurcategorie van btw-code ${code}`, `e-invoice category of tax code ${code}`)
  }
  need(
    !outOfScope || cats.size === 1,
    "'buiten de btw' kan niet samen met andere btw-situaties op één e-factuur",
    "'not subject to VAT' cannot be combined with other VAT situations on one e-invoice",
  )
  if (problems.length) throw invalid(problems)

  const money = (name: string, cents: number) => leaf(name, dec(cents, 2, false), { currencyID: inv.currency })
  // one TaxSubtotal per category and rate: tax codes sharing both (two reverse-charge codes) are added up
  const subtotals = new Map<string, { tc: TaxCode; base: number; tax: number }>()
  for (const t of doc.taxLines) {
    const tc = codes.get(t.tax_code_id)!
    const key = `${tc.einvoice_category}|${tc.rate_bp}`
    const s = subtotals.get(key) ?? { tc, base: 0, tax: 0 }
    subtotals.set(key, { tc: s.tc, base: s.base + t.base_fc, tax: s.tax + t.tax_fc })
  }
  const exemption = (tc: TaxCode) =>
    Object.hasOwn(EXEMPTION, tc.einvoice_category!)
      ? leaf('cbc:TaxExemptionReasonCode', tc.einvoice_reason) +
        leaf('cbc:TaxExemptionReason', (buyer.country === 'NL' ? tc.note_nl : tc.note_en) || EXEMPTION[tc.einvoice_category!])
      : ''

  const root = credit ? 'CreditNote' : 'Invoice'
  // shortcut: a foreign-currency invoice states VAT in the document currency only (no TaxCurrencyCode / second TaxTotal);
  // add them when invoices with Dutch VAT are issued in another currency.
  const xml =
    '<?xml version="1.0" encoding="UTF-8"?>' +
    `<${root} xmlns="urn:oasis:names:specification:ubl:schema:xsd:${root}-2"` +
    ' xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"' +
    ' xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">' +
    leaf('cbc:CustomizationID', CUSTOMIZATION_ID[profile]) +
    leaf('cbc:ProfileID', PROFILE_ID) +
    leaf('cbc:ID', inv.number) +
    leaf('cbc:IssueDate', inv.issue_date) +
    // a CreditNote has no header DueDate: it goes in PaymentMeans/PaymentDueDate
    (credit ? leaf('cbc:CreditNoteTypeCode', '381') : leaf('cbc:DueDate', inv.due_date) + leaf('cbc:InvoiceTypeCode', '380')) +
    leaf('cbc:DocumentCurrencyCode', inv.currency) +
    leaf('cbc:BuyerReference', doc.buyer_reference?.trim() || inv.number) +
    (credit ? node('cac:BillingReference', node('cac:InvoiceDocumentReference', leaf('cbc:ID', doc.credit_of!.number), leaf('cbc:IssueDate', doc.credit_of!.issue_date))) : '') +
    party('Supplier', seller, sellerEndpoint!, sellerVat) +
    party('Customer', buyer, buyerEndpoint!, buyerVat) +
    // BR-IC-11/12: an intra-EU supply states when and to which country it was delivered
    // shortcut: delivery date = invoice date and deliver-to country = the customer's address; add real delivery data when goods ship elsewhere
    (cats.has('K')
      ? node(
          'cac:Delivery',
          leaf('cbc:ActualDeliveryDate', inv.issue_date),
          node('cac:DeliveryLocation', node('cac:Address', node('cac:Country', leaf('cbc:IdentificationCode', buyer.country)))),
        )
      : '') +
    node(
      'cac:PaymentMeans',
      leaf('cbc:PaymentMeansCode', '30'),
      credit ? leaf('cbc:PaymentDueDate', inv.due_date) : '',
      leaf('cbc:PaymentID', inv.number),
      node('cac:PayeeFinancialAccount', leaf('cbc:ID', normalizeIban(seller.iban))),
    ) +
    // BR-CO-25 looks for cbc:DueDate or PaymentTerms/Note; a CreditNote cannot carry the former
    (credit
      ? node(
          'cac:PaymentTerms',
          leaf('cbc:Note', buyer.country === 'NL' ? `Te verrekenen met factuur ${doc.credit_of!.number}` : `To be set off against invoice ${doc.credit_of!.number}`),
        )
      : '') +
    node(
      'cac:TaxTotal',
      money('cbc:TaxAmount', sign * inv.tax_fc),
      ...[...subtotals.values()].map((s) =>
        node('cac:TaxSubtotal', money('cbc:TaxableAmount', sign * s.base), money('cbc:TaxAmount', sign * s.tax), taxCategory('cac:TaxCategory', s.tc, exemption(s.tc))),
      ),
    ) +
    node(
      'cac:LegalMonetaryTotal',
      money('cbc:LineExtensionAmount', sign * inv.net_fc),
      money('cbc:TaxExclusiveAmount', sign * inv.net_fc),
      money('cbc:TaxInclusiveAmount', sign * inv.gross_fc),
      money('cbc:PayableAmount', sign * inv.gross_fc),
    ) +
    doc.lines
      .map((l) => {
        // the price stays the list price; a line discount is an allowance, so quantity x price - allowance = net (PEPPOL-EN16931-R120)
        const discount = lineNet(l.qty_milli, l.unit_price_fc) - l.net_fc
        return node(
          `cac:${root}Line`,
          leaf('cbc:ID', String(l.line_no)),
          leaf(credit ? 'cbc:CreditedQuantity' : 'cbc:InvoicedQuantity', dec(sign * l.qty_milli, 3), { unitCode: UNIT_CODES[l.unit ?? 'pc'] }),
          money('cbc:LineExtensionAmount', sign * l.net_fc),
          discount ? node('cac:AllowanceCharge', leaf('cbc:ChargeIndicator', 'false'), leaf('cbc:AllowanceChargeReasonCode', '95'), money('cbc:Amount', sign * discount)) : '',
          node(
            'cac:Item',
            l.item_name && l.item_name !== l.description ? leaf('cbc:Description', l.description) : '',
            leaf('cbc:Name', l.item_name || l.description),
            taxCategory('cac:ClassifiedTaxCategory', codes.get(l.tax_code_id)!),
          ),
          node('cac:Price', money('cbc:PriceAmount', l.unit_price_fc)),
        )
      })
      .join('') +
    `</${root}>`

  // backstop for what the checks above cannot see: totals that do not tie to the lines and tax lines given
  const errors = validateUbl(xml)
  if (errors.length) throw new DomainError('EINVOICE_INVALID', { nl: 'De e-factuur klopt niet met de factuurgegevens', en: 'The e-invoice does not match the invoice data' }, 422, errors)
  return xml
}

const invalid = (problems: L10n[]) =>
  new DomainError(
    'EINVOICE_INVALID',
    {
      nl: `E-factuur niet mogelijk. Controleer: ${problems.map((p) => p.nl).join('; ')}.`,
      en: `E-invoice not possible. Check: ${problems.map((p) => p.en).join('; ')}.`,
    },
    422,
    problems,
  )

// ------------------------------------------------------------------ reading

type X = any // a node of the parsed XML tree: its shape is whatever the sender wrote

// htmlEntities: also decodes numeric character references (&#233;), which senders use for accented names
const parser = new XMLParser({ ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, htmlEntities: true })

const list = (v: X): X[] => (v == null ? [] : Array.isArray(v) ? v : [v])
/** Node at a path of local element names; a repeated element resolves to its first occurrence. */
const at = (n: X, path: string): X => path.split('/').reduce((cur, key) => list(cur)[0]?.[key], n)
const text = (n: X, path: string): string | null => {
  const v = list(at(n, path))[0]
  return String((v && typeof v === 'object' ? v['#text'] : v) ?? '').trim() || null
}
const attr = (n: X, path: string, name: string): string | null => list(at(n, path))[0]?.[`@_${name}`] ?? null

/**
 * Exact decimal text -> integer with `digits` implied decimals, half away from zero; null when it is not a plain decimal.
 * XML decimals are always dot-decimal, so parseAmount (which reads "12.345" as twelve thousand) must not be used here.
 */
function scaled(s: string | null, digits: number): number | null {
  const m = /^([+-]?)(\d*)\.?(\d*)$/.exec(s ?? '')
  if (!m || !(m[2] + m[3])) return null
  const frac = m[3].padEnd(digits + 1, '0')
  const n = Number(m[2] + frac.slice(0, digits)) + (frac[digits] >= '5' ? 1 : 0)
  return Number.isSafeInteger(n) ? (m[1] === '-' ? -n : n) : null
}

function open(xml: string): { credit: boolean; root: X } {
  let tree: X = {}
  try {
    tree = parser.parse(xml, true)
  } catch {
    // not well-formed: reported below
  }
  const root = tree.Invoice ?? tree.CreditNote
  if (!root || typeof root !== 'object')
    throw new DomainError('UBL_UNREADABLE', { nl: 'Dit bestand is geen UBL-factuur of -creditfactuur', en: 'This file is not a UBL invoice or credit note' }, 422)
  return { credit: !tree.Invoice, root }
}

/** Every account an e-invoice asks to be paid on, also a plain account number. Throws like parseUbl. */
export const ublAccounts = (xml: string): string[] =>
  list(open(xml).root.PaymentMeans).flatMap((pm) => list(pm?.PayeeFinancialAccount)).map((a) => text(a, 'ID')).filter((id) => id != null).map(normalizeIban)

/**
 * Read a supplier's UBL Invoice or CreditNote, whatever namespace prefixes it uses. Amounts are returned as written:
 * a CreditNote states positive amounts, `doc_type` says it is a credit. Throws UBL_UNREADABLE for anything else.
 */
export function parseUbl(xml: string): ExtractedInvoice {
  const { credit, root } = open(xml)
  const supplier = at(root, 'AccountingSupplierParty/Party')
  const cents = (n: X, path: string) => scaled(text(n, path), 2)
  const day = (s: string | null) => (s && isISODate(s.slice(0, 10)) ? s.slice(0, 10) : null) // xsd:date may carry a time zone
  const rate = (category: X) => (category ? scaled(text(category, 'Percent') ?? '0', 2) : null) // a category without a rate charges no VAT
  // with a TaxCurrencyCode there is a second TaxTotal, in the accounting currency and without subtotals
  const taxTotals = list(root.TaxTotal)
  const iban = list(root.PaymentMeans).map((pm) => text(pm, 'PayeeFinancialAccount/ID')).find(Boolean)
  return ExtractedInvoice.parse({
    doc_type: credit || text(root, 'InvoiceTypeCode') === '381' ? 'credit_note' : 'purchase_invoice',
    party: {
      name: text(supplier, 'PartyLegalEntity/RegistrationName') ?? text(supplier, 'PartyName/Name'),
      // a party may also carry a non-VAT tax registration; older files leave the scheme out
      vat_id: text(list(supplier?.PartyTaxScheme).find((s) => (text(s, 'TaxScheme/ID') ?? 'VAT').toUpperCase() === 'VAT'), 'CompanyID'),
      company_no: text(supplier, 'PartyLegalEntity/CompanyID'),
      iban: iban ? normalizeIban(iban) : null,
      email: text(supplier, 'Contact/ElectronicMail'),
      street: text(supplier, 'PostalAddress/StreetName'),
      postal_code: text(supplier, 'PostalAddress/PostalZone'),
      city: text(supplier, 'PostalAddress/CityName'),
      country: text(supplier, 'PostalAddress/Country/IdentificationCode'),
    },
    number: text(root, 'ID'),
    issue_date: day(text(root, 'IssueDate')),
    due_date: day(text(root, 'DueDate') ?? text(root, 'PaymentMeans/PaymentDueDate')),
    currency: text(root, 'DocumentCurrencyCode'),
    lines: [
      ...list(root[credit ? 'CreditNoteLine' : 'InvoiceLine']).map((l) => {
        const price = scaled(text(l, 'Price/PriceAmount'), 4) // prices may have more than 2 decimals
        const perQty = scaled(text(l, 'Price/BaseQuantity'), 3) || QTY_SCALE
        const qty = scaled(text(l, credit ? 'CreditedQuantity' : 'InvoicedQuantity'), 3)
        const net = cents(l, 'LineExtensionAmount')
        return {
          description: text(l, 'Item/Name') ?? text(l, 'Item/Description') ?? '-',
          qty_milli: qty,
          // ExtractedInvoice has no discount field: with a line allowance or charge the price is what one unit ends up
          // costing, so quantity x price still gives the line total
          unit_price_cents: l.AllowanceCharge && qty && net != null ? mulDiv(net, QTY_SCALE, qty) : price == null ? null : mulDiv(price, QTY_SCALE, perQty * 100),
          net_cents: net,
          vat_rate_bp: rate(at(l, 'Item/ClassifiedTaxCategory') ?? at(l, 'TaxTotal/TaxSubtotal/TaxCategory')), // the latter: pre-EN 16931 files
        }
      }),
      // document-level charges (freight) and allowances are part of the net total: returned as lines so the lines add up to it
      ...list(root.AllowanceCharge).map((a) => {
        const amount = cents(a, 'Amount')
        const charge = text(a, 'ChargeIndicator') === 'true'
        return {
          description: text(a, 'AllowanceChargeReason') ?? (charge ? 'Toeslag / Charge' : 'Korting / Discount'),
          qty_milli: charge ? QTY_SCALE : -QTY_SCALE,
          unit_price_cents: amount,
          net_cents: amount == null || charge ? amount : -amount,
          vat_rate_bp: rate(at(a, 'TaxCategory')),
        }
      }),
    ],
    net_cents: cents(root, 'LegalMonetaryTotal/TaxExclusiveAmount'),
    vat_cents: cents(taxTotals.find((t) => t.TaxSubtotal) ?? taxTotals[0], 'TaxAmount'),
    gross_cents: cents(root, 'LegalMonetaryTotal/TaxInclusiveAmount'),
  })
}

/**
 * Helder's own structural self-check of a file written by buildUbl: the elements Peppol BIS Billing 3.0 and the Dutch
 * NL-R rules make mandatory, plus the arithmetic (line sums, tax subtotals, payable amount). Returns the problems found.
 *
 * This is NOT the official EN 16931 / Peppol Schematron and passing it does not prove a file valid on the network:
 * code lists, the XSD element order and most business rules are not checked. It only knows what buildUbl writes, so
 * document-level allowances and charges, prepaid and rounding amounts are reported as errors.
 */
export function validateUbl(xml: string): string[] {
  let doc: ReturnType<typeof open>
  try {
    doc = open(xml)
  } catch (e) {
    if (e instanceof DomainError) return [e.text.en]
    throw e
  }
  const { credit, root } = doc
  const errors: string[] = []
  const check = (ok: unknown, message: string) => void (ok || errors.push(message))
  const must = (n: X, path: string, where = ''): string | null => {
    const v = text(n, path)
    check(v != null, `missing ${where}${path}`)
    return v
  }
  const currency = must(root, 'DocumentCurrencyCode')
  const money = (n: X, path: string, where = ''): number => {
    const v = must(n, path, where)
    if (v != null) {
      check(/^-?\d+(\.\d{1,2})?$/.test(v), `${where}${path} "${v}" is not an amount with at most 2 decimals (BR-DEC)`)
      check(attr(n, path, 'currencyID') === currency, `${where}${path} is not in the document currency`)
    }
    return scaled(v, 2) ?? 0
  }

  // header
  const customization = must(root, 'CustomizationID')
  check(!customization || Object.values(CUSTOMIZATION_ID).includes(customization), 'CustomizationID is neither Peppol BIS Billing 3.0 nor NLCIUS (PEPPOL-EN16931-R004)')
  must(root, 'ProfileID')
  must(root, 'ID')
  check(isISODate(text(root, 'IssueDate')), 'missing or invalid IssueDate')
  check(
    text(root, credit ? 'CreditNoteTypeCode' : 'InvoiceTypeCode') === (credit ? '381' : '380'),
    credit ? 'CreditNoteTypeCode must be 381' : 'InvoiceTypeCode must be 380 (a credit note is a CreditNote document, PEPPOL-EN16931-P0100)',
  )
  check(text(root, 'BuyerReference') ?? text(root, 'OrderReference/ID'), 'missing BuyerReference or OrderReference/ID (PEPPOL-EN16931-R003)')
  if (credit) must(root, 'BillingReference/InvoiceDocumentReference/ID') // NL-R-001

  // VAT breakdown
  const taxTotal = money(root, 'TaxTotal/TaxAmount')
  const subtotals = new Map<string, number>() // 'category|rate' -> taxable amount
  let taxSum = 0
  for (const s of list(at(root, 'TaxTotal/TaxSubtotal'))) {
    const cat = must(s, 'TaxCategory/ID', 'TaxSubtotal/') ?? ''
    const rate = scaled(text(s, 'TaxCategory/Percent') ?? '0', 2) ?? 0
    const key = `${cat}|${rate}`
    const where = `TaxSubtotal ${key}: `
    const taxable = money(s, 'TaxableAmount', where)
    const tax = money(s, 'TaxAmount', where)
    const exempt = Object.hasOwn(EXEMPTION, cat)
    check(CATEGORIES.includes(cat), `${where}unknown VAT category`)
    check(text(s, 'TaxCategory/TaxScheme/ID') === 'VAT', `${where}TaxScheme/ID must be VAT`)
    check(cat === 'S' ? rate > 0 : rate === 0, `${where}the rate does not fit the category`)
    check(cat !== 'O' || text(s, 'TaxCategory/Percent') == null, `${where}category O must not state a rate (BR-O-05)`)
    check(
      !!(text(s, 'TaxCategory/TaxExemptionReasonCode') ?? text(s, 'TaxCategory/TaxExemptionReason')) === exempt,
      `${where}an exemption reason is ${exempt ? 'required' : 'not allowed'}`,
    )
    // the Schematron tolerates a larger difference; subtotals merged from several tax codes can be a cent off
    check(Math.abs(tax - taxOn(taxable, rate)) <= 1, `${where}TaxAmount is not TaxableAmount x rate (BR-CO-17)`)
    check(!subtotals.has(key), `${where}more than one TaxSubtotal`)
    subtotals.set(key, taxable)
    taxSum += tax
  }
  const cats = new Set([...subtotals.keys()].map((k) => k.split('|')[0]))
  check(subtotals.size, 'missing TaxTotal/TaxSubtotal')
  check(taxSum === taxTotal, 'TaxTotal/TaxAmount is not the sum of the TaxSubtotals (BR-CO-14)')
  check(!cats.has('O') || cats.size === 1, 'category O cannot be combined with other VAT categories (BR-O-11)')

  // parties
  const partyOf = (role: 'Supplier' | 'Customer') => {
    const where = `Accounting${role}Party/Party/`
    const p = at(root, `Accounting${role}Party/Party`)
    must(p, 'EndpointID', where)
    check(attr(p, 'EndpointID', 'schemeID'), `${where}EndpointID has no schemeID (PEPPOL-EN16931-R010/R020)`)
    const country = must(p, 'PostalAddress/Country/IdentificationCode', where)
    for (const f of ['StreetName', 'CityName', ...(country === 'NL' ? ['PostalZone'] : [])]) must(p, `PostalAddress/${f}`, where) // NL-R-002/004
    must(p, 'PartyLegalEntity/RegistrationName', where)
    const legalId = text(p, 'PartyLegalEntity/CompanyID')
    if (country === 'NL' && (legalId || role === 'Supplier'))
      check(
        legalId && ['0106', '0190'].includes(attr(p, 'PartyLegalEntity/CompanyID', 'schemeID') ?? ''),
        `${where}PartyLegalEntity/CompanyID must be a KVK (0106) or OIN (0190) number (NL-R-003/005)`,
      )
    const vat = text(p, 'PartyTaxScheme/CompanyID')
    check(!vat || /^[A-Z]{2}/.test(vat), `${where}PartyTaxScheme/CompanyID needs a country prefix (BR-CO-09)`)
    check(!vat || !cats.has('O'), `${where}PartyTaxScheme is not allowed with category O (BR-O-02)`)
    return { country, vat }
  }
  const supplier = partyOf('Supplier')
  const customer = partyOf('Customer')
  check(supplier.vat || cats.has('O'), 'missing the supplier VAT id (AccountingSupplierParty/Party/PartyTaxScheme/CompanyID)')
  check(customer.vat || !(cats.has('AE') || cats.has('K')), 'categories AE and K need the customer VAT id (BR-AE-02, BR-IC-02)')
  if (cats.has('K')) {
    check(text(root, 'Delivery/ActualDeliveryDate') ?? at(root, 'InvoicePeriod'), 'category K needs a delivery date or invoice period (BR-IC-11)')
    must(root, 'Delivery/DeliveryLocation/Address/Country/IdentificationCode') // BR-IC-12
  }

  // lines
  const lineName = credit ? 'CreditNoteLine' : 'InvoiceLine'
  const qtyName = credit ? 'CreditedQuantity' : 'InvoicedQuantity'
  const lines = list(root[lineName])
  check(lines.length, `missing ${lineName}`)
  const perCategory = new Map<string, number>()
  let lineSum = 0
  lines.forEach((l, i) => {
    const where = `${lineName}[${i + 1}]/`
    must(l, 'ID', where)
    must(l, 'Item/Name', where)
    const qty = scaled(must(l, qtyName, where), 3) ?? 0
    check(attr(l, qtyName, 'unitCode'), `${where}${qtyName} has no unitCode`)
    const net = money(l, 'LineExtensionAmount', where)
    const price = scaled(must(l, 'Price/PriceAmount', where), 2) ?? 0
    check(price >= 0, `${where}Price/PriceAmount is negative (BR-27)`)
    const adjustments = list(l.AllowanceCharge).reduce(
      (sum: number, a) => sum + (text(a, 'ChargeIndicator') === 'true' ? 1 : -1) * money(a, 'Amount', `${where}AllowanceCharge/`),
      0,
    )
    check(net === mulDiv(qty, price, QTY_SCALE) + adjustments, `${where}LineExtensionAmount is not quantity x price less allowances (PEPPOL-EN16931-R120)`)
    const cat = must(l, 'Item/ClassifiedTaxCategory/ID', where)
    check(text(l, 'Item/ClassifiedTaxCategory/TaxScheme/ID') === 'VAT', `${where}Item/ClassifiedTaxCategory/TaxScheme/ID must be VAT`)
    const key = `${cat}|${scaled(text(l, 'Item/ClassifiedTaxCategory/Percent') ?? '0', 2) ?? 0}`
    perCategory.set(key, (perCategory.get(key) ?? 0) + net)
    lineSum += net
  })
  for (const key of new Set([...subtotals.keys(), ...perCategory.keys()]))
    check(subtotals.get(key) === perCategory.get(key), `TaxSubtotal ${key}: TaxableAmount is not the sum of the lines in that category (BR-S-08 and its siblings)`)

  // totals
  const total = at(root, 'LegalMonetaryTotal')
  const [lineExtension, exclusive, inclusive, payable] = ['LineExtensionAmount', 'TaxExclusiveAmount', 'TaxInclusiveAmount', 'PayableAmount'].map((f) =>
    money(total, f, 'LegalMonetaryTotal/'),
  )
  check(lineSum === lineExtension, 'LegalMonetaryTotal/LineExtensionAmount is not the sum of the lines (BR-CO-10)')
  check(exclusive === lineExtension, 'LegalMonetaryTotal/TaxExclusiveAmount is not the LineExtensionAmount (BR-CO-13)')
  check(inclusive === exclusive + taxTotal, 'LegalMonetaryTotal/TaxInclusiveAmount is not TaxExclusiveAmount + TaxAmount (BR-CO-15)')
  check(payable === inclusive, 'LegalMonetaryTotal/PayableAmount is not the TaxInclusiveAmount (BR-CO-16)')

  // payment
  if (payable > 0) check((!credit && text(root, 'DueDate')) || text(root, 'PaymentTerms/Note'), `missing ${credit ? '' : 'DueDate or '}PaymentTerms/Note (BR-CO-25)`)
  const means = at(root, 'PaymentMeans')
  if (means) {
    const code = must(means, 'PaymentMeansCode', 'PaymentMeans/') ?? ''
    if (supplier.country === 'NL' && customer.country === 'NL')
      check(['30', '48', '49', '57', '58', '59'].includes(code), 'PaymentMeansCode is not allowed between Dutch parties (NL-R-008)')
    if (code === '30' || code === '58') must(means, 'PayeeFinancialAccount/ID', 'PaymentMeans/') // BR-61
  } else check(payable <= 0 || supplier.country !== 'NL', 'missing PaymentMeans (NL-R-007)')

  return errors
}
