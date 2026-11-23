// Demo documents for the extraction tests, as layout text (what readDocument returns), each with the
// ExtractedInvoice a perfect reader would produce. All companies, numbers and addresses are invented;
// the IBANs are the banks' public example numbers.
import type { ExtractedInvoice } from '../../../shared/types'

export interface Fixture { name: string; text: string; truth: ExtractedInvoice }

const NOBODY = { name: null, vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null }
const line = (description: string, qty_milli: number | null, unit_price_cents: number | null = null, net_cents: number | null = null, vat_rate_bp: number | null = null) =>
  ({ description, qty_milli, unit_price_cents, net_cents, vat_rate_bp })

const DE_LINDE = {
  ...NOBODY, name: 'Groothandel De Linde B.V.', vat_id: 'NL001234567B01', company_no: '30123456', iban: 'NL91ABNA0417164300',
  street: 'Industrieweg 14', postal_code: '3542 AD', city: 'Utrecht', country: 'NL',
}

export const INVOICES: Fixture[] = [
  {
    name: 'nl_mixed_rates', // Dutch, 9% and 21%, due date printed
    text: `Groothandel De Linde B.V.
Industrieweg 14, 3542 AD Utrecht
KvK 30123456 | BTW NL001234567B01
IBAN NL91 ABNA 0417 1643 00 | BIC ABNANL2A

FACTUUR
Factuurnummer: 2026-10417
Factuurdatum: 03-11-2026
Vervaldatum: 03-12-2026
Klantnummer: 10482

Aan: Demo Koffiebar B.V., Keizersgracht 100, 1015 AA Amsterdam

Omschrijving                    Aantal    Prijs     BTW    Bedrag
Biologische koffiebonen 1kg       120    € 12,50     9%   € 1.500,00
Papieren bekers 250 st.            10    € 18,90    21%   €   189,00
Bezorgkosten                        1    € 35,00    21%   €    35,00

Subtotaal excl. BTW                                       € 1.724,00
BTW 9% over € 1.500,00                                    €   135,00
BTW 21% over € 224,00                                     €    47,04
Totaal te betalen                                         € 1.906,04

Gelieve te betalen binnen 30 dagen o.v.v. het factuurnummer.`,
    truth: {
      doc_type: 'purchase_invoice', party: DE_LINDE,
      number: '2026-10417', issue_date: '2026-11-03', due_date: '2026-12-03', currency: 'EUR',
      lines: [
        line('Biologische koffiebonen 1kg', 120_000, 1250, 150000, 900),
        line('Papieren bekers 250 st.', 10_000, 1890, 18900, 2100),
        line('Bezorgkosten', 1000, 3500, 3500, 2100),
      ],
      net_cents: 172400, vat_cents: 18204, gross_cents: 190604,
    },
  },
  {
    name: 'nl_services_term_discount', // V.O.F. without KvK, "14 dagen", a discount line, "2,5", no rate on the lines
    text: `Installatiebedrijf Van Dijk V.O.F.
Dorpsstraat 8 - 3981 EA Bunnik
BTW-nr: NL123456789B01   Bank: NL20 INGB 0001 2345 67

Factuur 26-0931                     Datum: 5 november 2026
Betalingstermijn: 14 dagen
Factuuradres: Demo Koffiebar B.V., Keizersgracht 100, 1015 AA Amsterdam

Omschrijving                   Aantal   Tarief      Totaal
Arbeid monteur (uren)            2,5    € 68,00    € 170,00
Materiaal: koperleiding 15mm      12    €  4,35    €  52,20
Korting vaste klant                1   -€ 20,00   -€  20,00

Totaal excl. btw   € 202,20
Btw 21%            €  42,46
Totaal incl. btw   € 244,66`,
    truth: {
      doc_type: 'purchase_invoice',
      party: { ...NOBODY, name: 'Installatiebedrijf Van Dijk V.O.F.', vat_id: 'NL123456789B01', iban: 'NL20INGB0001234567', street: 'Dorpsstraat 8', postal_code: '3981 EA', city: 'Bunnik', country: 'NL' },
      number: '26-0931', issue_date: '2026-11-05', due_date: '2026-11-19', currency: 'EUR', // due date = date + 14 days
      lines: [ // the single VAT row gives every line its rate
        line('Arbeid monteur (uren)', 2500, 6800, 17000, 2100),
        line('Materiaal: koperleiding 15mm', 12_000, 435, 5220, 2100),
        line('Korting vaste klant', 1000, -2000, -2000, 2100),
      ],
      net_cents: 20220, vat_cents: 4246, gross_cents: 24466,
    },
  },
  {
    name: 'en_gbp', // English, pounds, English number format, 20% and 0%
    text: `Northwind Supplies Ltd
22 Harbour Road, Bristol BS1 4RT, United Kingdom
VAT Reg No: GB123456789 | Company No: 08123456
Bank: IBAN GB29 NWBK 6016 1331 9268 19 | SWIFT NWBKGB2L

INVOICE
Invoice No: INV-004512
Invoice Date: 14 October 2026
Due Date: 13 November 2026
Bill To: Demo Koffiebar B.V., Keizersgracht 100, 1015 AA Amsterdam, Netherlands

Description                 Qty   Unit Price    VAT     Amount
Thermal label rolls          40       £6.25     20%     £250.00
Barcode scanner BS-200        2   £1,149.00     20%   £2,298.00
Shipping (zero-rated)         1      £45.00      0%      £45.00

Subtotal                                              £2,593.00
VAT 20% on £2,548.00                                    £509.60
Total Due                                             £3,102.60

Payment terms: 30 days net. Please quote the invoice number.`,
    truth: {
      doc_type: 'purchase_invoice',
      party: { ...NOBODY, name: 'Northwind Supplies Ltd', vat_id: 'GB123456789', company_no: '08123456', iban: 'GB29NWBK60161331926819', street: '22 Harbour Road', postal_code: 'BS1 4RT', city: 'Bristol', country: 'GB' },
      number: 'INV-004512', issue_date: '2026-10-14', due_date: '2026-11-13', currency: 'GBP',
      lines: [
        line('Thermal label rolls', 40_000, 625, 25000, 2000),
        line('Barcode scanner BS-200', 2000, 114900, 229800, 2000),
        line('Shipping (zero-rated)', 1000, 4500, 4500, 0),
      ],
      net_cents: 259300, vat_cents: 50960, gross_cents: 310260,
    },
  },
  {
    name: 'eu_reverse_charge', // German supplier, no VAT row at all, two-column header, position numbers, the customer's VAT id printed too
    text: `Kaffeetechnik Brandt GmbH
Speicherstrasse 21, 20457 Hamburg, Germany
info@kaffeetechnik-brandt.example | www.kaffeetechnik-brandt.example

INVOICE                                       Invoice number: RE-2026-1187
                                              Date: 2026-11-02
Bill to:                                      Due date: 2 Dec 2026
Demo Koffiebar B.V.
Keizersgracht 100, 1015 AA Amsterdam, Netherlands
Customer VAT ID: NL853746233B01

Pos  Description                          Qty    Unit price        Total
1    Espresso grinder EK-43 burr set        2        185.00       370.00
2    Group head gasket 58 mm (10 pcs)       5         24.80       124.00
3    Freight DHL Express                    1         39.50        39.50

Net amount EUR                                                    533.50
Total EUR                                                         533.50

Intra-Community supply, reverse charge: VAT is due by the recipient.
Our VAT ID: DE811907980
Bank: Hamburger Sparkasse | IBAN DE89 3704 0044 0532 0130 00 | BIC HASPDEHHXXX`,
    truth: {
      doc_type: 'purchase_invoice',
      party: { ...NOBODY, name: 'Kaffeetechnik Brandt GmbH', vat_id: 'DE811907980', iban: 'DE89370400440532013000', email: 'info@kaffeetechnik-brandt.example', street: 'Speicherstrasse 21', postal_code: '20457', city: 'Hamburg', country: 'DE' },
      number: 'RE-2026-1187', issue_date: '2026-11-02', due_date: '2026-12-02', currency: 'EUR',
      lines: [
        line('Espresso grinder EK-43 burr set', 2000, 18500, 37000),
        line('Group head gasket 58 mm (10 pcs)', 5000, 2480, 12400),
        line('Freight DHL Express', 1000, 3950, 3950),
      ],
      net_cents: 53350, vat_cents: 0, gross_cents: 53350,
    },
  },
  {
    name: 'nl_arithmetic_error', // quantity column first, labels without colon; line 2 is wrong on the document: 3 x 45,00 is not 145,00
    text: `Drukkerij Het Zetwerk B.V.                                   FACTUUR
Havenkade 55
3011 XZ Rotterdam
Tel. 010-555 01 23   administratie@hetzetwerk.example
KvK-nummer: 24456789   Btw-nummer: NL804567123B01
IBAN: NL44 RABO 0123 4567 89

Demo Koffiebar B.V.
Keizersgracht 100
1015 AA Amsterdam

Factuurnummer    F2026-0788
Factuurdatum     28 okt 2026
Vervaldatum      27 nov 2026

Aantal   Omschrijving                           Stuksprijs    Btw     Totaal
   500   Menukaarten A4 gevouwen, 300 grams         0,42      21%     210,00
     3   Raamstickers 60x80 cm                     45,00      21%     145,00
     1   Ontwerpkosten (2 uur)                    150,00      21%     150,00

                                          Subtotaal             €     505,00
                                          Btw 21%               €     106,05
                                          Totaal                €     611,05`,
    truth: {
      doc_type: 'purchase_invoice',
      party: { ...NOBODY, name: 'Drukkerij Het Zetwerk B.V.', vat_id: 'NL804567123B01', company_no: '24456789', iban: 'NL44RABO0123456789', email: 'administratie@hetzetwerk.example', street: 'Havenkade 55', postal_code: '3011 XZ', city: 'Rotterdam', country: 'NL' },
      number: 'F2026-0788', issue_date: '2026-10-28', due_date: '2026-11-27', currency: 'EUR',
      lines: [ // as printed: the error is reported by the checks, never corrected by a reader
        line('Menukaarten A4 gevouwen, 300 grams', 500_000, 42, 21000, 2100),
        line('Raamstickers 60x80 cm', 3000, 4500, 14500, 2100),
        line('Ontwerpkosten (2 uur)', 1000, 15000, 15000, 2100),
      ],
      net_cents: 50500, vat_cents: 10605, gross_cents: 61105,
    },
  },
  {
    name: 'nl_credit_note', // negative amounts on paper; stored positive, like a UBL CreditNote
    text: `Groothandel De Linde B.V.
Industrieweg 14, 3542 AD Utrecht
KvK 30123456 | BTW NL001234567B01
IBAN NL91 ABNA 0417 1643 00 | BIC ABNANL2A

CREDITNOTA
Creditnotanummer: CN-2026-0057
Datum: 12-11-2026
Betreft factuur 2026-10417 van 03-11-2026

Aan: Demo Koffiebar B.V., Keizersgracht 100, 1015 AA Amsterdam

Omschrijving                         Aantal    Prijs     BTW      Bedrag
Retour: Papieren bekers 250 st.          -4   € 18,90    21%   -€  75,60
Retour: Biologische koffiebonen 1kg     -10   € 12,50     9%   -€ 125,00

Subtotaal excl. BTW                                            -€ 200,60
BTW 9%                                                         -€  11,25
BTW 21%                                                        -€  15,88
Totaal creditbedrag                                            -€ 227,73

Het bedrag wordt verrekend met uw eerstvolgende factuur.`,
    truth: {
      doc_type: 'credit_note', party: DE_LINDE,
      number: 'CN-2026-0057', issue_date: '2026-11-12', due_date: null, currency: 'EUR',
      lines: [
        line('Retour: Papieren bekers 250 st.', 4000, 1890, 7560, 2100),
        line('Retour: Biologische koffiebonen 1kg', 10_000, 1250, 12500, 900),
      ],
      net_cents: 20060, vat_cents: 2713, gross_cents: 22773,
    },
  },
]

const ORDER = { number: null, due_date: null, currency: null, net_cents: null, vat_cents: null, gross_cents: null }

// The same two messages are in this folder as raw e-mail (order-nl.eml, order-en.eml); readDocument turns them into these texts.
export const ORDERS: Fixture[] = [
  {
    name: 'nl_order_email', // sender is the company; address in the signature
    text: `From: Café De Brug <inkoop@cafedebrug.example>
Subject: Bestelling week 47
Date: Mon, 9 Nov 2026 09:14:00 +0100

Goedemorgen,

Graag willen wij voor week 47 het volgende bestellen:

- 20 x Biologische koffiebonen 1kg
- 6 x Papieren bekers 250 st.
- 2,5 kg Losse thee Earl Grey

Kunnen jullie uiterlijk donderdag leveren?

Met vriendelijke groet,
Sanne de Vries
Café De Brug
Brugstraat 12, 3511 AB Utrecht`,
    truth: {
      doc_type: 'customer_order', ...ORDER, issue_date: '2026-11-09',
      party: { ...NOBODY, name: 'Café De Brug', email: 'inkoop@cafedebrug.example', street: 'Brugstraat 12', postal_code: '3511 AB', city: 'Utrecht', country: 'NL' },
      lines: [line('Biologische koffiebonen 1kg', 20_000), line('Papieren bekers 250 st.', 6000), line('Losse thee Earl Grey', 2500)],
    },
  },
  {
    name: 'en_order_email', // sender is a person; the company is in the signature
    text: `From: Tom Baker <tom@harbourcoffee.example>
Subject: Order for next week
Date: Tue, 10 Nov 2026 14:02:11 +0000

Hi there,

Could we please order the following for delivery next Tuesday:

10 x Organic coffee beans 1kg
4 boxes of Paper cups 250 pcs
1 Barista milk jug 600ml

Many thanks,
Tom Baker
Harbour Coffee Ltd`,
    truth: {
      doc_type: 'customer_order', ...ORDER, issue_date: '2026-11-10',
      party: { ...NOBODY, name: 'Harbour Coffee Ltd', email: 'tom@harbourcoffee.example' },
      lines: [line('Organic coffee beans 1kg', 10_000), line('Paper cups 250 pcs', 4000), line('Barista milk jug 600ml', 1000)],
    },
  },
]

export const FIXTURES = [...INVOICES, ...ORDERS]

/**
 * Field-by-field comparison with the truth: how many fields were compared and which differ
 * (e.g. 'party.iban', 'lines.1.qty_milli'). Text compares case- and space-insensitively.
 */
export function score(got: ExtractedInvoice, truth: ExtractedInvoice): { fields: number; misses: string[] } {
  const norm = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().toLowerCase() : v)
  const pairs: [string, unknown, unknown][] = [
    ['doc_type', got.doc_type, truth.doc_type],
    ...Object.keys(truth.party).map((k): [string, unknown, unknown] => [`party.${k}`, got.party[k as keyof typeof got.party], truth.party[k as keyof typeof truth.party]]),
    ...(['number', 'issue_date', 'due_date', 'currency', 'net_cents', 'vat_cents', 'gross_cents'] as const).map((k): [string, unknown, unknown] => [k, got[k], truth[k]]),
    ['lines.length', got.lines.length, truth.lines.length],
    ...truth.lines.flatMap((t, i) => Object.keys(t).map((k): [string, unknown, unknown] => [`lines.${i}.${k}`, got.lines[i]?.[k as keyof typeof t], t[k as keyof typeof t]])),
  ]
  return { fields: pairs.length, misses: pairs.filter(([, g, t]) => norm(g) !== norm(t)).map(([name]) => name) }
}
