import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DomainError } from '../../shared/errors'
import { MAX_BANK_FILE_BYTES, parseBankFile } from './parse'

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url))
const bytes = (text: string) => new TextEncoder().encode(text)
const parse = (text: string) => parseBankFile('test', bytes(text))
/** The error a file is refused with: its code, and the field for an unreadable line. */
function refusal(fn: () => unknown): string {
  try {
    fn()
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    const field = (e.details as { field?: string } | undefined)?.field
    return field ? `${e.code}:${field}` : e.code
  }
  return 'accepted'
}

const camt = (entries: string, acct = '<IBAN>NL12BANK0123456789</IBAN>') => `<?xml version="1.0"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Acct><Id>${acct}</Id><Ccy>EUR</Ccy></Acct>${entries}</Stmt></BkToCstmrStmt></Document>`
const entry = (amount: string, rest = '', ccy = 'EUR') =>
  `<Ntry><Amt Ccy="${ccy}">${amount}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-07-30</Dt></BookgDt>${rest}</Ntry>`

describe('CAMT.053', () => {
  it('reads credit, debit, a batch and bank costs, and skips what is not booked (.001.02)', () => {
    const f = parseBankFile('statement.xml', fixture('camt053-v02.xml'))
    expect(f).toMatchObject({ format: 'camt053', iban: 'NL12BANK0123456789', currency: 'EUR' })
    expect(f.rows).toEqual([
      { date: '2026-07-30', amount_cents: 739_80, counterparty_name: 'Café De Gouden Lepel', counterparty_iban: 'NL04BANK0417164300',
        description: 'Factuur 2026-0002 bedankt', external_id: 'DEMO0730000001' },
      { date: '2026-07-28', amount_cents: -1526_00, counterparty_name: 'Branderij Van Dijk B.V.', counterparty_iban: 'NL94BANK0502030405',
        description: 'VD-1001', external_id: 'DEMO0728000002' },
      { date: '2026-07-29', amount_cents: -120_99, counterparty_name: 'Branderij Van Dijk B.V.', counterparty_iban: 'NL94BANK0502030405',
        description: 'VD-1002', external_id: 'DEMO0729000003/1' },
      { date: '2026-07-29', amount_cents: -229_01, counterparty_name: 'Jansen & Zn. Verpakkingen', counterparty_iban: 'NL42BANK0700100200',
        description: 'Dozen juli', external_id: 'DEMO0729000003/2' },
      { date: '2026-07-31', amount_cents: -9_95, counterparty_name: null, counterparty_iban: null,
        description: 'Kosten zakelijk betaalpakket juli', external_id: 'DEMO0731000005' },
    ])
    expect(f.warnings).toHaveLength(1)
    expect(f.warnings[0].en).toMatch(/^1 line\(s\) that are not final/)
  })

  it('reads the .001.08 shape, keeps a batch that does not add up as one line, and tells a repeated payer id apart', () => {
    const f = parseBankFile('statement.xml', fixture('camt053-v08.xml'))
    expect(f).toMatchObject({ format: 'camt053', iban: 'NL12BANK0123456789', currency: 'EUR' })
    const lumiere = { date: '2026-08-14', amount_cents: 604_00, counterparty_name: 'Brasserie Lumière BV', counterparty_iban: 'BE44999012345645', description: '2026-0003' }
    expect(f.rows).toEqual([
      { ...lumiere, external_id: '2026-08-14/60400/LUM-0815' },
      { ...lumiere, external_id: '2026-08-14/60400/LUM-0815#2' },
      { date: '2026-08-15', amount_cents: -300_00, counterparty_name: null, counterparty_iban: null, description: 'Verzamelbetaling 2 posten', external_id: 'DEMO0815000003' },
    ])
    expect(f.warnings.map((w) => w.en)).toEqual([expect.stringMatching(/^1 line\(s\) that are not final/), expect.stringMatching(/^1 batch\(es\) taken as one line/)])
  })

  it('reads amounts as dot-decimals and leaves the reference empty when the bank gives none', () => {
    const f = parse(camt(entry('1200') + entry('12.5') + entry('100.000')))
    expect(f.rows.map((r) => r.amount_cents)).toEqual([1200_00, 12_50, 100_00])
    expect(f.rows.map((r) => r.external_id)).toEqual([null, null, null])
  })

  it('reports an account without an IBAN as unknown instead of guessing', () => {
    expect(parse(camt(entry('1.00'), '<Othr><Id>123456789</Id></Othr>')).iban).toBeNull()
  })

  it('refuses another currency, an unreadable amount and a second account', () => {
    expect(refusal(() => parse(camt(entry('10.00') + entry('10.00', '', 'USD'))))).toBe('BANK_FILE_CURRENCY')
    expect(refusal(() => parse(camt(entry('12.345'))))).toBe('BANK_FILE_INVALID:amount')
    expect(refusal(() => parse(camt(entry('10.00').replace('CRDT', 'XXXX'))))).toBe('BANK_FILE_INVALID:direction')
    expect(refusal(() => parse(camt(entry('10.00').replace('2026-07-30', '2026-02-30'))))).toBe('BANK_FILE_INVALID:date')
    const two = camt(entry('10.00')).replace('</Stmt>', '</Stmt><Stmt><Acct><Id><IBAN>NL42BANK0700100200</IBAN></Id></Acct></Stmt>')
    expect(refusal(() => parse(two))).toBe('BANK_FILE_MULTIPLE_ACCOUNTS')
  })

  it('refuses XML that is broken, is something else, or declares entities', () => {
    expect(refusal(() => parse('<Document><BkToCstmrStmt><Stmt></BkToCstmrStmt></Document>'))).toBe('BANK_FILE_UNSUPPORTED')
    expect(refusal(() => parse('<Invoice><ID>1</ID></Invoice>'))).toBe('BANK_FILE_UNSUPPORTED')
    const bomb = camt(entry('10.00', '<AddtlNtryInf>&x;</AddtlNtryInf>')).replace('<Document', '<!DOCTYPE Document [<!ENTITY x "expanded">]><Document')
    expect(refusal(() => parse(bomb))).toBe('BANK_FILE_UNSUPPORTED')
  })
})

describe('CSV', () => {
  it('reads the ING layout: semicolons, Af/Bij, decimal comma, yyyymmdd, quotes inside a field', () => {
    const f = parseBankFile('ing.csv', fixture('ing.csv'))
    expect(f).toMatchObject({ format: 'ing_csv', iban: 'NL12BANK0123456789', currency: 'EUR', warnings: [] })
    expect(f.rows).toEqual([
      { date: '2026-07-30', amount_cents: 739_80, counterparty_name: 'Café De Gouden Lepel', counterparty_iban: 'NL04BANK0417164300',
        description: 'Naam: Café De Gouden Lepel Omschrijving: Factuur 2026-0002 IBAN: NL04BANK0417164300', external_id: null },
      { date: '2026-07-28', amount_cents: -1526_00, counterparty_name: 'Branderij Van Dijk B.V.', counterparty_iban: 'NL94BANK0502030405',
        description: 'Naam: Branderij Van Dijk B.V. Omschrijving: VD-1001; dank "team" IBAN: NL94BANK0502030405', external_id: null },
      { date: '2026-07-31', amount_cents: -9_95, counterparty_name: 'Kosten zakelijk betaalpakket', counterparty_iban: null, description: '1 jul t/m 31 jul 2026', external_id: null },
    ])
  })

  it('reads the comma-separated ING layout: a comma and a line break inside a field, dd-mm-yyyy, thousands separator', () => {
    const f = parseBankFile('ing.csv', fixture('ing-comma.csv'))
    expect(f.format).toBe('ing_csv')
    expect(f.rows.map((r) => [r.date, r.amount_cents, r.description])).toEqual([
      ['2026-07-30', 739_80, 'Factuur 2026-0002, met dank'],
      ['2026-07-28', -1526_00, 'VD-1001 tweede regel'],
    ])
  })

  it('reads the English ING export', () => {
    const f = parse(`"Date";"Name / Description";"Account";"Counterparty";"Code";"Debit/credit";"Amount (EUR)";"Transaction type";"Notifications"
"20260730";"Café De Gouden Lepel";"NL12BANK0123456789";"NL04BANK0417164300";"OV";"Credit";"739,80";"Transfer";"Invoice 2026-0002"
"20260731";"Bank charges";"NL12BANK0123456789";"";"DV";"Debit";"9,95";"Various";"July"`)
    expect(f).toMatchObject({ format: 'ing_csv', iban: 'NL12BANK0123456789', currency: 'EUR' })
    expect(f.rows.map((r) => r.amount_cents)).toEqual([739_80, -9_95])
  })

  it('reads the Rabobank layout: signed amounts, yyyy-mm-dd, the running number as reference, also in Windows-1252', () => {
    const f = parseBankFile('rabo.csv', fixture('rabobank.csv'))
    expect(f).toMatchObject({ format: 'rabobank_csv', iban: 'NL12BANK0123456789', currency: 'EUR', warnings: [] })
    expect(f.rows).toEqual([
      { date: '2026-07-30', amount_cents: 739_80, counterparty_name: 'Café De Gouden Lepel', counterparty_iban: 'NL04BANK0417164300',
        description: 'Factuur 2026-0002 bedankt', external_id: '000000000000007401' },
      { date: '2026-07-28', amount_cents: -1526_00, counterparty_name: 'Branderij Van Dijk B.V.', counterparty_iban: 'NL94BANK0502030405',
        description: 'Espressobonen juni VD-1001', external_id: '000000000000007402' },
      { date: '2026-07-31', amount_cents: -9_95, counterparty_name: null, counterparty_iban: null, description: 'Kosten zakelijk betaalpakket juli 2026', external_id: '000000000000007403' },
    ])
    const latin1 = Buffer.from(fixture('rabobank.csv').toString('utf8'), 'latin1')
    expect(parseBankFile('rabo.csv', latin1).rows).toEqual(f.rows)
  })

  const ing = (...rows: string[]) => ['Datum;Naam / Omschrijving;Rekening;Tegenrekening;Code;Af Bij;Bedrag (EUR);Mutatiesoort;Mededelingen', ...rows].join('\r\n')
  const row = (over: { date?: string; dir?: string; amount?: string; account?: string } = {}) =>
    `${over.date ?? '20260730'};Klant;${over.account ?? 'NL12BANK0123456789'};;OV;${over.dir ?? 'Bij'};${over.amount ?? '10,00'};Overschrijving;tekst`

  it('refuses a file with a line it cannot read, and says which part', () => {
    expect(refusal(() => parse(ing(row(), row({ amount: 'tien' }))))).toBe('BANK_FILE_INVALID:amount')
    expect(refusal(() => parse(ing(row({ date: '2026-13-01' }))))).toBe('BANK_FILE_INVALID:date')
    expect(refusal(() => parse(ing(row({ dir: 'Misschien' }))))).toBe('BANK_FILE_INVALID:direction')
    expect(refusal(() => parse(ing(row(), `${row()};extra`)))).toBe('BANK_FILE_INVALID:columns')
    expect(refusal(() => parse(ing(row(), row({ account: 'NL42BANK0700100200' }))))).toBe('BANK_FILE_MULTIPLE_ACCOUNTS')
    expect(refusal(() => parse(`${ing(row())}\r\n`.replace('Bedrag (EUR)', 'Bedrag (USD)')))).toBe('accepted')
    expect(parse(ing(row()).replace('Bedrag (EUR)', 'Bedrag (USD)')).currency).toBe('USD')
  })

  it('leaves out lines of zero and says so; an export without lines is empty, not an error', () => {
    const f = parse(ing(row(), row({ amount: '0,00' })))
    expect(f.rows).toHaveLength(1)
    expect(f.warnings.map((w) => w.en)).toEqual(['1 line(s) with an amount of zero were skipped'])
    expect(parse(ing())).toMatchObject({ rows: [], iban: null, warnings: [{ en: 'This file holds no booked transactions' }] })
  })

  it('cuts over-long text to what the core accepts', () => {
    const f = parse(ing(`20260730;${'N'.repeat(300)};NL12BANK0123456789;;OV;Bij;10,00;Overschrijving;${'d'.repeat(900)}`))
    expect([f.rows[0].counterparty_name!.length, f.rows[0].description.length]).toEqual([140, 500])
  })
})

describe('anything else', () => {
  it('is refused with the list of formats that are supported', () => {
    for (const text of ['', 'hello', ':20:MT940\n:25:NL12BANK0123456789', 'Datum,Bedrag,Omschrijving\n2026-07-30,10.00,x', '%PDF-1.7']) {
      let error: unknown
      try {
        parse(text)
      } catch (e) {
        error = e
      }
      expect(error).toBeInstanceOf(DomainError)
      expect(error).toMatchObject({ code: 'BANK_FILE_UNSUPPORTED', status: 422 })
      for (const lang of ['nl', 'en'] as const) expect((error as DomainError).text[lang]).toMatch(/CAMT\.053.*ING.*Rabobank/)
    }
  })

  it('is refused unread when it is larger than 5 MB', () => {
    expect(refusal(() => parseBankFile('big.csv', new Uint8Array(MAX_BANK_FILE_BYTES + 1)))).toBe('BANK_FILE_TOO_LARGE')
  })
})
