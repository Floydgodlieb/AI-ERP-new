import { decimalText } from '../../lib/format'
import type { Lang } from '../../lib/i18n'

type Value = string | number | null | undefined

/** The data half of a table column; Table.tsx adds the rendering half. */
export interface DataColumn<T> {
  key: string
  header: string
  /** Raw value: drives sorting, the CSV export and (with `format`) the default cell. */
  value?: (row: T) => Value
  /** How `value` is scaled: money = cents, qty = thousandths, percent = basis points, date = 'YYYY-MM-DD'. */
  format?: 'money' | 'qty' | 'percent' | 'date'
}

/** A sorted copy. Numbers sort numerically, text naturally ("F-2" before "F-10"); empty values go last either way. */
export function sortRows<T>(rows: T[], value: (row: T) => Value, dir: 'asc' | 'desc'): T[] {
  const sign = dir === 'asc' ? 1 : -1
  return [...rows].sort((x, y) => {
    const a = value(x)
    const b = value(y)
    if (a == null || b == null) return a == null ? (b == null ? 0 : 1) : -1
    return sign * (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }))
  })
}

/**
 * CSV as the user's spreadsheet expects it: Dutch = semicolons and decimal commas, English = commas and points.
 * Columns without `value` export empty cells.
 */
export function toCsv<T>(columns: DataColumn<T>[], rows: T[], lang: Lang): string {
  const sep = lang === 'nl' ? ';' : ','
  const special = lang === 'nl' ? /[";\r\n]/ : /[",\r\n]/
  const quote = (s: string) => (special.test(s) ? `"${s.replaceAll('"', '""')}"` : s)
  const cell = (c: DataColumn<T>, row: T): string => {
    const v = c.value?.(row)
    if (v == null) return ''
    if (typeof v === 'number') return quote(c.format === 'money' || c.format === 'percent' ? decimalText(v, 2, lang) : c.format === 'qty' ? decimalText(v, 3, lang) : String(v))
    // names and descriptions come from documents we did not write: stop a spreadsheet from running them as a formula
    return quote(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v)
  }
  return [columns.map((c) => quote(c.header)), ...rows.map((row) => columns.map((c) => cell(c, row)))].map((line) => line.join(sep)).join('\r\n')
}

export function downloadCsv(name: string, csv: string): void {
  const a = document.createElement('a')
  // the byte-order mark makes Excel read the file as UTF-8
  a.href = URL.createObjectURL(new Blob([String.fromCharCode(0xfeff) + csv], { type: 'text/csv;charset=utf-8' }))
  a.download = `${name}.csv`
  a.click()
  URL.revokeObjectURL(a.href)
}
