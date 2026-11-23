// The reader that needs no model: Dutch and English invoices, credit notes and order e-mails in layout
// text (columns kept, as readDocument returns it). Honest by design: what is not found stays null.
import { addDays, isISODate, type ISODate } from '../../../shared/dates'
import { parseAmount, parseQty } from '../../../shared/money'
import { ExtractedInvoice } from '../../../shared/types'
import { isValidIban, normalizeIban } from '../../../shared/validators'

type DocType = ExtractedInvoice['doc_type']
type Party = ExtractedInvoice['party']
type Line = ExtractedInvoice['lines'][number]

/** What a reader (these rules or the model) found, before the derivations both paths share. */
export interface RawInvoice {
  party: Party
  number: string | null
  issue_date: ISODate | null
  due_date: ISODate | null // only when printed
  term_days: number | null
  currency: string | null
  lines: Line[]
  vat_rows: { rate_bp: number | null; cents: number }[] // the VAT rows of the totals block
  net_cents: number | null
  gross_cents: number | null
}

const NOBODY: Party = { name: null, vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null }
const EMPTY: RawInvoice = { party: NOBODY, number: null, issue_date: null, due_date: null, term_days: null, currency: null, lines: [], vat_rows: [], net_cents: null, gross_cents: null }

/**
 * The derivations done in code for every reader: VAT total from the VAT rows, due date from the payment term,
 * the rate of a single VAT row on lines that print none, country from the VAT id, and credit notes with
 * positive amounts (as a UBL CreditNote states them; doc_type says it is a credit).
 */
export function finish(doc_type: DocType, raw: RawInvoice): ExtractedInvoice {
  const { party, vat_rows, net_cents, gross_cents, issue_date, term_days } = raw
  const rates = new Set(vat_rows.map((r) => r.rate_bp))
  const onlyRate = rates.size === 1 ? [...rates][0] : null
  const credit = doc_type === 'credit_note' && (gross_cents ?? net_cents ?? 0) < 0
  const flip = (n: number | null) => (n == null || !credit ? n : 0 - n)
  return ExtractedInvoice.parse({
    doc_type,
    party: { ...party, country: party.vat_id ? party.vat_id.slice(0, 2).replace('EL', 'GR') : party.country },
    number: raw.number,
    issue_date,
    due_date: raw.due_date ?? (issue_date && term_days != null ? addDays(issue_date, term_days) : null),
    currency: raw.currency,
    lines: raw.lines.map((l) => {
      const viaPrice = (l.unit_price_cents ?? 0) < 0 // a negative price turns positive; otherwise the quantity changes sign
      return {
        description: l.description,
        qty_milli: viaPrice ? l.qty_milli : flip(l.qty_milli),
        unit_price_cents: viaPrice ? flip(l.unit_price_cents) : l.unit_price_cents,
        net_cents: flip(l.net_cents),
        vat_rate_bp: l.vat_rate_bp ?? onlyRate,
      }
    }),
    net_cents: flip(net_cents),
    // no VAT row and net = gross: no VAT is charged (reverse charge, exempt)
    vat_cents: vat_rows.length ? flip(vat_rows.reduce((s, r) => s + r.cents, 0)) : net_cents != null && net_cents === gross_cents ? 0 : null,
    gross_cents: flip(gross_cents),
  })
}

// ------------------------------------------------------------------ dates

const MONTH = 'jan(?:uari|uary)?|feb(?:ruari|ruary)?|mrt|maart|mar(?:ch)?|apr(?:il)?|mei|may|jun[ie]?|jul[iy]?|aug(?:ustus|ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
const MONTH_STARTS = ['jan', 'feb', 'mrt|maa|mar', 'apr', 'mei|may', 'jun', 'jul', 'aug', 'sep', 'okt|oct', 'nov', 'dec']
const DATE = new RegExp(String.raw`\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b|\b(\d{1,2})\s+(${MONTH})\b\.?\s+(\d{4})\b`, 'gi')

/** Every date in the text: yyyy-mm-dd, dd-mm-yyyy (day first; also / or .), "3 november 2026", "3 Nov 2026". */
export function* datesIn(text: string): Generator<ISODate> {
  for (const m of text.matchAll(DATE)) {
    const [y, mo, d] = m[1] ? [m[1], m[2], m[3]]
      : m[4] ? [m[6], m[5], m[4]]
      : [m[9], String(MONTH_STARTS.findIndex((s) => new RegExp(`^(?:${s})`, 'i').test(m[8])) + 1), m[7]]
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    if (isISODate(iso)) yield iso
  }
}

/** The first date in the text. */
export const parseDate = (text: string): ISODate | null => datesIn(text).next().value ?? null

/** The date printed on the same line after the first of these labels that has one. */
function dateAfter(text: string, label: RegExp): ISODate | null {
  for (const m of text.matchAll(label)) {
    const d = parseDate(text.slice(m.index + m[0].length).split('\n', 1)[0])
    if (d) return d
  }
  return null
}

// ------------------------------------------------------------------ party

// the lookbehind: not the letters of a Dutch postcode ("3511 BV Utrecht")
const LEGAL_FORM = /(?<!\d{4})(?:^|\s)(?:B\.?V\.?|N\.?V\.?|V\.?O\.?F\.?|C\.?V\.?|BVBA|Ltd\.?|Limited|GmbH|AG|Inc\.?|LLC|SARL|S\.?A\.?|Holding)(?=$|[\s,])/
const CUSTOMER_BLOCK = /^(?:aan|t\.a\.v\.|bill(?:ed)? to|invoice to|ship to|factuuradres|afleveradres|klant|customer)\b/i
const CUSTOMER_WORDS = /\b(?:uw|your|klant|customer|buyer|afnemer)\b/i
const SUPPLIER_ID = /\b(?:kvk|k\.v\.k|coc|btw|vat|iban)\b/i
const FROM = /^From:[ \t]*"?([^"<\n]*?)"?[ \t]*<?([\w.+-]+@[\w.-]+)>?/im // the e-mail header as readDocument writes it
const VAT_COUNTRIES ='AT|BE|BG|CY|CZ|DE|DK|EE|EL|ES|FI|FR|GB|HR|HU|IE|IT|LT|LU|LV|MT|NL|PL|PT|RO|SE|SI|SK|XI'
const VAT_ID = new RegExp(String.raw`\b(?:${VAT_COUNTRIES})[0-9A-Z][0-9A-Z.]{6,15}\b`, 'g')

/** The first valid IBAN; else the first printed one, so the check can say it is invalid. */
function findIban(text: string): string | null {
  let first: string | null = null
  for (const m of text.matchAll(/\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7})((?: ?[A-Z0-9]{1,3})?)\b/g)) {
    const whole = normalizeIban(m[1] + m[2])
    if (whole.length < 15) continue // a Dutch VAT id has the same start
    // a short word after the number ("BIC") may have been taken along
    for (const c of [whole, normalizeIban(m[1])]) if (isValidIban(c)) return c
    first ??= whole
  }
  return first
}

/** The supplier's VAT id: on a line that names VAT (a Dutch one anywhere), never on a line about the customer. */
function findVatId(lines: string[]): string | null {
  for (const l of lines) {
    if (CUSTOMER_WORDS.test(l)) continue
    for (const [token] of l.matchAll(VAT_ID)) {
      const id = token.replace(/\./g, '')
      if (/^NL\d{9}B\d{2}$/.test(id) || (/\d{5}/.test(id) && /btw|vat|ust|tva|mwst/i.test(l))) return id
    }
  }
  return null
}

// shortcut: Dutch postcodes only, a foreign supplier's address stays empty; add formats per country when foreign suppliers are common.
function findAddress(lines: string[]): Pick<Party, 'street' | 'postal_code' | 'city' | 'country'> {
  for (const [i, l] of lines.entries()) {
    const m = /^(.*?)\b(\d{4})\s?([A-Z]{2})\s+([A-Za-zÀ-ÿ'][A-Za-zÀ-ÿ' -]*?)(?=\s{2,}|\s*[,|]|\s*$)/.exec(l)
    if (!m) continue
    const street = m[1].split(/\s*[|,]\s*|\s+-\s+|\s{2,}/).filter(Boolean).pop() ?? (lines[i - 1] ?? '').trim()
    return { street: /\d/.test(street) && /[a-z]/i.test(street) ? street : null, postal_code: `${m[2]} ${m[3]}`, city: m[4], country: 'NL' }
  }
  return { street: null, postal_code: null, city: null, country: null }
}

/**
 * The supplier's own block at the top of the page: its KvK/VAT/IBAN line and the lines above it that start in the
 * same column, so a customer address beside or above it is left out. Without such a line: the top as it is.
 */
function letterhead(top: string[]): string[] {
  const segments = (l: string) => [...l.matchAll(/\S+(?: \S+)*/g)].map((m) => ({ col: m.index, text: m[0] }))
  const row = top.findIndex((l) => SUPPLIER_ID.test(l) && !CUSTOMER_WORDS.test(l))
  const col = segments(top[row] ?? '').find((s) => SUPPLIER_ID.test(s.text))?.col
  if (col == null) return top
  const block: string[] = []
  for (let i = row; i >= 0; i--) {
    const own = segments(top[i]).find((s) => Math.abs(s.col - col) <= 3)
    if (!own) break
    block.unshift(own.text)
  }
  return block
}

const findEmail =(text: string) => /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/.exec(text)?.[0] ?? null

// ------------------------------------------------------------------ rows and amounts

const NUM = /^-?(?:\(\d[\d.,]*\)|\d[\d.,]*)-?$/
const MONEY = /[.,]\d{2}\)?-?$/ // "12,50", "1.500,00", "(20.00)", "20,00-"
const PCT = /^\d{1,2}(?:[.,]\d+)?%$/
const HEADER_WORDS = /omschrijving|description|aantal|qty|quantity|prijs|price|bedrag|amount|tarief|tota+l/gi
const VAT_ROW = /^(?:\d+%\s*)?(?:btw|vat|tax|omzetbelasting)\b/i
const TOTAL_ROW = /^(?:(?:sub|grand |invoice )?tota+l|factuurbedrag|bedrag (?:excl|incl)|netto|net\b|bruto|excl|incl|te (?:betalen|voldoen|ontvangen)|amount due|balance due|(?:\d+%\s*)?(?:btw|vat|tax|omzetbelasting)\b)/i

interface Row { label: string; nums: string[]; pct: string | null }

/** Split a layout line into its text and the numeric columns at its right end. */
function toRow(line: string): Row {
  const tokens = line
    .replace(/(-?)\s*(?:[€£$]|\b(?:EUR|USD|GBP)\b)\s*(-?)/g, ' $1$2') // "-€ 20,00" and "€ -20,00" are -20,00
    .replace(/(\d)\s+%/g, '$1%')
    .trim().split(/\s+/)
  const nums: string[] = []
  let pct: string | null = null
  for (let t = tokens.at(-1); t && (NUM.test(t) || PCT.test(t)); t = tokens.at(-1)) {
    if (PCT.test(t)) pct ??= t
    else nums.unshift(t)
    tokens.pop()
  }
  return { label: tokens.join(' '), nums, pct }
}

const isAmountRow = (r: Row) => r.nums.length > 0 && MONEY.test(r.nums.at(-1)!)
const rateBp = (pct: string | null | undefined) => (pct ? parseQty(pct.slice(0, -1))! / 10 : null) // "21%" -> 2100

function findCurrency(text: string): string | null {
  const count = (re: RegExp) => text.match(re)?.length ?? 0
  const [code, n] = ([['EUR', count(/€|\bEUR\b/g)], ['GBP', count(/£|\bGBP\b/g)], ['USD', count(/\$|\bUSD\b/g)]] as const).toSorted((a, b) => b[1] - a[1])[0]
  return n ? code : null
}

// ------------------------------------------------------------------ invoice and credit note

function readInvoice(text: string): RawInvoice {
  const lines = text.split('\n')
  const rows = lines.map(toRow)

  // the table: from the column header (when there is one) to the first totals row
  const header = rows.findIndex((r, i) => !r.nums.length && (lines[i].match(HEADER_WORDS)?.length ?? 0) >= 2)
  const qtyFirst = header >= 0 && /^\s*(?:aantal|aant\.?|qty|quantity|stuks)\b/i.test(lines[header])
  const numbered = header >= 0 && /^\s*(?:(?:pos|nr|no)\b|#)/i.test(lines[header])
  const totals = rows.slice(header + 1).filter((r) => isAmountRow(r) && TOTAL_ROW.test(r.label))
  const table = rows.slice(header + 1, totals.length ? rows.indexOf(totals[0]) : undefined)

  const items: Line[] = table.filter(isAmountRow).flatMap((r) => {
    const lead = qtyFirst ? /^(-?\d+(?:[.,]\d+)?)\s*x?\s+(.+)$/.exec(r.label) : null
    // columns from the right: total, price, quantity; numbers further left belong to the description
    const [qty, price, label] = lead ? [lead[1], r.nums.at(-2), lead[2]]
      : r.nums.length >= 3 ? [r.nums.at(-3), r.nums.at(-2), [r.label, ...r.nums.slice(0, -3)].join(' ')]
      : r.nums.length === 2 ? (MONEY.test(r.nums[0]) ? [null, r.nums[0], r.label] : [r.nums[0], null, r.label])
      : [null, null, r.label]
    const description = (numbered ? label.replace(/^\d{1,3}[.)]?\s+/, '') : label).trim()
    if (!/[a-z]{2}/i.test(description)) return []
    return [{ description, qty_milli: parseQty(qty), unit_price_cents: parseAmount(price), net_cents: parseAmount(r.nums.at(-1)), vat_rate_bp: rateBp(r.pct) }]
  })

  const amount = (r: Row | undefined) => (r ? parseAmount(r.nums.at(-1)) : null)
  const total = (re: RegExp) => amount(totals.find((t) => re.test(t.label) && !VAT_ROW.test(t.label)))
  let vatRows = totals.filter((t) => VAT_ROW.test(t.label))
  if (!vatRows.length) vatRows = totals.filter((t) => /^tota+l (?:btw|vat|tax)/i.test(t.label))

  const customer = lines.findIndex((l) => CUSTOMER_BLOCK.test(l.trim()))
  const head = letterhead(lines.slice(0, Math.min(...[customer, header, 12].filter((i) => i >= 0))))
  const names = head.flatMap((l) => l.split(/\s{2,}|\s[|•]\s/)).map((p) => p.trim())
    .filter((p) => /[a-z]{2}/i.test(p) && !/^(?:credit\s?)?(?:factuur|invoice|nota|rekening)|^[\w.-]+:/i.test(p)) // no titles, no "Label: value"
  const sender = FROM.exec(text)?.[1]

  return {
    party: {
      // shortcut: the supplier is looked for at the top of the page; an invoice that names it only in the footer, under the customer's address, gives the customer.
      name: (names.find((p) => LEGAL_FORM.test(p)) ?? (sender || names[0]))?.split(/,\s/)[0] ?? null,
      vat_id: findVatId(lines),
      company_no: /\b(?:(?:kvk|kamer van koophandel|coc|company (?:no|number|reg\w*))\b|k\.v\.k\.?)[^\d\n]{0,15}(\d[\d ]{4,10}\d)/i.exec(text)?.[1].replace(/ /g, '') ?? null,
      iban: findIban(text),
      email: findEmail(text),
      ...findAddress(head),
    },
    // shortcut: the first number after "factuur"/"invoice"/"creditnota" wins; a credit note that names the original invoice before its own number gets the wrong one.
    number: [...text.matchAll(/(?:credit\s?(?:nota|factuur|note|memo)|factuur|invoice)[ \t]*(?:nummer|number|nr|no)?\.?[ \t]*[:#]?[ \t]*((?=[\w/.-]*\d)[A-Z0-9][\w/.-]*)/gi)]
      .map((m) => m[1].replace(/[.,]+$/, '')).find((n) => !parseDate(n)) ?? null,
    issue_date: dateAfter(text, /factuurdatum|invoice date|issue date|date of issue/gi)
      ?? dateAfter(text, /(?<![a-z] ?)(?:datum|date)\b/gi) // not "Vervaldatum", "Due date", "Order date"
      ?? parseDate(text),
    due_date: dateAfter(text, /vervaldatum|vervalt op|uiterste betaaldatum|(?:betalen|voldoen) (?:voor|vóór|uiterlijk)|due date|payment due|due (?:by|on)/gi),
    term_days: (() => {
      const m = /(?:betal|voldoen|termijn|\bpay|terms)[^\n]*?\b(\d{1,3})\s*(?:dagen|days)\b|\bnet\s?(\d{1,3})\b/i.exec(text)
      return m ? Number(m[1] ?? m[2]) : null
    })(),
    currency: findCurrency(text),
    lines: items,
    vat_rows: vatRows.map((r) => ({ rate_bp: rateBp(r.pct ?? /\d{1,2}(?:[.,]\d+)?%/.exec(r.label)?.[0]), cents: amount(r) ?? 0 })),
    net_cents: total(/excl/i) ?? total(/subtota|netto|\bnet\b/i),
    gross_cents: total(/incl|te betalen|te voldoen|\bdue\b|totaalbedrag|factuurbedrag|grand total|invoice total/i)
      ?? amount(totals.findLast((t) => /^tota+l\b/i.test(t.label) && !/excl|btw|vat|tax/i.test(t.label))),
  }
}

// ------------------------------------------------------------------ order e-mail

const ORDER_LINE = /^\s*(?:[-*•–]\s*)?(\d{1,4}(?:[.,]\d+)?)\s*(?:(?:x|×|stuks?|st\.?|pcs?\.?|kg|l|liter|dozen|doos|box(?:es)?)(?=\s))?\s+(?:of\s+)?(\S.*?)\s*$/i

// shortcut: only list-style orders ("20 x product" per line); quantities inside a sentence need the model.
function readOrder(text: string): RawInvoice {
  const lines = text.split('\n')
  const isItem = (l: string) => {
    const m = ORDER_LINE.exec(l)
    // not a postcode line, a date, a question or a sentence
    return !!m && !/^\s*\d{4}\s?[A-Z]{2}\b/.test(l) && !parseDate(l) && !/[?!]$/.test(m[2]) && /[a-z]{3}/i.test(m[2]) && m[2].split(/\s+/).length <= 8
  }
  const from = FROM.exec(text)
  const signature = lines.slice(lines.findLastIndex(isItem) + 1).map((l) => l.trim())
  return {
    ...EMPTY,
    party: {
      ...NOBODY,
      name: signature.findLast((l) => LEGAL_FORM.test(l)) ?? (from?.[1] || null),
      email: from?.[2] ?? findEmail(text),
      ...findAddress(lines),
    },
    issue_date: dateAfter(text, /^Date:/gim),
    lines: lines.filter(isItem).map((l) => {
      const m = ORDER_LINE.exec(l)!
      return { description: m[2], qty_milli: parseQty(m[1]), unit_price_cents: null, net_cents: null, vat_rate_bp: null }
    }),
  }
}

// ------------------------------------------------------------------ entry points

/**
 * What kind of document this is, by keywords.
 * shortcut: a credit note is any text with totals that names one; an order is any text with "bestel…"/"order" that is not a confirmation.
 */
export function classify(text: string): DocType {
  if (/(?:tota+l|bedrag|amount|te betalen|te voldoen|\bdue\b)[^\n]*\d[.,]\d{2}\b/i.test(text)) {
    if (/credit\s?(?:nota|factuur|note|memo)/i.test(text)) return 'credit_note'
    if (/factuur|invoice/i.test(text)) return 'purchase_invoice'
  }
  if (/\bbestel|\border\b(?! to\b)/i.test(text) && !/bevestiging|confirmation/i.test(text)) return 'customer_order'
  return 'other'
}

/** Read a document without a model. Never throws; doc_type 'other' comes back empty. */
export function parseByRules(text: string): ExtractedInvoice {
  const doc_type = classify(text)
  return finish(doc_type, doc_type === 'other' ? EMPTY : doc_type === 'customer_order' ? readOrder(text) : readInvoice(text))
}
