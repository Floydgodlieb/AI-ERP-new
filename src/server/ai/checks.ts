// The deterministic checks every extraction passes through, whoever read the document (model, rules or the
// UBL parser). Certainty and score come only from these checks, never from a model's opinion of itself.
import type { ISODate } from '../../shared/dates'
import { BP_SCALE, QTY_SCALE, formatMoney, formatQty, lineNet, mulDiv, parseQty, taxOn } from '../../shared/money'
import type { Evidence, ExtractedInvoice } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'
import { isAddress } from './rules/invoice'

export type Certainty = 'sure' | 'check' | 'unsure'
export interface Checked { extracted: ExtractedInvoice; evidence: Evidence[]; certainty: Certainty; score: number }

// shortcut: currencies with two minor digits (see money.ts) that a Dutch SMB gets billed in; extend together with the exponent table.
const CURRENCIES = ['EUR', 'USD', 'GBP', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK']

/**
 * Normalise an extraction (IBAN, VAT id, currency code) and run the checks. Each check adds one or more
 * evidence items: check_ok (passed), check_failed (the document contradicts itself: both numbers are quoted,
 * nothing is corrected), warning (could not be verified, or needs a look) or info (not counted).
 * score = share of counted items that are check_ok; certainty = unsure when a check failed, check when
 * something is unverified, sure when every check passed.
 * The one repair: a quantity that was read from a number in the line's description and does not match price and
 * line total is replaced by total / price, when that divides exactly.
 */
export function checkExtraction(input: ExtractedInvoice, ctx: { today: ISODate; companyName?: string; knownIbans?: string[] }): Checked {
  const x = structuredClone(input)
  x.party.iban &&= normalizeIban(x.party.iban)
  x.party.vat_id &&= x.party.vat_id.replace(/[\s.]/g, '').toUpperCase()
  x.currency &&= x.currency.toUpperCase()

  // A reader that takes the addressee for the sender returns the user's own company as the other party.
  // shortcut: the same letters and digits ("Demo Koffiebar B.V." = "DEMO KOFFIEBAR BV"); the own name printed without its legal form is not recognised. Compare VAT ids when that turns up.
  const letters = (s: string) => s.toLowerCase().replace(/[^\p{L}\d]/gu, '')
  const own = letters(ctx.companyName ?? '')
  const isOwn = !!own && letters(x.party.name ?? '') === own

  const currency = CURRENCIES.includes(x.currency ?? '') ? x.currency! : null
  const evidence: Evidence[] = []
  type Say = (nl: boolean, money: (cents: number) => string, qty: (milli: number) => string) => string
  const add = (kind: Evidence['kind'], field: string | null, say: Say) => {
    const text = (nl: boolean) => {
      const locale = nl ? 'nl-NL' : 'en-GB'
      return say(nl, (c) => (currency ? formatMoney(c, currency, locale) : (c / 100).toFixed(2)), (q) => formatQty(q, locale))
    }
    evidence.push({ kind, text: { nl: text(true), en: text(false) }, ...(field ? { field } : {}) })
  }
  const ok = (field: string, say: Say) => add('check_ok', field, say)
  const failed = (field: string, say: Say) => add('check_failed', field, say)
  const warn = (field: string, say: Say) => add('warning', field, say)

  if (x.doc_type === 'other') add('info', null, (nl) => (nl ? 'Dit is geen factuur en geen bestelling' : 'This is neither an invoice nor an order'))
  else if (x.doc_type === 'customer_order') {
    if (!x.party.name) failed('party.name', (nl) => (nl ? 'Klant niet gevonden' : 'Customer not found'))
    else if (isOwn) failed('party.name', (nl) => (nl ? `Als klant is uw eigen bedrijf gelezen (${x.party.name})` : `Your own company was read as the customer (${x.party.name})`))
    else ok('party.name', (nl) => (nl ? `Klant gelezen: ${x.party.name}` : `Customer read: ${x.party.name}`))
    if (!x.lines.length) failed('lines', (nl) => (nl ? 'Geen bestelregels gevonden' : 'No order lines found'))
    else if (x.lines.some((l) => !l.qty_milli || l.qty_milli < 0)) warn('lines', (nl) => (nl ? 'Niet bij elke regel staat een aantal' : 'Not every line has a quantity'))
    else ok('lines', (nl) => (nl ? `${x.lines.length} bestelregels met aantal gelezen` : `${x.lines.length} order lines with a quantity read`))
  } else {
    const { net_cents: net, vat_cents: vat, gross_cents: gross, issue_date: issued, due_date: due } = x

    if (x.number) ok('number', (nl) => (nl ? `Factuurnummer gelezen: ${x.number}` : `Invoice number read: ${x.number}`))
    else failed('number', (nl) => (nl ? 'Factuurnummer niet gevonden' : 'Invoice number not found'))

    if (!x.party.name) failed('party.name', (nl) => (nl ? 'Naam van de leverancier niet gevonden' : 'Supplier name not found'))
    else if (isOwn) failed('party.name', (nl) => (nl ? `Als leverancier is uw eigen bedrijf gelezen (${x.party.name})` : `Your own company was read as the supplier (${x.party.name})`))
    // a postcode, or a street with a house number, is an address that was taken for the name
    else if (isAddress(x.party.name))
      warn('party.name', (nl) => (nl ? `Als naam van de leverancier is een adres gelezen (${x.party.name})` : `An address was read as the supplier's name (${x.party.name})`))
    else ok('party.name', (nl) => (nl ? `Leverancier gelezen: ${x.party.name}` : `Supplier read: ${x.party.name}`))

    if (!issued) failed('issue_date', (nl) => (nl ? 'Factuurdatum niet gevonden' : 'Invoice date not found'))
    else if (issued > ctx.today) failed('issue_date', (nl) => (nl ? `Factuurdatum ${issued} ligt in de toekomst (vandaag is het ${ctx.today})` : `Invoice date ${issued} is in the future (today is ${ctx.today})`))
    else if (due && due < issued) failed('due_date', (nl) => (nl ? `Vervaldatum ${due} ligt vóór de factuurdatum ${issued}` : `Due date ${due} is before the invoice date ${issued}`))
    else ok('issue_date', (nl) => (nl ? 'Datums zijn logisch' : 'Dates are plausible'))

    if (currency) ok('currency', (nl) => (nl ? `Valuta ${currency}` : `Currency ${currency}`))
    else if (x.currency) failed('currency', (nl) => (nl ? `Valuta ${x.currency} wordt niet ondersteund` : `Currency ${x.currency} is not supported`))
    else warn('currency', (nl) => (nl ? 'Valuta niet gevonden' : 'Currency not found')) // many Dutch invoices print no currency sign

    const iban = x.party.iban
    const known = (ctx.knownIbans ?? []).map(normalizeIban)
    if (!iban) add('info', 'party.iban', (nl) => (nl ? 'Geen IBAN op het document' : 'No IBAN on the document'))
    else if (!isValidIban(iban)) failed('party.iban', (nl) => (nl ? `IBAN ${iban} is ongeldig: het controlegetal klopt niet` : `IBAN ${iban} is invalid: the check digits do not match`))
    else if (known.length && !known.includes(iban)) warn('party.iban', (nl) => (nl ? `IBAN ${iban} wijkt af van het bekende rekeningnummer van deze leverancier` : `IBAN ${iban} differs from the account known for this supplier`))
    else ok('party.iban', (nl) => known.length
      ? (nl ? 'IBAN is geldig en bekend bij deze leverancier' : 'IBAN is valid and known for this supplier')
      : (nl ? `IBAN ${iban} is geldig` : `IBAN ${iban} is valid`)) // nothing to compare it with: the number itself is shown, text nobody can see in a PDF is read too

    // quantity x price = line total: within 1 cent, plus half a cent per unit because the unit price is only known
    // to the cent (250 at 39,90 per 100 arrives here as 250 x 0,40 with a line total of 99,75)
    let compared = 0
    let off = 0
    x.lines.forEach((l, i) => {
      const { qty_milli: q, unit_price_cents: p, net_cents: n } = l
      if (q == null || p == null || n == null) return
      compared++
      const no = i + 1
      // values no real document has (a barcode read as a quantity) would overflow the exact arithmetic
      if (!Number.isSafeInteger(q * p) || !Number.isSafeInteger(n * QTY_SCALE)) {
        off++
        return failed(`lines.${i}.qty_milli`, (nl) => (nl ? `Regel ${no}: aantal of prijs is onwaarschijnlijk groot` : `Line ${no}: quantity or price is implausibly large`))
      }
      const calc = mulDiv(q, p, QTY_SCALE)
      if (l.discount_bp && Math.abs(lineNet(q, Math.abs(p), l.discount_bp) - Math.abs(n)) <= 1) return // the printed discount explains it
      if (2 * Math.abs(n * QTY_SCALE - q * p) <= Math.abs(q) + 2 * QTY_SCALE) return
      off++
      // the one repair: the reader took a number from the description for the quantity ("250 st.", "1kg") and
      // total / price divides exactly. Anything else (a line discount, for one) is reported, not changed.
      const fromDescription = (l.description.match(/\d+(?:[.,]\d+)?/g) ?? []).some((t) => parseQty(t) === q)
      if (fromDescription && p !== 0 && n !== 0 && (n * QTY_SCALE) % p === 0) {
        const repaired = (n * QTY_SCALE) / p
        l.qty_milli = repaired
        warn(`lines.${i}.qty_milli`, (nl, m, qty) => nl
          ? `Regel ${no}: aantal aangepast van ${qty(q)} naar ${qty(repaired)}, want ${qty(q)} × ${m(p)} is ${m(calc)} en op het document staat ${m(n)}`
          : `Line ${no}: quantity changed from ${qty(q)} to ${qty(repaired)}, because ${qty(q)} × ${m(p)} is ${m(calc)} and the document says ${m(n)}`)
      } else {
        failed(`lines.${i}.net_cents`, (nl, m, qty) => nl
          ? `Regel ${no}: ${qty(q)} × ${m(p)} is ${m(calc)}, maar op het document staat ${m(n)}`
          : `Line ${no}: ${qty(q)} × ${m(p)} is ${m(calc)}, but the document says ${m(n)}`)
      }
    })
    if (compared && !off) ok('lines', (nl) => (nl ? 'Aantal × prijs klopt op elke regel' : 'Quantity × price is right on every line'))

    // lines add up to the net total
    const nets = x.lines.map((l) => l.net_cents)
    const sum = nets.reduce<number>((s, n) => s + (n ?? 0), 0)
    if (!nets.length) warn('lines', (nl) => (nl ? 'Geen factuurregels gelezen' : 'No invoice lines read'))
    else if (net == null || nets.includes(null)) warn('net_cents', (nl) => (nl ? 'De regels konden niet met het totaal excl. btw worden vergeleken' : 'The lines could not be compared with the total excl. VAT'))
    else if (sum !== net) failed('net_cents', (nl, m) => (nl ? `De regels tellen op tot ${m(sum)}, maar het totaal excl. btw is ${m(net)}` : `The lines add up to ${m(sum)}, but the total excl. VAT is ${m(net)}`))
    else ok('net_cents', (nl, m) => (nl ? `De regels tellen op tot het totaal excl. btw (${m(net)})` : `The lines add up to the total excl. VAT (${m(net)})`))

    // net + VAT = gross
    if (net == null || vat == null || gross == null) warn('gross_cents', (nl) => (nl ? 'Totaal excl. btw, btw of totaal incl. btw ontbreekt' : 'The total excl. VAT, the VAT or the total incl. VAT is missing'))
    else if (net + vat !== gross) failed('gross_cents', (nl, m) => (nl ? `${m(net)} + ${m(vat)} btw is ${m(net + vat)}, maar het totaal incl. btw is ${m(gross)}` : `${m(net)} + ${m(vat)} VAT is ${m(net + vat)}, but the total incl. VAT is ${m(gross)}`))
    else ok('gross_cents', (nl, m) => (nl ? `${m(net)} + ${m(vat)} btw = ${m(gross)}` : `${m(net)} + ${m(vat)} VAT = ${m(gross)}`))

    // VAT per rate, within 1 cent per rate (a missing VAT amount is already reported above)
    if (vat != null) {
      const bases = new Map<number, number>()
      for (const l of x.lines) if (l.vat_rate_bp != null && l.net_cents != null) bases.set(l.vat_rate_bp, (bases.get(l.vat_rate_bp) ?? 0) + l.net_cents)
      const rated = x.lines.length > 0 && x.lines.every((l) => l.vat_rate_bp != null && l.net_cents != null)
      const sane = [...bases].every(([rate, base]) => rate >= 0 && rate <= BP_SCALE && Number.isSafeInteger(base))
      if (!rated || !sane) {
        if (vat === 0) ok('vat_cents', (nl) => (nl ? 'Er is geen btw berekend' : 'No VAT is charged'))
        else warn('vat_cents', (nl) => (nl ? 'De btw kon niet per tarief worden nagerekend' : 'The VAT could not be recomputed per rate'))
      } else {
        const calc = [...bases].reduce((s, [rate, base]) => s + taxOn(base, rate), 0)
        if (Math.abs(calc - vat) > bases.size) failed('vat_cents', (nl, m) => (nl ? `De btw per tarief is samen ${m(calc)}, maar op het document staat ${m(vat)}` : `The VAT per rate adds up to ${m(calc)}, but the document says ${m(vat)}`))
        else ok('vat_cents', (nl, m) => (nl ? `De btw per tarief klopt (${m(vat)})` : `The VAT per rate is right (${m(vat)})`))
      }
    }
  }

  const counted = evidence.filter((e) => e.kind !== 'info')
  const passed = counted.filter((e) => e.kind === 'check_ok').length
  return {
    extracted: x,
    evidence,
    certainty: !counted.length || counted.some((e) => e.kind === 'check_failed') ? 'unsure' : passed < counted.length ? 'check' : 'sure',
    score: counted.length ? Math.round((100 * passed) / counted.length) : 0,
  }
}
