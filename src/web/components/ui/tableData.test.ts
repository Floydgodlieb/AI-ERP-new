import { expect, test } from 'vitest'
import { parseAmount, parseQty } from '../../../shared/money'
import { decimalText, qtyText } from '../../lib/format'
import { sortRows, toCsv, type DataColumn } from './tableData'

interface Row { no: string | null; name: string; gross: number; qty: number }
const rows: Row[] = [
  { no: 'F-10', name: 'Jansen; Zn "De Hoek"', gross: 123456, qty: 1500 },
  { no: 'F-2', name: '=HYPERLINK("http://x")', gross: -5, qty: 12000 },
  { no: null, name: 'Bakker', gross: 0, qty: 1 },
]
const columns: DataColumn<Row>[] = [
  { key: 'no', header: 'Nummer', value: (r) => r.no },
  { key: 'name', header: 'Klant', value: (r) => r.name },
  { key: 'gross', header: 'Bedrag', value: (r) => r.gross, format: 'money' },
  { key: 'qty', header: 'Aantal', value: (r) => r.qty, format: 'qty' },
  { key: 'action', header: '' },
]

test('decimalText is exact and has no grouping', () => {
  expect(decimalText(123456, 2, 'nl')).toBe('1234,56')
  expect(decimalText(-5, 2, 'en')).toBe('-0.05')
  expect(decimalText(0, 2, 'nl')).toBe('0,00')
  expect(decimalText(9007199254740991, 2, 'en')).toBe('90071992547409.91')
  expect(decimalText(1500, 3, 'nl')).toBe('1,500')
})

test('what MoneyInput and QtyInput show parses back to the same integer', () => {
  for (const lang of ['nl', 'en'] as const) {
    for (const n of [0, 1, 5, 99, 100, 1500, 12000, 100000, 123456, 1234567, -5, -1500]) {
      expect(parseAmount(decimalText(n, 2, lang)), `${lang} money ${n}`).toBe(n)
      expect(parseQty(qtyText(n, lang)), `${lang} qty ${n}`).toBe(n)
    }
  }
  expect(qtyText(1500, 'nl')).toBe('1,5')
  expect(qtyText(12000, 'en')).toBe('12')
  expect(qtyText(100000, 'nl')).toBe('100')
  expect(qtyText(0, 'nl')).toBe('0')
  expect(qtyText(-1, 'en')).toBe('-0.001')
})

test('sortRows: numbers numerically, text naturally, empty last in both directions', () => {
  expect(sortRows(rows, (r) => r.gross, 'asc').map((r) => r.gross)).toEqual([-5, 0, 123456])
  expect(sortRows(rows, (r) => r.gross, 'desc').map((r) => r.gross)).toEqual([123456, 0, -5])
  expect(sortRows(rows, (r) => r.no, 'asc').map((r) => r.no)).toEqual(['F-2', 'F-10', null])
  expect(sortRows(rows, (r) => r.no, 'desc').map((r) => r.no)).toEqual(['F-10', 'F-2', null])
  expect(rows[0].no).toBe('F-10') // the input is not reordered
})

test('toCsv: Dutch uses semicolons and decimal commas, quotes what needs it, defuses formulas', () => {
  expect(toCsv(columns, rows, 'nl').split('\r\n')).toEqual([
    'Nummer;Klant;Bedrag;Aantal;',
    'F-10;"Jansen; Zn ""De Hoek""";1234,56;1,500;',
    `F-2;"'=HYPERLINK(""http://x"")";-0,05;12,000;`,
    ';Bakker;0,00;0,001;',
  ])
})

test('toCsv: English uses commas and decimal points', () => {
  expect(toCsv(columns, rows.slice(0, 1), 'en').split('\r\n')).toEqual(['Nummer,Klant,Bedrag,Aantal,', 'F-10,"Jansen; Zn ""De Hoek""",1234.56,1.500,'])
})
