import { describe, expect, it } from 'vitest'
import { FIXTURES, INVOICES, score } from '../fixtures'
import { readDocument } from '../read'
import { writeTextPdf } from '../textpdf'
import { classify, finish, isAddress, NOTHING, parseByRules, parseDate, termIn, type RawInvoice } from './invoice'

// What the rules are known to miss per fixture. A foreign address is not read (Dutch postcodes only).
const KNOWN_MISSES: Record<string, string[]> = {
  nl_mixed_rates: [],
  nl_services_term_discount: [],
  en_gbp: ['party.street', 'party.postal_code', 'party.city'],
  eu_reverse_charge: ['party.street', 'party.postal_code', 'party.city'],
  nl_arithmetic_error: [],
  nl_credit_note: [],
  nl_order_email: [],
  en_order_email: [],
}

describe('parseByRules on the fixtures', () => {
  it.each(FIXTURES)('$name: reads every field except the known misses', (f) => {
    expect(score(parseByRules(f.text), f.truth).misses).toEqual(KNOWN_MISSES[f.name])
  })

  it('field accuracy over all fixtures', () => {
    const all = FIXTURES.map((f) => score(parseByRules(f.text), f.truth))
    const fields = all.reduce((s, r) => s + r.fields, 0)
    const missed = all.reduce((s, r) => s + r.misses.length, 0)
    expect({ fields, missed }).toEqual({ fields: 259, missed: 6 }) // 97.7%, on fixtures written together with these rules
  })

  it.each(FIXTURES)('$name: blank lines do not matter (a PDF has none)', (f) => {
    const dense = f.text.split('\n').filter((l) => l.trim()).join('\n')
    expect(parseByRules(dense)).toEqual(parseByRules(f.text))
  })

  it.each(INVOICES)('$name: reads the same from a PDF', async (f) => {
    const pdf = await readDocument(writeTextPdf(f.text.split('\n').filter((l) => l.trim())), `${f.name}.pdf`)
    expect(pdf.kind).toBe('pdf')
    expect(score(parseByRules(pdf.text), f.truth).misses).toEqual(KNOWN_MISSES[f.name])
  })
})

describe('classify', () => {
  it.each(FIXTURES)('$name', (f) => expect(classify(f.text)).toBe(f.truth.doc_type))

  it('other: no totals and no order', () => {
    expect(classify('Beste klant,\n\nPer 1 januari wijzigen onze openingstijden.\n\nGroet, De Linde')).toBe('other')
    expect(classify('We changed our terms in order to comply with new rules.')).toBe('other')
    expect(classify('Orderbevestiging 4411\n20 x Koffiebonen')).toBe('other') // a supplier confirms our order
  })

  it('an order that mentions the invoice stays an order', () => {
    expect(classify('Graag bestel ik 10 x Koffiebonen 1kg.\nStuur de factuur naar administratie@cafe.example')).toBe('customer_order')
  })
})

describe('parseDate', () => {
  it.each([
    ['03-11-2026', '2026-11-03'],
    ['3/11/2026', '2026-11-03'],
    ['03.11.2026', '2026-11-03'],
    ['2026-11-03', '2026-11-03'],
    ['3 november 2026', '2026-11-03'],
    ['3 Nov 2026', '2026-11-03'],
    ['14 October 2026', '2026-10-14'],
    ['1 mrt 2026', '2026-03-01'],
    ['31 maart 2026', '2026-03-31'],
    ['5 mei 2026', '2026-05-05'],
    ['Mon, 9 Nov 2026 09:14:00 +0100', '2026-11-09'],
    ['op 12 aug. 2026 geleverd', '2026-08-12'],
  ])('%s', (text, iso) => expect(parseDate(text)).toBe(iso))

  it.each(['31-02-2026', '2026-10417', '3 marketing 2026', 'geen datum', '12-11-26'])('%s is not a date', (text) => expect(parseDate(text)).toBeNull())

  it('skips an impossible date and takes the next', () => expect(parseDate('99-99-2026 of 04-11-2026')).toBe('2026-11-04'))
})

describe('honest about what is missing', () => {
  it('leaves fields null instead of guessing', () => {
    const x = parseByRules('Bakkerij Jansen\n\nFactuur\nBrood en banket   € 54,50\nTotaal   € 54,50')
    expect(x).toMatchObject({
      doc_type: 'purchase_invoice', number: null, issue_date: null, due_date: null, currency: 'EUR',
      party: { name: 'Bakkerij Jansen', vat_id: null, company_no: null, iban: null, email: null, street: null, country: null },
      lines: [{ description: 'Brood en banket', qty_milli: null, unit_price_cents: null, net_cents: 5450, vat_rate_bp: null }],
      net_cents: null, vat_cents: null, gross_cents: 5450,
    })
  })

  it('returns an empty document for other text', () => {
    const x = parseByRules('Notulen van de vergadering van 3 november 2026')
    expect(x).toMatchObject({ doc_type: 'other', number: null, issue_date: null, lines: [], gross_cents: null, party: { name: null } })
  })

  it('never throws on rubbish', () => {
    for (const text of ['', '\n\n', 'Totaal 12,50 factuur', 'factuur '.repeat(2000) + 'totaal 1,00', '€€€ 1.2.3,4,5 totaal 9,99 invoice %%%']) expect(() => parseByRules(text)).not.toThrow()
  })
})

describe('identifiers', () => {
  const invoice = (...head: string[]) => parseByRules([...head, 'Factuur 2026-001', 'Totaal € 121,00'].join('\n'))

  it('keeps a printed but invalid IBAN, so the check can report it', () => {
    expect(invoice('Jansen B.V.', 'IBAN NL91 ABNA 0417 1643 01').party.iban).toBe('NL91ABNA0417164301')
  })

  it('prefers the valid IBAN and drops a word glued to it', () => {
    expect(invoice('Jansen B.V.', 'Rekening NL00 TEST 0000 0000 00 of NL91ABNA0417164300').party.iban).toBe('NL91ABNA0417164300')
    expect(invoice('Dupont SA', 'IBAN BE68 5390 0754 7034 BIC GKCCBEBB').party.iban).toBe('BE68539007547034')
  })

  it('does not take a VAT id for an IBAN', () => {
    expect(invoice('Jansen B.V.', 'BTW NL001234567B01').party).toMatchObject({ iban: null, vat_id: 'NL001234567B01', country: 'NL' })
  })

  it('reads the supplier VAT id, not the customer one', () => {
    const p = invoice('Brandt GmbH', 'Your VAT ID: NL853746233B01', 'USt-IdNr. DE811907980').party
    expect(p).toMatchObject({ vat_id: 'DE811907980', country: 'DE' })
    expect(invoice('Jansen B.V.', 'Btw-nummer: NL0012.34.567.B01').party.vat_id).toBe('NL001234567B01')
    expect(invoice('DESCRIPTION  QTY  VAT  AMOUNT').party.vat_id).toBeNull()
  })

  it('reads KvK in its usual spellings', () => {
    expect(invoice('Jansen B.V.', 'K.v.K. 30123456').party.company_no).toBe('30123456')
    expect(invoice('Jansen B.V.', 'Kamer van Koophandel Utrecht 30123456').party.company_no).toBe('30123456')
    expect(invoice('Jansen B.V.', 'Cocoa powder 12345678').party.company_no).toBeNull()
  })

  it('does not take a postcode for a legal form', () => {
    expect(invoice('Bakkerij Jansen', 'Dorpsstraat 1, 1234 BV Utrecht').party).toMatchObject({ name: 'Bakkerij Jansen', street: 'Dorpsstraat 1', postal_code: '1234 BV', city: 'Utrecht' })
  })

  it('does not take a date for the invoice number', () => {
    expect(parseByRules('Jansen B.V.\nVervaldatum factuur: 03-12-2026\nFactuurnr. 2026/0042.\nTotaal € 10,00').number).toBe('2026/0042')
  })
})

describe('supplier, not customer', () => {
  // the customer's address comes first (window envelope); the supplier's block sits in a right-hand column
  const RIGHT_COLUMN = `Demo Koffiebar B.V.
Keizersgracht 100
1015 AA Amsterdam

                                                Schoonmaakbedrijf Blink
                                                Zonnelaan 4, 9742 BL Groningen
                                                KvK-nr. 01234567  BTW-id NL002345678B91
Factuurnr.: 2026-311
Datum: 30-10-2026
Te betalen voor: 13-11-2026

Aantal  Omschrijving                      Prijs    Totaal
4 x     Schoonmaak kantoor (per beurt)    62,50    250,00
1       Glasbewassing                     45,00     45,00

Totaal exclusief btw                               295,00
21% btw                                             61,95
Te betalen                                         356,95

Graag overmaken op NL44RABO0123456789 t.n.v. Schoonmaakbedrijf Blink`

  it.each([['with blank lines', RIGHT_COLUMN], ['without (PDF)', RIGHT_COLUMN.split('\n').filter((l) => l.trim()).join('\n')]])('takes the block around the KvK/VAT line, %s', (_, text) => {
    expect(parseByRules(text)).toEqual({
      doc_type: 'purchase_invoice',
      party: { name: 'Schoonmaakbedrijf Blink', vat_id: 'NL002345678B91', company_no: '01234567', iban: 'NL44RABO0123456789', email: null, street: 'Zonnelaan 4', postal_code: '9742 BL', city: 'Groningen', country: 'NL' },
      number: '2026-311', issue_date: '2026-10-30', due_date: '2026-11-13',
      vat_rows: [{ rate_bp: 2100, base_cents: 29500, vat_cents: 6195 }],
      currency: null, // no currency sign anywhere: not guessed
      lines: [
        { description: 'Schoonmaak kantoor (per beurt)', qty_milli: 4000, unit_price_cents: 6250, net_cents: 25000, vat_rate_bp: 2100 },
        { description: 'Glasbewassing', qty_milli: 1000, unit_price_cents: 4500, net_cents: 4500, vat_rate_bp: 2100 },
      ],
      net_cents: 29500, vat_cents: 6195, gross_cents: 35695,
    })
  })

  it('an invoice in an e-mail without a company name: the sender', () => {
    const x = parseByRules(`From: Lisa de Boer <lisa@deboertekst.example>
Subject: Factuur oktober
Date: Mon, 2 Nov 2026 10:00:00 +0100

Hoi, hierbij mijn factuur.

Factuur 2026-019, d.d. 2 november 2026

Vertaling menukaart EN/DE (1.850 woorden à € 0,12)   € 222,00
Redactie nieuwsbrief, 3,5 uur à € 75,00              € 262,50

Subtotaal € 484,50
Btw 21% € 101,75
Totaal € 586,25

Betaling binnen 30 dagen op NL20 INGB 0001 2345 67. Btw-id: NL003456789B12`)
    expect(x).toMatchObject({
      party: { name: 'Lisa de Boer', email: 'lisa@deboertekst.example', vat_id: 'NL003456789B12', iban: 'NL20INGB0001234567' },
      number: '2026-019', issue_date: '2026-11-02', due_date: '2026-12-02', net_cents: 48450, vat_cents: 10175, gross_cents: 58625,
      lines: [ // "N à price" inside the text is not taken apart: quantity stays empty
        { description: 'Vertaling menukaart EN/DE (1.850 woorden à 0,12)', qty_milli: null, unit_price_cents: null, net_cents: 22200 },
        { description: 'Redactie nieuwsbrief, 3,5 uur à', qty_milli: null, unit_price_cents: 7500, net_cents: 26250 },
      ],
    })
  })
})

describe('amounts', () => {
  const table = (...rows: string[]) => parseByRules(['Jansen B.V.', 'Factuur 2026-001', ...rows].join('\n'))

  it('reads a total VAT row when there are no rows per rate', () => {
    const x = table('Bedrag excl. btw   € 100,00', 'Totaal btw   € 21,00', 'Totaal incl. btw   € 121,00')
    expect(x).toMatchObject({ net_cents: 10000, vat_cents: 2100, gross_cents: 12100 })
  })

  it('reads trailing minus, brackets, a sign before or after the currency and an amount followed by its code', () => {
    const x = table('Omschrijving   Aantal   Prijs   Bedrag', 'Retour A   1   20,00-   20,00-', 'Retour B   1   (5,00)   (5,00)', 'Retour C   1   € -3,00   - € 3,00', 'Kosten D   2   4,00 EUR   8,00 EUR', 'Totaal   -20,00 EUR')
    expect(x.lines.map((l) => [l.unit_price_cents, l.net_cents])).toEqual([[-2000, -2000], [-500, -500], [-300, -300], [400, 800]])
    expect(x.gross_cents).toBe(-2000)
  })

  it('keeps a number that belongs to the description', () => {
    const x = table('Omschrijving   Aantal   Prijs   Bedrag', 'Abonnement 2026   1   49,00   49,00', 'Totaal   € 49,00')
    expect(x.lines).toEqual([{ description: 'Abonnement 2026', qty_milli: 1000, unit_price_cents: 4900, net_cents: 4900, vat_rate_bp: null }])
  })

  it('reads price and total, or quantity and total, when a row has two numbers', () => {
    const x = table('Omschrijving   Bedrag', 'Hosting   49,00   49,00', 'Domeinen   3   30,00', 'Totaal   € 79,00')
    expect(x.lines.map((l) => [l.qty_milli, l.unit_price_cents, l.net_cents])).toEqual([[null, 4900, 4900], [3000, null, 3000]])
  })

  it('reads "21 %" with a space and a decimal rate', () => {
    const x = table('Omschrijving   Aantal   Prijs   Btw   Bedrag', 'Koffie   1   10,00   21 %   10,00', 'Boek   1   10,00   5,5%   10,00', 'Totaal   € 22,65')
    expect(x.lines.map((l) => l.vat_rate_bp)).toEqual([2100, 550])
  })
})

describe('finish', () => {
  const raw: RawInvoice = {
    party: { name: 'X', vat_id: 'EL123456789', company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: 'NL' },
    number: 'C-1', issue_date: '2026-11-01', due_date: null, term_days: 30, currency: 'EUR',
    lines: [
      { description: 'retour', qty_milli: -2000, unit_price_cents: 500, net_cents: -1000, vat_rate_bp: null },
      { description: 'korting terug', qty_milli: 1000, unit_price_cents: -300, net_cents: -300, vat_rate_bp: null },
      { description: 'toeslag', qty_milli: 1000, unit_price_cents: 100, net_cents: 100, vat_rate_bp: 900 },
    ],
    vat_rows: [{ rate_bp: 2100, cents: -252 }], net_cents: -1200, gross_cents: -1452,
  }

  it('turns a credit note positive, line by line', () => {
    const x = finish('credit_note', raw)
    expect(x).toMatchObject({ net_cents: 1200, vat_cents: 252, gross_cents: 1452 })
    expect(x.lines.map((l) => [l.qty_milli, l.unit_price_cents, l.net_cents])).toEqual([[2000, 500, 1000], [1000, 300, 300], [-1000, 100, -100]])
  })

  it('leaves an invoice and an already positive credit note as they are', () => {
    expect(finish('purchase_invoice', raw)).toMatchObject({ net_cents: -1200, gross_cents: -1452, lines: [{ qty_milli: -2000 }, {}, {}] })
    expect(finish('credit_note', { ...raw, net_cents: 1200, gross_cents: 1452 })).toMatchObject({ gross_cents: 1452, lines: [{ qty_milli: -2000 }, {}, {}] })
  })

  it('derives due date, single rate and country; a printed due date wins', () => {
    const x = finish('purchase_invoice', raw)
    expect(x).toMatchObject({ due_date: '2026-12-01', party: { country: 'GR' } })
    expect(x.lines.map((l) => l.vat_rate_bp)).toEqual([2100, 2100, 900])
    expect(finish('purchase_invoice', { ...raw, due_date: '2026-11-15' }).due_date).toBe('2026-11-15')
  })

  it('says VAT is 0 only when net equals gross and no VAT row is printed', () => {
    expect(finish('purchase_invoice', { ...raw, vat_rows: [], net_cents: 500, gross_cents: 500 }).vat_cents).toBe(0)
    expect(finish('purchase_invoice', { ...raw, vat_rows: [], net_cents: 500, gross_cents: 605 }).vat_cents).toBeNull()
    expect(finish('purchase_invoice', { ...raw, vat_rows: [], net_cents: null, gross_cents: null }).vat_cents).toBeNull()
  })
})

describe('order e-mails', () => {
  const mail = (...body: string[]) => parseByRules(['From: jan@cafe.example', 'Subject: Bestelling', 'Date: Fri, 13 Nov 2026 08:00:00 +0100', '', ...body].join('\n'))

  it('reads only list lines: no sentences, dates, postcodes or questions', () => {
    const x = mail('Beste,', '2 weken geleden bestelden wij al eerder bij jullie en dat beviel goed.', '12 november 2026', '3 st. Filterkoffie 500g', '* 1,5 liter Vanillesiroop', '4 dozen bekers?', '1015 AA Amsterdam')
    expect(x.lines.map((l) => [l.description, l.qty_milli])).toEqual([['Filterkoffie 500g', 3000], ['Vanillesiroop', 1500]])
    expect(x).toMatchObject({ doc_type: 'customer_order', issue_date: '2026-11-13', party: { name: null, email: 'jan@cafe.example', postal_code: '1015 AA', city: 'Amsterdam', country: 'NL' } })
  })

  it('finds no lines in a prose order', () => {
    expect(mail('Graag bestel ik twintig kilo koffiebonen en zes dozen bekers.').lines).toEqual([])
  })
})

describe('found in review', () => {
  it('a VAT row read as the last line is dropped, not spread over the lines as if prices had VAT in them', () => {
    const x = finish('purchase_invoice', {
      ...NOTHING, number: 'X1', issue_date: '2026-11-10', currency: 'EUR',
      lines: [
        { description: 'Koffie', qty_milli: 1000, unit_price_cents: 100_00, net_cents: 100_00, vat_rate_bp: 2100 },
        { description: 'BTW 21%', qty_milli: null, unit_price_cents: null, net_cents: 21_00, vat_rate_bp: null },
      ],
      vat_rows: [{ rate_bp: 2100, cents: 21_00 }], net_cents: 100_00, gross_cents: 121_00,
    })
    expect(x.lines).toEqual([{ description: 'Koffie', qty_milli: 1000, unit_price_cents: 100_00, net_cents: 100_00, vat_rate_bp: 2100 }])
  })

  it('a long line without a term is searched in linear time', () => {
    const started = performance.now()
    expect(termIn('pay '.repeat(30_000))).toBeNull()
    expect(performance.now() - started).toBeLessThan(1000)
    expect(termIn('Betaling binnen 30 dagen na factuurdatum')).toBe(30)
  })
})

describe('the invoice number under its label', () => {
  it('reads the number in the label\'s column, not another invoice the page mentions', () => {
    const text = [
      'Demo Klant B.V.                              Factuurnummer',
      'Dorpsstraat 1                                2026-4471',
      '                                             Factuurdatum',
      '                                             02-11-2026',
      'FACTUUR',
      'Advies                                       100,00',
      'Totaal excl. btw                             100,00',
      'Btw 21%                                       21,00',
      'Te betalen                                   121,00',
      'Let op: factuur 2026-3990 van € 74,20 staat nog open.',
    ].join('\n')
    expect(parseByRules(text).number).toBe('2026-4471')
    const alone = ['                    Factuurnummer', 'Dorpsstraat 1', '                    F-118', 'FACTUUR', 'Te betalen   121,00'].join('\n')
    expect(parseByRules(alone).number).toBe('F-118')
  })
})

describe('found in the second review', () => {
  const table = `FACTUUR
Factuurnummer: 2026-118
Factuurdatum: 10-11-2026

Omschrijving                    Aantal    Prijs     BTW    Bedrag
Espressobonen 1 kg                 40    € 14,00     9%   €   560,00

Subtotaal excl. BTW                                       €   560,00
BTW 9%                                                    €    50,40
Totaal te betalen                                         €   610,40`

  it('a delivery address is never the supplier', () => {
    const page = `Keizersgracht 1\n1015 AA Amsterdam\n\nAan: Noordkade Koffie B.V., Noordkade 12, 1013 AB Amsterdam\nAfleveradres: Café De Gouden Lepel B.V., Oudegracht 88, 3511 AV Utrecht\n\n${table}`
    expect(parseByRules(page).party.name).not.toBe('Café De Gouden Lepel B.V.')
    const shared = `Bakkerij van Dam\nKerkstraat 3\n\nAfleveradres: Hotel van Gogh B.V., Oudegracht 88, 3511 AV Utrecht\n\n${table}`
    expect(parseByRules(shared).party.name).toBe('Bakkerij van Dam') // "van" is no reason to take another company
  })

  it.each([['Keizersgracht 1', true], ['Zuiderparkweg 44a', true], ['1015 AA Amsterdam', true], ['Hotel 1883', false], ['Route 66', false], ['Bakkerij 2000', false]])( // "2020 IT Solutions" reads as a postcode with a city: a warning, never a wrong "zeker"
    'isAddress(%s) is %s', (s, yes) => expect(isAddress(s)).toBe(yes))

  it('a dollar invoice from the United States prints the month first', () => {
    const page = `Mountain Roasters Inc.\n12 Pine Street, Denver CO 80202, United States\n\nINVOICE\nInvoice number: MR-5512\nInvoice date: 11/03/2026\n\nDescription        Qty    Unit price      Amount\nGreen beans 60 kg    2      $410.00      $820.00\n\nTotal (USD)                              $820.00`
    expect(parseByRules(page).issue_date).toBe('2026-11-03')
  })
})

describe('found in the third review', () => {
  const tail = `\nTotaal excl. btw                                   100,00\nBtw 21%                                             21,00\nTotaal incl. btw                                 € 121,00\n\nIBAN NL91ABNA0417164300  KvK 12345678  BTW NL001234567B01`
  const head = 'Koffie Express B.V.\nStationsstraat 1\n3511 AB Utrecht\n\n'

  it('a last line that equals the VAT is a line, not the VAT row', () => {
    const page = `${head}Factuur\nFactuurnummer: F-2026-001\nFactuurdatum: 03-11-2026\n\nOmschrijving                 Aantal    Prijs     Bedrag (EUR, incl. btw)\nEspressomachine                   1   100,00     100,00\nOntkalker                         1    21,00      21,00\n${tail}`
    expect(parseByRules(page).lines.map((l) => l.description)).toEqual(['Espressomachine', 'Ontkalker'])
  })

  it('a bank in the footer is not the supplier', () => {
    const page = `Aan: Klant B.V.\nDorpsweg 2\n1234 AB Ergens\n\nFactuur\nFactuurnummer: F-2026-002\nFactuurdatum: 03-11-2026\n\nOmschrijving        Bedrag\nAdvies              100,00\n${tail}\nBank: ING Bank N.V.`
    expect(parseByRules(page).party.name).not.toBe('ING Bank N.V.')
  })

  it('"USA" in a description does not make the dates American', () => {
    const page = `${head}Invoice\nInvoice number: F-2026-003\nInvoice date: 05/11/2026\n\nDescription                  Qty      Price     Amount\nCoffee beans, origin USA          1   $100.00    $100.00\nTotal                                            $100.00`
    expect(parseByRules(page).issue_date).toBe('2026-11-05')
  })

  it('a credit note with the invoice it corrects next to it does not take that number', () => {
    const page = `${head}Creditnota\nCreditnotanummer        Factuurnummer\nCN-0007                 F2026-042\nDatum: 03-11-2026\n\nRetour espressomachine     -100,00\nTotaal                     -100,00`
    expect(parseByRules(page).number).not.toBe('F2026-042')
  })

  it('a number that starts left of its label is read whole, or not at all', () => {
    const page = `${head}Factuur\n(customer)                              Factuurnummer\n                                     2026-0042\n${tail}`
    expect(['2026-0042', null]).toContain(parseByRules(page).number)
  })
})
