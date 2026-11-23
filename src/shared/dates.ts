// Calendar-date helpers on 'YYYY-MM-DD' strings. No time zones: a bookkeeping date is a label, not an instant.

export type ISODate = string

const pad = (n: number) => String(n).padStart(2, '0')

export const isISODate = (s: unknown): s is ISODate => {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

const toUTC = (s: ISODate) => {
  const [y, m, d] = s.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}
const fromUTC = (d: Date): ISODate => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`

/** Today's date in the machine's local time zone. */
export function localToday(): ISODate {
  const n = new Date()
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-${pad(n.getDate())}`
}

export function addDays(s: ISODate, days: number): ISODate {
  const d = toUTC(s)
  d.setUTCDate(d.getUTCDate() + days)
  return fromUTC(d)
}

/** Add months, clamping to the last day of the target month (31 Jan + 1 month = 28/29 Feb). */
export function addMonths(s: ISODate, months: number): ISODate {
  const [y, m, d] = s.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  return fromUTC(new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), Math.min(d, last))))
}

export const daysBetween = (from: ISODate, to: ISODate): number => Math.round((toUTC(to).getTime() - toUTC(from).getTime()) / 86_400_000)

export const monthKey = (s: ISODate): string => s.slice(0, 7) // 'YYYY-MM'
export const startOfMonth = (s: ISODate): ISODate => `${s.slice(0, 7)}-01`
export const endOfMonth = (s: ISODate): ISODate => addDays(addMonths(startOfMonth(s), 1), -1)
export const startOfYear = (s: ISODate): ISODate => `${s.slice(0, 4)}-01-01`

export function startOfQuarter(s: ISODate): ISODate {
  const m = Number(s.slice(5, 7))
  return `${s.slice(0, 4)}-${pad(m - ((m - 1) % 3))}-01`
}
export const endOfQuarter = (s: ISODate): ISODate => addDays(addMonths(startOfQuarter(s), 3), -1)

/** Monday of the ISO week containing the date. */
export function startOfWeek(s: ISODate): ISODate {
  const dow = (toUTC(s).getUTCDay() + 6) % 7
  return addDays(s, -dow)
}

/** Inclusive list of month keys from..to. */
export function monthsBetween(from: ISODate, to: ISODate): string[] {
  const out: string[] = []
  for (let m = startOfMonth(from); m <= to; m = addMonths(m, 1)) out.push(monthKey(m))
  return out
}
