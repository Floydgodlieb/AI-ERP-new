// Document text -> ExtractedInvoice. The rules decide what kind of document it is; the local model (when there
// is one) reads invoices and order e-mails, and the rules' own reading is the fallback. The model only copies:
// conversion to cents and thousandths, the VAT total and the due date are done in code.
import { z } from 'zod'
import { isISODate } from '../../shared/dates'
import { parseAmount, parseQty } from '../../shared/money'
import { ExtractedInvoice, MAX_INVOICE_LINES, type AiSettings } from '../../shared/types'
import { generateJson } from './engine'
import { finish, parseByRules, parseDate } from './rules/invoice'

export interface Extraction { extracted: ExtractedInvoice; engine: string }

// Prompt and schema as measured in research/ai.md (25/25 fields). Keep byte-identical: Ollama caches the evaluated prefix.
const INVOICE_SYSTEM = `You are a data-extraction engine for supplier invoices written in Dutch or English.
Rules:
- Copy values from the document. Never calculate, correct, guess or invent a value. If a field is not printed in the document, use null.
- Dates: output as YYYY-MM-DD. Dutch and British dates are day-month-year: "03-11-2026" is 2026-11-03.
- due_date: only when a due date (Dutch: vervaldatum) is printed; otherwise null. payment_term_days: the printed payment term in days, otherwise null.
- Money: a decimal number with a dot as decimal separator and no thousands separator. Dutch "€ 1.500,00" is 1500.00 and "€ 12,50" is 12.50; English "£1,149.00" is 1149.00. Keep minus signs.
- quantity: a number; a Dutch decimal comma becomes a dot ("2,5" is 2.5).
- supplier_company_number: the chamber-of-commerce / company registration number (Dutch: KvK), digits only; null when not printed.
- supplier_vat_id: the supplier VAT number (Dutch: BTW-nummer, for example NL001234567B01), without spaces.
- supplier_iban: the IBAN without spaces.
- lines: one entry per invoice line, in document order, including discount lines. Subtotals, VAT rows and totals are not lines.
- vat_rate_percent: the VAT percentage printed for the line (9, 21, 0); null when no rate is printed on the line.
- vat_breakdown: one entry per VAT row in the totals block (Dutch: "BTW 9%", "BTW 21%"), with the VAT amount of that row.
- The supplier is the company that sent the invoice, not the customer it is addressed to.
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

const INVOICE_SCHEMA = object({
  supplier_name: str,
  supplier_company_number: strOrNull,
  supplier_vat_id: strOrNull,
  supplier_iban: strOrNull,
  invoice_number: str,
  invoice_date: str,
  due_date: strOrNull,
  payment_term_days: { type: ['integer', 'null'] },
  currency: { type: 'string', enum: ['EUR', 'USD', 'GBP'] },
  lines: { type: 'array', items: object({ description: str, quantity: num, unit_price: num, vat_rate_percent: numOrNull, line_total_excl_vat: num }) },
  vat_breakdown: { type: 'array', items: object({ vat_rate_percent: num, vat_amount: num }) },
  total_excl_vat: num,
  total_incl_vat: num,
})
const ORDER_SCHEMA = object({ customer_name: strOrNull, lines: { type: 'array', items: object({ description: str, quantity: numOrNull }) } })

const ModelInvoice = z.object({
  supplier_name: z.string(),
  supplier_company_number: z.string().nullable(),
  supplier_vat_id: z.string().nullable(),
  supplier_iban: z.string().nullable(),
  invoice_number: z.string(),
  invoice_date: z.string(),
  due_date: z.string().nullable(),
  payment_term_days: z.int().nullable(),
  currency: z.enum(['EUR', 'USD', 'GBP']),
  lines: z.array(z.object({ description: z.string(), quantity: z.number(), unit_price: z.number(), vat_rate_percent: z.number().nullable(), line_total_excl_vat: z.number() })),
  vat_breakdown: z.array(z.object({ vat_rate_percent: z.number(), vat_amount: z.number() })),
  total_excl_vat: z.number(),
  total_incl_vat: z.number(),
})
const ModelOrder = z.object({ customer_name: z.string().nullable(), lines: z.array(z.object({ description: z.string(), quantity: z.number().nullable() })) })

const bp = (percent: number | null) => (percent == null ? null : Math.round(percent * 100))

async function invoiceByModel(text: string, settings: AiSettings, rules: ExtractedInvoice): Promise<Extraction | null> {
  const out = await generateJson({ settings, system: INVOICE_SYSTEM, prompt: `Invoice text:\n"""\n${text}\n"""`, schema: INVOICE_SCHEMA, parse: ModelInvoice, numPredict: 1500, timeoutMs: 180_000 })
  if (!out) return null
  const d = out.data
  if (d.lines.length > MAX_INVOICE_LINES) return null // more lines than a draft can hold: the model is repeating itself, the rules read the page
  // The model has been seen to invent identifiers (a KvK made from the VAT digits) and to slip a digit in an IBAN
  // (measured live). An identifier it gives that is not printed in the document is replaced by what the rules read.
  const compact = (s: string) => s.replace(/[\s.]/g, '').toUpperCase()
  const page = compact(text)
  const isPrinted = (v: string) => !!compact(v) && page.includes(compact(v))
  const id = (v: string | null, fromRules: string | null) => (v == null ? null : isPrinted(v) ? compact(v) : fromRules)
  const vat_id = id(d.supplier_vat_id, rules.party.vat_id)
  const company_no = id(d.supplier_company_number, rules.party.company_no)
  const date = (v: string | null) => (v == null ? null : isISODate(v) ? v : parseDate(v))
  return {
    engine: out.engine,
    extracted: finish(rules.doc_type, {
      party: {
        ...rules.party, // e-mail and address are not in the model's schema
        name: d.supplier_name,
        vat_id,
        company_no: company_no && /^\d{8}$/.test(company_no) && !vat_id?.includes(company_no) ? company_no : null,
        iban: id(d.supplier_iban, rules.party.iban),
      },
      number: isPrinted(d.invoice_number) ? d.invoice_number : rules.number,
      issue_date: date(d.invoice_date),
      // with a payment term the due date is computed here: the model has been seen to compute one itself, against its rules
      due_date: d.payment_term_days == null ? date(d.due_date) : null,
      term_days: d.payment_term_days,
      currency: d.currency,
      lines: d.lines.map((l) => ({
        description: l.description.trim() || '-',
        qty_milli: parseQty(l.quantity),
        unit_price_cents: parseAmount(l.unit_price),
        net_cents: parseAmount(l.line_total_excl_vat),
        vat_rate_bp: bp(l.vat_rate_percent),
      })),
      vat_rows: d.vat_breakdown.map((v) => ({ rate_bp: bp(v.vat_rate_percent), cents: parseAmount(v.vat_amount) ?? 0 })),
      net_cents: parseAmount(d.total_excl_vat),
      gross_cents: parseAmount(d.total_incl_vat),
    }),
  }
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
 * pass it to checkExtraction. settings null (or AI off, daemon down, bad output) means rules only.
 */
export async function extractInvoice(text: string, settings: AiSettings | null): Promise<Extraction> {
  const rules = parseByRules(text)
  const byModel = !settings || rules.doc_type === 'other' ? null
    : rules.doc_type === 'customer_order' ? await orderByModel(text, settings, rules)
    : await invoiceByModel(text, settings, rules)
  return byModel ?? { extracted: rules, engine: 'rules' }
}
