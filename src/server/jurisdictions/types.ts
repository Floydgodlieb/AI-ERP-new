// What a country must supply. The core only knows tax codes, return boxes and account roles;
// everything that is specific to one country lives behind this interface.
import type { ISODate } from '../../shared/dates'
import type { AccountGroup, AccountRole, AccountType, CompanyProfile, Contact, L10n, TaxCode } from '../../shared/types'

export interface AccountSeed {
  code: string
  name: L10n
  type: AccountType
  grp: AccountGroup
  role?: AccountRole
  ref_code?: string
}

/** Accounts are referenced by chart code; initCompany resolves them to ids. */
export interface TaxCodeSeed {
  code: string
  direction: 'sale' | 'purchase'
  name: L10n
  rate_bp: number
  treatment: TaxCode['treatment']
  tax_account?: string
  rc_account?: string
  box_base?: string
  box_tax?: string
  box_deduct?: string
  einvoice_category?: string
  einvoice_reason?: string
  note?: L10n // mandatory invoice wording
}

/** Amounts per return box, in cents. Sales and tax due are credit-positive, purchases and deductions debit-positive. */
export type BoxAmounts = Record<string, { base_cents: number; tax_cents: number }>

export interface ReturnBox { code: string; label: L10n; section: L10n; hasBase: boolean; hasTax: boolean }

export interface InvoiceIssue { severity: 'error' | 'warning'; code: string; text: L10n }

/** What the pack needs to judge a document: who sells, who buys and the tax codes used on its lines. */
export interface InvoiceIssueDoc {
  kind: 'sale' | 'purchase'
  company: CompanyProfile
  contact: Pick<Contact, 'country' | 'vat_id'>
  taxCodes: Pick<TaxCode, 'code' | 'treatment' | 'rate_bp'>[]
}

export interface TaxCodeContext {
  direction: 'sale' | 'purchase'
  country: string // the contact's country
  hasVatId: boolean // the contact is a VAT-registered business
  goods: boolean // false = services
  rate_bp?: number // the item's usual domestic rate; default: the standard rate
}

export interface JurisdictionPack {
  code: string
  name: L10n
  baseCurrency: string
  locale: string
  legalForms: { code: string; name: L10n }[]
  accounts: AccountSeed[]
  /** Chart code of the ledger account the first bank account links to; further bank accounts take the next free code. */
  bankAccountCode: string
  taxCodes: TaxCodeSeed[]
  taxReturn: {
    boxes: ReturnBox[]
    /** Unrounded sums per box in, the figures as filed out (every box of `boxes`, computed ones included). */
    finalize(raw: BoxAmounts): { boxes: BoxAmounts; payable_cents: number }
    dueDate(periodEnd: ISODate, period?: CompanyProfile['vat_period']): ISODate
    period: CompanyProfile['vat_period'] // default filing frequency
  }
  validate: { vatId(s: string): boolean; companyNo(s: string): boolean }
  invoiceIssues(doc: InvoiceIssueDoc): InvoiceIssue[]
  suggestTaxCode(ctx: TaxCodeContext): string
  einvoice: { customizationId: string; profileId: string; companyScheme: string; vatScheme: string }
  corporateTax?(profitCents: number, legalForm: string): number // forecast estimate only
}
