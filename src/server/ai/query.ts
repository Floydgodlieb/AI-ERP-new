// The semantic layer behind "ask": a closed list of figures, each computed from the gl view or the core reports,
// so an answer can never disagree with Boekhouding. There is no free SQL: every statement below is fixed text,
// and what the caller chooses (metric, dimension) only picks between fixed fragments; values go in as parameters.
import { addDays, addMonths, daysBetween, endOfMonth, monthsBetween, startOfMonth, type ISODate } from '../../shared/dates'
import { BP_SCALE, mulDiv } from '../../shared/money'
import type { GlQuery, L10n } from '../../shared/types'
import { today } from '../clock'
import { accountByRole } from '../core/ledger'
import { getContact, getItem } from '../core/masterdata'
import { agedItems, balanceSheet, type AgedBuckets } from '../core/reports'
import { checkPeriod, computeTaxReturn } from '../core/taxreturn'
import { all, type DB } from '../db'

export const QUERY_METRICS = [
  'revenue', 'costs', 'gross_margin', 'result', 'cash', 'receivables', 'payables', 'overdue', 'vat_due',
  'stock_value', 'stock_on_hand', 'units_sold', 'top_customers', 'top_products', 'top_suppliers',
] as const
export type QueryMetric = (typeof QUERY_METRICS)[number]
export type Dimension = 'month' | 'customer' | 'supplier' | 'product' | 'account'

export interface QueryInput {
  metric: QueryMetric
  period: { from: ISODate; to: ISODate } // flows: the whole period; positions (cash, open items): the balance at `to`, at most today
  dimension?: Dimension | null // breakdown of a flow; ignored where it means nothing
  contact?: number | null // contact id: only this customer or supplier
  item?: number | null // item id: only this product
}

/** One part of the answer. The values of `formula` add up to `value`; so do those of `rows`. */
export interface QueryTerm { label: L10n; value: number; drill?: GlQuery }
export interface QueryRow { key: string; label: L10n; value: number; drill?: GlQuery; href?: string } // key '' = everything else

export interface QueryAnswer {
  metric: QueryMetric
  value: number
  unit: 'cents' | 'milli' // base-currency cents, or thousandths of a unit
  label: L10n
  from: ISODate | null // null: a balance at `to`, not a flow
  to: ISODate
  formula: QueryTerm[]
  drill: { gl: GlQuery } | { href: string } // the journal lines behind the figure, or the page that shows it
  rows?: QueryRow[] // largest first (months: oldest first), at most ten and "other"
  share_bp?: number | null // gross margin only: margin as a share of revenue; null without revenue
  compare?: { from: ISODate | null; to: ISODate; value: number } // the period just before, of the same length
}

type PnlGroup = 'revenue' | 'cogs' | 'personnel' | 'opex' | 'depreciation' | 'financial' | 'tax'
const l = (nl: string, en: string): L10n => ({ nl, en })
const sum = (ns: number[]) => ns.reduce((s, n) => s + n, 0)
const OTHER = l('Overig', 'Other')

// the group of a profit-and-loss account exactly as profitAndLoss decides it (reports.ts groupOf)
const GROUP = "CASE WHEN a.grp IN ('revenue','cogs','personnel','opex','depreciation','financial','tax') THEN a.grp WHEN a.type = 'revenue' THEN 'revenue' ELSE 'opex' END"
const GROUP_LABEL: Record<PnlGroup, L10n> = {
  revenue: l('Omzet', 'Revenue'), cogs: l('Inkoopwaarde van wat je verkocht', 'Cost of what you sold'), personnel: l('Personeelskosten', 'Staff costs'),
  opex: l('Bedrijfskosten', 'Running costs'), depreciation: l('Afschrijvingen', 'Depreciation'),
  financial: l('Rente en bankkosten', 'Interest and bank charges'), tax: l('Belasting over de winst', 'Tax on profit'),
}
// costs = what Overzicht and the profit-and-loss report call operating costs; cost of sales is part of the margin
const FLOWS: Record<'revenue' | 'costs' | 'gross_margin' | 'result', { groups: PnlGroup[]; label: L10n }> = {
  revenue: { groups: ['revenue'], label: GROUP_LABEL.revenue },
  costs: { groups: ['personnel', 'opex', 'depreciation'], label: l('Kosten', 'Costs') },
  gross_margin: { groups: ['revenue', 'cogs'], label: l('Brutomarge', 'Gross margin') },
  result: { groups: ['revenue', 'cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax'], label: l('Resultaat', 'Result') },
}
// how a flow is split: [key, label columns, join]; fixed text, chosen by name
const SPLIT: Record<Dimension, { key: string; cols: string; join: string }> = {
  month: { key: 'substr(g.date, 1, 7)', cols: 'NULL AS a, NULL AS b', join: '' },
  customer: { key: 'g.contact_id', cols: 'c.name AS a, c.name AS b', join: 'LEFT JOIN contacts c ON c.id = g.contact_id' },
  supplier: { key: 'g.contact_id', cols: 'c.name AS a, c.name AS b', join: 'LEFT JOIN contacts c ON c.id = g.contact_id' },
  product: { key: 'g.item_id', cols: "i.sku || ' ' || i.name_nl AS a, i.sku || ' ' || i.name_en AS b", join: 'LEFT JOIN items i ON i.id = g.item_id' },
  account: { key: 'a.id', cols: "a.code || ' ' || a.name_nl AS a, a.code || ' ' || a.name_en AS b", join: '' },
}
const NO_KEY: Record<Dimension, L10n> = {
  month: OTHER, account: OTHER, customer: l('Zonder klant', 'No customer'), supplier: l('Zonder leverancier', 'No supplier'), product: l('Zonder product', 'No product'),
}

/** At most ten rows and one "other" that makes them add up to `total`. */
function top(rows: QueryRow[], total: number): QueryRow[] {
  const named = rows.filter((r) => r.value !== 0).slice(0, 10)
  const rest = total - sum(named.map((r) => r.value))
  return rest ? [...named, { key: '', label: OTHER, value: rest }] : named
}

/** The period of the same length that ends the day before `from`: whole months stay whole months. */
function before(from: ISODate, to: ISODate): { from: ISODate; to: ISODate } {
  const whole = from === startOfMonth(from) && to === endOfMonth(to)
  return { from: whole ? addMonths(from, -monthsBetween(from, to).length) : addDays(from, -daysBetween(from, to) - 1), to: addDays(from, -1) }
}

function flow(db: DB, metric: keyof typeof FLOWS, q: QueryInput, withRows = true): QueryAnswer {
  const { from, to } = q.period
  const { groups, label } = FLOWS[metric]
  // revenue is a credit; a cost lowers margin and result (0 - x: never -0)
  const signed = (cents: number) => (metric === 'costs' ? cents : 0 - cents)
  const only = `${q.contact != null ? ' AND g.contact_id = ?' : ''}${q.item != null ? ' AND g.item_id = ?' : ''}`
  const params = [from, to, ...[q.contact, q.item].filter((v) => v != null)]
  const base = `FROM gl g JOIN accounts a ON a.id = g.account_id`
  const where = `WHERE a.type IN ('revenue', 'expense') AND g.date BETWEEN ? AND ?${only}`
  const byGroup = new Map(all<{ grp: PnlGroup; cents: number }>(db, `SELECT ${GROUP} AS grp, SUM(g.amount_cents) AS cents ${base} ${where} GROUP BY grp`, ...params).map((r) => [r.grp, r.cents]))
  const filter = { ...(q.contact != null && { contact_id: q.contact }), ...(q.item != null && { item_id: q.item }) }
  const formula = groups.map((grp): QueryTerm => ({ label: GROUP_LABEL[grp], value: signed(byGroup.get(grp) ?? 0), drill: { grp, from, to, ...filter } }))
  const value = sum(formula.map((t) => t.value))
  const answer: QueryAnswer = {
    metric, value, unit: 'cents', label, from, to, formula,
    drill: { gl: groups.length === 1 ? formula[0].drill! : { statement: 'pnl', from, to, ...filter } },
  }
  if (metric === 'gross_margin') answer.share_bp = formula[0].value > 0 ? mulDiv(value, BP_SCALE, formula[0].value) : null
  if (!withRows) return answer
  const prev = before(from, to)
  answer.compare = { ...prev, value: flow(db, metric, { ...q, period: prev }, false).value }
  if (!q.dimension) return answer

  const split = SPLIT[q.dimension]
  const found = all<{ key: string | number | null; a: string | null; b: string | null; cents: number }>(db,
    `SELECT ${split.key} AS key, ${split.cols}, SUM(g.amount_cents) AS cents ${base} ${split.join} ${where}
        AND ${GROUP} IN (${groups.map(() => '?').join(', ')}) GROUP BY key`, ...params, ...groups)
  const pnl: GlQuery = groups.length === 1 ? { grp: groups[0] } : { statement: 'pnl' }
  if (q.dimension === 'month') {
    const cents = new Map(found.map((r) => [r.key, r.cents]))
    answer.rows = monthsBetween(from, to).map((m) => ({ // a month is cut off where the period is
      key: m, label: l(m, m), value: signed(cents.get(m) ?? 0),
      drill: { ...pnl, ...filter, from: m === from.slice(0, 7) ? from : `${m}-01`, to: m === to.slice(0, 7) ? to : endOfMonth(`${m}-01`) },
    }))
    return answer
  }
  const field = q.dimension === 'product' ? 'item_id' : q.dimension === 'account' ? 'account_id' : 'contact_id'
  answer.rows = top(found.map((r): QueryRow => ({
    key: String(r.key ?? 'none'), label: r.key == null ? NO_KEY[q.dimension!] : l(r.a ?? String(r.key), r.b ?? String(r.key)), value: signed(r.cents),
    // lines without a contact or product cannot be asked for through the drill-down
    ...(r.key != null && { drill: { ...(field === 'account_id' ? {} : pnl), ...filter, from, to, [field]: Number(r.key) } }),
  })).sort((x, y) => y.value - x.value || x.key.localeCompare(y.key)), value)
  return answer
}

function openItems(db: DB, metric: 'receivables' | 'payables' | 'overdue', q: QueryInput, asOf: ISODate, withCompare = true): QueryAnswer {
  const kind = metric === 'payables' ? 'purchase' : 'sale'
  const aged = agedItems(db, kind, asOf)
  const zero: AgedBuckets = { current_cents: 0, days_1_30_cents: 0, days_31_60_cents: 0, days_61_90_cents: 0, days_90_plus_cents: 0, total_cents: 0 }
  const b = q.contact != null ? aged.contacts.find((c) => c.contact_id === q.contact) ?? zero : aged.total
  const late = (x: AgedBuckets) => x.total_cents - x.current_cents
  const pick = metric === 'overdue' ? late : (x: AgedBuckets) => x.total_cents
  const account = accountByRole(db, kind === 'sale' ? 'ar' : 'ap').id
  const answer: QueryAnswer = {
    metric, value: pick(b), unit: 'cents', from: null, to: asOf,
    label: metric === 'receivables' ? l('Nog te ontvangen van klanten', 'Still to receive from customers')
      : metric === 'payables' ? l('Nog te betalen aan leveranciers', 'Still to pay to suppliers') : l('Te laat betaald door klanten', 'Overdue from customers'),
    formula: metric === 'overdue'
      ? [
        { label: l('1 tot 30 dagen te laat', '1 to 30 days late'), value: b.days_1_30_cents }, { label: l('31 tot 60 dagen te laat', '31 to 60 days late'), value: b.days_31_60_cents },
        { label: l('61 tot 90 dagen te laat', '61 to 90 days late'), value: b.days_61_90_cents }, { label: l('Meer dan 90 dagen te laat', 'More than 90 days late'), value: b.days_90_plus_cents },
      ]
      : [{ label: l('Nog niet vervallen', 'Not due yet'), value: b.current_cents }, { label: l('Te laat', 'Overdue'), value: late(b) }],
    drill: metric === 'overdue' ? { href: '/sales' } : { gl: { account_id: account, to: asOf, ...(q.contact != null && { contact_id: q.contact }) } },
  }
  if (q.contact == null) answer.rows = top(aged.contacts.map((c): QueryRow => ({ key: String(c.contact_id), label: l(c.contact_name, c.contact_name), value: pick(c), href: `/contacts/${c.contact_id}` }))
    .sort((x, y) => y.value - x.value), answer.value)
  if (withCompare) {
    const to = addMonths(asOf, -1)
    answer.compare = { from: null, to, value: openItems(db, metric, q, to, false).value }
  }
  return answer
}

function cash(db: DB, asOf: ISODate): QueryAnswer {
  const at = (d: ISODate) => balanceSheet(db, d)
  const bs = at(asOf)
  return {
    metric: 'cash', value: bs.groups.cash, unit: 'cents', label: l('Geld op de bank', 'Money in the bank'), from: null, to: asOf,
    formula: bs.accounts.filter((a) => a.grp === 'cash').map((a) => ({ label: l(`${a.code} ${a.name_nl}`, `${a.code} ${a.name_en}`), value: a.amount_cents, drill: { account_id: a.id, to: asOf } })),
    drill: { gl: { grp: 'cash', to: asOf } },
    compare: { from: null, to: addMonths(asOf, -1), value: at(addMonths(asOf, -1)).groups.cash },
  }
}

function vatDue(db: DB, { from, to }: QueryInput['period']): QueryAnswer {
  const payable = (f: ISODate, t: ISODate) => computeTaxReturn(db, f, t).payable_cents
  const value = payable(from, to)
  const side = (kind: 'tax' | 'deduct') => all<{ cents: number }>(db, 'SELECT COALESCE(SUM(g.amount_cents), 0) AS cents FROM gl g WHERE g.tax_kind = ? AND g.date BETWEEN ? AND ?', kind, from, to)[0].cents
  const [charged, deductible] = [-side('tax'), side('deduct')]
  const prev = before(from, to)
  return {
    metric: 'vat_due', value, unit: 'cents', from, to,
    label: value < 0 ? l('Btw die je terugkrijgt', 'VAT you get back') : l('Btw die je moet betalen', 'VAT you have to pay'),
    formula: [
      { label: l('Btw over je verkopen (en verlegde btw)', 'VAT on your sales (and reverse-charged VAT)'), value: charged },
      { label: l('Btw op je inkopen, die je terugvraagt', 'VAT on your purchases, which you claim back'), value: -deductible },
      { label: l('Afronding op hele euro’s in de aangifte', 'Rounding to whole euros in the return'), value: value - (charged - deductible) },
    ],
    drill: { href: '/tax' },
    compare: { ...prev, value: payable(prev.from, prev.to) },
  }
}

interface ItemAmount { id: number; sku: string; name_nl: string; name_en: string; value: number }
const itemRows = (items: ItemAmount[], total: number): QueryRow[] => top(items.map((i): QueryRow => ({
  key: String(i.id), label: l(`${i.sku} ${i.name_nl}`, `${i.sku} ${i.name_en}`), value: i.value, href: `/inventory/${i.id}`,
})), total)

function stock(db: DB, q: QueryInput): QueryAnswer {
  const now = today()
  if (q.metric === 'stock_on_hand' && q.item != null) {
    const i = getItem(db, q.item)
    return {
      metric: 'stock_on_hand', value: i.on_hand_milli, unit: 'milli', label: l(`Voorraad ${i.sku} ${i.name_nl}`, `Stock of ${i.sku} ${i.name_en}`), from: null, to: now,
      formula: [{ label: l('Op voorraad volgens wat er binnenkwam en uitging', 'In stock according to your stock movements'), value: i.on_hand_milli }], drill: { href: `/inventory/${i.id}` },
    }
  }
  const items = all<ItemAmount>(db,
    `SELECT id, sku, name_nl, name_en, stock_value_cents AS value FROM items WHERE kind = 'stock' AND (? IS NULL OR id = ?) ORDER BY value DESC, sku`, q.item ?? null, q.item ?? null)
  const value = sum(items.map((i) => i.value))
  return {
    metric: 'stock_value', value, unit: 'cents', label: l('Waarde van je voorraad', 'Value of your stock'), from: null, to: now,
    formula: [{ label: l('Wat er ligt, tegen de gemiddelde inkoopprijs', 'What is in stock, at average purchase cost'), value }],
    drill: q.item != null ? { href: `/inventory/${q.item}` } : { href: '/inventory' },
    ...(q.item == null && { rows: itemRows(items, value) }),
  }
}

function unitsSold(db: DB, q: QueryInput, withCompare = true): QueryAnswer {
  const { from, to } = q.period
  // posted sales invoices by invoice date; a credit note takes its quantity off again
  const items = all<ItemAmount>(db,
    `SELECT i.id, i.sku, i.name_nl, i.name_en, SUM(n.qty_milli) AS value
       FROM invoice_lines n JOIN invoices v ON v.id = n.invoice_id JOIN items i ON i.id = n.item_id
      WHERE v.kind = 'sale' AND v.status = 'posted' AND v.issue_date BETWEEN ? AND ?
        AND (? IS NULL OR n.item_id = ?) AND (? IS NULL OR v.contact_id = ?)
      GROUP BY i.id ORDER BY value DESC, i.sku`, from, to, q.item ?? null, q.item ?? null, q.contact ?? null, q.contact ?? null)
  const value = sum(items.map((i) => i.value))
  const prev = before(from, to)
  return {
    metric: 'units_sold', value, unit: 'milli', label: l('Verkochte aantallen', 'Units sold'), from, to,
    formula: [{ label: l('Aantallen op je geboekte verkoopfacturen, creditfacturen eraf', 'Quantities on your posted sales invoices, less credit notes'), value }],
    drill: { href: '/sales' },
    ...(q.item == null && { rows: itemRows(items, value) }),
    ...(withCompare && { compare: { ...prev, value: unitsSold(db, { ...q, period: prev }, false).value } }),
  }
}

function topSuppliers(db: DB, q: QueryInput, withCompare = true): QueryAnswer {
  const { from, to } = q.period
  const rows = all<{ id: number; name: string; value: number }>(db,
    `SELECT c.id, c.name, SUM(v.net_cents) AS value FROM invoices v JOIN contacts c ON c.id = v.contact_id
      WHERE v.kind = 'purchase' AND v.status = 'posted' AND v.issue_date BETWEEN ? AND ? AND (? IS NULL OR v.contact_id = ?)
      GROUP BY c.id ORDER BY value DESC, c.name`, from, to, q.contact ?? null, q.contact ?? null)
  const value = sum(rows.map((r) => r.value))
  const prev = before(from, to)
  return {
    metric: 'top_suppliers', value, unit: 'cents', label: l('Ingekocht bij leveranciers', 'Bought from suppliers'), from, to,
    formula: [{ label: l('Geboekte inkoopfacturen, zonder btw', 'Posted purchase bills, excluding VAT'), value }],
    drill: { href: '/purchases' },
    rows: top(rows.map((r): QueryRow => ({ key: String(r.id), label: l(r.name, r.name), value: r.value, href: `/contacts/${r.id}` })), value),
    ...(withCompare && { compare: { ...prev, value: topSuppliers(db, { ...q, period: prev }, false).value } }),
  }
}

/**
 * One figure about the business with the arithmetic behind it. Reads only.
 * Throws INVALID_PERIOD (400) and NOT_FOUND (contact, item).
 */
export function answerQuery(db: DB, q: QueryInput): QueryAnswer {
  checkPeriod(q.period.from, q.period.to)
  const contact = q.contact == null ? null : getContact(db, q.contact)
  const item = q.item == null ? null : getItem(db, q.item)
  const asOf = q.period.to < today() ? q.period.to : today() // a balance in the future does not exist yet
  const answer = ((): QueryAnswer => {
    switch (q.metric) {
      case 'revenue': case 'costs': case 'gross_margin': case 'result': return flow(db, q.metric, q)
      case 'top_customers': return { ...flow(db, 'revenue', { ...q, dimension: 'customer' }), metric: q.metric }
      case 'top_products': return { ...flow(db, 'revenue', { ...q, dimension: 'product' }), metric: q.metric }
      case 'top_suppliers': return topSuppliers(db, q)
      case 'cash': return cash(db, asOf)
      case 'receivables': case 'payables': case 'overdue': return openItems(db, q.metric, q, asOf)
      case 'vat_due': return vatDue(db, q.period)
      case 'stock_value': case 'stock_on_hand': return stock(db, q)
      case 'units_sold': return unitsSold(db, q)
    }
  })()
  // say what the figure was narrowed to, where the metric can be narrowed
  const narrowed = [
    contact && !['cash', 'vat_due', 'stock_value', 'stock_on_hand'].includes(q.metric) ? l(contact.name, contact.name) : null,
    item && !['cash', 'vat_due', 'receivables', 'payables', 'overdue', 'top_suppliers', 'stock_on_hand'].includes(q.metric) ? l(`${item.sku} ${item.name_nl}`, `${item.sku} ${item.name_en}`) : null,
  ].filter((x) => x != null)
  return narrowed.length ? { ...answer, label: l([answer.label.nl, ...narrowed.map((n) => n.nl)].join(' · '), [answer.label.en, ...narrowed.map((n) => n.en)].join(' · ')) } : answer
}
