// Pattern parser for the command bar: what Helder understands without a local model. Dutch and English,
// the common forms only; anything else is 'unknown'. Amounts and quantities go through the shared money parsers.
import type { ISODate } from '../../../shared/dates'
import { parseAmount, parseQty } from '../../../shared/money'
import type { Intent } from '../intent'

type Line = Intent['lines'][number]
type Levers = NonNullable<Intent['levers']>

export const blankIntent = (intent: Intent['intent']): Intent => ({
  intent, contact_name: null, lines: [], amount_cents: null, invoice_number: null, sku: null,
  metric: 'none', group_by: 'none', period: 'none', year: null, page: null, levers: null,
})

/** Months from the current month to the next time a calendar month (1-12) comes round; 0 = this month. */
export const monthsAhead = (month: number, today: ISODate): number => (month - Number(today.slice(5, 7)) + 12) % 12

// "85,-" and "12.50." are amounts too
const cents = (s: string) => parseAmount(s.replace(/[.,-]+$/, ''))

// ---------------------------------------------------------------- navigate

const PAGE_WORDS: Record<NonNullable<Intent['page']>, string> = {
  overview: 'overzicht|home|start|dashboard|overview|vandaag|today',
  inbox: 'inbox|postvak|voorstellen|documenten|proposals|documents',
  sales: 'verkoop|verkopen|facturen|verkoopfacturen|sales|invoices',
  purchases: 'inkoop|inkopen|inkoopfacturen|bestellingen|purchases|bills|orders',
  inventory: 'voorraad|producten|artikelen|inventory|stock|products|items',
  bank: 'bank|banking|transacties|transactions',
  forecast: "prognose|forecast|cashflow|cash flow|scenario's|scenarios|vooruitblik",
  books: 'boekhouding|grootboek|boeken|journaal|books|ledger|journal',
  tax: 'btw|btw-aangifte|btw aangifte|aangifte|vat|vat return|tax',
  contacts: 'contacten|klanten|leveranciers|relaties|contacts|customers|suppliers',
  settings: 'instellingen|settings',
}
const PAGE_OF = new Map(Object.entries(PAGE_WORDS).flatMap(([page, words]) => words.split('|').map((w) => [w, page as keyof typeof PAGE_WORDS] as const)))
const NAVIGATE = /^(?:ga (?:terug )?naar|open|naar|toon|go (?:back )?to|show|take me to)\s+(?:de |het |mijn |the |my )?(?:pagina |page )?(.+?)(?: pagina| page| scherm| screen)?$/

// ---------------------------------------------------------------- what if

const MONTH_NAMES = ['januari|january|jan', 'februari|february|feb', 'maart|march|mrt', 'april|apr', 'mei|may', 'juni|june|jun', 'juli|july|jul', 'augustus|august|aug', 'september|sept|sep', 'oktober|october|okt|oct', 'november|nov', 'december|dec']
const MONTHS = MONTH_NAMES.map((names) => new RegExp(`\\b(?:${names})\\b`))
const YEAR_AFTER_MONTH = new RegExp(`\\b(${MONTH_NAMES.join('|')}) 20\\d\\d\\b`)
const NOT_MONEY = /^(?:%|procent|percent|dag|dagen|days?|week|weken|weeks|maand|maanden|months?)$/
const DOWN = /minder|daal|daling|lager|omlaag|krimp|afn[ae]|verlie|kwijt|less|lower|drop|fall|decreas|down|shrink|lose/
const EARLIER = /eerder|sneller|earlier|faster|sooner/

function startMonth(t: string, today: ISODate): number | null {
  const named = MONTHS.findIndex((re) => re.test(t))
  if (named >= 0) return monthsAhead(named + 1, today)
  if (/volgende maand|next month/.test(t)) return 1
  if (/deze maand|this month/.test(t)) return 0
  const rel = /(?:over|in) (\d+) (?:maand|month)/.exec(t)
  return rel && Number(rel[1]) <= 11 ? Number(rel[1]) : null
}

/** The first plain number: not a percentage, a count of days, weeks or months, or a day of the month. */
function firstMoney(t: string): number | null {
  for (const m of t.matchAll(/(\d[\d.,]*)\s*(k\b|duizend|thousand)?\s*(%|[a-z]+)?/g)) {
    if (m[3] && (NOT_MONEY.test(m[3]) || MONTHS.some((re) => re.test(m[3])))) continue
    const c = cents(m[1])
    if (c != null) return m[2] ? c * 1000 : c
  }
  return null
}

// shortcut: one amount per sentence (a hire or a one-off cost, not both) and only the four levers below; price changes,
// supplier terms and losing a customer give a what_if without levers. Upgrade when the forecast screen takes more from a sentence.
function whatIf(t: string, today: ISODate): Levers {
  const pct = /price|prij[sz]/.test(t) ? null : /(-?\d+(?:[.,]\d+)?)\s*(?:%|procent|percent)/.exec(t)
  const growth = pct && cents(pct[1].replace('-', '')) // hundredths of a percent are basis points
  const delay = /leverancier|supplier/.test(t) ? null : /(\d+)\s*(dag|dagen|days?|week|weken|weeks)\s+(later|trager|langzamer|langer|slower|longer|eerder|sneller|earlier|faster|sooner)/.exec(t)
  const hire = /aanne[em]|in dienst|medewerker|werknemer|personeel|\bhir(?:e|ing)\b|employee|staff/.test(t)
  const oneOff = !hire && /invest|eenmalig|aanschaf|\bkoop\b|\bkopen\b|one[- ]off|\bbuy\b|purchase|spend/.test(t)
  const money = hire || oneOff ? firstMoney(t.replace(YEAR_AFTER_MONTH, '$1')) : null // "maart 2027" is not an amount
  const month = hire || oneOff ? startMonth(t, today) : null
  return {
    growth_bp: growth == null ? null : growth * (pct![1].startsWith('-') || DOWN.test(t) ? -1 : 1),
    payment_delay_days: delay ? Number(delay[1]) * (delay[2].startsWith('w') ? 7 : 1) * (EARLIER.test(delay[3]) ? -1 : 1) : null,
    hire_monthly_cents: hire ? money : null,
    hire_start_month: hire ? month : null,
    one_off_cents: oneOff ? money : null,
    one_off_month: oneOff ? month : null,
  }
}

// ---------------------------------------------------------------- invoices and purchase orders

const SALE = /^(?:(?:maak|stuur|create|make|send)\s+(?:een\s+|an?\s+)?(?:nieuwe\s+|new\s+)?(?:factuur|invoice)|nieuwe factuur|new invoice|factuur|factureer|invoice|bill)\s+(?:(?:voor|aan|naar|to|for)\s+)?(.+)$/i
const ORDER = /^(?:bestel|order|purchase)\s+(.+)$/i
const NEXT_LINE = /\s*(?:;|,|\s\+|\s+(?:en|and))\s+(?=\d)/i
// "<n> [x] <what> [à|a|at|@|voor|for <price>]"
const LINE = /^(\d+(?:[.,]\d+)?)\s*(?:[x×*](?=\s)\s*)?(.*?)(?:\s*(?:[àá@]|\b(?:a|at|voor|for)\b)\s*((?:€|euro|eur)?\s*\d[\d.,]*).*)?$/i

const parseLines = (s: string): Line[] =>
  s.split(NEXT_LINE).flatMap((part) => {
    const m = LINE.exec(part.trim())
    const qty = m && parseQty(m[1])
    const description = m?.[2].trim()
    return qty && description ? [{ description, qty_milli: qty, unit_price_cents: m![3] ? cents(m![3]) : null }] : []
  })

// ---------------------------------------------------------------- questions

const METRICS: [Intent['metric'], RegExp][] = [
  ['cash_runway', /runway|hoe ?lang .*(?:vooruit|door|volhouden)|how long .*(?:last|go on|survive|keep going)|how many months/],
  ['vat_due', /\bbtw\b|\bvat\b/],
  ['receivables', /wie moet(?:en)? (?:mij|me|ons) |openstaande (?:verkoop)?(?:facturen|posten)|debiteuren|nog te ontvangen|who (?:still )?owes?|(?:outstanding|unpaid|open) invoices|receivables/],
  ['payables', /crediteuren|nog te betalen|(?:wie|wat) moet(?:en)? (?:ik|we|wij) nog betalen|openstaande inkoopfacturen|(?:outstanding|unpaid|open) bills|payables|what do (?:i|we) (?:still )?owe/],
  ['cash_balance', /banksaldo|\bsaldo\b|bank balance|cash balance|hoeveel geld|how much (?:cash|money)/],
  ['stock_level', /voorraad|\bstock\b|inventory/],
  ['margin', /marge|margin/],
  ['profit', /winst|profit|resultaat/],
  ['revenue', /omzet|revenue|turnover|\bsales\b/],
  ['expenses', /kosten|uitgaven|uitgegeven|expenses|\bcosts?\b|\bspen[dt]\b/],
]
const GROUPS: [Intent['group_by'], RegExp][] = [
  ['customer', /(?:per|by) (?:klant|customer|debiteur)/],
  ['supplier', /(?:per|by) (?:leverancier|supplier|crediteur)/],
  ['product', /(?:per|by) (?:product|artikel|item)/],
  ['account', /(?:per|by) (?:rekening|categorie|kostensoort|account|category)/],
  ['month', /(?:per|by) (?:maand|month)|maandelijks|monthly/],
]
const PERIODS: [Intent['period'], RegExp][] = [
  ['today', /\bvandaag\b|\btoday\b/],
  ['yesterday', /\bgisteren\b|\byesterday\b/],
  ['last_week', /(?:vorige|afgelopen|laatste) week|(?:last|previous) week/],
  ['this_week', /deze week|this week/],
  ['this_month', /deze maand|this month/],
  ['last_month', /(?:vorige|afgelopen|laatste) maand|(?:last|previous) month/],
  ['this_quarter', /(?:dit|huidige?|lopende?) kwartaal|(?:this|current) quarter/],
  ['last_quarter', /(?:vorige?|afgelopen|laatste) kwartaal|(?:last|previous) quarter/],
  ['this_year', /dit jaar|this year|\bytd\b/],
  ['last_year', /(?:vorige?|afgelopen) jaar|(?:last|previous) year/],
]
const ORDINALS = ['eerste|first', 'tweede|second', 'derde|third', 'vierde|fourth'].map((w) => new RegExp(`(?:${w}) (?:kwartaal|quarter)`))
// words around a product name in a stock question
const STOCK_FILLER = /\b(?:hoe ?veel|hebben we|heb ik|is er|zijn er|nog|op voorraad|voorraad(?:niveau)?|van|how (?:much|many)|do we have|is there|are there|in stock|stock(?: level)?|inventory|left|of|the|de|het|wat is|what is)\b/gi

function periodOf(t: string, today: ISODate): Pick<Intent, 'period' | 'year'> {
  const y = /\b(20\d\d)\b/.exec(t)
  const year = y ? Number(y[1]) : null
  const q = /\bq([1-4])\b|\b([1-4])e kwartaal|(?:kwartaal|quarter) ([1-4])\b/.exec(t)
  const nth = q ? Number(q[1] ?? q[2] ?? q[3]) : ORDINALS.findIndex((re) => re.test(t)) + 1
  const month = MONTHS.findIndex((re) => re.test(t)) + 1
  const named = (nth ? `q${nth}` : month ? `m${month}` : null) as Intent['period'] | null
  const relative = PERIODS.find(([, re]) => re.test(t))?.[0]
  // "december vorig jaar", "Q4 last year": that month or quarter of last year, not the whole year and not this year's
  if (named && relative === 'last_year' && year == null) return { period: named, year: Number(today.slice(0, 4)) - 1 }
  return { period: nth ? named! : (relative ?? named ?? (year ? 'full_year' : 'none')), year }
}

// ---------------------------------------------------------------- the parser

export function commandByRules(text: string, today: ISODate): Intent {
  const raw = text.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '')
  const t = raw.toLowerCase()

  if (/^(?:wat als|wat gebeurt er als|stel(?: dat)?|what if|what happens if|suppose)\b/.test(t)) return { ...blankIntent('what_if'), levers: whatIf(t, today) }

  const page = PAGE_OF.get(NAVIGATE.exec(t)?.[1] ?? '')
  if (page) return { ...blankIntent('navigate'), page }

  const sale = SALE.exec(raw)
  if (sale) {
    // shortcut: the customer name ends at the first digit, so "Studio 54" is cut short; the model path has no such limit.
    const at = sale[1].search(/\d/)
    const contact_name = (at < 0 ? sale[1] : sale[1].slice(0, at)).replace(/(?:[\s:,;€-]|\b(?:voor|for)\b)+$/i, '')
    if (contact_name) return { ...blankIntent('create_sales_invoice'), contact_name, lines: at < 0 ? [] : parseLines(sale[1].slice(at)) }
  }

  const order = ORDER.exec(raw)
  if (order) {
    const from = /^(.*)\s(?:bij|from)\s+(.+)$/i.exec(order[1])
    const lines = parseLines(from?.[1] ?? order[1])
    if (from || lines.length) return { ...blankIntent('create_purchase_order'), contact_name: from?.[2] ?? null, lines }
  }

  const metric = METRICS.find(([, re]) => re.test(t))?.[0]
  if (!metric) return blankIntent('unknown')
  return {
    ...blankIntent('query'),
    metric,
    group_by: GROUPS.find(([, re]) => re.test(t))?.[0] ?? 'none',
    ...periodOf(t, today),
    sku: metric === 'stock_level' ? raw.replace(STOCK_FILLER, ' ').replace(/\s+/g, ' ').trim() || null : null,
  }
}
