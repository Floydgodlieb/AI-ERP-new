// The reader that needs no model: Dutch and English invoices, credit notes and order e-mails in layout
// text (columns kept, as readDocument returns it). Honest by design: what is not found stays null.
import { addDays, isISODate, type ISODate } from '../../../shared/dates'
import { allocate, mulDiv, parseAmount, parseQty, taxOn } from '../../../shared/money'
import { ExtractedInvoice } from '../../../shared/types'
import { isValidIban, normalizeIban } from '../../../shared/validators'
import { CUSTOMER } from '../own'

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
  vat_rows: { rate_bp: number | null; cents: number; base_cents?: number | null }[] // the VAT rows of the totals block
  net_cents: number | null
  gross_cents: number | null
}

const NOBODY: Party = { name: null, vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null }
export const NOTHING: RawInvoice = { party: NOBODY, number: null, issue_date: null, due_date: null, term_days: null, currency: null, lines: [], vat_rows: [], net_cents: null, gross_cents: null }

/**
 * The derivations done in code for every reader: VAT total from the VAT rows, due date from the payment term,
 * the rate of a single VAT row on lines that print none, country from the VAT id, lines that include VAT turned into
 * lines without, and credit notes with positive amounts (as a UBL CreditNote states them; doc_type says it is a credit).
 */
export function finish(doc_type: DocType, raw: RawInvoice): ExtractedInvoice {
  const { party, vat_rows, net_cents, gross_cents, issue_date, term_days } = raw
  const rates = new Set(vat_rows.map((r) => r.rate_bp))
  const onlyRate = rates.size === 1 ? [...rates][0] : null
  const credit = doc_type === 'credit_note' && (gross_cents ?? net_cents ?? 0) < 0
  const flip = (n: number | null) => (n == null || !credit ? n : 0 - n)
  const lines = withoutTotals(raw.lines, net_cents, gross_cents)
  const vat_cents = vat_rows.length ? vat_rows.reduce((s, r) => s + r.cents, 0) : net_cents != null && net_cents === gross_cents ? 0 : null
  const block = vatBlock(raw, vat_cents)
  const out = ExtractedInvoice.parse({
    doc_type,
    party: { ...party, country: party.vat_id ? party.vat_id.slice(0, 2).replace('EL', 'GR') : party.country },
    number: raw.number,
    issue_date,
    due_date: raw.due_date ?? (issue_date && term_days != null ? addDays(issue_date, term_days) : null),
    currency: raw.currency,
    lines: exclusive(lines.map((l) => ({ ...l, vat_rate_bp: l.vat_rate_bp ?? onlyRate })), block, net_cents, gross_cents).map((l) => {
      const viaPrice = (l.unit_price_cents ?? 0) < 0 // a negative price turns positive; otherwise the quantity changes sign
      return {
        description: l.description,
        // a credit note that prints -2 next to a positive amount credits 2
        qty_milli: viaPrice ? l.qty_milli : !credit && doc_type === 'credit_note' && (l.qty_milli ?? 0) < 0 && (l.net_cents ?? 0) > 0 ? -l.qty_milli! : flip(l.qty_milli),
        unit_price_cents: viaPrice ? flip(l.unit_price_cents) : l.unit_price_cents,
        net_cents: flip(l.net_cents),
        vat_rate_bp: l.vat_rate_bp,
        ...(l.discount_bp ? { discount_bp: l.discount_bp } : {}),
      }
    }),
    net_cents: flip(net_cents),
    // no VAT row and net = gross: no VAT is charged (reverse charge, exempt)
    vat_cents: flip(vat_cents),
    gross_cents: flip(gross_cents),
  })
  return block.length ? { ...out, vat_rows: block.map((r) => ({ rate_bp: r.rate_bp, base_cents: flip(r.base_cents)!, vat_cents: flip(r.vat_cents)! })) } : out
}

/**
 * Readers take a subtotal, the VAT or the total for a line. A line is dropped when it is the sum of the lines before it,
 * or one of the last ones; only when what is left then adds up to the net amount or the total, otherwise nothing is touched.
 */
function withoutTotals(lines: Line[], net: number | null, gross: number | null): Line[] {
  const fits = (ls: Line[]) => {
    const s = ls.reduce((a, l) => a + (l.net_cents ?? 0), 0)
    return ls.length > 0 && (s === net || s === gross)
  }
  const sum = (ls: Line[]) => ls.reduce((a, l) => a + (l.net_cents ?? 0), 0)
  // lines up to the total excl. VAT and then the VAT itself as a line: those are not prices with VAT in them
  if (net != null && net !== gross && sum(lines) === gross)
    for (let n = lines.length - 1; n > 0; n--)
      if (sum(lines.slice(0, n)) === net && lines.slice(n).every((l) => /\b(?:btw|vat|mwst|ust|tax)\b/i.test(l.description ?? '')))
        return lines.slice(0, n)
  if (fits(lines)) return lines
  for (let n = lines.length - 1; n > 0; n--) if (fits(lines.slice(0, n))) return lines.slice(0, n)
  const kept: Line[] = []
  let sinceSubtotal = 0
  for (const l of lines) {
    if (kept.length && l.net_cents && (l.net_cents === sinceSubtotal || l.net_cents === kept.reduce((a, k) => a + (k.net_cents ?? 0), 0))) {
      sinceSubtotal = 0
      continue
    }
    kept.push(l)
    sinceSubtotal += l.net_cents ?? 0
  }
  for (let n = kept.length; n > 0; n--) if (fits(kept.slice(0, n))) return kept.slice(0, n)
  return lines
}

type Block = NonNullable<ExtractedInvoice['vat_rows']>

/** The net amount and VAT per rate, only when they prove each other: net + VAT = total, and the VAT of every row is its rate of its base. */
function vatBlock({ vat_rows, net_cents: net, gross_cents: gross }: RawInvoice, vat: number | null): Block {
  if (net == null || vat == null || gross == null || net + vat !== gross) return []
  if (!vat_rows.length || vat === 0) return vat === 0 ? [{ rate_bp: 0, base_cents: net, vat_cents: 0 }] : []
  const rows = vat_rows.map((r) => ({ rate_bp: r.rate_bp ?? -1, base_cents: vat_rows.length === 1 ? net : r.base_cents ?? NaN, vat_cents: r.cents }))
  // amounts without VAT (a deposit, city tax) are often left out of the block: they are the rest
  const rest = net - rows.reduce((s, r) => s + r.base_cents, 0)
  if (rest && !rows.some((r) => r.rate_bp === 0)) rows.push({ rate_bp: 0, base_cents: rest, vat_cents: 0 })
  else if (rest) return []
  return rows.every((r) => Number.isSafeInteger(r.base_cents) && r.rate_bp >= 0 && r.rate_bp <= 10_000 && Math.abs(taxOn(r.base_cents, r.rate_bp) - r.vat_cents) <= 1)
    ? rows.filter((r) => r.base_cents !== 0) : []
}

/** Webshops and hotels print line totals with the VAT in them. Such lines add up to the total; here they get their share of the net amount per rate. */
function exclusive(lines: Line[], block: Block, net: number | null, gross: number | null): Line[] {
  const sum = (ls: Line[]) => ls.reduce((s, l) => s + (l.net_cents ?? 0), 0)
  if (!block.length || net === gross || !lines.length || sum(lines) !== gross) return lines
  const out = lines.map((l) => ({ ...l }))
  for (const r of block) {
    const own = out.filter((l) => l.vat_rate_bp === r.rate_bp)
    if (sum(own) !== r.base_cents + r.vat_cents) return lines // the rates of the lines do not fit the block: leave them as printed
    // a discount counts the other way and is converted by itself; allocate() only splits amounts of one sign
    const against = own.filter((l) => (l.net_cents ?? 0) < 0)
    for (const l of against) l.net_cents = mulDiv(l.net_cents!, 10_000, 10_000 + r.rate_bp)
    const rest = own.filter((l) => !against.includes(l))
    const shares = allocate(r.base_cents - sum(against), rest.map((l) => l.net_cents ?? 0))
    rest.forEach((l, i) => (l.net_cents = shares[i]))
  }
  return out.map((l) => ({ ...l, unit_price_cents: null })) // the printed price has VAT in it
}

// ------------------------------------------------------------------ dates

const MONTH = 'jan(?:uari|uary)?|feb(?:ruari|ruary)?|mrt|maart|mar(?:ch)?|apr(?:il)?|mei|may|jun[ie]?|jul[iy]?|aug(?:ustus|ust)?|sep(?:t|tember)?|okt(?:ober)?|oct(?:ober)?|nov(?:ember)?|de[cz](?:ember)?|januar|februar|märz|mai'
const MONTH_STARTS = ['jan', 'feb', 'mrt|maa|mar|mär', 'apr', 'mei|may|mai', 'jun', 'jul', 'aug', 'sep', 'okt|oct', 'nov', 'dec|dez']
const DATE = new RegExp(String.raw`\b(\d{4})-(\d{2})-(\d{2})\b|\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})\b|\b(\d{1,2})\.?\s+(${MONTH})(?![a-zä])\.?\s+(\d{4})\b`, 'gi')

/** Every date in the text: yyyy-mm-dd, dd-mm-yyyy (day first; also / or .), "3 november 2026", "3 Nov 2026". */
export function* datesIn(text: string, american = false): Generator<ISODate> {
  for (const m of text.matchAll(DATE)) {
    const [y, mo, d] = m[1] ? [m[1], m[2], m[3]]
      : m[4] ? (american && m[0].includes('/') ? [m[6], m[4], m[5]] : [m[6], m[5], m[4]])
      : [m[9], String(MONTH_STARTS.findIndex((s) => new RegExp(`^(?:${s})`, 'i').test(m[8])) + 1), m[7]]
    const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
    if (isISODate(iso)) yield iso
  }
}

/**
 * A page from the United States writes 11/03/2026 for 3 November. Only with proof: dollars, and either a US address or
 * a date that cannot be read day first.
 */
export function monthFirst(text: string): boolean {
  return findCurrency(text) === 'USD' && (/\b(?:United States|USA)\b/.test(text) && /\b[A-Z]{2}\s\d{5}(?:-\d{4})?\b/.test(text) || [...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/\d{4}\b/g)].some((m) => Number(m[2]) > 12))
}

/** Is this amount on the page, in any notation? An amount that is not was made up by the reader. */
export function printed(text: string, cents: number): boolean {
  const n = Math.abs(cents)
  const grouped = String(Math.trunc(n / 100)).replace(/\B(?=(\d{3})+$)/g, "[.,' \u00a0]?")
  return new RegExp(`(?<![\\d.,])${grouped}[.,]${String(n % 100).padStart(2, '0')}(?!\\d)`).test(text)
}

const NUMBER_WORDS = ['acht|eight', 'tien|ten|zehn', 'veertien|fourteen|vierzehn', 'eenentwintig|twenty-one', 'dertig|thirty|dreißig', 'zestig|sixty|sechzig']
const NUMBER_VALUES = [8, 10, 14, 21, 30, 60]
/** The printed payment term in days: "binnen 14 dagen", "net 30", "binnen dertig dagen", "innerhalb von 30 Tagen". */
export function termIn(text: string): number | null {
  const m = new RegExp(`(?:betal|voldoen|overma|termijn|\\bpay|terms|zahlbar|zahlung)[^\\n]{0,80}?(?<![\\p{L}\\d])(\\d{1,3}|${NUMBER_WORDS.join('|')})\\s*(?:dagen|days|tagen?)(?![\\p{L}])|\\bnet\\s?(\\d{1,3})\\b`, 'iu').exec(text)
  const v = m?.[1] ?? m?.[2]
  if (!v) return null
  const word = NUMBER_WORDS.findIndex((w) => new RegExp(`^(?:${w})$`, 'i').test(v))
  return word >= 0 ? NUMBER_VALUES[word] : Number(v)
}

/** The first date in the text. */
export const parseDate = (text: string, american = false): ISODate | null => datesIn(text, american).next().value ?? null

/** The date printed on the same line after the first of these labels that has one. */
function dateAfter(text: string, label: RegExp): ISODate | null {
  const american = monthFirst(text)
  for (const m of text.matchAll(label)) {
    const d = parseDate(text.slice(m.index + m[0].length).split('\n', 1)[0], american)
    if (d) return d
  }
  return null
}

// ------------------------------------------------------------------ party

// the lookbehind: not the letters of a Dutch postcode ("3511 BV Utrecht")
const LEGAL_FORM = /(?<!\d{4})(?:^|\s)(?:B\.?V\.?|N\.?V\.?|V\.?O\.?F\.?|C\.?V\.?|U\.?A\.?|BVBA|Ltd\.?|Limited|GmbH|AG|Inc\.?|LLC|SARL|S\.?A\.?|Holding)(?=$|[\s,.])/
const CUSTOMER_BLOCK = /^(?:\(customer\)|aan|t\.a\.v\.|bill(?:ed)? to|invoice to|ship to|factuuradres|afleveradres|klant|customer)\b/i
const CUSTOMER_WORDS = /\b(?:uw|your|klant|customer|buyer|afnemer)\b/i
const SUPPLIER_ID = /\b(?:kvk|k\.v\.k|coc|btw|vat|iban)\b/i
export const isMail = (text: string) => FROM.test(text)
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

// what follows the two check digits of an IBAN, per country: n = digits, a = letters, c = either. An unlisted country is not seen.
const IBAN_FORMAT = Object.fromEntries(`
  AD 8n12c|AE 19n|AL 8n16c|AT 16n|AZ 4a20c|BA 16n|BE 12n|BG 4a6n8c|BH 4a14c|BI 23n|BR 23n1a1c|BY 4c4n16c|CH 5n12c|CR 18n|CY 8n16c|CZ 20n|DE 18n|DJ 23n
  DK 14n|DO 4c20n|EE 16n|EG 25n|ES 20n|FI 14n|FK 2a12n|FO 14n|FR 10n11c2n|GB 4a14n|GE 2a16n|GI 4a15c|GL 14n|GR 7n16c|GT 24c|HN 4a20n|HR 17n|HU 24n
  IE 4a14n|IL 19n|IQ 4a15n|IS 22n|IT 1a10n12c|JO 4a4n18c|KW 4a22c|KZ 3n13c|LB 4n20c|LC 4a24c|LI 5n12c|LT 16n|LU 3n13c|LV 4a13c|LY 21n|MC 10n11c2n
  MD 20c|ME 18n|MK 3n10c2n|MN 16n|MR 23n|MT 4a5n18c|MU 4a19n3a|NI 4a20n|NL 4a10n|NO 11n|OM 3n16c|PK 4a16c|PL 24n|PS 4a21c|PT 21n|QA 4a21c|RO 4a16c
  RS 18n|RU 14n15c|SA 2n18c|SC 4a20n3a|SD 14n|SE 20n|SI 15n|SK 20n|SM 1a10n12c|SO 19n|ST 21n|SV 4a20n|TL 19n|TN 20n|TR 6n16c|UA 6n19c|VA 18n|VG 4a16n
  XK 16n|YE 4a4n18c`.trim().split(/[|\n]/).map((row) => {
  const [country, format] = row.trim().split(' ')
  const kinds: Record<string, string> = { n: '\\d', a: '[A-Z]', c: '[A-Z0-9]' }
  return [country, new RegExp(`${country}\\d\\d${format.replace(/(\d+)([nac])/g, (_, n, kind) => `${kinds[kind]}{${n}}`)}`, 'y')]
})) as Record<string, RegExp | undefined>

/**
 * Every valid IBAN on a page, however it is written: lowercase, with dots, hyphens or extra spaces, over two lines, or
 * glued to a word. For deciding whom to trust, not for reading: text that only happens to fit counts as one too.
 */
export function ibansAnywhere(text: string): string[] {
  const s = text.normalize('NFKC').toUpperCase().replace(/[^A-Z0-9]+/g, '')
  const found = new Set<string>()
  for (const m of s.matchAll(/(?=([A-Z]{2})\d{2})/g)) {
    const format = IBAN_FORMAT[m[1]]
    if (!format) continue
    format.lastIndex = m.index
    const iban = format.exec(s)?.[0]
    if (iban && isValidIban(iban)) found.add(iban)
  }
  return [...found]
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

/** Lines that name another party than the sender: the customer, where the goods go, who pays. */
const OTHER_PARTY = /\b(?:aan|t\.a\.v\.|bill(?:ed)? to|invoice to|ship(?:ped)? to|deliver(?:ed|y)? to|delivery address|factuuradres|afleveradres|leveradres|bezorgadres|klant|customer|sold to)\b|\(customer\)/i

/**
 * The company with a legal form anywhere on the page: many invoices name the sender in small print at the bottom only.
 * Not on a line about another party (a delivery address, the customer).
 */
function legalName(lines: string[]): string | null {
  for (const l of lines) {
    if (OTHER_PARTY.test(l) || /\b(?:bank|iban|bic|rekening)\b/i.test(l)) continue
    for (const p of l.split(/\s{2,}|\s[|•·–-]\s|[,;:]\s|\bt\.?n\.?v\.?\s|ten name van /)) {
      const m = LEGAL_FORM.exec(p)
      const name = m && p.slice(0, m.index + m[0].length).trim()
      if (name && !name.includes(CUSTOMER) && name.length <= 60 && /^[\p{Lu}\d]/u.test(name) && name.split(' ').length >= 2) return name
    }
  }
  return null
}

/**
 * "Factuurnummer" alone on its line, with the number under it in the same column: the layout of many letterheads. It
 * comes before the first number after the word "factuur", which can be another invoice the page refers to.
 */
function numberBelow(text: string): string | null {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length - 1; i++) {
    // the label ends its line; to its left only spaces, or another column two spaces away
    const label = /^(\s*|.*\S\s{2,})(?:factuur|invoice|credit\s?(?:nota|factuur|note))\s?(?:nummer|number|nr\.?|no\.?)\s*$/i.exec(lines[i])
    // two number labels side by side (a credit note and the invoice it corrects): which number is which is not clear
    if (!label || /(?:nummer|number|nr\.?|no\.?)\s{2,}\S/i.test(lines[i])) continue
    const at = label[1].length
    // the column can hold other text to its left (the customer's address), so look at what starts where the label starts
    for (const next of lines.slice(i + 1, i + 3)) {
      // whole words only: a word that starts further left is not cut to fit the column
      const m = [...next.matchAll(/(?<!\S)\S+/g)].find((w) => w.index + w[0].length > at - 2)
      if (!m || Math.abs(m.index - at) > 2) continue
      const v = m[0].replace(/[.,]+$/, '')
      if (/\d/.test(v) && /^[A-Z0-9][\w/.-]*$/i.test(v) && !parseDate(v)) return v
      break
    }
  }
  return null
}

const STREET = String.raw`(?:straat|weg|laan|gracht|plein|kade|dijk|singel|steeg|hof|dreef|pad|markt|baan|wal|park|veld|kanaal|street|road|lane|avenue|way|str\.)`
/** A Dutch postcode with its city, or a street with a house number: an address, not a name. */
export const isAddress = (s: string) => /^\d{4}\s?[A-Z]{2}\s+\p{Lu}[\p{Ll}]/u.test(s.trim())
  || new RegExp(String.raw`^[\p{L}' .-]*${STREET}\s\d{1,5}\s?[a-z]?$`, 'iu').test(s.trim())

const FILLER = new Set(['van', 'de', 'den', 'der', 'het', 'the', 'and', 'en', 'und', 'bij', 'voor', 'for', 'b.v', 'v.o.f'])

/**
 * The legal name found elsewhere on the page, when it is the same company as the name at the top (a trade name over
 * "Ami's Specialty Coffee B.V." in the footer). Without a name at the top any legal name will do. Another company
 * with a legal form is often the customer: unless the own company is taken off the page first, it is not the supplier.
 * A postcode or a street at the top is no name at all.
 */
function sameCompany(legal: string | null, top: string | undefined): string | null {
  if (!legal || !top || isAddress(top)) return legal
  const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\d']+/u).filter((w) => w.length >= 3 && !FILLER.has(w)))
  const a = words(top)
  return [...words(legal)].some((w) => a.has(w)) ? legal : null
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

export function findCurrency(text: string): string | null {
  const count = (re: RegExp) => text.match(re)?.length ?? 0
  const [code, n] = ([['EUR', count(/€|\bEUR\b/g)], ['GBP', count(/£|\bGBP\b/g)], ['USD', count(/\$|\bUSD\b/g)]] as const).toSorted((a, b) => b[1] - a[1])[0]
  return n ? code : null
}

// ------------------------------------------------------------------ invoice and credit note

export function readInvoice(text: string): RawInvoice {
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
    .filter((p) => /[a-z]{2}/i.test(p) && !p.includes(CUSTOMER) && !/^(?:credit\s?)?(?:factuur|invoice|nota|rekening)|^[\w.-]+:/i.test(p)) // no titles, no "Label: value"
  const sender = FROM.exec(text)?.[1]

  return {
    party: {
      // shortcut: the supplier is looked for at the top of the page; an invoice that names it only in the footer, under the customer's address, gives the customer.
      name: (names.find((p) => LEGAL_FORM.test(p)) ?? sameCompany(legalName(lines), sender || names[0]) ?? (sender || names.find((p) => !isAddress(p))))?.split(/,\s/)[0] ?? null,
      vat_id: findVatId(lines),
      company_no: /\b(?:(?:kvk|kamer van koophandel|coc|company (?:no|number|reg\w*))\b|k\.v\.k\.?)[^\d\n]{0,15}(\d[\d ]{4,10}\d)/i.exec(text)?.[1].replace(/ /g, '') ?? null,
      iban: findIban(text),
      email: findEmail(text),
      ...findAddress(head),
    },
    // shortcut: the first number after "factuur"/"invoice"/"creditnota" wins; a credit note that names the original invoice before its own number gets the wrong one.
    number: numberBelow(text) ?? [...text.matchAll(/(?:credit\s?(?:nota|factuur|note|memo)|factuur|invoice)[ \t]*(?:nummer|number|nr|no)?\.?[ \t]*[:#]?[ \t]*((?=[\w/.-]*\d)[A-Z0-9][\w/.-]*)/gi)]
      .map((m) => m[1].replace(/[.,]+$/, '')).find((n) => !parseDate(n)) ?? null,
    issue_date: dateAfter(text, /factuurdatum|invoice date|issue date|date of issue/gi)
      ?? dateAfter(text, /(?<![a-z] ?)(?:datum|date)\b/gi) // not "Vervaldatum", "Due date", "Order date"
      ?? parseDate(text, monthFirst(text)),
    due_date: dateAfter(text, /vervaldatum|vervalt op|uiterste betaaldatum|(?:betalen|voldoen) (?:voor|vóór|uiterlijk)|due date|payment due|due (?:by|on)/gi),
    term_days: termIn(text),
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
    ...NOTHING,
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
  return finish(doc_type, doc_type === 'other' ? NOTHING : doc_type === 'customer_order' ? readOrder(text) : readInvoice(text))
}
