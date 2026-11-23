// Contacts, items and the read side of accounts and tax codes.
import type { z } from 'zod'
import { DomainError, notFound } from '../../shared/errors'
import { AccountInput, AccountPatch, ContactInput, ItemInput, type Account, type AccountGroup, type AccountType, type Contact, type Item, type Origin, type TaxCode } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'
import { all, get, run, tx, type DB } from '../db'
import { audit } from './audit'
import { getCompany, packOf } from './company'
import { accountByRole, controlAccountError, controlOf } from './ledger'

const invalid = (code: string, nl: string, en: string) => new DomainError(code, { nl, en })
const placeholders = (cols: readonly string[]) => cols.map(() => '?').join(', ')
const assignments = (cols: readonly string[]) => cols.map((c) => `${c} = ?`).join(', ')

// ------------------------------------------------------------------ contacts

const CONTACT_COLS = ['kind', 'name', 'company_no', 'vat_id', 'iban', 'email', 'phone', 'street', 'postal_code', 'city', 'country',
  'payment_terms_days', 'currency', 'default_tax_code_id', 'default_account_id', 'einvoice_id', 'notes'] as const

/**
 * Normalise and check identifiers. Throws INVALID_IBAN, INVALID_VAT_ID, INVALID_COMPANY_NO.
 * shortcut: VAT ids and company numbers of foreign contacts are stored unchecked; only VIES could confirm them.
 */
function checkedContact(db: DB, input: unknown): ContactInput {
  const c = ContactInput.parse(input)
  if (c.iban) {
    c.iban = normalizeIban(c.iban)
    if (!isValidIban(c.iban)) throw invalid('INVALID_IBAN', 'Dit IBAN klopt niet', 'This IBAN is not valid')
  }
  if (c.vat_id) c.vat_id = c.vat_id.replace(/[\s.]/g, '').toUpperCase()
  if (c.country === getCompany(db).country) {
    const { validate } = packOf(db)
    if (c.vat_id && !validate.vatId(c.vat_id)) throw invalid('INVALID_VAT_ID', 'Dit btw-nummer klopt niet', 'This VAT number is not valid')
    if (c.company_no && !validate.companyNo(c.company_no)) throw invalid('INVALID_COMPANY_NO', 'Dit KVK-nummer klopt niet', 'This company registration number is not valid')
  }
  return c
}

export function getContact(db: DB, id: number): Contact {
  const contact = get<Contact>(db, 'SELECT * FROM contacts WHERE id = ?', id)
  if (!contact) throw notFound('Contact')
  return contact
}

/** All contacts by name, inactive ones included. `kind` also returns contacts that are both customer and supplier. */
export function listContacts(db: DB, kind?: 'customer' | 'supplier'): Contact[] {
  return kind
    ? all<Contact>(db, "SELECT * FROM contacts WHERE kind IN (?, 'both') ORDER BY name COLLATE NOCASE, id", kind)
    : all<Contact>(db, 'SELECT * FROM contacts ORDER BY name COLLATE NOCASE, id')
}

export function createContact(db: DB, input: z.input<typeof ContactInput>, origin: Origin = 'user'): Contact {
  const c = checkedContact(db, input)
  return tx(db, () => {
    const id = run(db, `INSERT INTO contacts(${CONTACT_COLS.join(', ')}) VALUES (${placeholders(CONTACT_COLS)})`, ...CONTACT_COLS.map((k) => c[k] ?? null))
    audit(db, origin, 'contact.create', 'contact', id, { name: c.name })
    return getContact(db, id)
  })
}

/** Change the given fields; `active: false` archives a contact (contacts with history cannot be deleted). */
export function updateContact(db: DB, id: number, patch: Partial<z.input<typeof ContactInput>> & { active?: boolean }, origin: Origin = 'user'): Contact {
  return tx(db, () => {
    const old = getContact(db, id)
    const c = checkedContact(db, { ...old, ...patch })
    const active = patch.active ?? !!old.active
    run(db, `UPDATE contacts SET ${assignments(CONTACT_COLS)}, active = ? WHERE id = ?`, ...CONTACT_COLS.map((k) => c[k] ?? null), active ? 1 : 0, id)
    audit(db, origin, 'contact.update', 'contact', id, { changed: Object.keys(patch) })
    return getContact(db, id)
  })
}

// ------------------------------------------------------------------ items

const ITEM_COLS = ['sku', 'name_nl', 'name_en', 'kind', 'category', 'unit', 'sales_price_cents', 'purchase_price_cents',
  'sales_tax_code_id', 'purchase_tax_code_id', 'revenue_account_id', 'cogs_account_id', 'inventory_account_id',
  'supplier_id', 'lead_time_days', 'min_order_qty_milli'] as const

/** Fill the account defaults: revenue from role revenue_default; a stock item's cost and stock accounts from roles cogs and inventory. Throws CONTROL_ACCOUNT, SKU_EXISTS. */
function checkedItem(db: DB, input: unknown, selfId?: number): ItemInput {
  const i = ItemInput.parse(input)
  i.revenue_account_id ??= accountByRole(db, 'revenue_default').id
  if (i.kind === 'stock') {
    i.cogs_account_id ??= accountByRole(db, 'cogs').id
    i.inventory_account_id ??= accountByRole(db, 'inventory').id
  }
  // revenue and cost of sales are ordinary accounts; a stock account is either one already, or new and still empty,
  // otherwise what is on it would never tie to the stock movements
  for (const id of [i.revenue_account_id, i.cogs_account_id]) if (id != null && controlOf(db, id)) throw controlAccountError()
  const stockAccount = i.inventory_account_id == null ? 'inventory' : controlOf(db, i.inventory_account_id)
  if (stockAccount ? stockAccount !== 'inventory' : get(db, 'SELECT 1 FROM journal_lines WHERE account_id = ?', i.inventory_account_id!)) throw controlAccountError()
  if (get<{ id: number }>(db, 'SELECT id FROM items WHERE sku = ? AND id IS NOT ?', i.sku, selfId ?? null))
    throw new DomainError('SKU_EXISTS', { nl: `Artikelcode ${i.sku} bestaat al`, en: `Item code ${i.sku} already exists` }, 409)
  return i
}

export function getItem(db: DB, id: number): Item {
  const item = get<Item>(db, 'SELECT * FROM items WHERE id = ?', id)
  if (!item) throw notFound('Item')
  return item
}

/** All items by code, inactive ones included. */
export function listItems(db: DB, kind?: 'stock' | 'service'): Item[] {
  return kind ? all<Item>(db, 'SELECT * FROM items WHERE kind = ? ORDER BY sku', kind) : all<Item>(db, 'SELECT * FROM items ORDER BY sku')
}

export function createItem(db: DB, input: z.input<typeof ItemInput>, origin: Origin = 'user'): Item {
  return tx(db, () => {
    const i = checkedItem(db, input)
    const id = run(db, `INSERT INTO items(${ITEM_COLS.join(', ')}) VALUES (${placeholders(ITEM_COLS)})`, ...ITEM_COLS.map((k) => i[k] ?? null))
    audit(db, origin, 'item.create', 'item', id, { sku: i.sku })
    return getItem(db, id)
  })
}

/** Change the given fields; `active: false` archives an item. Throws ITEM_LOCKED when its stock or invoice history forbids the change. */
export function updateItem(db: DB, id: number, patch: Partial<z.input<typeof ItemInput>> & { active?: boolean }, origin: Origin = 'user'): Item {
  return tx(db, () => {
    const old = getItem(db, id)
    const i = checkedItem(db, { ...old, ...patch }, id)
    // the stock sub-ledger must keep tying to its ledger account, and a credit note must find the item as it was booked:
    // a service turned into a stock item would take goods out of stock that its invoice never brought in
    if (((i.kind !== old.kind || (i.inventory_account_id ?? null) !== old.inventory_account_id) && get(db, 'SELECT 1 FROM stock_moves WHERE item_id = ?', id))
      || (i.kind !== old.kind && get(db, "SELECT 1 FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id WHERE l.item_id = ? AND v.status = 'posted'", id)))
      throw new DomainError('ITEM_LOCKED', {
        nl: 'Soort en voorraadrekening kunnen niet meer wijzigen: dit artikel staat al in de boeken',
        en: 'Kind and inventory account can no longer change: this item is already in the books',
      }, 409)
    const active = patch.active ?? !!old.active
    run(db, `UPDATE items SET ${assignments(ITEM_COLS)}, active = ? WHERE id = ?`, ...ITEM_COLS.map((k) => i[k] ?? null), active ? 1 : 0, id)
    audit(db, origin, 'item.update', 'item', id, { changed: Object.keys(patch) })
    return getItem(db, id)
  })
}

// ------------------------------------------------------------------ chart and tax codes

export const listAccounts = (db: DB): Account[] => all<Account>(db, 'SELECT * FROM accounts ORDER BY code')
export const listTaxCodes = (db: DB): TaxCode[] => all<TaxCode>(db, 'SELECT * FROM tax_codes ORDER BY id')

/** The reporting groups an account of each type can be in: the statements place and sign an account by both. */
export const TYPE_GROUPS = {
  asset: ['fixed_assets', 'inventory', 'receivables', 'cash', 'other_assets'],
  liability: ['long_term_debt', 'payables', 'tax_liabilities', 'other_liabilities'],
  equity: ['equity'],
  revenue: ['revenue', 'financial'],
  expense: ['cogs', 'personnel', 'opex', 'depreciation', 'financial', 'tax'],
} as const satisfies Record<AccountType, readonly AccountGroup[]>

function checkGroup(type: AccountType, grp: AccountGroup): void {
  if (!(TYPE_GROUPS[type] as readonly AccountGroup[]).includes(grp))
    throw invalid('ACCOUNT_GROUP_INVALID', 'Deze rubriek past niet bij dit soort rekening', 'This group does not fit this type of account')
}

export function getAccount(db: DB, id: number): Account {
  const account = get<Account>(db, 'SELECT * FROM accounts WHERE id = ?', id)
  if (!account) throw notFound('Account')
  return account
}

/** Type and group are fixed once an account is in the books, or when the system books on it by itself (role, control account). */
export const accountLocked = (db: DB, a: Account): boolean =>
  a.role != null || controlOf(db, a.id) != null || !!get(db, 'SELECT 1 FROM journal_lines WHERE account_id = ?', a.id)

/** Add an account to the chart, without a system role. Throws ACCOUNT_GROUP_INVALID, ACCOUNT_CODE_EXISTS. */
export function createAccount(db: DB, input: z.input<typeof AccountInput>, origin: Origin = 'user'): Account {
  const a = AccountInput.parse(input)
  checkGroup(a.type, a.grp)
  return tx(db, () => {
    if (get(db, 'SELECT 1 FROM accounts WHERE code = ?', a.code))
      throw new DomainError('ACCOUNT_CODE_EXISTS', { nl: `Rekeningnummer ${a.code} bestaat al`, en: `Account number ${a.code} already exists` }, 409)
    const id = run(db, 'INSERT INTO accounts(code, name_nl, name_en, type, grp) VALUES (?, ?, ?, ?, ?)', a.code, a.name_nl, a.name_en ?? a.name_nl, a.type, a.grp)
    audit(db, origin, 'account.create', 'account', id, { code: a.code })
    return getAccount(db, id)
  })
}

/**
 * Rename, archive (`active: false`) or, while it is unused, regroup an account. Code and role never change.
 * Throws NOT_FOUND, ACCOUNT_GROUP_INVALID, ACCOUNT_LOCKED, ACCOUNT_REQUIRED.
 */
export function updateAccount(db: DB, id: number, patch: z.input<typeof AccountPatch>, origin: Origin = 'user'): Account {
  const p = AccountPatch.parse(patch)
  return tx(db, () => {
    const old = getAccount(db, id)
    const a = { name_nl: p.name_nl ?? old.name_nl, name_en: p.name_en ?? old.name_en, type: p.type ?? old.type, grp: p.grp ?? old.grp, active: (p.active ?? !!old.active) ? 1 : 0 }
    checkGroup(a.type, a.grp)
    if ((a.type !== old.type || a.grp !== old.grp) && accountLocked(db, old))
      throw new DomainError('ACCOUNT_LOCKED', {
        nl: 'Soort en rubriek kunnen niet meer wijzigen: deze rekening staat al in de boeken of wordt door het systeem gebruikt',
        en: 'Type and group can no longer change: this account is already in the books or is used by the system',
      }, 409)
    // without these accounts nothing can be invoiced, paid or filed any more
    if (p.active === false && (old.role != null || controlOf(db, id)))
      throw new DomainError('ACCOUNT_REQUIRED', {
        nl: 'Deze rekening kan niet worden uitgezet: het systeem boekt er zelf op',
        en: 'This account cannot be switched off: the system books on it by itself',
      }, 409)
    run(db, 'UPDATE accounts SET name_nl = ?, name_en = ?, type = ?, grp = ?, active = ? WHERE id = ?', a.name_nl, a.name_en, a.type, a.grp, a.active, id)
    audit(db, origin, 'account.update', 'account', id, { changed: Object.keys(p) })
    return getAccount(db, id)
  })
}
