// What Overzicht tells the owner without being asked. Every insight is a fact from the books with its numbers
// filled in and one action to take. The maths lives in shared/forecast; this file only builds its inputs from the
// database and words the outcome. Nothing here writes to the books: the only table written is insight_state.
import { addDays, addMonths, daysBetween, endOfMonth, monthKey, monthsBetween, startOfMonth, startOfWeek, startOfYear, type ISODate } from '../../shared/dates'
import {
  buildCashForecast, CADENCES, CATEGORY_LABELS, detectRecurring, duplicateInvoices, forecastDemand, marginShift, materiality, missingRecurring, OUTFLOWS, priceIncreases, replenishment,
  slowPayerDrift, stockStatus, term, unusualAmounts, type DemandForecast, type Formula, type Replenishment, type StockStatus, type Term,
} from '../../shared/forecast'
import { formatMoney, formatPercentBp, formatQty, lineNet, mulDiv, QTY_SCALE, toBase } from '../../shared/money'
import type { GlQuery, Item, L10n } from '../../shared/types'
import { today } from '../clock'
import { getCompany, packOf } from '../core/company'
import { listInvoices } from '../core/documents'
import { listItems } from '../core/masterdata'
import { onOrder } from '../core/purchasing'
import { agedItems, profitAndLoss, type AgedItems } from '../core/reports'
import { listTaxReturns, upcomingTaxObligations, type TaxObligation } from '../core/taxreturn'
import { all, get, run, type DB } from '../db'
import { cashForecastInput } from './forecastInput'
import { paidSales } from './kpis'

export interface Insight {
  key: string // stable: the same fact keeps its key, so a dismissal sticks
  severity: 'act' | 'watch' | 'info'
  title: L10n
  body: L10n
  amount_cents: number // money at stake; the list is ranked by severity, then by this
  due?: ISODate // the day to act by
  figures: Term[] // the numbers of the body, for chips
  why: Formula // "Waarom?": how the headline number was worked out
  action: { label: L10n; href: string } // href = in-app route
  drill?: GlQuery
}

/** Reorder advice and shelf status of one stock item. */
export interface StockAdvice {
  item: Item
  on_order_milli: number
  demand: DemandForecast // from the weekly sales of the last 52 complete weeks
  advice: Replenishment
  status: StockStatus
  reorder: boolean // sells, and stock plus open orders is at or below the reorder point (what Counts.reorder counts)
}

/** The return the tax card on Overzicht is about. days_left < 0 = past the due date. */
export interface TaxCard extends TaxObligation { label: L10n; days_left: number }

interface Ctx {
  db: DB
  now: ISODate
  money: (cents: number) => L10n
  floor: number // the smallest amount worth someone's attention
  owed: AgedItems
  advice: StockAdvice[]
}

const l = (nl: string, en: string): L10n => ({ nl, en })
const both = (f: (locale: 'nl-NL' | 'en-GB') => string): L10n => l(f('nl-NL'), f('en-GB'))
const pct = (bp: number) => both((loc) => formatPercentBp(bp, loc))
const date = (d: ISODate, parts: Intl.DateTimeFormatOptions) => both((loc) => new Intl.DateTimeFormat(loc, { ...parts, timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)))
const day = (d: ISODate) => date(d, { day: 'numeric', month: 'long', year: 'numeric' })
const monthName = (month: string) => date(`${month}-01`, { month: 'long' })
const count = (n: number, nl: [string, string], en: [string, string]) => l(`${n} ${nl[n === 1 ? 0 : 1]}`, `${n} ${en[n === 1 ? 0 : 1]}`)
const days = (n: number) => count(Math.round(n), ['dag', 'dagen'], ['day', 'days'])
const why = (key: string, title: L10n, expression: string, terms: Term[], result: Term): Formula => ({ key, title, expression, terms, result })

// one, many
const UNITS: Record<Item['unit'], { nl: [string, string]; en: [string, string] }> = {
  pc: { nl: ['stuk', 'stuks'], en: ['piece', 'pieces'] }, hr: { nl: ['uur', 'uur'], en: ['hour', 'hours'] }, kg: { nl: ['kg', 'kg'], en: ['kg', 'kg'] },
  box: { nl: ['doos', 'dozen'], en: ['box', 'boxes'] }, day: { nl: ['dag', 'dagen'], en: ['day', 'days'] }, mo: { nl: ['maand', 'maanden'], en: ['month', 'months'] },
}
const qty = (milli: number, unit: Item['unit']): L10n => {
  const i = milli === QTY_SCALE ? 0 : 1
  return l(`${formatQty(milli, 'nl-NL')} ${UNITS[unit].nl[i]}`, `${formatQty(milli, 'en-GB')} ${UNITS[unit].en[i]}`)
}
// "about 60 a week" reads better than 59.997: whole units from ten up, one decimal below
const roughly = (milli: number) => (milli >= 10 * QTY_SCALE ? Math.round(milli / QTY_SCALE) * QTY_SCALE : Math.round(milli / 100) * 100)
const EVERY: Record<string, L10n> = { monthly: l('elke maand', 'every month'), quarterly: l('elk kwartaal', 'every quarter'), halfyearly: l('elk half jaar', 'every six months'), yearly: l('elk jaar', 'every year') }
const VIEW_PRODUCT = l('Bekijk product', 'View product')
const VIEW_BILL = l('Bekijk factuur', 'View bill')

// ------------------------------------------------------------------ stock

export function stockAdvice(db: DB): StockAdvice[] {
  const now = today()
  const thisWeek = startOfWeek(now) // the running week is not history yet
  const first = addDays(thisWeek, -7 * 52)
  const weeks = Array.from({ length: 52 }, (_, i) => addDays(first, 7 * i))
  const sold = new Map<string, number>()
  for (const r of all<{ item_id: number; date: ISODate; qty: number }>(db,
    `SELECT item_id, date, -SUM(qty_milli) AS qty FROM stock_moves WHERE reason IN ('sale', 'sale_return') AND date >= ? AND date < ? GROUP BY item_id, date`, first, thisWeek)) {
    const k = `${r.item_id}|${startOfWeek(r.date)}`
    sold.set(k, (sold.get(k) ?? 0) + r.qty)
  }
  const history = new Map(all<{ item_id: number; first_receipt: ISODate | null; last_sale: ISODate | null }>(db,
    `SELECT item_id, MIN(CASE WHEN qty_milli > 0 THEN date END) AS first_receipt, MAX(CASE WHEN reason = 'sale' THEN date END) AS last_sale
       FROM stock_moves GROUP BY item_id`).map((r) => [r.item_id, r]))
  const ordered = onOrder(db)

  return listItems(db, 'stock').filter((i) => i.active).map((item) => {
    const demand = forecastDemand(weeks.map((period) => ({ period, qty_milli: sold.get(`${item.id}|${period}`) ?? 0 })))
    const on_order_milli = ordered[item.id] ?? 0
    const advice = replenishment({
      today: now, on_hand_milli: item.on_hand_milli, demand, lead_time_days: item.lead_time_days, min_order_qty_milli: item.min_order_qty_milli, service_level_bp: 9500,
      // shortcut: an open order is taken to arrive a full lead time from today; read purchase_orders.expected_date when late deliveries must show
      on_order: on_order_milli ? [{ date: null, qty_milli: on_order_milli }] : [],
    })
    const h = history.get(item.id)
    const status = stockStatus({ today: now, on_hand_milli: item.on_hand_milli, first_receipt_date: h?.first_receipt ?? now, last_sale_date: h?.last_sale ?? null, days_of_cover: advice.days_of_cover })
    return { item, on_order_milli, demand, advice, status, reorder: demand.daily_milli > 0 && advice.suggested_qty_milli > 0 }
  })
}

function stock(c: Ctx): Insight[] {
  const runs: { name: L10n; id: number; i: Insight }[] = []
  const rest = c.advice.flatMap(({ item, on_order_milli, demand, advice, status, reorder }): Insight[] => {
    const name = l(item.name_nl, item.name_en)
    const [left, value] = [qty(item.on_hand_milli, item.unit), c.money(item.stock_value_cents)]
    const out: Insight[] = []
    if (reorder && advice.stockout_date && advice.order_by_date) {
      const [perWeek, order, empty, by, lead] = [qty(roughly(demand.per_period_milli), item.unit), qty(advice.suggested_qty_milli, item.unit), day(advice.stockout_date), day(advice.order_by_date), days(item.lead_time_days)]
      const ordered = qty(on_order_milli, item.unit)
      const coming = on_order_milli ? l(` Er is al ${ordered.nl} besteld.`, ` ${ordered.en} already on order.`) : l('', '')
      const gone = item.on_hand_milli === 0
      const terms = Object.fromEntries(advice.explain.suggested.terms.map((t) => [t.key, t]))
      const worth = lineNet(advice.suggested_qty_milli, item.purchase_price_cents)
      runs.push({ name, id: item.id, i: {
        key: `stockout:${item.id}`, severity: advice.alert ? 'act' : 'watch',
        title: gone ? l(`${name.nl} is op`, `${name.en} is out of stock`) : l(`${name.nl} raakt op`, `${name.en} is running out`),
        body: l(
          (gone ? `Niets meer op voorraad.${coming.nl} Je verkoopt er ongeveer ${perWeek.nl} per week.`
            : `Nog ${left.nl} op voorraad.${coming.nl} Je verkoopt er ongeveer ${perWeek.nl} per week, dus rond ${empty.nl} is het op.`)
            + ` Leveren duurt ${lead.nl}: bestel uiterlijk ${by.nl}. Advies: ${order.nl} bestellen (ongeveer ${c.money(worth).nl}).`,
          (gone ? `Nothing left in stock.${coming.en} You sell about ${perWeek.en} a week.`
            : `${left.en} left in stock.${coming.en} You sell about ${perWeek.en} a week, so it runs out around ${empty.en}.`)
            + ` Delivery takes ${lead.en}: order by ${by.en}. Suggested order: ${order.en} (about ${c.money(worth).en}).`),
        amount_cents: worth, due: advice.order_by_date,
        figures: [terms.on_hand, terms.daily_demand, advice.explain.suggested.result],
        why: advice.explain.suggested,
        action: { label: l('Bestelling klaarzetten', 'Prepare the order'), href: `/purchases?tab=reorder&item=${item.id}` },
      } })
    }
    if (status.status !== 'ok' && item.stock_value_cents >= c.floor) {
      const quiet = status.days_since_sale ?? status.days_since_receipt
      const still = quiet > 90 // otherwise it sells, but there is far more than it sells
      const cover = days(advice.days_of_cover ?? 0)
      const tValue = term('stock_value', 'Waarde op voorraad', 'Value in stock', item.stock_value_cents, 'cents')
      const tQuiet = term('days_quiet', status.days_since_sale == null ? 'Dagen op voorraad, nooit verkocht' : 'Dagen sinds de laatste verkoop', status.days_since_sale == null ? 'Days in stock, never sold' : 'Days since the last sale', quiet, 'days')
      const tCover = term('days_of_cover', 'Dagen voorraad bij de huidige verkoop', 'Days of stock at the current sales', advice.days_of_cover ?? 0, 'days')
      const tHand = term('on_hand', 'Voorraad nu', 'In stock now', item.on_hand_milli, 'milli')
      const tCost = term('unit_cost', 'Gemiddelde inkoopprijs', 'Average purchase price', mulDiv(item.stock_value_cents, QTY_SCALE, item.on_hand_milli), 'cents')
      out.push({
        key: `slow-stock:${item.id}`, severity: still ? 'watch' : 'info', // money that lies still is worth a look; merely a lot of stock is not
        title: still ? l(`${name.nl} ligt stil`, `${name.en} is not selling`) : l(`Veel voorraad van ${name.nl}`, `A lot of ${name.en} in stock`),
        body: still
          ? l(`Er ligt ${left.nl} op voorraad, samen ${value.nl} waard, en er is al ${days(quiet).nl} niets van verkocht. Overweeg een actie om het geld vrij te maken.`,
              `${left.en} in stock, worth ${value.en}, and none of it sold for ${days(quiet).en}. Consider a promotion to free up the money.`)
          : l(`Er ligt ${left.nl} op voorraad, samen ${value.nl} waard. Bij de huidige verkoop is dat genoeg voor ${cover.nl}. Bestel voorlopig niet bij.`,
              `${left.en} in stock, worth ${value.en}. At the current sales that lasts ${cover.en}. No need to reorder for now.`),
        amount_cents: item.stock_value_cents,
        figures: [tValue, still ? tQuiet : tCover],
        why: still
          ? why('stock_value', tValue.label, 'on_hand * unit_cost', [tHand, tCost], tValue)
          : why('days_of_cover', l('Hoe lang de voorraad meegaat', 'How long the stock lasts'), 'on_hand / daily_demand', [tHand, term('daily_demand', 'Verwachte vraag per dag', 'Expected demand per day', demand.daily_milli, 'milli_per_day')], tCover),
        action: { label: VIEW_PRODUCT, href: `/inventory/${item.id}` },
      })
    }
    return out
  })
  if (runs.length <= 2) return [...runs.map((r) => r.i), ...rest]

  // many products running out at once are one job (one round of ordering), and must not crowd out the other news
  // shortcut: the group has one key, so hiding a single 'stockout:<id>' has no effect while more than two products run out
  runs.sort((a, b) => (a.i.due! < b.i.due! ? -1 : a.i.due! > b.i.due! ? 1 : b.i.amount_cents - a.i.amount_cents))
  const more = runs.length - 5
  const names = (lang: 'nl' | 'en') => runs.slice(0, 5).map((r) => r.name[lang]).join(', ')
    + (more > 0 ? (lang === 'nl' ? ` en nog ${more} ${more === 1 ? 'ander' : 'andere'}` : ` and ${more} more`) : '')
  const terms = runs.map((r) => term(`item_${r.id}`, r.name.nl, r.name.en, r.i.amount_cents, 'cents'))
  const tTotal = term('total', 'Samen te bestellen', 'To order in total', runs.reduce((s, r) => s + r.i.amount_cents, 0), 'cents')
  const [by, total] = [day(runs[0].i.due!), c.money(tTotal.value)]
  return [{
    key: 'stockouts', severity: runs.some((r) => r.i.severity === 'act') ? 'act' : 'watch',
    title: l(`${runs.length} producten raken op`, `${runs.length} products are running out`),
    body: l(`Deze producten zijn bijna of helemaal op: ${names('nl')}. De eerste moet uiterlijk ${by.nl} besteld zijn. Advies: samen voor ongeveer ${total.nl} bestellen.`,
      `These products are nearly or completely out: ${names('en')}. The first has to be ordered by ${by.en}. Suggested orders: about ${total.en} in total.`),
    amount_cents: tTotal.value, due: runs[0].i.due,
    figures: [term('products', 'Producten die opraken', 'Products running out', runs.length, 'count'), tTotal],
    why: why('total', tTotal.label, terms.map((t) => t.key).join(' + '), terms, tTotal),
    action: { label: l('Bestellingen klaarzetten', 'Prepare the orders'), href: '/purchases?tab=reorder' },
  }, ...rest]
}

// ------------------------------------------------------------------ tax

function periodLabel(from: ISODate, to: ISODate): L10n {
  const [year, months] = [from.slice(0, 4), monthsBetween(from, to).length]
  if (months === 1) return both((loc) => `${monthName(monthKey(from))[loc === 'nl-NL' ? 'nl' : 'en']} ${year}`)
  const quarter = (Number(from.slice(5, 7)) + 2) / 3
  return months === 3 ? l(`${quarter}e kwartaal ${year}`, `Q${quarter} ${year}`) : l(year, year)
}

const card = (o: TaxObligation, now: ISODate): TaxCard => ({ ...o, label: periodLabel(o.from, o.to), days_left: daysBetween(now, o.due_date) })

/** The first thing still to do for the tax office: a period to file, a filed return to pay, else the running period. Null when all is done. */
export function taxDue(db: DB): TaxCard | null {
  const o = upcomingTaxObligations(db).find((o) => o.status !== 'filed' || o.amount_cents > 0)
  return o ? card(o, today()) : null
}

function tax(c: Ctx): Insight[] {
  return upcomingTaxObligations(c.db).filter((o) => o.status === 'open' || (o.status === 'filed' && o.amount_cents > 0)).map((o): Insight => {
    const t = card(o, c.now)
    const filed = o.status === 'filed'
    const [amount, due, left] = [c.money(Math.abs(o.amount_cents)), day(o.due_date), days(Math.abs(t.days_left))]
    const late = t.days_left < 0
    const owe = o.amount_cents >= 0 ? l(`je moet ${amount.nl} betalen`, `you have ${amount.en} to pay`) : l(`je krijgt ${amount.nl} terug`, `you get ${amount.en} back`)
    const tAmount = term('amount', o.amount_cents >= 0 ? 'Te betalen btw volgens je boekhouding' : 'Terug te vragen btw volgens je boekhouding', o.amount_cents >= 0 ? 'VAT to pay according to your books' : 'VAT to reclaim according to your books', Math.abs(o.amount_cents), 'cents')
    const tLeft = term('days_left', late ? 'Dagen te laat' : 'Dagen tot de uiterste datum', late ? 'Days late' : 'Days until the due date', Math.abs(t.days_left), 'days')
    const cents = (key: string, nl: string, en: string, value: number) => term(key, nl, en, value, 'cents')
    let formula: Formula
    if (filed) {
      const { payable_cents } = listTaxReturns(c.db).find((r) => r.to === o.to)!
      formula = why('amount', tAmount.label, 'filed - paid', [cents('filed', 'Bedrag van de aangifte', 'Amount of the return', payable_cents), cents('paid', 'Al betaald', 'Already paid', payable_cents - o.amount_cents)], tAmount)
    } else {
      // the tax as it is tagged in the ledger; the return itself is rounded to whole euros per box
      const { due, back } = get<{ due: number; back: number }>(c.db,
        `SELECT COALESCE(-SUM(CASE tax_kind WHEN 'tax' THEN amount_cents END), 0) AS due, COALESCE(SUM(CASE tax_kind WHEN 'deduct' THEN amount_cents END), 0) AS back
           FROM gl WHERE tax_kind IN ('tax', 'deduct') AND date BETWEEN ? AND ?`, o.from, o.to)!
      const tDue = cents('tax_on_sales', 'Btw over je verkopen en naar jou verlegde btw', 'VAT on your sales and VAT shifted to you', due)
      const tBack = cents('tax_on_purchases', 'Btw die je terugvraagt', 'VAT you reclaim', back)
      const rounding = (rest: number) => cents('rounding', "Afronding op hele euro's", 'Rounding to whole euros', rest)
      formula = o.amount_cents >= 0
        ? why('amount', tAmount.label, 'tax_on_sales - tax_on_purchases + rounding', [tDue, tBack, rounding(o.amount_cents - (due - back))], tAmount)
        : why('amount', tAmount.label, 'tax_on_purchases - tax_on_sales + rounding', [tBack, tDue, rounding(-o.amount_cents - (back - due))], tAmount)
    }
    return {
      key: `${filed ? 'tax-pay' : 'tax'}:${o.to}`, severity: t.days_left <= 14 ? 'act' : 'watch',
      title: filed ? l(`Btw ${t.label.nl} betalen`, `Pay the VAT for ${t.label.en}`) : l(`Btw-aangifte ${t.label.nl} indienen`, `File the VAT return for ${t.label.en}`),
      body: filed
        ? late ? l(`De aangifte is ingediend. Betaal ${amount.nl} zo snel mogelijk: de uiterste datum was ${due.nl} (${left.nl} geleden).`, `The return is filed. Pay ${amount.en} as soon as you can: it was due on ${due.en} (${left.en} ago).`)
          : l(`De aangifte is ingediend. Betaal ${amount.nl} uiterlijk ${due.nl} (nog ${left.nl}).`, `The return is filed. Pay ${amount.en} by ${due.en} (${left.en} left).`)
        : late ? l(`Btw ${t.label.nl}: ${owe.nl}. De aangifte had op ${due.nl} binnen moeten zijn (${left.nl} geleden). Dien hem zo snel mogelijk in.`, `VAT ${t.label.en}: ${owe.en}. The return was due on ${due.en} (${left.en} ago). File it as soon as you can.`)
          : l(`Btw ${t.label.nl}: ${owe.nl}. Dien de aangifte uiterlijk ${due.nl} in (nog ${left.nl}).`, `VAT ${t.label.en}: ${owe.en}. File the return by ${due.en} (${left.en} left).`),
      amount_cents: Math.abs(o.amount_cents), due: o.due_date,
      figures: [tAmount, tLeft],
      why: formula,
      action: { label: filed ? l('Bekijk aangifte', 'View the return') : l('Aangifte controleren', 'Review the return'), href: '/tax' },
    }
  })
}

function profitTax(c: Ctx): Insight[] {
  const pack = packOf(c.db)
  if (!pack.corporateTax) return []
  const year = profitAndLoss(c.db, startOfYear(c.now), c.now)
  const profit = year.net_result_cents + year.groups.tax // before the tax that is already in the books
  const estimate = pack.corporateTax(profit, getCompany(c.db).legal_form) - year.groups.tax
  if (estimate < c.floor) return []
  const tProfit = term('profit', 'Winst dit jaar tot nu toe', 'Profit this year so far', profit, 'cents')
  const tEstimate = term('estimate', 'Geschatte belasting over de winst', 'Estimated tax on profit', estimate, 'cents')
  return [{
    key: `profit-tax:${c.now.slice(0, 4)}`, severity: 'info',
    title: l('Zet geld opzij voor de belasting over je winst', 'Set money aside for the tax on your profit'),
    body: l(`Dit jaar heb je tot nu toe ${c.money(profit).nl} winst gemaakt. Daarover betaal je naar schatting ${c.money(estimate).nl} vennootschapsbelasting. Zet dat bedrag alvast opzij.`,
      `You have made ${c.money(profit).en} profit so far this year. The corporate tax on that is an estimated ${c.money(estimate).en}. Set that amount aside now.`),
    amount_cents: estimate, figures: [tProfit, tEstimate],
    why: why('estimate', tEstimate.label, 'tax_rate(profit) - tax_booked', [tProfit, term('tax_booked', 'Al geboekte belasting', 'Tax already booked', year.groups.tax, 'cents')], tEstimate),
    action: { label: l('Bekijk de prognose', 'View the forecast'), href: '/forecast' },
    drill: { statement: 'pnl', from: startOfYear(c.now), to: c.now },
  }]
}

// ------------------------------------------------------------------ customers

function receivables(c: Ctx): Insight[] {
  const out: Insight[] = []
  const late = listInvoices(c.db, { kind: 'sale', overdue: true })
  const t = c.owed.total
  const overdue = t.total_cents - t.current_cents
  if (late.length && overdue > 0) {
    const oldest = late.reduce((a, b) => (b.due_date < a.due_date ? b : a))
    const age = daysBetween(oldest.due_date, c.now)
    const n = count(late.length, ['factuur is', 'facturen zijn'], ['invoice is', 'invoices are'])
    const tOverdue = term('overdue', 'Te laat', 'Overdue', overdue, 'cents')
    out.push({
      key: 'overdue-receivables', severity: age > 30 ? 'act' : 'watch',
      title: l(`${n.nl} nog niet betaald en over de datum`, `${n.en} unpaid and past the due date`),
      body: l(`Samen wacht je op ${c.money(overdue).nl}. Het langst wacht je op ${oldest.contact_name}: factuur ${oldest.number} is ${days(age).nl} over de datum. Stuur een herinnering.`,
        `Together you are waiting for ${c.money(overdue).en}. The longest wait is ${oldest.contact_name}: invoice ${oldest.number} is ${days(age).en} past its due date. Send a reminder.`),
      amount_cents: overdue,
      figures: [tOverdue, term('invoices', 'Facturen over de datum', 'Invoices past the due date', late.length, 'count'), term('oldest', 'Langste wachttijd', 'Longest wait', age, 'days')],
      why: why('overdue', l('Te laat, naar ouderdom', 'Overdue, by age'), 'days_1_30 + days_31_60 + days_61_90 + days_90_plus', [
        term('days_1_30', '1 tot 30 dagen te laat', '1 to 30 days late', t.days_1_30_cents, 'cents'), term('days_31_60', '31 tot 60 dagen te laat', '31 to 60 days late', t.days_31_60_cents, 'cents'),
        term('days_61_90', '61 tot 90 dagen te laat', '61 to 90 days late', t.days_61_90_cents, 'cents'), term('days_90_plus', 'Meer dan 90 dagen te laat', 'More than 90 days late', t.days_90_plus_cents, 'cents'),
      ], tOverdue),
      action: { label: l('Bekijk deze facturen', 'View these invoices'), href: '/sales?filter=overdue' },
    })
  }

  const lateness = new Map<number, number[]>()
  for (const p of paidSales(c.db)) lateness.set(p.contact_id, [...(lateness.get(p.contact_id) ?? []), daysBetween(p.due_date, p.paid_on)])
  for (const contact of c.owed.contacts) {
    const f = slowPayerDrift(lateness.get(contact.contact_id) ?? [], Math.max(contact.total_cents, 0), Math.max(t.total_cents, 0))
    if (!f) continue
    const around = (n: number) => (n > 0 ? l(`${days(n).nl} na de vervaldatum`, `${days(n).en} after the due date`) : n < 0 ? l(`${days(-n).nl} voor de vervaldatum`, `${days(-n).en} before the due date`) : l('op de vervaldatum', 'on the due date'))
    const [recent, before, open] = [around(f.recent_days), around(f.before_days), c.money(f.open_cents)]
    const tRecent = term('recent', 'Laatste 3 facturen: dagen na de vervaldatum', 'Last 3 invoices: days after the due date', Math.round(f.recent_days), 'days')
    const tBefore = term('before', 'De facturen daarvoor', 'The invoices before those', Math.round(f.before_days), 'days')
    const tDrift = term('drift', 'Dagen later dan vroeger', 'Days later than before', Math.round(f.drift_days), 'days')
    out.push({
      key: `slow-payer:${contact.contact_id}`, severity: 'watch',
      title: l(`${contact.contact_name} betaalt later dan vroeger`, `${contact.contact_name} is paying later than before`),
      body: l(`De laatste drie facturen werden ${recent.nl} betaald; eerder was dat ${before.nl}. Er staat nog ${open.nl} open. Neem contact op voordat het oploopt.`,
        `The last three invoices were paid ${recent.en}; before that it was ${before.en}. ${open.en} is still open. Get in touch before it grows.`),
      amount_cents: f.open_cents,
      figures: [tDrift, term('open', 'Staat nog open', 'Still open', f.open_cents, 'cents')],
      why: why('drift', tDrift.label, 'recent - before', [tRecent, tBefore], tDrift),
      action: { label: l('Bekijk klant', 'View customer'), href: `/contacts/${contact.contact_id}` },
    })
  }
  return out
}

// ------------------------------------------------------------------ products

function margins(c: Ctx): Insight[] {
  const thisMonth = startOfMonth(c.now)
  const months = [-4, -3, -2, -1].map((i) => monthKey(addMonths(thisMonth, i))) // closed months only
  const from = `${months[0]}-01`
  const sums = (sql: string) => new Map(all<{ item_id: number; month: string; cents: number }>(c.db, sql, from, thisMonth).map((r) => [`${r.item_id}|${r.month}`, r.cents]))
  const revenue = sums(`SELECT item_id, substr(date, 1, 7) AS month, -SUM(amount_cents) AS cents FROM gl
     WHERE item_id IS NOT NULL AND account_type = 'revenue' AND date >= ? AND date < ? GROUP BY item_id, month`)
  const cost = sums(`SELECT item_id, substr(date, 1, 7) AS month, -SUM(value_cents) AS cents FROM stock_moves
     WHERE reason IN ('sale', 'sale_return') AND date >= ? AND date < ? GROUP BY item_id, month`)

  return c.advice.flatMap(({ item }): Insight[] => {
    const f = marginShift(months.map((m) => ({ revenue_cents: revenue.get(`${item.id}|${m}`) ?? 0, cost_cents: cost.get(`${item.id}|${m}`) ?? 0 })))
    if (!f || -f.impact_cents < c.floor) return [] // a better margin needs no action
    const [month, name] = [monthName(months[3]), l(item.name_nl, item.name_en)]
    const kept = mulDiv(f.margin_bp, f.revenue_cents, 10_000)
    const tImpact = term('impact', 'Minder overgehouden in een maand', 'Less kept in a month', -f.impact_cents, 'cents')
    return [{
      key: `margin:${item.id}`, severity: 'watch',
      title: l(`Je houdt minder over aan ${name.nl}`, `You keep less on ${name.en}`),
      body: l(`In ${month.nl} hield je ${c.money(kept).nl} over van ${c.money(f.revenue_cents).nl} omzet: ${pct(f.margin_bp).nl}. In de drie maanden ervoor was dat ${pct(f.usual_margin_bp).nl}. Dat scheelt ${c.money(-f.impact_cents).nl} in een maand. Kijk naar je inkoopprijs en je verkoopprijs.`,
        `In ${month.en} you kept ${c.money(kept).en} of ${c.money(f.revenue_cents).en} revenue: ${pct(f.margin_bp).en}. In the three months before it was ${pct(f.usual_margin_bp).en}. That is ${c.money(-f.impact_cents).en} less in a month. Check your purchase price and your sales price.`),
      amount_cents: -f.impact_cents,
      figures: [tImpact, term('margin', 'Marge deze maand', 'Margin this month', f.margin_bp, 'bp'), term('usual_margin', 'Marge de drie maanden ervoor', 'Margin in the three months before', f.usual_margin_bp, 'bp')],
      why: why('impact', tImpact.label, '(usual_margin - margin) * revenue',
        [term('usual_margin', 'Marge de drie maanden ervoor', 'Margin in the three months before', f.usual_margin_bp, 'bp'), term('margin', `Marge in ${month.nl}`, `Margin in ${month.en}`, f.margin_bp, 'bp'), term('revenue', `Omzet in ${month.nl}`, `Revenue in ${month.en}`, f.revenue_cents, 'cents')], tImpact),
      action: { label: VIEW_PRODUCT, href: `/inventory/${item.id}` },
      drill: { item_id: item.id, from: `${months[3]}-01`, to: endOfMonth(`${months[3]}-01`) },
    }]
  })
}

function prices(c: Ctx): Insight[] {
  const lines = all<{ supplier: number; supplier_name: string; item: number; name_nl: string; name_en: string; unit: Item['unit']; date: ISODate; net_fc: number; qty_milli: number; fx_rate_micro: number }>(c.db,
    `SELECT i.contact_id AS supplier, c.name AS supplier_name, l.item_id AS item, t.name_nl, t.name_en, t.unit, i.issue_date AS date, l.net_fc, l.qty_milli, i.fx_rate_micro
       FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN contacts c ON c.id = i.contact_id JOIN items t ON t.id = l.item_id
      WHERE i.kind = 'purchase' AND i.status = 'posted' AND l.qty_milli > 0 ORDER BY i.issue_date, i.id, l.line_no`)
    .map((r) => ({ ...r, unit_price_cents: mulDiv(toBase(r.net_fc, r.fx_rate_micro), QTY_SCALE, r.qty_milli) }))
  return priceIncreases(lines).filter((f) => daysBetween(f.date, c.now) <= 60).map((f): Insight => {
    const line = lines.find((r) => r.supplier === f.supplier && r.item === f.item)!
    const [now, was, extra, per, yearly] = [c.money(f.unit_price_cents), c.money(f.usual_price_cents), c.money(f.impact_cents), UNITS[line.unit], qty(f.yearly_qty_milli, line.unit)]
    const tImpact = term('impact', 'Extra kosten per jaar', 'Extra cost per year', f.impact_cents, 'cents')
    const tNow = term('unit_price', 'Prijs nu', 'Price now', f.unit_price_cents, 'cents')
    const tWas = term('usual_price', 'Prijs eerder', 'Price before', f.usual_price_cents, 'cents')
    return {
      key: `price:${f.supplier}:${f.item}`, severity: 'watch',
      title: l(`${line.supplier_name} rekent meer voor ${line.name_nl}`, `${line.supplier_name} charges more for ${line.name_en}`),
      body: l(`Sinds ${day(f.date).nl} betaal je ${now.nl} per ${per.nl[0]}; eerder was dat ${was.nl}. Bij wat je in een jaar inkoopt (${yearly.nl}) kost dat ${extra.nl} extra. Kijk of je verkoopprijs nog klopt.`,
        `Since ${day(f.date).en} you pay ${now.en} per ${per.en[0]}; before it was ${was.en}. On what you buy in a year (${yearly.en}) that costs ${extra.en} more. Check whether your sales price still fits.`),
      amount_cents: f.impact_cents, figures: [tImpact, tNow, tWas],
      why: why('impact', tImpact.label, '(unit_price - usual_price) * yearly_qty', [tNow, tWas, term('yearly_qty', 'Ingekocht in een jaar', 'Bought in a year', f.yearly_qty_milli, 'milli')], tImpact),
      action: { label: VIEW_PRODUCT, href: `/inventory/${f.item}` },
    }
  })
}

// ------------------------------------------------------------------ costs

interface Cost { id: string; src: 'bill' | 'bank'; ref: number; party: string; name: string; date: ISODate; number: string; gross_cents: number; po: number | null; goods: number }

/** What the business was charged: posted bills, and bank lines booked straight on a cost account. Oldest first. */
function costs(db: DB): Cost[] {
  return all<Omit<Cost, 'id'>>(db,
    `SELECT 'bill' AS src, i.id AS ref, 'contact:' || i.contact_id AS party, c.name, i.issue_date AS date, COALESCE(i.external_ref, i.number, '') AS number, i.gross_cents, i.po_id AS po,
            -- goods bought to sell again, or anything ordered with a purchase order: the owner chose that amount
            (i.po_id IS NOT NULL OR EXISTS (SELECT 1 FROM invoice_lines il JOIN items it ON it.id = il.item_id WHERE il.invoice_id = i.id AND it.kind = 'stock')) AS goods
       FROM invoices i JOIN contacts c ON c.id = i.contact_id
      WHERE i.kind = 'purchase' AND i.status = 'posted' AND i.gross_cents > 0 AND i.credit_of_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM invoices n WHERE n.credit_of_id = i.id)
     UNION ALL
     SELECT 'bank', b.id, 'bank:' || COALESCE(b.counterparty_iban, b.counterparty_name), COALESCE(b.counterparty_name, b.counterparty_iban), b.date, '', -b.amount_cents, NULL, 0
       FROM bank_transactions b
      WHERE b.status = 'reconciled' AND b.amount_cents < 0 AND COALESCE(b.counterparty_iban, b.counterparty_name) IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.bank_tx_id = b.id)
        AND EXISTS (SELECT 1 FROM gl g WHERE g.entry_id = b.journal_entry_id AND g.account_type = 'expense')
      ORDER BY date, ref`).map((r) => ({ ...r, id: `${r.src}:${r.ref}` }))
}

function bills(c: Ctx): Insight[] {
  const list = costs(c.db)
  const byId = new Map(list.map((b) => [b.id, b]))
  const series = detectRecurring(list.map((b) => ({ date: b.date, amount_cents: b.gross_cents, key: b.party })), c.now)
  const recurring = new Set(series.map((s) => s.key))
  const asBill = (b: Cost) => ({ id: b.id, supplier: b.party, date: b.date, number: b.number, gross_cents: b.gross_cents, recurring: recurring.has(b.party) })
  const out: Insight[] = []

  for (const f of duplicateInvoices(list.filter((b) => b.src === 'bill').map(asBill))) {
    const [b, first] = [byId.get(String(f.id))!, byId.get(String(f.duplicate_of))!]
    if (daysBetween(b.date, c.now) > 90) continue
    // two bills that each answer a purchase order of their own are a repeat order, not one bill sent twice
    if (f.tier === 'medium' && b.po != null && first.po != null && b.po !== first.po) continue
    const reason = f.tier === 'block' ? l('het factuurnummer is hetzelfde', 'the invoice number is the same')
      : f.tier === 'high' ? l('het bedrag is hetzelfde en het nummer bijna', 'the amount is the same and the number nearly')
      : l(`het bedrag is hetzelfde en er zit ${days(f.days_apart).nl} tussen`, `the amount is the same and they are ${days(f.days_apart).en} apart`)
    const tGross = term('gross', 'Bedrag van de factuur', 'Amount of the bill', b.gross_cents, 'cents')
    const tApart = term('days_apart', 'Dagen tussen de twee facturen', 'Days between the two bills', f.days_apart, 'days')
    const tNumber = term('number_distance', 'Tekens verschil in het factuurnummer', 'Characters that differ in the invoice number', f.number_distance, 'count')
    out.push({
      key: `duplicate:${b.ref}`, severity: f.tier === 'medium' ? 'watch' : 'act',
      title: l(`Mogelijk dubbele factuur van ${b.name}`, `Possible duplicate bill from ${b.name}`),
      body: l(`Factuur ${b.number} van ${day(b.date).nl} (${c.money(b.gross_cents).nl}) lijkt op factuur ${first.number} van ${day(first.date).nl}: ${reason.nl}. Controleer dat je hem niet twee keer betaalt.`,
        `Bill ${b.number} of ${day(b.date).en} (${c.money(b.gross_cents).en}) looks like bill ${first.number} of ${day(first.date).en}: ${reason.en}. Make sure you do not pay it twice.`),
      amount_cents: b.gross_cents, figures: [tGross, tApart, tNumber],
      why: why('gross', l('Wat je dubbel zou betalen', 'What you would pay twice'), 'gross', [tGross], tGross),
      action: { label: VIEW_BILL, href: `/purchases/${b.ref}` },
    })
  }

  // a bill that comes every month or less often; a weekly delivery that skips a week is no news
  for (const f of missingRecurring(series.filter((s) => s.key.startsWith('contact:') && CADENCES[s.cadence].months > 0), c.now)) {
    const last = list.findLast((b) => b.party === f.key)!
    const contactId = f.key.slice('contact:'.length)
    const tAmount = term('amount', 'Gebruikelijk bedrag', 'Usual amount', Math.abs(f.amount_cents), 'cents')
    const tLate = term('days_late', 'Dagen sinds de verwachte datum', 'Days since the expected date', f.days_late, 'days')
    const recent = series.find((x) => x.key === f.key)!.amounts_cents.slice(-3).map((a, i) => term(`bill_${i + 1}`, 'Eerdere factuur', 'Earlier bill', Math.abs(a), 'cents'))
    out.push({
      key: `missing:${contactId}`, severity: 'watch',
      title: l(`Nog geen factuur van ${last.name}`, `No bill from ${last.name} yet`),
      body: l(`Van ${last.name} krijg je ${EVERY[f.cadence].nl} een factuur van ongeveer ${c.money(Math.abs(f.amount_cents)).nl}. De volgende hoorde er rond ${day(f.expected_date).nl} te zijn, ${days(f.days_late).nl} geleden. Vraag hem op, anders mis je deze kosten in je cijfers.`,
        `${last.name} sends you a bill of about ${c.money(Math.abs(f.amount_cents)).en} ${EVERY[f.cadence].en}. The next one was expected around ${day(f.expected_date).en}, ${days(f.days_late).en} ago. Ask for it, or these costs are missing from your figures.`),
      amount_cents: Math.abs(f.amount_cents), figures: [tAmount, tLate],
      why: why('amount', tAmount.label, `median(${recent.map((t) => t.key).join(', ')})`, recent, tAmount),
      action: { label: l('Factuur invoeren', 'Enter the bill'), href: `/purchases/new?contact=${contactId}` },
    })
  }

  // a bigger stock purchase than usual is a decision, not a cost that ran away
  for (const f of unusualAmounts(list.filter((b) => !b.goods).map(asBill), c.floor)) {
    if (f.difference_cents <= 0 || daysBetween(f.date, c.now) > 30) continue // paying less than usual needs no action
    const b = byId.get(String(f.id))!
    const tDiff = term('difference', 'Meer dan gebruikelijk', 'More than usual', f.difference_cents, 'cents')
    const tAmount = term('amount', 'Dit bedrag', 'This amount', f.amount_cents, 'cents')
    const tUsual = term('usual', `Gebruikelijk bedrag (${f.n} eerdere keren)`, `Usual amount (${f.n} earlier times)`, f.usual_cents, 'cents')
    out.push({
      key: `unusual:${b.id}`, severity: 'watch',
      title: l(`Ongewoon hoog bedrag van ${b.name}`, `Unusually high amount from ${b.name}`),
      body: l(`${b.src === 'bill' ? `De factuur van ${day(b.date).nl} is` : `Op ${day(b.date).nl} ging er`} ${c.money(f.amount_cents).nl}${b.src === 'bill' ? '' : ' van je rekening'}. Normaal is dat rond ${c.money(f.usual_cents).nl}: ${c.money(f.difference_cents).nl} meer dan je gewend bent. Kijk of het klopt.`,
        `${b.src === 'bill' ? `The bill of ${day(b.date).en} is` : `On ${day(b.date).en} your account was charged`} ${c.money(f.amount_cents).en}. It is usually around ${c.money(f.usual_cents).en}: ${c.money(f.difference_cents).en} more than you are used to. Check that it is right.`),
      amount_cents: f.difference_cents, figures: [tDiff, tAmount, tUsual],
      why: why('difference', tDiff.label, 'amount - usual', [tAmount, tUsual], tDiff),
      action: b.src === 'bill' ? { label: VIEW_BILL, href: `/purchases/${b.ref}` } : { label: l('Bekijk bankregel', 'View bank line'), href: `/bank?tx=${b.ref}` },
    })
  }
  return out
}

// ------------------------------------------------------------------ cash

/** The balance heading below zero, or below one month of average operating costs, within the 12 months of the forecast. */
function cash(c: Ctx): Insight[] {
  const input = cashForecastInput(c.db, c.now)
  const f = buildCashForecast(input)
  const year = input.history.slice(-12)
  const buffer = Math.max(0, Math.round(year.reduce((s, m) => s + m.operating_costs_cents, 0) / Math.max(1, year.length)))
  const low = f.minBalance.cents
  if (!f.zeroDate && low >= buffer) return []
  const when = f.zeroDate ?? f.minBalance.date
  // shortcut: the driver is summed over whole months up to and including the month of the dip; sum the forecast's daily events when the day matters
  const months = f.months.filter((b) => b.from <= when)
  const [driver, spent] = OUTFLOWS.map((cat) => [cat, months.reduce((s, b) => s + b.outflows[cat].known_cents + b.outflows[cat].projected_cents, 0)] as const).reduce((x, y) => (y[1] > x[1] ? y : x))
  const [label, lowest] = [CATEGORY_LABELS[driver], day(f.minBalance.date)]
  const main = spent > 0 ? l(` Grootste uitgave tot dan: ${label.nl} (${c.money(spent).nl}).`, ` Largest expense until then: ${label.en} (${c.money(spent).en}).`) : l('', '')
  const tBuffer = term('buffer', 'Een maand aan bedrijfskosten (gemiddelde)', 'One month of operating costs (average)', buffer, 'cents')
  return [{
    // a shortfall more than a quarter away is a forecast, not yet a fire
    key: 'cash-dip', severity: f.zeroDate && daysBetween(c.now, f.zeroDate) <= 91 ? 'act' : 'watch',
    title: f.zeroDate ? l('Je banksaldo komt onder nul', 'Your bank balance is heading below zero') : l('Je banksaldo wordt krap', 'Your bank balance is getting tight'),
    body: l((f.zeroDate ? `Rond ${day(when).nl} komt je banksaldo naar verwachting onder nul. Het tekort loopt op tot ${c.money(-low).nl} rond ${lowest.nl}.`
      : `Rond ${day(when).nl} staat er naar verwachting nog ${c.money(low).nl} op je rekening. Dat is minder dan een maand aan bedrijfskosten (${c.money(buffer).nl}).`)
      + `${main.nl} Bekijk de prognose om te zien wat je kunt doen.`,
    (f.zeroDate ? `Around ${day(when).en} your bank balance is expected to drop below zero. The shortfall grows to ${c.money(-low).en} around ${lowest.en}.`
      : `Around ${day(when).en} you are expected to have ${c.money(low).en} left in your account. That is less than one month of operating costs (${c.money(buffer).en}).`)
      + `${main.en} Open the forecast to see what you can do.`),
    amount_cents: (f.zeroDate ? 0 : buffer) - low, due: when,
    figures: [f.explain.minBalance.result, tBuffer],
    why: f.explain.minBalance,
    action: { label: l('Bekijk de prognose', 'View the forecast'), href: '/forecast' },
  }]
}

// ------------------------------------------------------------------ the list

const DETECTORS = [stock, tax, profitTax, receivables, margins, prices, bills, cash]
const RANK = { act: 0, watch: 1, info: 2 }

/**
 * What deserves the owner's attention now, most urgent and most money first. Dismissed insights stay out until their date.
 * A cut list holds at most two of a kind (the key up to its first colon), so one busy detector cannot crowd out the
 * rest; `limit` Infinity gives everything. Reads only. Pass `advice` when the caller already has it (it is the costly part).
 */
export function insights(db: DB, limit = 8, advice: StockAdvice[] = stockAdvice(db)): Insight[] {
  const now = today()
  const currency = getCompany(db).base_currency
  const year = profitAndLoss(db, addMonths(startOfMonth(now), -11), now)
  const c: Ctx = {
    db, now, money: (cents) => both((loc) => formatMoney(cents, currency, loc)),
    floor: materiality(Math.round(year.revenue_cents / Math.max(1, year.months.filter((m) => m.revenue_cents !== 0).length))),
    owed: agedItems(db, 'sale', now), advice,
  }
  const hidden = new Set(all<{ key: string }>(db, 'SELECT key FROM insight_state WHERE dismissed_until > ?', now).map((r) => r.key))
  const list = DETECTORS.flatMap((detect) => detect(c)).filter((i) => !hidden.has(i.key))
    .sort((a, b) => RANK[a.severity] - RANK[b.severity] || b.amount_cents - a.amount_cents || (a.key < b.key ? -1 : 1))
  if (limit === Infinity) return list
  const seen: Record<string, number> = {}
  return list.filter((i) => (seen[i.key.split(':')[0]] = (seen[i.key.split(':')[0]] ?? 0) + 1) <= 2).slice(0, limit)
}

/** Hide an insight until `until` (default: 30 days from today); it comes back on that day if it still holds. */
export function dismissInsight(db: DB, key: string, until: ISODate = addDays(today(), 30)): { key: string; dismissed_until: ISODate } {
  run(db, 'INSERT INTO insight_state(key, dismissed_until) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET dismissed_until = excluded.dismissed_until', key, until)
  return { key, dismissed_until: until }
}

/** Bring a dismissed insight back. */
export function restoreInsight(db: DB, key: string): void {
  run(db, 'DELETE FROM insight_state WHERE key = ?', key)
}
