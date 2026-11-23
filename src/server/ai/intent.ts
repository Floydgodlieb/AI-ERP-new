// A typed command or question -> Intent. With a local model, the model maps the text to a flat JSON intent
// (prompt and schema measured in research/ai.md, extended with navigate, what_if and the margin metric);
// without one, or when the model gives nothing usable, the pattern parser in rules/intent.ts answers.
// The model only names things: amounts, quantities, month offsets and dates are converted in code.
import { z } from 'zod'
import { addDays, addMonths, endOfMonth, endOfQuarter, startOfMonth, startOfQuarter, startOfWeek, type ISODate } from '../../shared/dates'
import { parseAmount, parseQty } from '../../shared/money'
import type { AiSettings } from '../../shared/types'
import { generateJson } from './engine'
import { commandByRules, monthsAhead } from './rules/intent'

const INTENTS = ['create_sales_invoice', 'create_purchase_order', 'record_expense', 'record_payment', 'create_contact', 'adjust_stock', 'query', 'navigate', 'what_if', 'unknown'] as const
const METRICS = ['none', 'revenue', 'expenses', 'profit', 'margin', 'cash_balance', 'cash_runway', 'vat_due', 'receivables', 'payables', 'stock_level'] as const
const GROUP_BYS = ['none', 'customer', 'supplier', 'product', 'account', 'month'] as const
const PERIODS = ['none', 'today', 'this_week', 'this_month', 'last_month', 'this_quarter', 'last_quarter', 'this_year', 'last_year', 'q1', 'q2', 'q3', 'q4', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'full_year', 'yesterday', 'last_week'] as const
const PAGES = ['overview', 'inbox', 'sales', 'purchases', 'inventory', 'bank', 'forecast', 'books', 'tax', 'contacts', 'settings'] as const
export type Period = (typeof PERIODS)[number]

const nint = z.int().nullable()
const nstr = z.string().nullable()

/** What the user asked for, normalised: integer cents, thousandths and basis points. Names are as typed, not yet resolved. */
export const Intent = z.object({
  intent: z.enum(INTENTS),
  contact_name: nstr,
  lines: z.array(z.object({ description: z.string(), qty_milli: z.int(), unit_price_cents: nint })), // invoices, purchase orders, adjust_stock (the new quantity)
  amount_cents: nint, // record_expense, record_payment
  invoice_number: nstr,
  sku: nstr, // product code or name: adjust_stock, and a question about one product
  metric: z.enum(METRICS),
  group_by: z.enum(GROUP_BYS),
  period: z.enum(PERIODS), // resolve with resolvePeriod
  year: nint,
  page: z.enum(PAGES).nullable(), // navigate
  levers: z.object({ // what_if; null = not mentioned
    growth_bp: nint, // revenue change
    payment_delay_days: nint, // customers pay this much later (negative: earlier)
    hire_monthly_cents: nint,
    hire_start_month: nint, // months from the current month, 0-11 (0 = this month)
    one_off_cents: nint,
    one_off_month: nint, // as hire_start_month
  }).nullable(),
})
export type Intent = z.infer<typeof Intent>

/** The dates a period token stands for, as whole periods. Tokens without a year of their own use `year`, else today's year. */
export function resolvePeriod(period: Period, year: number | null, today: ISODate): { from: ISODate; to: ISODate } {
  const thisYear = Number(today.slice(0, 4))
  const month = (d: ISODate) => ({ from: startOfMonth(d), to: endOfMonth(d) })
  const quarter = (d: ISODate) => ({ from: startOfQuarter(d), to: endOfQuarter(d) })
  const wholeYear = (y: number) => ({ from: `${y}-01-01`, to: `${y}-12-31` })
  switch (period) {
    case 'today': return { from: today, to: today }
    case 'yesterday': return { from: addDays(today, -1), to: addDays(today, -1) }
    case 'last_week': return { from: addDays(startOfWeek(today), -7), to: addDays(startOfWeek(today), -1) }
    case 'this_week': return { from: startOfWeek(today), to: addDays(startOfWeek(today), 6) }
    case 'this_month': return month(today)
    case 'last_month': return month(addMonths(startOfMonth(today), -1))
    case 'this_quarter': return quarter(today)
    case 'last_quarter': return quarter(addMonths(startOfQuarter(today), -3))
    case 'this_year': return wholeYear(thisYear)
    case 'last_year': return wholeYear(thisYear - 1)
    case 'q1': case 'q2': case 'q3': case 'q4': {
      // as a named month: without a year it is the latest quarter that has started, so "Q4" asked in January is last year's
      const first = (y: number) => `${y}-${String(Number(period[1]) * 3 - 2).padStart(2, '0')}-01`
      return quarter(first(year ?? (first(thisYear) > today ? thisYear - 1 : thisYear)))
    }
    case 'full_year': case 'none': return wholeYear(year ?? thisYear) // a question without a period is about the year
    default: {
      // a named month (m1..m12): without a year it is the latest one that has started, so "december" asked in November is last year's
      const mm = period.slice(1).padStart(2, '0')
      return month(`${year ?? (`${thisYear}-${mm}` > today.slice(0, 7) ? thisYear - 1 : thisYear)}-${mm}-01`)
    }
  }
}

// ---------------------------------------------------------------- the model

// Keep byte-identical: Ollama caches the evaluated prefix. The research prompt, plus navigate, what_if, margin and the product rule.
const SYSTEM = `You convert one command typed by a user of a bookkeeping/ERP app into JSON. The command is in Dutch or English.
intent:
- create_sales_invoice: bill a customer (factuur maken, factureer, invoice X for ...)
- create_purchase_order: order goods from a supplier (bestel ... bij, order ... from)
- record_expense: the user paid for something (bon, uitgave, getankt, gekocht, I spent)
- record_payment: money received or paid on an existing invoice (betaling boeken, payment received on invoice)
- create_contact: add a customer or supplier
- adjust_stock: correct the stock quantity of a product (voorraad corrigeren)
- query: any question about figures or lists (omzet, revenue, BTW, cash, voorraad, openstaande facturen, how much, which, show)
- navigate: open a page of the app (ga naar, open, go to)
- what_if: a hypothetical about the future, only when the command starts with "wat als", "stel dat", "what if" or "suppose"
- unknown: anything else
Rules:
- Use only what the command says. Never invent names, numbers or prices. Fields that are not mentioned are null, lines is [], metric/group_by/period/page are "none".
- contact_name: the company or person name exactly as written.
- lines: one entry per product or service, for invoices and purchase orders only. quantity and unit_price are numbers with a dot as decimal separator: "2,5 uur à €80" is quantity 2.5, unit_price 80; "à", "at", "each", "per stuk" introduce the unit price.
- amount: a single money amount for record_expense and record_payment: "€1.250,00" is 1250.00, "€45,90" is 45.90.
- adjust_stock: sku is the product code, lines has one entry with the new quantity.
- query: metric is what is asked (omzet=revenue, kosten=expenses, winst=profit, marge=margin, banksaldo=cash_balance, runway/hoe lang kunnen we nog vooruit=cash_runway, BTW/VAT to pay=vat_due, openstaande facturen van klanten/debiteuren/wie moet mij nog betalen=receivables, te betalen aan leveranciers/crediteuren/wat moet ik nog betalen=payables, voorraad/stock/reorder=stock_level). group_by is the "per ..."/"by ..." dimension. period: "Q3"/"derde kwartaal" is q3, "dit kwartaal" is this_quarter, "vorige maand" is last_month, a named month is m1..m12 ("oktober"/"October" is m10), a bare year such as "2025" is full_year with year 2025. year is null unless a year is written.
- query about one product: sku is the product code or name as written ("voorraad espresso bonen" is sku "espresso bonen").
- navigate: page is the page to open (overzicht/home=overview, inbox/voorstellen=inbox, verkoop/facturen=sales, inkoop/inkoopfacturen=purchases, voorraad/producten=inventory, bank=bank, prognose/cashflow=forecast, boekhouding/grootboek=books, btw/VAT=tax, contacten/klanten/leveranciers=contacts, instellingen=settings).
- what_if: growth_pct is the change in revenue in percent ("omzet 10% omhoog" is 10, "20% minder omzet" is -20). payment_delay_days is how many days later customers pay. hire_monthly_cost is the monthly cost of a new employee and hire_start_month the month they start as a number 1-12 ("maart" is 3). one_off_cost is a one-off cost or investment and one_off_month its month as a number 1-12.
Return only JSON.`

const str = { type: 'string' }
const strOrNull = { type: ['string', 'null'] }
const numOrNull = { type: ['number', 'null'] }
const intOrNull = { type: ['integer', 'null'] }
const object = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties) })

const SCHEMA = object({
  intent: { type: 'string', enum: INTENTS },
  contact_name: strOrNull,
  lines: { type: 'array', items: object({ description: str, quantity: { type: 'number' }, unit_price: numOrNull }) },
  amount: numOrNull,
  invoice_number: strOrNull,
  sku: strOrNull,
  metric: { type: 'string', enum: METRICS },
  group_by: { type: 'string', enum: GROUP_BYS },
  period: { type: 'string', enum: PERIODS },
  year: intOrNull,
  page: { type: 'string', enum: ['none', ...PAGES] },
  growth_pct: numOrNull,
  payment_delay_days: intOrNull,
  hire_monthly_cost: numOrNull,
  hire_start_month: intOrNull,
  one_off_cost: numOrNull,
  one_off_month: intOrNull,
})

const nnum = z.number().nullable()
const ModelIntent = z.object({
  intent: z.enum(INTENTS),
  contact_name: nstr,
  lines: z.array(z.object({ description: z.string(), quantity: z.number(), unit_price: nnum })),
  amount: nnum,
  invoice_number: nstr,
  sku: nstr,
  metric: z.enum(METRICS),
  group_by: z.enum(GROUP_BYS),
  period: z.enum(PERIODS),
  year: nint,
  page: z.enum(['none', ...PAGES]),
  growth_pct: nnum,
  payment_delay_days: nint,
  hire_monthly_cost: nnum,
  hire_start_month: nint,
  one_off_cost: nnum,
  one_off_month: nint,
})

async function commandByModel(text: string, settings: AiSettings, today: ISODate): Promise<{ intent: Intent; engine: string } | null> {
  const out = await generateJson({ settings, system: SYSTEM, prompt: text, schema: SCHEMA, parse: ModelIntent, numPredict: 400, timeoutMs: 45_000 })
  if (!out) return null
  const d = out.data
  // A navigate without a page or a what_if without a lever says nothing; the model has been seen to call any "wat is ..." a what_if.
  // The patterns then decide: they know the what-if openers.
  const levers = [d.growth_pct, d.payment_delay_days, d.hire_monthly_cost, d.hire_start_month, d.one_off_cost, d.one_off_month]
  if ((d.intent === 'navigate' && d.page === 'none') || (d.intent === 'what_if' && levers.every((l) => l == null))) return null
  const name = (s: string | null) => s?.trim() || null
  const month = (m: number | null) => (m != null && m >= 1 && m <= 12 ? monthsAhead(m, today) : null)
  return {
    engine: out.engine,
    intent: {
      intent: d.intent,
      contact_name: name(d.contact_name),
      lines: d.lines.flatMap((l) => {
        const qty_milli = parseQty(l.quantity)
        const description = l.description.trim()
        // a stock correction is just a new quantity, which may be zero; any other line needs a quantity and a name
        const usable = qty_milli != null && (d.intent === 'adjust_stock' || (qty_milli !== 0 && description))
        // the model has been seen to copy the "à €80" of its own instructions, and to answer 0: a price that is not one of the numbers in the command is dropped, the price list then decides
        const price = parseAmount(l.unit_price)
        const written = price != null && (text.match(/\d+(?:[.,]\d+)*/g) ?? []).some((n) => parseAmount(n) === Math.abs(price))
        return usable ? [{ description, qty_milli, unit_price_cents: written ? price : null }] : []
      }),
      amount_cents: parseAmount(d.amount),
      invoice_number: name(d.invoice_number),
      sku: name(d.sku),
      metric: d.metric,
      group_by: d.group_by,
      period: d.period,
      year: d.year != null && text.includes(String(d.year)) ? d.year : null, // the model has been seen to take 2025 from its own instructions
      page: d.intent === 'navigate' && d.page !== 'none' ? d.page : null,
      levers: d.intent !== 'what_if' ? null : {
        growth_bp: parseAmount(d.growth_pct), // hundredths of a percent are basis points
        payment_delay_days: d.payment_delay_days,
        hire_monthly_cents: parseAmount(d.hire_monthly_cost),
        hire_start_month: month(d.hire_start_month),
        one_off_cents: parseAmount(d.one_off_cost),
        one_off_month: month(d.one_off_month),
      },
    },
  }
}

/**
 * Understand one command or question. Never throws. engine is 'ollama:<model>' or 'rules'.
 * settings null means rules; so does AI off, a dead daemon, bad output, and a model answer that says nothing (unknown, no page, no lever).
 */
export async function parseCommand(text: string, settings: AiSettings | null, ctx: { today: ISODate }): Promise<{ intent: Intent; engine: string }> {
  const byModel = settings && text.trim() ? await commandByModel(text.trim(), settings, ctx.today) : null
  if (byModel && byModel.intent.intent !== 'unknown') return byModel
  const intent = commandByRules(text, ctx.today)
  return byModel && intent.intent === 'unknown' ? byModel : { intent, engine: 'rules' }
}
