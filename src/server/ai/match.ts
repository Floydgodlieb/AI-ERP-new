// What a document says against what the books already know: which contact, which product, which VAT situation,
// which cost account, and whether it is already in. Reads only. Every decision comes back with its reason, because
// the reasons - not a score - are what the person approving gets to see (ARCHITECTURE 9.2).
import { ContactInput, type Account, type AiSettings, type Contact, type Evidence, type ExtractedInvoice, type Invoice, type Item, type L10n, type TaxCode } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'
import { getCompany, packOf } from '../core/company'
import { accountByRole, controlOf } from '../core/ledger'
import { listAccounts, listContacts, listItems } from '../core/masterdata'
import { all, get, type DB } from '../db'
import { usualAccount } from '../insights/knowledge'
import { suggestAccount } from './categorize'
import type { Certainty } from './checks'

type Party = ExtractedInvoice['party']

const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const LEGAL_FORM = /\b(?:b\.?v|n\.?v|v\.?o\.?f|c\.?v|gmbh|ltd|limited|inc|llc|sarl|s\.?a|ag)\b\.?/g
/** "Branderij Van Dijk B.V." = "branderij van dijk bv": case, accents, punctuation and the legal form do not count. */
export const normName = (s: string | null | undefined): string => fold(s ?? '').replace(LEGAL_FORM, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
const vatId = (s: string | null | undefined) => (s ?? '').replace(/[\s.]/g, '').toUpperCase()
const exactly = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()

// ------------------------------------------------------------------ contacts

export interface ContactMatch {
  contact: Contact | null
  /** No contact matched and the document names one: what approval will create. Only values that pass the core's checks. */
  new_contact: ContactInput | null
  by: 'vat_id' | 'company_no' | 'iban' | 'email' | 'name' | null
  evidence: Evidence[]
}

// strongest first: an identifier beats a name, and a registered number beats a bank account
const KEYS: { by: NonNullable<ContactMatch['by']>; label: L10n; of: (p: Party | Contact) => string }[] = [
  { by: 'vat_id', label: { nl: 'btw-nummer', en: 'VAT number' }, of: (p) => vatId(p.vat_id) },
  { by: 'company_no', label: { nl: 'KVK-nummer', en: 'company number' }, of: (p) => exactly(p.company_no) },
  { by: 'iban', label: { nl: 'rekeningnummer (IBAN)', en: 'bank account (IBAN)' }, of: (p) => normalizeIban(p.iban ?? '') },
  { by: 'email', label: { nl: 'e-mailadres', en: 'e-mail address' }, of: (p) => exactly(p.email) },
  { by: 'name', label: { nl: 'naam', en: 'name' }, of: (p) => normName(p.name) },
]

function matchContact(db: DB, party: Party, kind: 'supplier' | 'customer'): ContactMatch {
  const [nl, en] = kind === 'supplier' ? ['Leverancier', 'Supplier'] : ['Klant', 'Customer']
  // active contacts of the right kind first, so an archived or other-side namesake only wins when nothing else fits
  const rank = (c: Contact) => (c.active ? 0 : 2) + (c.kind === kind || c.kind === 'both' ? 0 : 1)
  const contacts = listContacts(db).sort((a, b) => rank(a) - rank(b))
  for (const { by, label, of } of KEYS) {
    const value = of(party)
    const contact = value ? contacts.find((c) => of(c) === value) : undefined
    if (!contact) continue
    // a name alone proves little: an identifier on the document that contradicts the contact needs a look
    const clash = by === 'name' ? KEYS.slice(0, 2).find((k) => k.of(party) && k.of(contact) && k.of(party) !== k.of(contact)) : undefined
    return {
      contact, new_contact: null, by,
      evidence: [clash
        ? { kind: 'warning', field: 'invoice.contact_id', text: {
          nl: `${nl} herkend aan de naam (${contact.name}), maar het ${clash.label.nl} op het document is anders dan bij dit contact`,
          en: `${en} recognised by name (${contact.name}), but the ${clash.label.en} on the document differs from this contact's`,
        } }
        : { kind: 'check_ok', field: 'invoice.contact_id', text: { nl: `${nl} herkend aan ${label.nl}: ${contact.name}`, en: `${en} recognised by ${label.en}: ${contact.name}` } }],
    }
  }
  return { contact: null, by: null, ...draftContact(db, party, kind) }
}

/** The contact approval would create. Identifiers the core would refuse are left out and reported, so approval cannot fail on them. */
function draftContact(db: DB, party: Party, kind: 'supplier' | 'customer'): Pick<ContactMatch, 'new_contact' | 'evidence'> {
  const [nl, en] = kind === 'supplier' ? ['leverancier', 'supplier'] : ['klant', 'customer']
  if (!party.name) return { new_contact: null, evidence: [{ kind: 'warning', field: 'invoice.contact_id', text: { nl: `Kies zelf de ${nl}: er is geen naam gelezen`, en: `Choose the ${en} yourself: no name was read` } }] }
  const company = getCompany(db)
  const { validate } = packOf(db)
  const country = /^[A-Z]{2}$/.test(party.country ?? '') ? party.country! : company.country
  const home = country === company.country
  const evidence: Evidence[] = []
  const keep = (value: string | null, ok: boolean, label: L10n): string | null => {
    if (value && !ok) evidence.push({ kind: 'warning', field: 'new_contact', text: { nl: `Het ${label.nl} ${value} klopt niet en is niet overgenomen`, en: `The ${label.en} ${value} is not valid and was left out` } })
    return value && ok ? value : null
  }
  const cut = (s: string | null, max: number) => s?.slice(0, max) ?? null
  const draft = ContactInput.safeParse({
    kind, name: cut(party.name, 120), country,
    vat_id: keep(vatId(party.vat_id) || null, !home || validate.vatId(vatId(party.vat_id)), KEYS[0].label),
    company_no: keep(cut(party.company_no, 40), !home || validate.companyNo(party.company_no ?? ''), KEYS[1].label),
    iban: party.iban && isValidIban(party.iban) ? normalizeIban(party.iban) : null, // an invalid IBAN is already reported by the checks
    email: cut(party.email, 120), street: cut(party.street, 120), postal_code: cut(party.postal_code, 20), city: cut(party.city, 80),
  })
  // what approval stores is named here: a PDF can hold text that no viewer shows, and it is read like any other
  const c = draft.success ? draft.data : null
  const stored = (labels: [string, string, string]) => [[labels[0], c?.iban], [labels[1], c?.vat_id], [labels[2], c?.company_no], ['e-mail', c?.email]]
    .flatMap(([label, value]) => (value ? [`${label} ${value}`] : [])).join(', ')
  const [withNl, withEn] = [stored(['IBAN', 'btw-nummer', 'KVK-nummer']), stored(['IBAN', 'VAT number', 'company number'])]
  evidence.unshift({ kind: 'warning', field: 'new_contact', text: {
    nl: `Nieuwe ${nl}: ${party.name} staat nog niet in je contacten en wordt aangemaakt als je goedkeurt${withNl ? `, met ${withNl}` : ''}. Controleer de gegevens met het document.`,
    en: `New ${en}: ${party.name} is not in your contacts yet and will be created when you approve${withEn ? `, with ${withEn}` : ''}. Check the details against the document.`,
  } })
  return { new_contact: c, evidence }
}

/** Who sent this bill: VAT id, company number, IBAN, e-mail address, then the name. No match gives a contact to create. */
export const matchSupplier = (db: DB, party: Party): ContactMatch => matchContact(db, party, 'supplier')
/** Who placed this order; same order of evidence as matchSupplier. */
export const matchCustomer = (db: DB, party: Party): ContactMatch => matchContact(db, party, 'customer')

/** Every account of the user's own company. */
export const ownIbans = (db: DB): string[] =>
  [getCompany(db).iban, ...all<{ iban: string }>(db, 'SELECT iban FROM bank_accounts').map((b) => b.iban)].map(normalizeIban).filter(Boolean)

/** True when the "other party" read from a document is the user's own company: the reader took the addressee for the sender. */
export function isOwnCompany(db: DB, party: Party): boolean {
  const own = getCompany(db)
  return (!!vatId(party.vat_id) && vatId(party.vat_id) === vatId(own.vat_id))
    || (!!exactly(party.company_no) && exactly(party.company_no) === exactly(own.company_no))
    || (!!party.iban && ownIbans(db).includes(normalizeIban(party.iban)))
    || (!!normName(party.name) && normName(party.name) === normName(own.name))
}

// ------------------------------------------------------------------ products

export interface ItemMatch { item: Item | null; by: 'sku' | 'name' | 'similar' | null }

const NOISE = new Set(['per', 'uur', 'hour', 'stuk', 'stuks', 'pcs', 'van', 'voor', 'for', 'the', 'and', 'met', 'with', 'het', 'een'])
/** Lower case without accents, digits split from letters ("1kg" = "1 kg"), one space between words. */
const plain = (s: string) => fold(s).replace(/(\d)(?=[a-z])|([a-z])(?=\d)/g, '$1$2 ').replace(/[^a-z0-9]+/g, ' ').trim()
/** The words that tell products apart: numbers, units and filler say nothing ("1 kg" is on every bag). */
const words = (s: string) => new Set(plain(s).split(' ').filter((w) => /^[a-z]{3,}$/.test(w) && !NOISE.has(w)))
/** Share of words two texts have in common (Dice): 1 = the same words, 0 = none. */
const overlap = (a: Set<string>, b: Set<string>) => (a.size && b.size ? (2 * [...a].filter((w) => b.has(w)).length) / (a.size + b.size) : 0)
const SIMILAR = 0.6

/**
 * The product a document line is about: its article number in the text, else exactly its name (either language),
 * else the one product that shares most of its words - only when no other product comes equally close.
 * `by: 'similar'` is a guess to show for checking; the other two are certain.
 */
export function matchItem(db: DB, description: string, kind?: Item['kind']): ItemMatch {
  const items = listItems(db, kind).filter((i) => i.active)
  const text = ` ${plain(description)} `
  const sku = items.find((i) => plain(i.sku).length >= 4 && text.includes(` ${plain(i.sku)} `))
  if (sku) return { item: sku, by: 'sku' }
  const named = items.find((i) => [i.name_nl, i.name_en].some((n) => ` ${plain(n)} ` === text))
  if (named) return { item: named, by: 'name' }
  const w = words(description)
  const [best, second] = items.map((item) => ({ item, score: Math.max(overlap(w, words(item.name_nl)), overlap(w, words(item.name_en))) })).sort((a, b) => b.score - a.score)
  return best && best.score >= SIMILAR && best.score > (second?.score ?? 0) ? { item: best.item, by: 'similar' } : { item: null, by: null }
}

// ------------------------------------------------------------------ VAT situation

/**
 * The tax code for one line, chosen by the pack from the contact's country and VAT id. `rate_bp` is the rate printed
 * on the document (null: none), `usual_bp` the product's usual rate.
 * A foreign supplier that charges VAT charges its own country's: that is a cost, not a reverse charge, so the line
 * gets the code the pack gives a supplier without a VAT id (no Dutch VAT to declare or deduct).
 */
export function taxCodeFor(db: DB, direction: 'sale' | 'purchase', rate_bp: number | null, contact: Pick<Contact, 'country' | 'vat_id'>, goods = true, usual_bp?: number): TaxCode {
  const home = contact.country === getCompany(db).country
  const foreignVat = direction === 'purchase' && !home && (rate_bp ?? 0) > 0
  const code = packOf(db).suggestTaxCode({
    direction, country: contact.country, goods: foreignVat || goods, hasVatId: !foreignVat && !!contact.vat_id?.trim(),
    rate_bp: foreignVat ? 0 : (home && direction === 'purchase' ? rate_bp : null) ?? usual_bp,
  })
  const row = get<TaxCode>(db, 'SELECT * FROM tax_codes WHERE code = ?', code)
  if (!row) throw new Error(`the pack suggests tax code ${code}, which this company does not have`)
  return row
}

// ------------------------------------------------------------------ cost account

export interface AccountPick { account: Pick<Account, 'id' | 'code' | 'name_nl' | 'name_en'>; certainty: Certainty; reason: L10n; engine: string }

/** Where this supplier's costs go: the account set on the contact, else what the posted history shows. Null when neither says anything. */
export function usualCostAccount(db: DB, contact: Contact): AccountPick | null {
  const fixed = contact.default_account_id == null ? undefined : get<Account>(db, 'SELECT * FROM accounts WHERE id = ?', contact.default_account_id)
  if (fixed) return { account: fixed, certainty: 'sure', engine: 'rules', reason: {
    nl: `Vaste kostenrekening van ${contact.name}: ${fixed.code} ${fixed.name_nl}`, en: `Fixed cost account of ${contact.name}: ${fixed.code} ${fixed.name_en}`,
  } }
  const usual = usualAccount(db, contact.id, 'purchase')
  return usual && { account: { id: usual.account_id, code: usual.code, name_nl: usual.name_nl, name_en: usual.name_en }, certainty: usual.certainty, reason: usual.text, engine: 'rules' }
}

/** A cost account for a line nothing is known about: keywords, then the local model (settings null: no model), else the default cost account. */
export async function guessCostAccount(db: DB, line: { description: string; counterparty?: string | null; amountCents?: number | null }, settings: AiSettings | null): Promise<AccountPick> {
  const accounts = listAccounts(db).filter((a) => a.active && a.type === 'expense' && !controlOf(db, a.id))
  const fallback = accountByRole(db, 'expense_default')
  const s = await suggestAccount({ ...line, accounts, fallbackCode: fallback.code }, settings)
  return { account: accounts.find((a) => a.code === s.code) ?? fallback, certainty: s.certainty, reason: s.reason, engine: s.engine }
}

// ------------------------------------------------------------------ duplicates

export interface Duplicate { invoice: Pick<Invoice, 'id' | 'status' | 'number' | 'external_ref' | 'issue_date' | 'gross_fc'>; by: 'number' | 'amount_date' }

/**
 * A bill of this supplier that is already in (draft or posted): the same invoice number, else the same total on the
 * same date. `gross_fc` is signed as the core stores it (a credit note is negative). Supplier numbers compare without case.
 */
export function findDuplicate(db: DB, q: { contact_id: number; number?: string | null; gross_fc?: number | null; issue_date?: string | null }): Duplicate | null {
  const cols = 'id, status, number, external_ref, issue_date, gross_fc'
  const number = q.number?.trim()
  const byNumber = number ? get<Duplicate['invoice']>(db,
    `SELECT ${cols} FROM invoices WHERE kind = 'purchase' AND contact_id = ? AND lower(external_ref) = lower(?) ORDER BY id LIMIT 1`, q.contact_id, number) : undefined
  if (byNumber) return { invoice: byNumber, by: 'number' }
  const byAmount = q.gross_fc != null && q.issue_date ? get<Duplicate['invoice']>(db,
    `SELECT ${cols} FROM invoices WHERE kind = 'purchase' AND contact_id = ? AND gross_fc = ? AND issue_date = ? ORDER BY id LIMIT 1`, q.contact_id, q.gross_fc, q.issue_date) : undefined
  return byAmount ? { invoice: byAmount, by: 'amount_date' } : null
}
