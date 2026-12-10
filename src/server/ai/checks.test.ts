import { describe, expect, it } from 'vitest'
import type { ExtractedInvoice } from '../../shared/types'
import { checkExtraction, type Checked } from './checks'
import { INVOICES, ORDERS } from './fixtures'
import { parseByRules } from './rules/invoice'

const TODAY = '2026-11-16'
const truth = (name: string) => INVOICES.find((f) => f.name === name)!.truth
const check = (x: ExtractedInvoice, knownIbans?: string[]) => checkExtraction(x, { today: TODAY, knownIbans })
const edit = (x: ExtractedInvoice, change: (draft: ExtractedInvoice) => void) => {
  const draft = structuredClone(x)
  change(draft)
  return draft
}
// Dutch amounts carry a no-break space after the currency sign; plain spaces keep the expectations readable
const plain = (r: Checked) => r.evidence.map((e) => ({ ...e, text: { nl: e.text.nl.replace(/ /g, ' '), en: e.text.en } }))
const of = (r: Checked, kind: string) => plain(r).filter((e) => e.kind === kind)
const fields = (r: Checked, kind: string) => of(r, kind).map((e) => e.field)
const CLEAN = INVOICES.filter((f) => f.name !== 'nl_arithmetic_error')
const mixed = truth('nl_mixed_rates')

describe('a document that is right', () => {
  it.each(CLEAN)('$name: every check passes', (f) => {
    const r = check(f.truth)
    expect(r.evidence.map((e) => e.kind)).toEqual(Array(9).fill('check_ok'))
    expect(r).toMatchObject({ certainty: 'sure', score: 100, extracted: f.truth })
  })

  it.each(CLEAN)('$name: also as read by the rules', (f) => {
    expect(check(parseByRules(f.text))).toMatchObject({ certainty: 'sure', score: 100 })
  })

  it('writes every evidence text in both languages, with the amounts', () => {
    const texts = plain(check(mixed)).map((e) => e.text)
    expect(texts.every((t) => t.nl && t.en && t.nl !== t.en)).toBe(true)
    expect(texts.find((t) => t.en.includes('VAT ='))).toEqual({ nl: '€ 1.724,00 + € 182,04 btw = € 1.906,04', en: '€1,724.00 + €182.04 VAT = €1,906.04' })
  })
})

describe('arithmetic', () => {
  it.each([truth('nl_arithmetic_error'), parseByRules(INVOICES.find((f) => f.name === 'nl_arithmetic_error')!.text)])('reports the error on the document, quoting both numbers, and corrects nothing (%#)', (x) => {
    const r = check(x)
    expect(r.certainty).toBe('unsure')
    expect(r.score).toBe(89) // 8 of 9
    expect(of(r, 'check_failed')).toEqual([{
      kind: 'check_failed', field: 'lines.1.net_cents',
      text: { nl: 'Regel 2: 3 × € 45,00 is € 135,00, maar op het document staat € 145,00', en: 'Line 2: 3 × €45.00 is €135.00, but the document says €145.00' },
    }])
    expect(r.extracted.lines[1]).toEqual(x.lines[1])
    expect(r.extracted).toMatchObject({ net_cents: 50500, vat_cents: 10605, gross_cents: 61105 })
  })

  it('allows one cent between quantity × price and the line total', () => {
    const line = (qty_milli: number, net_cents: number) => edit(mixed, (d) => {
      d.lines = [{ description: 'x', qty_milli, unit_price_cents: 333, net_cents, vat_rate_bp: null }]
      d.net_cents = d.gross_cents = net_cents
      d.vat_cents = 0
    })
    expect(check(line(1500, 500)).certainty).toBe('sure') // 1,5 × 3,33 = 4,995
    expect(check(line(1500, 501)).certainty).toBe('sure')
    expect(fields(check(line(1500, 502)), 'check_failed')).toEqual(['lines.0.net_cents'])
  })

  it('a unit price is only known to the cent: half a cent per unit is allowed on top', () => {
    const line = (net_cents: number) => edit(mixed, (d) => {
      d.lines = [{ description: 'Servetten', qty_milli: 250_000, unit_price_cents: 40, net_cents, vat_rate_bp: null }] // printed: 39,90 per 100
      d.net_cents = d.gross_cents = net_cents
      d.vat_cents = 0
    })
    const r = check(line(9975))
    expect(r.certainty).toBe('sure')
    expect(r.extracted.lines[0].qty_milli).toBe(250_000)
    expect(check(line(9874)).certainty).toBe('sure') // 250 × 0,395 = 98,75, less the cent
    expect(of(check(line(9873)), 'check_failed').map((e) => e.text.en)).toEqual(['Line 1: 250 × €0.40 is €100.00, but the document says €98.73'])
  })

  it('repairs a quantity that was read from the description, when total / price divides exactly, and says so', () => {
    const r = check(edit(mixed, (d) => void (d.lines[1].qty_milli = 250_000))) // "250 st." read as the quantity
    expect(r.extracted.lines[1].qty_milli).toBe(10_000)
    expect(of(r, 'warning')).toEqual([{
      kind: 'warning', field: 'lines.1.qty_milli',
      text: {
        nl: 'Regel 2: aantal aangepast van 250 naar 10, want 250 × € 18,90 is € 4.725,00 en op het document staat € 189,00',
        en: 'Line 2: quantity changed from 250 to 10, because 250 × €18.90 is €4,725.00 and the document says €189.00',
      },
    }])
    expect(r).toMatchObject({ certainty: 'check', score: 89 })
    expect(of(r, 'check_failed')).toEqual([])

    const kg = check(edit(mixed, (d) => void (d.lines[0].qty_milli = 1000))) // "1kg" read as the quantity
    expect(kg.extracted.lines[0].qty_milli).toBe(120_000)
    expect(kg.certainty).toBe('check')
  })

  it('repairs nothing else: the mismatch is reported with both numbers', () => {
    const unrepaired = (change: (d: ExtractedInvoice) => void, line: number) => {
      const x = edit(mixed, change)
      const r = check(x)
      expect(r.extracted.lines).toEqual(x.lines)
      expect(fields(r, 'warning')).toEqual([])
      expect(fields(r, 'check_failed')).toContain(`lines.${line}.net_cents`)
      expect(r.certainty).toBe('unsure')
    }
    unrepaired((d) => { d.lines[1].qty_milli = 250_000; d.lines[1].net_cents = 19000 }, 1) // 190,00 / 18,90 is no quantity
    unrepaired((d) => { d.lines[0].qty_milli = 1000; d.lines[0].net_cents = 0 }, 0) // a line total of 0 never becomes quantity 0
    unrepaired((d) => void (d.lines[2].qty_milli = 2000), 2) // 2 × 35,00 against 35,00: the 2 is not from the description
    unrepaired((d) => void (d.lines[1].net_cents = 17010), 1) // a 10% line discount: 10 × 18,90 against 170,10 would "divide" to 9
  })

  it('lines that do not add up to the net total', () => {
    const r = check(edit(mixed, (d) => void (d.net_cents = 173400)))
    expect(of(r, 'check_failed').map((e) => [e.field, e.text.en])).toEqual([
      ['net_cents', 'The lines add up to €1,724.00, but the total excl. VAT is €1,734.00'],
      ['gross_cents', '€1,734.00 + €182.04 VAT is €1,916.04, but the total incl. VAT is €1,906.04'],
    ])
    expect(r.certainty).toBe('unsure')
    expect(r.extracted.net_cents).toBe(173400)
  })

  it('net + VAT that is not the gross total', () => {
    const r = check(edit(mixed, (d) => void (d.gross_cents = 190640)))
    expect(of(r, 'check_failed').map((e) => [e.field, e.text.nl])).toEqual([['gross_cents', '€ 1.724,00 + € 182,04 btw is € 1.906,04, maar het totaal incl. btw is € 1.906,40']])
  })

  it('VAT per rate: one cent per rate allowed, more is reported', () => {
    const vat = (cents: number) => check(edit(mixed, (d) => { d.vat_cents = cents; d.gross_cents = d.net_cents! + cents }))
    expect(vat(18206).certainty).toBe('sure') // two rates: 2 cents
    expect(of(vat(18207), 'check_failed').map((e) => [e.field, e.text.en])).toEqual([['vat_cents', 'The VAT per rate adds up to €182.04, but the document says €182.07']])
    expect(of(vat(13500), 'check_failed').map((e) => e.text.nl)).toEqual(['De btw per tarief is samen € 182,04, maar op het document staat € 135,00']) // only the first VAT row read
  })

  it('VAT that cannot be recomputed is a warning, no VAT at all is fine', () => {
    const noRates = edit(mixed, (d) => d.lines.forEach((l) => (l.vat_rate_bp = null)))
    expect(check(noRates)).toMatchObject({ certainty: 'check', score: 89 })
    expect(fields(check(noRates), 'warning')).toEqual(['vat_cents'])
    expect(check(truth('eu_reverse_charge')).evidence.at(-1)).toMatchObject({ kind: 'check_ok', field: 'vat_cents', text: { en: 'No VAT is charged' } })
  })

  it('missing totals or lines are warnings: nothing to verify against', () => {
    const r = check(edit(mixed, (d) => { d.lines = []; d.net_cents = null }))
    expect(fields(r, 'warning')).toEqual(['lines', 'gross_cents', 'vat_cents'])
    expect(r).toMatchObject({ certainty: 'check', score: 63 }) // 5 of 8
    expect(fields(check(edit(mixed, (d) => void (d.lines[0].net_cents = null))), 'warning')).toEqual(['net_cents', 'vat_cents'])
  })

  it('does not throw on absurd numbers', () => {
    const r = check(edit(mixed, (d) => {
      d.lines[0].qty_milli = 8_719_000_012_345_000 // a barcode
      d.lines[1].vat_rate_bp = 2_100_000
      d.lines[2].net_cents = Number.MAX_SAFE_INTEGER
    }))
    expect(r.certainty).toBe('unsure')
    expect(fields(r, 'check_failed')).toEqual(['lines.0.qty_milli', 'lines.2.qty_milli', 'net_cents'])
    expect(r.extracted.lines[0].qty_milli).toBe(8_719_000_012_345_000)
  })
})

describe('identity and dates', () => {
  it.each(['1071 ZZ Amsterdam', 'Zuiderparkweg 44'])('an address read as the supplier name (%s) is not certain', (name) => {
    const r = check(edit(mixed, (d) => void (d.party.name = name)))
    expect(fields(r, 'warning')).toEqual(['party.name'])
    expect(r.certainty).not.toBe('sure')
  })

  it('a bad IBAN', () => {
    const r = check(edit(mixed, (d) => void (d.party.iban = 'NL91ABNA0417164301')))
    expect(of(r, 'check_failed')).toEqual([{
      kind: 'check_failed', field: 'party.iban',
      text: { nl: 'IBAN NL91ABNA0417164301 is ongeldig: het controlegetal klopt niet', en: 'IBAN NL91ABNA0417164301 is invalid: the check digits do not match' },
    }])
    expect(r).toMatchObject({ certainty: 'unsure', score: 89 })
  })

  it('no IBAN is information, not a failure', () => {
    const r = check(edit(mixed, (d) => void (d.party.iban = null)))
    expect(fields(r, 'info')).toEqual(['party.iban'])
    expect(r).toMatchObject({ certainty: 'sure', score: 100 })
  })

  it('compares with the accounts known for the supplier', () => {
    expect(check(mixed, ['nl91 abna 0417 1643 00']).evidence.find((e) => e.field === 'party.iban')).toMatchObject({ kind: 'check_ok', text: { nl: 'IBAN is geldig en bekend bij deze leverancier' } })
    const other = check(mixed, ['NL20INGB0001234567'])
    expect(of(other, 'warning').map((e) => e.text.en)).toEqual(['IBAN NL91ABNA0417164300 differs from the account known for this supplier'])
    expect(other.certainty).toBe('check')
    expect(check(mixed, []).certainty).toBe('sure')
  })

  it('the own company read as the other party', () => {
    const own = { today: TODAY, companyName: 'Demo Koffiebar B.V.' }
    const r = checkExtraction(edit(mixed, (d) => void (d.party.name = 'DEMO KOFFIEBAR BV')), own)
    expect(of(r, 'check_failed')).toEqual([{
      kind: 'check_failed', field: 'party.name',
      text: { nl: 'Als leverancier is uw eigen bedrijf gelezen (DEMO KOFFIEBAR BV)', en: 'Your own company was read as the supplier (DEMO KOFFIEBAR BV)' },
    }])
    expect(r).toMatchObject({ certainty: 'unsure', score: 89 })
    expect(checkExtraction(mixed, own)).toMatchObject({ certainty: 'sure', score: 100 })
    expect(checkExtraction(mixed, { today: TODAY, companyName: ' ' }).certainty).toBe('sure') // no name to compare with
    const order = checkExtraction(edit(ORDERS[0].truth, (d) => void (d.party.name = 'Demo Koffiebar B.V.')), own)
    expect(of(order, 'check_failed').map((e) => e.text.en)).toEqual(['Your own company was read as the customer (Demo Koffiebar B.V.)'])
  })

  it('a date in the future', () => {
    const r = check(edit(mixed, (d) => void (d.issue_date = '2026-11-17')))
    expect(of(r, 'check_failed').map((e) => [e.field, e.text.en])).toEqual([['issue_date', 'Invoice date 2026-11-17 is in the future (today is 2026-11-16)']])
    expect(r.certainty).toBe('unsure')
    expect(check(edit(mixed, (d) => void (d.issue_date = TODAY))).certainty).toBe('sure')
  })

  it('a due date before the invoice date, a missing date; no due date is fine', () => {
    expect(fields(check(edit(mixed, (d) => void (d.due_date = '2026-11-02'))), 'check_failed')).toEqual(['due_date'])
    expect(of(check(edit(mixed, (d) => void (d.issue_date = null))), 'check_failed').map((e) => e.text.nl)).toEqual(['Factuurdatum niet gevonden'])
    expect(check(edit(mixed, (d) => void (d.due_date = null))).certainty).toBe('sure')
  })

  it('missing number, supplier or currency', () => {
    const r = check(edit(mixed, (d) => { d.number = null; d.party.name = null; d.currency = null }))
    expect(fields(r, 'check_failed')).toEqual(['number', 'party.name'])
    expect(fields(r, 'warning')).toEqual(['currency'])
    expect(r).toMatchObject({ certainty: 'unsure', score: 67 }) // 6 of 9
    expect(check(edit(mixed, (d) => void (d.currency = null)))).toMatchObject({ certainty: 'check', score: 89 }) // a missing currency alone asks for a look
    expect(r.evidence.find((e) => e.field === 'gross_cents')?.text.nl).toBe('1724.00 + 182.04 btw = 1906.04') // no currency to format with
    expect(of(check(edit(mixed, (d) => void (d.currency = 'JPY'))), 'check_failed').map((e) => e.text.en)).toEqual(['Currency JPY is not supported'])
  })
})

describe('normalisation', () => {
  it('normalises IBAN, VAT id and currency and leaves the input alone', () => {
    const input = edit(mixed, (d) => { d.party.iban = 'nl91 abna 0417 1643 00'; d.party.vat_id = 'nl0012.34.567.b01'; d.currency = 'eur' })
    const before = structuredClone(input)
    const r = check(input)
    expect(r.extracted.party).toMatchObject({ iban: 'NL91ABNA0417164300', vat_id: 'NL001234567B01' })
    expect(r.extracted.currency).toBe('EUR')
    expect(r.certainty).toBe('sure')
    expect(input).toEqual(before)
  })
})

describe('other document types', () => {
  it('a credit note as UBL states it: positive amounts, an allowance as a negative line', () => {
    const r = check(edit(truth('nl_credit_note'), (d) => {
      d.lines.push({ description: 'Korting / Discount', qty_milli: -1000, unit_price_cents: 500, net_cents: -500, vat_rate_bp: 2100 })
      d.net_cents = 19560
      d.vat_cents = 2608 // 9% of 125,00 + 21% of 70,60
      d.gross_cents = 22168
    }))
    expect(r).toMatchObject({ certainty: 'sure', score: 100 })
  })

  it.each(ORDERS)('$name: customer and quantities present', (f) => {
    const r = check(f.truth)
    expect(r.evidence.map((e) => [e.kind, e.field])).toEqual([['check_ok', 'party.name'], ['check_ok', 'lines']])
    expect(r).toMatchObject({ certainty: 'sure', score: 100 })
  })

  it('an order without customer or lines, or with a line without quantity', () => {
    const order = ORDERS[0].truth
    const empty = check(edit(order, (d) => { d.party.name = null; d.lines = [] }))
    expect(empty).toMatchObject({ certainty: 'unsure', score: 0 })
    expect(fields(empty, 'check_failed')).toEqual(['party.name', 'lines'])
    expect(check(edit(order, (d) => void (d.lines[1].qty_milli = null)))).toMatchObject({ certainty: 'check', score: 50 })
  })

  it('anything else is unsure, with nothing checked', () => {
    const r = check(parseByRules('Notulen van 3 november 2026'))
    expect(r).toMatchObject({ certainty: 'unsure', score: 0 })
    expect(r.evidence).toEqual([{ kind: 'info', text: { nl: 'Dit is geen factuur en geen bestelling', en: 'This is neither an invoice nor an order' } }])
  })
})
