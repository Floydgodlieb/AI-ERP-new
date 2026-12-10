// The contract shared by server, AI layer and web. Row types mirror src/server/schema.sql;
// the zod schemas are the ONLY shapes the deterministic core accepts as input — from the UI,
// from an approved AI proposal, or from the seed generator alike.
import { z } from 'zod'
import type { L10n } from './errors'

export type { L10n }

// ------------------------------------------------------------------ enums

export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'revenue', 'expense'] as const
export type AccountType = (typeof ACCOUNT_TYPES)[number]

/** Reporting groups. Balance sheet groups first, then P&L groups in statement order. */
export const ACCOUNT_GROUPS = [
  'fixed_assets', 'inventory', 'receivables', 'cash', 'other_assets',
  'equity', 'long_term_debt', 'payables', 'tax_liabilities', 'other_liabilities',
  'revenue', 'cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax',
] as const
export type AccountGroup = (typeof ACCOUNT_GROUPS)[number]

/** System roles: how the core finds "the receivables account" without knowing any country's numbering. */
export const ACCOUNT_ROLES = [
  'ar', 'ap', 'vat_settlement', 'inventory', 'cogs', 'revenue_default', 'expense_default',
  'price_variance', 'stock_adjustment', 'fx_result', 'rounding', 'payment_difference',
  'retained_earnings', 'suspense',
] as const
export type AccountRole = (typeof ACCOUNT_ROLES)[number]

export const UNITS = ['pc', 'hr', 'kg', 'box', 'day', 'mo'] as const
export const ORIGINS = ['user', 'ai_approved', 'system', 'seed'] as const
export type Origin = (typeof ORIGINS)[number]

export const PROPOSAL_KINDS = ['bill', 'invoice', 'bank_match', 'purchase_order', 'journal', 'contact', 'reminder'] as const
export type ProposalKind = (typeof PROPOSAL_KINDS)[number]

// ------------------------------------------------------------------ primitives

const id = z.int().positive()
// minor units, may be negative where documented; capped at 10 billion so account totals stay far below 2^53
const cents = z.int().min(-1e12).max(1e12)
const date = z.iso.date() // 'YYYY-MM-DD'
const text = (max = 200) => z.string().trim().min(1).max(max)
const optText = (max = 200) => z.string().trim().max(max).nullish().transform((v) => v || null)
const currency = z.string().regex(/^[A-Z]{3}$/)
const MAX_QTY_MILLI = 1_000_000_000 // 1,000,000 units
const MAX_PRICE = 100_000_000_00 // 100 million

// ------------------------------------------------------------------ core inputs

export const ContactInput = z.object({
  kind: z.enum(['customer', 'supplier', 'both']),
  name: text(120),
  company_no: optText(40),
  vat_id: optText(40),
  iban: optText(40),
  email: optText(120),
  phone: optText(40),
  street: optText(120),
  postal_code: optText(20),
  city: optText(80),
  country: z.string().regex(/^[A-Z]{2}$/).default('NL'),
  payment_terms_days: z.int().min(0).max(365).default(30),
  currency: currency.default('EUR'),
  default_tax_code_id: id.nullish(),
  default_account_id: id.nullish(),
  einvoice_id: optText(60),
  notes: optText(2000),
})
export type ContactInput = z.infer<typeof ContactInput>

export const ItemInput = z.object({
  sku: text(40),
  name_nl: text(120),
  name_en: text(120),
  kind: z.enum(['stock', 'service']),
  category: z.string().trim().max(60).default(''),
  unit: z.enum(UNITS).default('pc'),
  sales_price_cents: cents.min(0).max(MAX_PRICE).default(0),
  purchase_price_cents: cents.min(0).max(MAX_PRICE).default(0),
  sales_tax_code_id: id.nullish(),
  purchase_tax_code_id: id.nullish(),
  revenue_account_id: id.nullish(), // defaults to role revenue_default
  cogs_account_id: id.nullish(), // stock items: defaults to role cogs
  inventory_account_id: id.nullish(), // stock items: defaults to role inventory
  supplier_id: id.nullish(),
  lead_time_days: z.int().min(0).max(365).default(7),
  min_order_qty_milli: z.int().min(1).max(MAX_QTY_MILLI).default(1000),
})
export type ItemInput = z.infer<typeof ItemInput>

export const InvoiceLineInput = z.object({
  item_id: id.nullish(),
  description: text(300),
  qty_milli: z.int().min(-MAX_QTY_MILLI).max(MAX_QTY_MILLI).refine((q) => q !== 0, 'quantity cannot be zero'),
  unit_price_fc: cents.min(0).max(MAX_PRICE), // excl. tax
  discount_bp: z.int().min(0).max(10_000).default(0),
  tax_code_id: id,
  account_id: id.nullish(), // default: item's account, else contact default, else role revenue_default / expense_default
})
export type InvoiceLineInput = z.infer<typeof InvoiceLineInput>

/** A sales invoice or a purchase bill. Totals are never part of the input: the core computes them. */
/** The most lines one invoice or bill can hold; a document with more cannot become a draft. */
export const MAX_INVOICE_LINES = 200

export const InvoiceInput = z.object({
  kind: z.enum(['sale', 'purchase']),
  contact_id: id,
  issue_date: date,
  due_date: date.nullish(), // default: issue_date + contact payment terms
  currency: currency.nullish(), // default: contact currency
  fx_rate_micro: z.int().positive().nullish(), // default: rate table on issue_date (1_000_000 for base currency)
  external_ref: optText(60), // purchase: supplier's invoice number (unique per supplier)
  notes: optText(2000),
  document_id: id.nullish(),
  po_id: id.nullish(),
  lines: z.array(InvoiceLineInput).min(1).max(MAX_INVOICE_LINES),
})
export type InvoiceInput = z.infer<typeof InvoiceInput>

export const JournalLineInput = z.object({
  account_id: id,
  debit_cents: cents.min(0).default(0),
  credit_cents: cents.min(0).default(0),
  contact_id: id.nullish(),
  tax_code_id: id.nullish(),
  tax_kind: z.enum(['base', 'tax', 'deduct']).nullish(),
  memo: optText(300),
})
export const JournalInput = z.object({
  date,
  description: text(300),
  lines: z.array(JournalLineInput).min(2).max(200),
})
export type JournalInput = z.infer<typeof JournalInput>

/** A ledger account the user adds to the chart. A system role is never part of the input. */
export const AccountInput = z.object({
  code: text(20),
  name_nl: text(120),
  name_en: optText(120), // default: the Dutch name
  type: z.enum(ACCOUNT_TYPES),
  grp: z.enum(ACCOUNT_GROUPS), // must be a group of the account's type
})
export type AccountInput = z.infer<typeof AccountInput>

/** Code and role never change; type and group only while the account is unused. */
export const AccountPatch = z.strictObject({
  name_nl: text(120), name_en: text(120), type: z.enum(ACCOUNT_TYPES), grp: z.enum(ACCOUNT_GROUPS), active: z.boolean(),
}).partial()
export type AccountPatch = z.infer<typeof AccountPatch>

/** Record money received for / paid on one invoice outside a bank import ("mark as paid"). */
export const PaymentInput = z.object({
  invoice_id: id,
  date,
  bank_account_id: id,
  amount_fc: cents.refine((a) => a !== 0, 'amount cannot be zero'), // invoice currency, sign of the invoice gross
  amount_cents: cents.nullish(), // base-currency value actually received/paid; default: converted at the invoice rate
})
export type PaymentInput = z.infer<typeof PaymentInput>

/**
 * Explain one bank line. The allocations must add up to the absolute bank amount.
 *  - invoice: settles (part of) a posted invoice.
 *  - account: books straight to a ledger account; with a tax code the amount is treated as tax-inclusive.
 */
export const BankAllocation = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('invoice'),
    invoice_id: id,
    amount_cents: cents.positive(), // base-currency money that moved on the bank line
    amount_fc: cents.positive().nullish(), // foreign-currency invoices: part settled; default = the whole open amount
  }),
  z.object({
    type: z.literal('account'),
    account_id: id,
    amount_cents: cents.positive(),
    tax_code_id: id.nullish(),
    contact_id: id.nullish(),
    memo: optText(300),
  }),
])
export const BankReconcileInput = z.object({
  bank_tx_id: id,
  allocations: z.array(BankAllocation).min(1).max(50),
})
export type BankReconcileInput = z.infer<typeof BankReconcileInput>

export const BankTxInput = z.object({
  bank_account_id: id,
  date,
  amount_cents: cents.refine((a) => a !== 0, 'amount cannot be zero'),
  counterparty_name: optText(140),
  counterparty_iban: optText(40),
  description: z.string().trim().max(500).default(''),
  external_id: optText(120),
})
export type BankTxInput = z.infer<typeof BankTxInput>

export const PurchaseOrderInput = z.object({
  supplier_id: id,
  order_date: date,
  expected_date: date.nullish(),
  notes: optText(2000),
  lines: z
    .array(
      z.object({
        item_id: id,
        description: optText(300), // default: item name
        qty_milli: z.int().positive().max(MAX_QTY_MILLI),
        unit_price_fc: cents.min(0).max(MAX_PRICE).nullish(), // default: item purchase price
      }),
    )
    .min(1)
    .max(200),
})
export type PurchaseOrderInput = z.infer<typeof PurchaseOrderInput>

export const StockAdjustmentInput = z.object({
  item_id: id,
  date,
  qty_milli: z.int().min(-MAX_QTY_MILLI).max(MAX_QTY_MILLI).refine((q) => q !== 0, 'quantity cannot be zero'),
  unit_cost_cents: cents.min(0).max(MAX_PRICE).nullish(), // increases only; default: current average cost
  memo: optText(300),
})
export type StockAdjustmentInput = z.infer<typeof StockAdjustmentInput>

// ------------------------------------------------------------------ AI proposals

/** Why the AI (or a rule) suggests something, and which deterministic checks it passed or failed. */
export const Evidence = z.object({
  kind: z.enum(['check_ok', 'check_failed', 'info', 'warning']),
  text: z.object({ nl: z.string(), en: z.string() }),
  field: z.string().optional(), // payload field this is about, for inline highlighting
})
export type Evidence = z.infer<typeof Evidence>

export const ReminderPayload = z.object({
  contact_id: id,
  invoice_ids: z.array(id).min(1),
  subject: z.object({ nl: z.string(), en: z.string() }),
  body: z.object({ nl: z.string(), en: z.string() }),
})
export type ReminderPayload = z.infer<typeof ReminderPayload>

/** bill / invoice proposals may bring a not-yet-existing contact; approval creates it first. */
export const InvoiceProposalPayload = z.object({
  invoice: InvoiceInput.extend({ contact_id: id.nullish() }),
  new_contact: ContactInput.nullish(),
})
export type InvoiceProposalPayload = z.infer<typeof InvoiceProposalPayload>

/** Payload schema per proposal kind: exactly what the core receives when a human approves. */
export const PROPOSAL_PAYLOADS = {
  bill: InvoiceProposalPayload,
  invoice: InvoiceProposalPayload,
  bank_match: BankReconcileInput,
  purchase_order: PurchaseOrderInput,
  journal: JournalInput,
  contact: ContactInput,
  reminder: ReminderPayload,
} as const satisfies Record<ProposalKind, z.ZodType>

/**
 * What was read from an incoming document (PDF, e-mail, UBL), normalised: integer cents, ISO dates.
 * Produced by the LLM path, the rule-based path and the UBL parser alike; nothing in here is trusted
 * until the deterministic checks have run and a human has approved the resulting proposal.
 */
const nstr = z.string().trim().min(1).nullable().catch(null)
const nint = z.int().nullable().catch(null)
export const ExtractedInvoice = z.object({
  doc_type: z.enum(['purchase_invoice', 'credit_note', 'customer_order', 'other']),
  party: z.object({ // the other side: supplier on a purchase invoice, customer on an order
    name: nstr, vat_id: nstr, company_no: nstr, iban: nstr, email: nstr,
    street: nstr, postal_code: nstr, city: nstr, country: nstr,
  }),
  number: nstr, // the document's own number (supplier's invoice number)
  issue_date: date.nullable().catch(null),
  due_date: date.nullable().catch(null),
  currency: nstr,
  lines: z.array(z.object({
    description: z.string().trim().min(1),
    qty_milli: nint,
    unit_price_cents: nint, // excl. tax
    net_cents: nint,
    vat_rate_bp: nint,
    discount_bp: z.int().optional(), // a printed line discount that explains the line total
  })),
  net_cents: nint,
  vat_cents: nint,
  gross_cents: nint,
  // the VAT block, when it adds up: one row per rate, net + VAT. The way out when the lines cannot be read
  vat_rows: z.array(z.object({ rate_bp: z.int(), base_cents: z.int(), vat_cents: z.int() })).optional(),
})
export type ExtractedInvoice = z.infer<typeof ExtractedInvoice>

// ------------------------------------------------------------------ rows (mirror schema.sql)

export interface Account { id: number; code: string; name_nl: string; name_en: string; type: AccountType; grp: AccountGroup; role: AccountRole | null; ref_code: string | null; active: number }

export interface TaxCode {
  id: number; code: string; jurisdiction: string; direction: 'sale' | 'purchase'; name_nl: string; name_en: string
  rate_bp: number; treatment: 'standard' | 'reverse_charge' | 'exempt' | 'out_of_scope'
  tax_account_id: number | null; rc_account_id: number | null
  box_base: string | null; box_tax: string | null; box_deduct: string | null
  einvoice_category: string | null; einvoice_reason: string | null; note_nl: string | null; note_en: string | null; active: number
}

export interface Contact {
  id: number; kind: 'customer' | 'supplier' | 'both'; name: string; company_no: string | null; vat_id: string | null
  iban: string | null; email: string | null; phone: string | null; street: string | null; postal_code: string | null
  city: string | null; country: string; payment_terms_days: number; currency: string
  default_tax_code_id: number | null; default_account_id: number | null; einvoice_id: string | null
  notes: string | null; active: number; created_at: string
}

export interface Item {
  id: number; sku: string; name_nl: string; name_en: string; kind: 'stock' | 'service'; category: string
  unit: (typeof UNITS)[number]; sales_price_cents: number; purchase_price_cents: number
  sales_tax_code_id: number | null; purchase_tax_code_id: number | null
  revenue_account_id: number; cogs_account_id: number | null; inventory_account_id: number | null
  supplier_id: number | null; lead_time_days: number; min_order_qty_milli: number
  on_hand_milli: number; stock_value_cents: number; active: number
}

export interface Invoice {
  id: number; kind: 'sale' | 'purchase'; status: 'draft' | 'posted'; number: string | null; external_ref: string | null
  contact_id: number; issue_date: string; due_date: string; currency: string; fx_rate_micro: number
  credit_of_id: number | null; net_fc: number; tax_fc: number; gross_fc: number
  net_cents: number; tax_cents: number; gross_cents: number; paid_fc: number
  journal_entry_id: number | null; document_id: number | null; po_id: number | null
  notes: string | null; origin: Origin; created_at: string; posted_at: string | null
}

export interface InvoiceLine {
  id: number; invoice_id: number; line_no: number; item_id: number | null; description: string
  qty_milli: number; unit_price_fc: number; discount_bp: number; tax_code_id: number; account_id: number; net_fc: number
}

/** Per-tax-code breakdown of a document, as shown on the invoice and in the e-invoice. */
export interface TaxLine { tax_code_id: number; code: string; rate_bp: number; base_fc: number; tax_fc: number }

export interface JournalEntry {
  id: number; entry_no: number | null; date: string; description: string; source_type: string; source_id: number | null
  reverses_id: number | null; origin: Origin; status: 'building' | 'posted'; posted_at: string | null
  prev_hash: string | null; hash: string | null
}

export interface JournalLine {
  id: number; entry_id: number; line_no: number; account_id: number; debit_cents: number; credit_cents: number
  currency: string | null; amount_fc: number | null; contact_id: number | null; item_id: number | null
  tax_code_id: number | null; tax_kind: 'base' | 'tax' | 'deduct' | null; memo: string | null
}

export interface BankAccount { id: number; name: string; iban: string; currency: string; account_id: number }

export interface BankTransaction {
  id: number; bank_account_id: number; date: string; amount_cents: number; counterparty_name: string | null
  counterparty_iban: string | null; description: string; external_id: string | null
  status: 'open' | 'reconciled'; journal_entry_id: number | null; manual: number; created_at: string
}

export interface Payment {
  id: number; invoice_id: number; date: string; amount_fc: number; amount_cents: number
  method: 'bank' | 'credit_note'; bank_tx_id: number | null; journal_entry_id: number | null; created_at: string
}

export interface StockMove {
  id: number; item_id: number; date: string; qty_milli: number; value_cents: number
  reason: 'purchase' | 'sale' | 'sale_return' | 'purchase_return' | 'adjustment' | 'opening'
  invoice_line_id: number | null; journal_entry_id: number
}

export interface PurchaseOrder {
  id: number; number: string | null; supplier_id: number; status: 'draft' | 'ordered' | 'received' | 'cancelled'
  order_date: string; expected_date: string | null; currency: string; notes: string | null; origin: Origin; created_at: string
}
export interface PurchaseOrderLine { id: number; po_id: number; line_no: number; item_id: number; description: string; qty_milli: number; unit_price_fc: number }

export interface DocumentRow {
  id: number; filename: string; mime: string; size: number; sha256: string; path: string | null; text: string | null
  kind: 'unknown' | 'purchase_invoice' | 'customer_order' | 'other'; status: 'new' | 'processed' | 'failed'
  error: string | null; received_at: string
}

export interface ProposalRow {
  id: number; kind: ProposalKind; status: 'pending' | 'approved' | 'rejected' | 'superseded'
  title_nl: string; title_en: string; payload: string; evidence: string; confidence: number; engine: string
  dedupe_key: string | null; document_id: number | null; bank_tx_id: number | null
  result_type: string | null; result_id: number | null; created_at: string; decided_at: string | null
}

export interface TaxReturnRow {
  id: number; jurisdiction: string; period_start: string; period_end: string; boxes: string
  payable_cents: number; due_date: string; journal_entry_id: number | null; filed_at: string
}

/** settings key 'company' */
export interface CompanyProfile {
  name: string; legal_form: string; jurisdiction: string; base_currency: string
  company_no: string; vat_id: string; iban: string; email: string; phone: string
  street: string; postal_code: string; city: string; country: string
  vat_period: 'month' | 'quarter' | 'year'
}

/** settings key 'ai' */
export interface AiSettings { enabled: boolean; base_url: string; model: string | null; timeout_ms: number }

/** Error body of every non-2xx API response. */
export interface ApiError { error: { code: string; message: L10n; details?: unknown } }

// ------------------------------------------------------------------ cross-cutting API shapes (fixed contract)

/** GET /api/settings/meta — everything pickers and the shell need, fetched once and cached. */
export interface Meta {
  company: CompanyProfile | null
  today: string
  lock_date: string | null
  accounts: Account[]
  tax_codes: TaxCode[]
  bank_accounts: BankAccount[]
  ai: { available: boolean; engine: string; model: string | null } // engine: 'ollama' | 'rules'
}

/** GET /api/insights/counts — the single source for the Today card, nav badges and queue headers. */
export interface Counts {
  checked: number // items the system processed without needing the user (coverage counter)
  proposals: number // pending AI proposals
  bank_open: number // bank lines still to explain
  drafts: number // draft invoices and bills
  reorder: number // stock items at or below their reorder point
  overdue_receivables: number
}

/** One posted journal line as returned by GET /api/ledger/lines (the universal drill-down). */
export interface GlRow {
  line_id: number; entry_id: number; entry_no: number; date: string; description: string
  source_type: string; source_id: number | null; origin: Origin
  account_id: number; account_code: string; account_name_nl: string; account_name_en: string
  debit_cents: number; credit_cents: number; amount_cents: number // debit-positive
  contact_id: number | null; contact_name: string | null; item_id: number | null
  tax_code: string | null; tax_kind: 'base' | 'tax' | 'deduct' | null; memo: string | null
}
/**
 * Query of GET /api/ledger/lines; all optional, combined with AND. `box` = tax-return box code.
 * `statement` = only lines on profit-and-loss accounts (revenue, expense) or only on balance-sheet accounts:
 * the result of a year is a figure of the first kind, with no account of its own.
 */
export interface GlQuery {
  account_id?: number; grp?: AccountGroup; type?: AccountType; from?: string; to?: string
  contact_id?: number; item_id?: number; tax_code?: string; box?: string; source_type?: string
  statement?: 'pnl' | 'balance'; entry_id?: number; limit?: number; offset?: number
}
export interface GlResult { rows: GlRow[]; count: number; total_cents: number }

/** GET /api/ledger/entries/:id — an entry with its lines and where it came from. */
export interface EntryDetail {
  entry: JournalEntry
  lines: (JournalLine & { account_code: string; account_name_nl: string; account_name_en: string; contact_name: string | null })[]
  source: { type: string; id: number; label: L10n; href: string | null } | null // href = in-app route of the source document
  prepared_by: { engine: string; decided_at: string | null } | null // set when the entry came from an approved proposal
}
