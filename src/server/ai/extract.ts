// Document text -> ExtractedInvoice. The local model (when there is one) says what kind of document it is and reads
// invoices and order e-mails; the rules' own reading is the fallback. The model only copies:
// conversion to cents and thousandths, the VAT total and the due date are done in code.
import { z } from 'zod'
import { isISODate } from '../../shared/dates'
import { lineNet, parseAmount, parseQty } from '../../shared/money'
import { ExtractedInvoice, MAX_INVOICE_LINES, type AiSettings } from '../../shared/types'
import { generateJson } from './engine'
import { CUSTOMER } from './own'
import { finish, isMail, monthFirst, NOTHING, parseByRules, parseDate, printed, readInvoice, termIn } from './rules/invoice'

export interface Extraction { extracted: ExtractedInvoice; engine: string }

// Measured with aitest/ (docs/reading-test.html): score again after a change. Keep byte-identical per run: Ollama caches the evaluated prefix.
const INVOICE_SYSTEM = `You are a data-extraction engine for supplier invoices written in Dutch, English or German.
Rules:
- Copy values from the document. Never calculate, correct, guess or invent a value. If a field is not printed in the document, use null.
- document_type: what the document itself is. "invoice": it charges the customer (factuur, nota, rekening, declaratie, premienota, Rechnung, receipt that counts as invoice), also when it is already paid. "credit_note": creditnota, creditfactuur, Gutschrift. Not invoices: "quotation" (offerte), "order_confirmation", "delivery_note" (pakbon), "reminder" (herinnering, aanmaning), "statement" (rekeningoverzicht, openstaande posten), "other".
- The page is plain text with its columns kept: a label can stand before, above or in another column than its value.
- "(customer)" is the customer the invoice is addressed to. It is never the supplier.
- supplier_name: the company that sends the invoice and gets the money. Use the full legal name with its legal form (B.V., V.O.F., GmbH, Ltd, U.A.) when it is printed anywhere, often in small print at the bottom; a logo or trade name only when there is nothing else.
- Dates: copy them exactly as they are printed, for example "03-11-2026" or "3 november 2026".
- invoice_date: the date of the invoice itself (factuurdatum, datum, Rechnungsdatum, tax point), not of an order, a delivery or a period.
- invoice_number: the number of this document, not a customer, order, contract, policy or payment reference number.
- due_date: only when a due date (vervaldatum, uiterlijk, te betalen voor, zahlbar bis) is printed; otherwise null. payment_term_days: the printed payment term in days, otherwise null.
- Money: a decimal number with a dot as decimal separator and no thousands separator. Dutch "€ 1.500,00" is 1500.00 and "€ 12,50" is 12.50; English "£1,149.00" is 1149.00. Keep minus signs.
- quantity: a number; a Dutch decimal comma becomes a dot ("2,5" is 2.5).
- supplier_company_number: the chamber-of-commerce / company registration number (Dutch: KvK), digits only; null when not printed.
- supplier_vat_id: the supplier VAT number (Dutch: BTW-nummer, for example NL001234567B01), without spaces.
- supplier_iban: the IBAN without spaces.
- lines: one entry per charged line, in document order, including freight, surcharges and discount lines (negative). Subtotals, VAT rows, totals, payments already made and text without an amount are not lines.
- quantity and unit_price: as printed on that line; null when not printed. A price per 100 or per 1000 is written per piece ("6,80 / 100" is 0.068). line_total_excl_vat: the amount printed at the end of the line.
- vat_rate_percent: the VAT percentage printed for the line (9, 21, 0); null when no rate is printed on the line.
- vat_breakdown: one entry per VAT rate in the totals block ("BTW 9%", "BTW 21%", "MwSt. 19%"): the rate, the amount the VAT is calculated on (base_amount, null when not printed) and the VAT amount. Empty when no VAT is charged. Insurance tax (assurantiebelasting) is not VAT but a line.
- total_excl_vat and total_incl_vat: the totals of the whole invoice, before payments already made. Without VAT both are the same.
Return only JSON.`

const ORDER_SYSTEM = `You are a data-extraction engine for e-mails in which a customer orders products, written in Dutch or English.
Rules:
- Copy values from the e-mail. Never guess or invent a value.
- customer_name: the company that places the order (usually in the signature or the From line); when no company is written, the name of the sender; null when neither is written.
- lines: one entry per ordered product, in the order written. Greetings, questions and delivery wishes are not lines.
- description: the product as written, without the quantity and its unit.
- quantity: a number; a Dutch decimal comma becomes a dot ("2,5" is 2.5); null when no quantity is written.
Return only JSON.`

const str = { type: 'string' }
const num = { type: 'number' }
const strOrNull = { type: ['string', 'null'] }
const numOrNull = { type: ['number', 'null'] }
const object = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties) })

const TYPES = ['invoice', 'credit_note', 'quotation', 'order_confirmation', 'delivery_note', 'reminder', 'statement', 'other'] as const
const INVOICE_SCHEMA = object({
  document_type: { type: 'string', enum: [...TYPES] },
  supplier_name: str,
  supplier_company_number: strOrNull,
  supplier_vat_id: strOrNull,
  supplier_iban: strOrNull,
  invoice_number: str,
  invoice_date: str,
  due_date: strOrNull,
  payment_term_days: { type: ['integer', 'null'] },
  currency: { type: 'string', enum: ['EUR', 'USD', 'GBP'] },
  lines: { type: 'array', items: object({ description: str, quantity: numOrNull, unit_price: numOrNull, vat_rate_percent: numOrNull, line_total_excl_vat: num }) },
  vat_breakdown: { type: 'array', items: object({ vat_rate_percent: num, base_amount: numOrNull, vat_amount: num }) },
  total_excl_vat: num,
  total_incl_vat: num,
})
const ORDER_SCHEMA = object({ customer_name: strOrNull, lines: { type: 'array', items: object({ description: str, quantity: numOrNull }) } })

const ModelInvoice = z.object({
  document_type: z.enum(TYPES),
  supplier_name: z.string(),
  supplier_company_number: z.string().nullable(),
  supplier_vat_id: z.string().nullable(),
  supplier_iban: z.string().nullable(),
  invoice_number: z.string(),
  invoice_date: z.string(),
  due_date: z.string().nullable(),
  payment_term_days: z.int().nullable(),
  currency: z.enum(['EUR', 'USD', 'GBP']),
  lines: z.array(z.object({ description: z.string(), quantity: z.number().nullable(), unit_price: z.number().nullable(), vat_rate_percent: z.number().nullable(), line_total_excl_vat: z.number() })),
  vat_breakdown: z.array(z.object({ vat_rate_percent: z.number(), base_amount: z.number().nullish(), vat_amount: z.number() })),
  total_excl_vat: z.number(),
  total_incl_vat: z.number(),
})
const ModelOrder = z.object({ customer_name: z.string().nullable(), lines: z.array(z.object({ description: z.string(), quantity: z.number().nullable() })) })

const bp = (percent: number | null) => (percent == null ? null : Math.round(percent * 100))

async function invoiceByModel(text: string, settings: AiSettings, rules: ExtractedInvoice): Promise<Extraction | null> {
  const out = await generateJson({ settings, system: INVOICE_SYSTEM, prompt: `Invoice text:\n"""\n${text}\n"""`, schema: INVOICE_SCHEMA, parse: ModelInvoice, numPredict: 4000, timeoutMs: 180_000 })
  if (!out) return null
  const d = out.data
  if (d.document_type !== 'invoice' && d.document_type !== 'credit_note') return { engine: out.engine, extracted: finish('other', NOTHING) }
  if (d.lines.length > MAX_INVOICE_LINES) return null // more lines than a draft can hold: the model is repeating itself, the rules read the page
  // The model has been seen to invent identifiers (a KvK made from the VAT digits) and to slip a digit in an IBAN
  // (measured live). An identifier it gives that is not printed in the document is replaced by what the rules read.
  const compact = (s: string) => s.replace(/[\s.]/g, '').toUpperCase()
  const page = compact(text)
  const isPrinted = (v: string) => !!compact(v) && page.includes(compact(v))
  const id = (v: string | null, fromRules: string | null) => (v == null ? null : isPrinted(v) ? compact(v) : fromRules)
  const vat_id = id(d.supplier_vat_id, rules.party.vat_id)
  const company_no = id(d.supplier_company_number, rules.party.company_no)
  const american = monthFirst(text)
  const date = (v: string | null) => (v == null ? null : isISODate(v) ? v : parseDate(v, american))
  // an amount that is not on the page was made up (VAT on an exempt invoice, a sum of its own): the rules' reading instead
  const onPage = (v: number | null, fromRules: number | null) => (v == null || !printed(text, v) ? fromRules : v)
  const vat_rows = d.vat_breakdown.map((v) => ({ rate_bp: bp(v.vat_rate_percent), cents: parseAmount(v.vat_amount) ?? 0, base_cents: parseAmount(v.base_amount ?? null) }))
    .filter((v) => v.cents === 0 || printed(text, v.cents))
  const vat = vat_rows.reduce((s, v) => s + v.cents, 0)
  let net = onPage(parseAmount(d.total_excl_vat), rules.net_cents)
  let gross = onPage(parseAmount(d.total_incl_vat), rules.gross_cents) ?? (vat ? null : net)
  // one of the two totals taken from the wrong row: the other one and the VAT say what it should be, and that amount is on the page
  if (gross != null && net != null && Math.abs(net) + Math.abs(vat) !== Math.abs(gross)) {
    const less = gross - Math.sign(gross) * Math.abs(vat)
    const more = net + Math.sign(net) * Math.abs(vat)
    if (net === gross && vat && printed(text, less)) net = less
    else if (net === gross && vat && printed(text, more)) gross = more
  }
  const credit = d.document_type === 'credit_note' // never from the signs alone: a model that flips them must not turn a bill into a credit
  return {
    engine: out.engine,
    extracted: finish(credit ? 'credit_note' : 'purchase_invoice', {
      party: {
        ...rules.party, // e-mail and address are not in the model's schema
        name: d.supplier_name.includes(CUSTOMER) ? rules.party.name : d.supplier_name,
        vat_id,
        company_no: company_no && /^\d{8}$/.test(company_no) && !vat_id?.includes(company_no) && (vat_id ?? 'NL').startsWith('NL') ? company_no : null,
        iban: id(d.supplier_iban, rules.party.iban) ?? rules.party.iban,
      },
      number: isPrinted(d.invoice_number) ? d.invoice_number : rules.number,
      issue_date: date(d.invoice_date),
      // with a payment term the due date is computed here: the model has been seen to compute one itself, against its rules
      due_date: d.payment_term_days == null ? date(d.due_date) : null,
      // a term on a credit note is about paying back
      term_days: credit ? null : d.payment_term_days ?? termIn(text),
      currency: d.currency,
      lines: d.lines.map((l) => onItsRow(text, {
        description: l.description.trim() || '-',
        qty_milli: parseQty(l.quantity),
        unit_price_cents: parseAmount(l.unit_price),
        net_cents: parseAmount(l.line_total_excl_vat),
        vat_rate_bp: bp(l.vat_rate_percent),
      })),
      vat_rows,
      net_cents: net,
      gross_cents: gross,
    }),
  }
}

/**
 * Quantity x price is not the line total: the printed row may explain it. Another number on that row is the quantity
 * (kilos next to bags), a percentage on it is a discount, or the price is the line total and the number was a weight.
 */
function onItsRow(text: string, l: ExtractedInvoice['lines'][number]): ExtractedInvoice['lines'][number] {
  const { qty_milli: q, unit_price_cents: p, net_cents: n } = l
  if (q == null || !p || !n || !Number.isSafeInteger(q * p * 10)) return l
  const is = (qty: number, total = Math.abs(n)) => 2 * Math.abs(total * 1000 - Math.abs(qty * p)) <= Math.abs(qty) + 2000
  if (is(q)) return l
  if (Math.abs(p) === Math.abs(n)) return { ...l, qty_milli: 1000 }
  const word = l.description.split(/\s+/).find((w) => w.length > 3) ?? l.description
  const row = text.split('\n').find((r) => r.includes(word) && printed(r, n))
  if (!row) return l
  for (const m of row.matchAll(/(?<![\d.,])(\d{1,2}(?:[.,]\d+)?)\s*%?(?![\d.,])/g)) {
    const discount = (parseQty(m[1]) ?? 0) / 10
    if (Number.isInteger(discount) && discount > 0 && discount < 10_000 && Math.abs(lineNet(Math.abs(q), Math.abs(p), discount) - Math.abs(n)) <= 1) return { ...l, discount_bp: discount }
  }
  const other = [...row.matchAll(/(?<![\d.,])\d{1,3}(?:[ .]\d{3})+(?![\d.,])|(?<![\d.,])\d+(?:,\d{1,3})?(?![\d.,])/g)]
    .map((m) => parseQty(m[0].replace(/[ .](?=\d{3})/g, ''))).find((v) => v && is(v))
  return other ? { ...l, qty_milli: Math.sign(q) * other } : l
}

async function orderByModel(text: string, settings: AiSettings, rules: ExtractedInvoice): Promise<Extraction | null> {
  const out = await generateJson({ settings, system: ORDER_SYSTEM, prompt: `E-mail:\n"""\n${text}\n"""`, schema: ORDER_SCHEMA, parse: ModelOrder, numPredict: 400, timeoutMs: 45_000 })
  if (!out) return null
  return {
    engine: out.engine,
    extracted: ExtractedInvoice.parse({
      ...rules, // sender address, date and postal address come from the headers and the signature
      party: { ...rules.party, name: out.data.customer_name ?? rules.party.name },
      lines: out.data.lines.filter((l) => l.description.trim()).map((l) => ({ description: l.description, qty_milli: parseQty(l.quantity), unit_price_cents: null, net_cents: null, vat_rate_bp: null })),
    }),
  }
}

/**
 * Read an incoming document. Never throws. engine is 'ollama:<model>' or 'rules'; the result is unchecked:
 * pass it to checkExtraction. settings null (or AI off, daemon down, bad output) means rules only. Take the own
 * company off the text first (withoutOwn).
 */
export async function extractInvoice(text: string, settings: AiSettings | null): Promise<Extraction> {
  const rules = parseByRules(text)
  const amounts = /\d[.,]\d{2}(?!\d)/.test(text)
  const byModel = !settings ? null
    : rules.doc_type === 'customer_order' && (isMail(text) || !amounts) ? await orderByModel(text, settings, rules)
    // keywords miss a "premienota" or a letter that charges rent, so the model sees everything with an amount on it; what the rules find on such a page helps it along
    : amounts ? await invoiceByModel(text, settings, rules.number || rules.party.name ? rules : finish('purchase_invoice', readInvoice(text)))
    : null
  return byModel ?? { extracted: rules, engine: 'rules' }
}
