// The company itself: its profile, the localisation pack it runs on, and its bank accounts.
import { DomainError } from '../../shared/errors'
import type { AiSettings, BankAccount, CompanyProfile } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'
import { get, getSetting, run, setSetting, tx, type DB } from '../db'
import { getPack, type JurisdictionPack } from '../jurisdictions'
import { audit } from './audit'

const AI_DEFAULTS: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 180_000 }

/** Set up an empty database: chart of accounts and tax codes from the country pack, plus default settings. */
export function initCompany(db: DB, profile: CompanyProfile): void {
  const pack = getPack(profile.jurisdiction)
  if (profile.base_currency !== pack.baseCurrency || !pack.legalForms.some((f) => f.code === profile.legal_form))
    throw new DomainError('INVALID_COMPANY', {
      nl: 'Deze rechtsvorm of valuta past niet bij het gekozen land',
      en: 'This legal form or currency does not fit the chosen country',
    })
  tx(db, () => {
    if (get(db, "SELECT 1 FROM settings WHERE key = 'company'"))
      throw new DomainError('COMPANY_EXISTS', { nl: 'Deze administratie is al ingericht', en: 'This company is already set up' }, 409)
    const ids = new Map<string, number>()
    for (const a of pack.accounts)
      ids.set(a.code, run(db, 'INSERT INTO accounts(code, name_nl, name_en, type, grp, role, ref_code) VALUES (?, ?, ?, ?, ?, ?, ?)',
        a.code, a.name.nl, a.name.en, a.type, a.grp, a.role ?? null, a.ref_code ?? null))
    // a pack that names an account it does not have would otherwise bind NULL silently
    const accountOf = (code?: string): number | null => {
      if (code && !ids.has(code)) throw new Error(`pack ${pack.code}: a tax code refers to unknown account ${code}`)
      return code ? ids.get(code)! : null
    }
    for (const t of pack.taxCodes)
      run(db, `INSERT INTO tax_codes(code, jurisdiction, direction, name_nl, name_en, rate_bp, treatment, tax_account_id, rc_account_id,
                 box_base, box_tax, box_deduct, einvoice_category, einvoice_reason, note_nl, note_en)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        t.code, pack.code, t.direction, t.name.nl, t.name.en, t.rate_bp, t.treatment, accountOf(t.tax_account), accountOf(t.rc_account),
        t.box_base ?? null, t.box_tax ?? null, t.box_deduct ?? null, t.einvoice_category ?? null, t.einvoice_reason ?? null,
        t.note?.nl ?? null, t.note?.en ?? null)
    setSetting(db, 'company', profile)
    setSetting(db, 'ai', AI_DEFAULTS)
    audit(db, 'system', 'company.init', 'company', null, { name: profile.name, jurisdiction: pack.code })
  })
}

export function getCompany(db: DB): CompanyProfile {
  const company = getSetting<CompanyProfile | null>(db, 'company', null)
  if (!company) throw new DomainError('NO_COMPANY', { nl: 'Er is nog geen administratie ingericht', en: 'No company has been set up yet' }, 409)
  return company
}

export const packOf = (db: DB): JurisdictionPack => getPack(getCompany(db).jurisdiction)

/**
 * Add a bank account with its own ledger account in the cash group. `account_code` picks (or creates) that
 * ledger account; without it the pack's bank account is used, or the next free code after it.
 * shortcut: bank accounts are base-currency only and account codes are assumed numeric, until a foreign-currency account is needed.
 */
export function createBankAccount(db: DB, input: { name: string; iban: string; account_code?: string }): BankAccount {
  const name = input.name.trim()
  const iban = normalizeIban(input.iban)
  if (!name) throw new DomainError('INVALID_INPUT', { nl: 'Geef de bankrekening een naam', en: 'Give the bank account a name' }, 400)
  if (!isValidIban(iban)) throw new DomainError('INVALID_IBAN', { nl: 'Dit IBAN klopt niet', en: 'This IBAN is not valid' })
  return tx(db, () => {
    if (get(db, 'SELECT 1 FROM bank_accounts WHERE iban = ?', iban))
      throw new DomainError('IBAN_EXISTS', { nl: 'Deze bankrekening bestaat al', en: 'This bank account already exists' }, 409)
    const taken = (code: string) => get(db, `SELECT 1 FROM accounts a WHERE a.code = ?
      AND (a.grp <> 'cash' OR a.active = 0 OR EXISTS (SELECT 1 FROM bank_accounts b WHERE b.account_id = a.id)
        -- what is already booked on it would never tie to bank lines
        OR EXISTS (SELECT 1 FROM journal_lines l WHERE l.account_id = a.id))`, code)
    let code = input.account_code?.trim()
    if (!code) {
      code = packOf(db).bankAccountCode
      while (taken(code)) code = String(Number(code) + 1).padStart(code.length, '0')
    } else if (taken(code))
      throw new DomainError('ACCOUNT_NOT_AVAILABLE', {
        nl: `Grootboekrekening ${code} is geen vrije bankrekening`,
        en: `Ledger account ${code} is not a free bank account`,
      }, 409)
    const accountId = get<{ id: number }>(db, 'SELECT id FROM accounts WHERE code = ?', code)?.id
      ?? run(db, "INSERT INTO accounts(code, name_nl, name_en, type, grp) VALUES (?, ?, ?, 'asset', 'cash')", code, name, name)
    const currency = getCompany(db).base_currency
    const id = run(db, 'INSERT INTO bank_accounts(name, iban, currency, account_id) VALUES (?, ?, ?, ?)', name, iban, currency, accountId)
    audit(db, 'user', 'bank_account.create', 'bank_account', id, { iban, account_code: code })
    return { id, name, iban, currency, account_id: accountId }
  })
}
