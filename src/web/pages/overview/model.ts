// Everything Overzicht and Prognose work out outside JSX: "Waarom?" formulas as text, the Today queues,
// chart points. Amounts are only added up or compared for display; every figure itself comes from the API.
import type { Formula, Term } from '../../../shared/forecast/explain'
import type { CashBucket, Split } from '../../../shared/forecast/cash'
import type { Counts } from '../../../shared/types'
import type { ForecastPoint } from '../../components/charts'
import type { WhyTerm } from '../../components/ui'
import { LOCALE, date, money, percent, qty } from '../../lib/format'
import { translate, type Lang } from '../../lib/i18n'

const number = (lang: Lang, options?: Intl.NumberFormatOptions) => new Intl.NumberFormat(LOCALE[lang], options)
/** "3 dagen", "1 dag", "4,5 maanden". */
export const unitText = (n: number, unit: 'day' | 'month', lang: Lang): string =>
  number(lang, { style: 'unit', unit, unitDisplay: 'long', maximumFractionDigits: 1 }).format(n)

/** A formula term in the unit the engine gave it. */
export function termValue(t: Pick<Term, 'value' | 'unit'>, lang: Lang): string {
  switch (t.unit) {
    case 'cents': return money(t.value, lang)
    case 'bp': return percent(t.value, lang, 1)
    case 'days': return unitText(t.value, 'day', lang)
    case 'months': return unitText(t.value, 'month', lang)
    case 'milli': return qty(t.value, lang)
    case 'milli_per_day': return `${qty(t.value, lang)} ${translate(lang, 'overview.perDay')}`
    default: return number(lang, { maximumFractionDigits: 2 }).format(t.value) // count, factor
  }
}

const OPS: Record<string, WhyTerm['op']> = { '+': '+', '-': '−', '*': '×', '/': '÷' }

/**
 * A server Formula as WhyPopover props. The expression is shown with the labels in place of the keys; when it is a
 * plain chain ("a - b + c") every row also gets its operator, otherwise the terms are listed as they are.
 */
export function whyProps(f: Formula, lang: Lang): { formula: string; terms: WhyTerm[]; note?: string } {
  const byKey = new Map(f.terms.map((t) => [t.key, t]))
  const tokens = f.expression.trim().split(/\s+/)
  const chain = tokens.length % 2 === 1 && tokens.every((tok, i) => (i % 2 ? tok in OPS : byKey.has(tok)))
  const row = (t: Term, op?: WhyTerm['op']): WhyTerm => ({ label: t.label[lang], value: termValue(t, lang), op })
  const words = f.expression
    .replace(/\w+/g, (key) => byKey.get(key)?.label[lang] ?? key)
    .replace(/ ([-*/]) /g, (_, op: string) => ` ${OPS[op]} `)
    // the engine's function names and powers are not owner language
    .replace(/\b(median|sqrt|ceil)\(/g, (_, fn: string) => `${translate(lang, `overview.fn.${fn}`)} (`)
    .replace(/\^2/g, '²')
  return {
    // nothing behind the figure yet (a new company): say so, an empty sum reads as a fault
    formula: f.terms.length ? `${f.title[lang]} = ${words}` : `${f.title[lang]}: ${translate(lang, 'overview.nothingPosted')}`,
    terms: [
      ...(chain ? tokens.flatMap((tok, i) => (i % 2 ? [] : [row(byKey.get(tok)!, i ? OPS[tokens[i - 1]] : undefined)])) : f.terms.map((t) => row(t))),
      row(f.result, '='),
    ],
    note: f.date ? date(f.date, lang) : undefined,
  }
}

/** Change against an earlier figure in basis points; null when there is nothing to compare with. */
export const changeBp = (now: number, before: number): number | null => (before === 0 ? null : Math.round(((now - before) * 10_000) / Math.abs(before)))

const QUEUES: { key: Exclude<keyof Counts, 'checked'>; href: string }[] = [
  { key: 'proposals', href: '/inbox' },
  { key: 'bank_open', href: '/bank?status=open' },
  { key: 'overdue_receivables', href: '/sales?filter=overdue' },
  { key: 'reorder', href: '/purchases?tab=reorder' },
  { key: 'drafts', href: '/sales?status=draft' },
]

/** The Today card: how much is waiting in total and at most four queues that have work, most urgent first. */
export function todayQueues(c: Counts): { waiting: number; queues: { key: string; count: number; href: string }[] } {
  const all = QUEUES.map((q) => ({ ...q, count: c[q.key] })).filter((q) => q.count > 0)
  return { waiting: all.reduce((n, q) => n + q.count, 0), queues: all.slice(0, 4) }
}

/** 'YYYY-MM' → "nov" / "nov 2026"; 'YYYY-Www' → "wk 47". */
export function periodLabel(label: string, lang: Lang, year = false): string {
  const week = /^\d{4}-W(\d{2})$/.exec(label)
  if (week) return `${translate(lang, 'overview.week')} ${Number(week[1])}`
  const [y, m] = label.split('-').map(Number)
  return new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', year: year ? 'numeric' : undefined, timeZone: 'UTC' }).format(Date.UTC(y, m - 1, 1))
}

const known = (flows: Record<string, Split>) => Object.values(flows).reduce((sum, s) => sum + s.known_cents, 0)

/**
 * The balance line for ForecastBand: history, today's balance (where the two lines join), then the end of every
 * forecast period with its band. `scenarios.known` = the balance when only what is already certain happens
 * (open invoices, bills, taxes).
 */
export function cashPoints(start: { date: string; cents: number }, buckets: CashBucket[], history: { date: string; balance_cents: number }[] = []): ForecastPoint[] {
  let certain = start.cents
  const ahead = buckets.map((b) => {
    certain += known(b.inflows) - known(b.outflows)
    return { date: b.to, forecast: b.closing_cents, low: b.lower_cents, high: b.upper_cents, scenarios: { known: certain } }
  })
  return [
    ...history.filter((h) => h.date < start.date).map((h) => ({ date: h.date, actual: h.balance_cents })),
    { date: start.date, actual: start.cents, forecast: start.cents, low: start.cents, high: start.cents, scenarios: { known: start.cents } },
    ...ahead.filter((p) => p.date > start.date), // a first period of one day ends today
  ]
}
