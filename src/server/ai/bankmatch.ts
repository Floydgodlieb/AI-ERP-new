// The bank matcher: for every open bank line the best explanation the books support, stored as a proposal a person
// approves with one key (ARCHITECTURE 9.2-9.4, 9.7). Strongest clue first: the invoice number, then the amount with a
// known payer, then invoices that add up, then what this counterparty was booked on before, then keywords, then the
// local model. A line that nothing plausible explains gets no proposal: an open line is honest, a guess is not.
// Reads, and writes proposals only; the one booking it makes is approving its own proposal when the owner switched that on.
import { createHash } from 'node:crypto'
import { DomainError, toDomainError } from '../../shared/errors'
import { BP_SCALE, formatMoney, mulDiv } from '../../shared/money'
import type { Account, AiSettings, BankAccount, BankReconcileInput, BankTransaction, Evidence, L10n, TaxCode } from '../../shared/types'
import { normalizeIban } from '../../shared/validators'
import { getCompany } from '../core/company'
import { listInvoices, type InvoiceListRow } from '../core/documents'
import { accountBalance, controlOf } from '../core/ledger'
import { listAccounts, listTaxCodes } from '../core/masterdata'
import { approveProposal, createProposal, listProposals, type ProposalInput } from '../core/proposals'
import { listTaxReturns } from '../core/taxreturn'
import { all, get, getSetting, tx, type DB } from '../db'
import { autopilotSettings } from '../insights/settings'
import { suggestAccount } from './categorize'
import { aiStatus } from './engine'
import { normName } from './match'
import { CONFIDENCE } from './pipeline'
import { byKeyword } from './rules/categorize'

/** `proposals`: suggestions now waiting for a person. `auto_booked`: booked at once (opt-in). `unmatched`: lines left open without a suggestion. */
export interface BankMatchResult { proposals: number; auto_booked: number; unmatched: number }

type Allocation = BankReconcileInput['allocations'][number]
interface Match { allocations: Allocation[]; title: L10n; evidence: Evidence[]; engine?: string; exact?: boolean } // exact: one invoice on number + amount + account number
/** An open invoice. `rest`: the base-currency amount a bank line must show to settle what no other suggestion has claimed. */
interface Open { inv: InvoiceListRow; dir: number; foreign: boolean; rest: number; numbers: RegExp[] }
interface Booking { iban: string | null; name: string | null; amount_cents: number; account_id: number; tax_code_id: number | null; contact_id: number | null }
interface Line { t: BankTransaction; amount: number; dir: number; text: string; name: string; byIban: Set<number>; byName: Set<number>; open: Open[]; named: Open[] }

const SUBSET_BOUND = 12 // 4096 combinations per contact at most
// shortcut: how a bank line names the tax authority belongs in the jurisdiction pack (frozen in this phase); add a `taxAuthority` to the pack with the second country.
const TAX_AUTHORITY: Record<string, RegExp> = { NL: /belastingdienst/ }

const both = (f: (nl: boolean) => string): L10n => ({ nl: f(true), en: f(false) })
const ev = (kind: Evidence['kind'], text: L10n, field?: string): Evidence => ({ kind, text, ...(field ? { field } : {}) })
const fold = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
const oldest = (a: Open, b: Open) => a.inv.due_date.localeCompare(b.inv.due_date) || a.inv.id - b.inv.id
const sum = (os: Open[]) => os.reduce((s, o) => s + o.rest, 0)
// the bank often cuts a name short: "Branderij Van Dijk" is still Branderij Van Dijk B.V.
const sameName = (a: string, b: string) => !!a && (a === b || (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))))

/** Every check passed -> zeker; anything unverified or contradicted -> controleer. Never a model's opinion of itself. */
export const certaintyOf = (evidence: Evidence[]): 'sure' | 'check' => (evidence.some((e) => e.kind === 'warning' || e.kind === 'check_failed') ? 'check' : 'sure')

/**
 * How an invoice number is found in bank text: "2026-0142" is also "20260142", "2026/142" and "2026 0142" (separators
 * and leading zeros do not count), but not part of a longer number. Null for a number too short to tell from noise.
 */
export function numberPattern(number: string | null): RegExp | null {
  const groups: string[] = fold(number ?? '').match(/[a-z]+|\d+/g) ?? []
  const bare = groups.map((g) => g.replace(/^0+(?=.)/, ''))
  if (bare.join('').length < 5) return null
  return new RegExp(`(?<![${/\d/.test(groups[0]!) ? '0-9' : 'a-z'}])${bare.map((g) => (/\d/.test(g) ? `0*${g}` : g)).join('[^a-z0-9]*')}(?![a-z0-9])`)
}

/**
 * Suggest an explanation for every open bank line that has none waiting. Runs after an import and on demand; running
 * it again creates nothing new, and a suggestion that was rejected (or approved and undone) is not made again.
 * `useModel`: ask the local model for a cost account when the rules know none (seconds per line; skipped when Ollama is off).
 */
export async function proposeBankMatches(db: DB, opts: { useModel?: boolean } = {}): Promise<BankMatchResult> {
  const company = getCompany(db)
  const auto = autopilotSettings(db)
  const money = (cents: number, nl: boolean) => formatMoney(cents, company.base_currency, nl ? 'nl-NL' : 'en-GB')
  const result: BankMatchResult = { proposals: 0, auto_booked: 0, unmatched: 0 }

  // ---------------------------------------------------------------- what the books know (read once)
  const contacts = all<{ id: number; name: string; iban: string | null }>(db, 'SELECT id, name, iban FROM contacts').map((k) => ({ ...k, norm: normName(k.name) }))
  const contactName = (id: number) => contacts.find((k) => k.id === id)?.name ?? '?'
  // whose account number is this: the one on the contact, or one their invoices were paid from (or to) before
  const ibanOwners = new Map<string, Set<number>>()
  const owns = (iban: string, contactId: number) => ibanOwners.set(iban, (ibanOwners.get(iban) ?? new Set()).add(contactId))
  for (const k of contacts) if (k.iban) owns(normalizeIban(k.iban), k.id)
  for (const r of all<{ iban: string; contact_id: number }>(db,
    `SELECT DISTINCT b.counterparty_iban AS iban, i.contact_id FROM bank_transactions b
       JOIN payments p ON p.bank_tx_id = b.id AND p.journal_entry_id = b.journal_entry_id JOIN invoices i ON i.id = p.invoice_id
      WHERE b.counterparty_iban IS NOT NULL AND b.manual = 0 AND b.status = 'reconciled'`)) owns(normalizeIban(r.iban), r.contact_id)

  // what suggestions that still wait have already claimed of an invoice: two bank lines must not both settle it
  const claimed = new Map<number, number>()
  for (const p of listProposals(db, { status: 'pending', kind: 'bank_match' }))
    for (const a of (p.payload as BankReconcileInput).allocations) if (a.type === 'invoice') claimed.set(a.invoice_id, (claimed.get(a.invoice_id) ?? 0) + (a.amount_fc ?? a.amount_cents))
  const invoices: Open[] = listInvoices(db, { open: true }).map((inv) => {
    const foreign = inv.currency !== company.base_currency
    const free = Math.abs(inv.open_fc) - (claimed.get(inv.id) ?? 0)
    // a foreign invoice is only matched whole, on the amount the books carry it for: any other amount holds an exchange result a person must see
    const carried = () => Math.abs(inv.gross_cents - get<{ paid: number }>(db, 'SELECT COALESCE(SUM(amount_cents), 0) AS paid FROM payments WHERE invoice_id = ?', inv.id)!.paid)
    return {
      inv, foreign, dir: (inv.kind === 'sale' ? 1 : -1) * Math.sign(inv.gross_fc), // money in settles a sales invoice or a purchase credit note
      rest: !foreign ? free : claimed.has(inv.id) ? 0 : carried(),
      numbers: [inv.number, inv.external_ref].map(numberPattern).filter((r) => r != null),
    }
  })

  const accounts = listAccounts(db).filter((a) => a.active && !controlOf(db, a.id)) // never a control account
  const account = (id: number) => accounts.find((a) => a.id === id)
  const taxCodes = listTaxCodes(db).filter((k) => k.active)
  // system accounts (stock differences, exchange result, rounding) are booked by the core, never picked for a payment
  const costAccounts = accounts.filter((a) => a.type === 'expense' && (a.role == null || a.role === 'expense_default'))
  const fallback = costAccounts.find((a) => a.role === 'expense_default')
  const bankAccounts = all<BankAccount>(db, 'SELECT * FROM bank_accounts')
  // money between own accounts leaves one and arrives on the other: both lines meet on the transit account
  const transit = accounts.find((a) => a.grp === 'cash' && /kruispost|transit/i.test(`${a.name_nl} ${a.name_en}`)) ?? accounts.find((a) => a.role === 'suspense')
  const settlement = accounts.find((a) => a.role === 'vat_settlement')
  // earlier bank lines that were booked whole on one account, newest first: what "the same as last time" means
  const bookings = all<Booking>(db,
    `SELECT b.counterparty_iban AS iban, b.counterparty_name AS name, b.amount_cents, MIN(l.account_id) AS account_id, MIN(l.tax_code_id) AS tax_code_id, MIN(l.contact_id) AS contact_id
       FROM bank_transactions b JOIN bank_accounts ba ON ba.id = b.bank_account_id JOIN journal_lines l ON l.entry_id = b.journal_entry_id
      WHERE b.status = 'reconciled' AND b.manual = 0 AND l.account_id <> ba.account_id AND (l.tax_kind IS NULL OR l.tax_kind = 'base')
      GROUP BY b.id HAVING COUNT(*) = 1 ORDER BY b.date DESC, b.id DESC`)

  // ---------------------------------------------------------------- wording
  const doc = (o: Open, nl: boolean) => {
    const kind = o.inv.gross_fc < 0 ? (nl ? 'creditfactuur' : 'credit note') : o.inv.kind === 'sale' ? (nl ? 'factuur' : 'invoice') : nl ? 'inkoopfactuur' : 'bill'
    return `${kind} ${o.inv.number}${o.inv.external_ref ? ` (${o.inv.external_ref})` : ''}`
  }
  const party = (c: Line, name: string | null, nl: boolean) => (name ? ` ${c.dir > 0 ? (nl ? 'van' : 'from') : nl ? 'aan' : 'to'} ${name}` : '')
  const accountLabel = (a: Account, nl: boolean) => `${a.code} ${nl ? a.name_nl : a.name_en}`

  /** How the counterparty on the line relates to a contact: its account number, its name, nothing to compare, or someone else. */
  const side = (c: Line, contactId: number) =>
    c.byIban.has(contactId) ? 'iban' : c.byIban.size ? 'other' : c.byName.has(contactId) ? 'name' : c.name ? 'other' : 'unknown'
  function payer(c: Line, contactId: number): Evidence {
    const [who, s] = [contactName(contactId), side(c, contactId)]
    const on = c.t.counterparty_name ?? c.t.counterparty_iban
    return s === 'iban' ? ev('check_ok', { nl: `Rekeningnummer ${c.t.counterparty_iban} hoort bij ${who}`, en: `Account number ${c.t.counterparty_iban} belongs to ${who}` })
      : s === 'name' ? ev('check_ok', { nl: `De naam op de bankregel komt overeen met ${who}`, en: `The name on the bank line matches ${who}` })
      : s === 'unknown' ? ev('info', { nl: 'De bankregel noemt geen tegenpartij om mee te vergelijken', en: 'The bank line names no counterparty to compare with' })
      : ev('check_failed', { nl: `De tegenpartij op de bankregel is "${on}", niet ${who}`, en: `The counterparty on the bank line is "${on}", not ${who}` })
  }
  const numberOk = (os: Open[]) => ev('check_ok', both((nl) => {
    const list = os.map((o) => o.inv.number).join(', ')
    return os.length === 1 ? (nl ? `Factuurnummer ${list} staat in de omschrijving` : `Invoice number ${list} is in the description`)
      : nl ? `De factuurnummers ${list} staan in de omschrijving` : `Invoice numbers ${list} are in the description`
  }), 'allocations.0.invoice_id')
  const amountOk = (c: Line, several = false) => ev('check_ok', both((nl) => nl
    ? `Het bedrag ${money(c.amount, nl)} is precies wat ${several ? 'samen ' : ''}nog openstaat` : `The amount ${money(c.amount, nl)} is exactly what is still open${several ? ' in total' : ''}`), 'allocations.0.amount_cents')

  /** Settle these invoices; `part` books less than the one invoice has open. */
  function onInvoices(c: Line, os: Open[], evidence: Evidence[], part?: number): Match {
    const left = part == null ? 0 : os[0].rest - part
    if (os[0].foreign) evidence.push(ev('info', both((nl) => nl
      ? `Factuur in ${os[0].inv.currency}: het bedrag is precies de waarde in ${company.base_currency} waarvoor ze in de boeken staat`
      : `Invoice in ${os[0].inv.currency}: the amount is exactly the ${company.base_currency} value it is carried at in the books`)))
    return {
      allocations: os.map((o) => ({ type: 'invoice', invoice_id: o.inv.id, amount_cents: part ?? o.rest, ...(o.foreign ? { amount_fc: Math.abs(o.inv.open_fc) } : {}) })),
      title: both((nl) => `${nl ? 'Boek' : 'Book'} ${money(c.amount, nl)}${party(c, os[0].inv.contact_name, nl)} ${nl ? 'af op' : 'against'} ${os.map((o) => doc(o, nl)).join(', ')}`
        + (left ? (nl ? ` (deelbetaling; ${money(left, nl)} blijft open)` : ` (part payment; ${money(left, nl)} stays open)`) : '')),
      evidence,
    }
  }

  /** Book the whole line on one account; with a tax code the amount includes the tax, as the core will split it. */
  function onAccount(c: Line, a: Account, evidence: Evidence[], rest: { tax?: TaxCode; contact_id?: number | null; who?: L10n; engine?: string } = {}): Match {
    const { tax } = rest
    const included = tax?.treatment === 'standard' ? mulDiv(c.amount, tax.rate_bp, BP_SCALE + tax.rate_bp) : 0
    return {
      allocations: [{ type: 'account', account_id: a.id, amount_cents: c.amount, ...(tax ? { tax_code_id: tax.id } : {}), ...(rest.contact_id != null ? { contact_id: rest.contact_id } : {}), memo: null }],
      title: both((nl) => `${nl ? 'Boek' : 'Book'} ${money(c.amount, nl)}${party(c, rest.who?.[nl ? 'nl' : 'en'] ?? c.t.counterparty_name, nl)} ${nl ? 'op' : 'on'} ${accountLabel(a, nl)}`
        + (included ? ` — ${nl ? 'btw' : 'VAT'} ${money(included, nl)}` : '')),
      evidence, engine: rest.engine,
    }
  }
  const noTax = ev('info', {
    nl: 'Zonder btw geboekt: kies bij het controleren een btw-situatie als je er een bon of factuur van hebt', en: 'Booked without VAT: choose a VAT situation while checking if you have a receipt or invoice for it',
  }, 'allocations.0.tax_code_id')

  // ---------------------------------------------------------------- tiers a-c: invoices
  function byInvoice(c: Line): Match | null {
    const { open, named, amount } = c
    const contactOf = (o: Open) => o.inv.contact_id

    // a. the description names the invoice (or all of them) and the amount is exactly what is open
    const exact = named.filter((o) => o.rest === amount)
    const fitting = exact.filter((o) => side(c, contactOf(o)) !== 'other')
    const a = exact.length === 1 ? exact : fitting.length === 1 ? fitting
      : named.length > 1 && named.every((o) => !o.foreign && contactOf(o) === contactOf(named[0])) && sum(named) === amount ? named : null
    if (a) return { ...onInvoices(c, a, [numberOk(a), amountOk(c, a.length > 1), payer(c, contactOf(a[0]))]), exact: a.length === 1 && side(c, contactOf(a[0])) === 'iban' }

    // b. no number to go by: the amount is exactly an open invoice of the party the bank names
    const same = open.filter((o) => o.rest === amount && ['iban', 'name'].includes(side(c, contactOf(o))))
      .sort((x, y) => Number(c.byIban.has(contactOf(y))) - Number(c.byIban.has(contactOf(x))) || oldest(x, y))
    if (same.length) {
      const o = same[0]
      return onInvoices(c, [o], [
        amountOk(c), payer(c, contactOf(o)),
        named.includes(o) ? numberOk([o])
          : named.length ? ev('warning', both((nl) => nl ? `De omschrijving noemt ${doc(named[0], nl)}: dat is een andere factuur` : `The description names ${doc(named[0], nl)}: that is another document`))
          : ev('info', { nl: 'Geen factuurnummer in de omschrijving', en: 'No invoice number in the description' }),
        same.length === 1
          ? ev('check_ok', { nl: `Dit is de enige openstaande factuur van ${o.inv.contact_name} met dit bedrag`, en: `This is the only open invoice of ${o.inv.contact_name} with this amount` })
          : ev('warning', { nl: `Er staan ${same.length} facturen met precies dit bedrag open; de oudste is gekozen`, en: `${same.length} open invoices have exactly this amount; the oldest was chosen` }, 'allocations.0.invoice_id'),
      ])
    }

    // c. the invoice is named but less arrived: a part payment
    const [o] = named
    if (named.length === 1 && o.rest > amount && !o.foreign && side(c, contactOf(o)) !== 'other')
      return onInvoices(c, [o], [numberOk([o]), payer(c, contactOf(o)), ev('warning', both((nl) => nl
        ? `Het bedrag ${money(amount, nl)} is lager dan de ${money(o.rest, nl)} die openstaat: na het boeken blijft ${money(o.rest - amount, nl)} open`
        : `The amount ${money(amount, nl)} is less than the ${money(o.rest, nl)} that is open: after booking ${money(o.rest - amount, nl)} stays open`), 'allocations.0.amount_cents')], amount)

    // c. several invoices of the party the bank names add up exactly
    for (const k of c.byIban.size ? c.byIban : c.byName) {
      // shortcut: the 12 oldest open invoices of a contact; beyond that a person picks, or the payer names the numbers
      const theirs = open.filter((i) => contactOf(i) === k && !i.foreign).sort(oldest).slice(0, SUBSET_BOUND)
      const sets: Open[][] = []
      for (let mask = 3; mask < 1 << theirs.length && sets.length < 2; mask++) { // low bits are the oldest invoices, so those are found first
        const set = theirs.filter((_, i) => mask & (1 << i))
        if (set.length > 1 && sum(set) === amount) sets.push(set)
      }
      if (sets.length) return onInvoices(c, sets[0], [
        ev('check_ok', both((nl) => nl ? `${sets[0].length} openstaande facturen van ${contactName(k)} tellen samen precies op tot ${money(amount, nl)}`
          : `${sets[0].length} open invoices of ${contactName(k)} add up to exactly ${money(amount, nl)}`), 'allocations.0.amount_cents'),
        payer(c, k),
        sets.length > 1
          ? ev('warning', { nl: 'Ook een andere combinatie van facturen telt op tot dit bedrag; de oudste zijn gekozen', en: 'Another combination of invoices adds up to this amount as well; the oldest were chosen' }, 'allocations.0.invoice_id')
          : ev('warning', { nl: 'De omschrijving noemt deze facturen niet: controleer of het de juiste zijn', en: 'The description does not name these invoices: check that they are the right ones' }, 'allocations.0.invoice_id'),
      ])
    }
    return null
  }

  // ---------------------------------------------------------------- tier d: no invoice, an account
  /** 'ask': the rules know nothing and nothing speaks against asking the model for a cost account. */
  function byAccount(c: Line): Match | 'ask' | null {
    const { t, dir, amount } = c
    const own = t.counterparty_iban == null ? undefined : bankAccounts.find((b) => normalizeIban(b.iban) === t.counterparty_iban && b.id !== t.bank_account_id)
    if (own && transit) return onAccount(c, transit, [
      ev('check_ok', { nl: `Tegenrekening ${own.iban} is je eigen rekening "${own.name}"`, en: `Counter account ${own.iban} is your own account "${own.name}"` }),
      ev('info', both((nl) => nl ? `Geboekt via ${accountLabel(transit, nl)}: de andere helft van de overboeking staat op die rekening` : `Booked through ${accountLabel(transit, nl)}: the other half of the transfer is on that account`), 'allocations.0.account_id'),
    ], { who: { nl: `eigen rekening ${own.name}`, en: `own account ${own.name}` } })

    // the tax authority, for exactly what a filed return says and the settlement account still shows
    const authority = TAX_AUTHORITY[company.jurisdiction]?.test(c.text) ?? false
    const filed = authority && settlement ? listTaxReturns(db).find((r) => r.payable_cents === -t.amount_cents) : undefined
    if (filed && settlement && dir * accountBalance(db, settlement.id) >= amount) return onAccount(c, settlement, [
      ev('check_ok', { nl: 'De tegenpartij is de belastingdienst', en: 'The counterparty is the tax authority' }),
      ev('check_ok', both((nl) => nl ? `Het bedrag is precies de aangifte over ${filed.from} t/m ${filed.to} (${money(amount, nl)})` : `The amount is exactly the return for ${filed.from} to ${filed.to} (${money(amount, nl)})`), 'allocations.0.amount_cents'),
    ])

    // the same account number (or, without one, the same name) was booked before: do what was done last time
    const key = normName(t.counterparty_name)
    const before = bookings.filter((b) => Math.sign(b.amount_cents) === dir && (t.counterparty_iban ? b.iban === t.counterparty_iban : !!key && normName(b.name) === key))
    const [last] = before
    const usual = last && account(last.account_id)
    const tax = last?.tax_code_id == null ? undefined : taxCodes.find((k) => k.id === last.tax_code_id)
    if (usual && (last.tax_code_id == null || tax)) {
      const differs = before.findIndex((b) => b.account_id !== last.account_id || b.tax_code_id !== last.tax_code_id)
      const times = differs < 0 ? before.length : differs
      const what = (nl: boolean) => `${accountLabel(usual, nl)}${tax ? ` (${nl ? tax.name_nl : tax.name_en})` : ''}`
      const who = (nl: boolean) => t.counterparty_name ?? (nl ? 'deze tegenpartij' : 'this counterparty')
      return onAccount(c, usual, [times >= 3
        ? ev('check_ok', both((nl) => nl ? `De laatste ${times} bankregels van ${who(nl)} zijn geboekt op ${what(nl)}` : `The last ${times} bank lines of ${who(nl)} were booked on ${what(nl)}`), 'allocations.0.account_id')
        : ev('warning', both((nl) => nl ? `${times} keer eerder zo geboekt voor ${who(nl)}: ${what(nl)}. Na 3 keer hetzelfde geldt het als zeker`
          : `Booked like this ${times === 1 ? 'once' : 'twice'} before for ${who(nl)}: ${what(nl)}. After 3 times the same it counts as certain`), 'allocations.0.account_id'),
      ], { tax, contact_id: last.contact_id })
    }

    // Keywords and the model only know costs. Money from a party with invoices is about an invoice that is not in yet,
    // and a tax payment or transfer is no cost: those stay open for a person.
    if (dir > 0 || own || authority || c.byIban.size || c.byName.size) return null
    const hit = byKeyword({ description: t.description, counterparty: t.counterparty_name, accounts: costAccounts, fallbackCode: fallback?.code ?? '' })
    const cost = hit && costAccounts.find((a) => a.code === hit.code)
    return cost ? onAccount(c, cost, [ev('warning', hit.reason, 'allocations.0.account_id'), noTax]) : fallback ? 'ask' : null
  }

  // ---------------------------------------------------------------- storing
  /** Store the suggestion, or book it at once when the owner allows that for exact matches. False: it was decided before. */
  function store(c: Line, m: Match): boolean {
    const hash = createHash('sha256').update(JSON.stringify(m.allocations.map((a) =>
      a.type === 'invoice' ? ['invoice', a.invoice_id, a.amount_cents, a.amount_fc ?? null] : ['account', a.account_id, a.amount_cents, a.tax_code_id ?? null, a.contact_id ?? null]))).digest('hex').slice(0, 16)
    const dedupe_key = `bank:${c.t.id}:${hash}`
    // rejected, or approved and undone again: the person has spoken about exactly this suggestion
    if (get(db, 'SELECT 1 FROM proposals WHERE dedupe_key = ?', dedupe_key)) return false
    const certainty = certaintyOf(m.evidence)
    const input: ProposalInput = {
      kind: 'bank_match', title: m.title, payload: { bank_tx_id: c.t.id, allocations: m.allocations }, evidence: m.evidence,
      confidence: CONFIDENCE[certainty], engine: m.engine ?? 'rules', dedupe_key, bank_tx_id: c.t.id,
    }
    for (const a of m.allocations) {
      const o = a.type === 'invoice' && invoices.find((i) => i.inv.id === a.invoice_id)
      if (o) o.rest = o.foreign ? 0 : o.rest - a.amount_cents
    }
    if (m.exact && certainty === 'sure' && auto.auto_book_exact && c.amount <= auto.auto_book_max_cents) {
      try {
        tx(db, () => approveProposal(db, createProposal(db, { ...input, evidence: [...m.evidence, ev('info', both((nl) => nl
          ? `Automatisch geboekt: factuurnummer, bedrag en rekeningnummer kloppen precies (ingesteld tot ${money(auto.auto_book_max_cents, nl)}). Ongedaan maken kan bij de bankregel`
          : `Booked automatically: invoice number, amount and account number match exactly (allowed up to ${money(auto.auto_book_max_cents, nl)}). It can be undone on the bank line`), 'auto')] }).id, undefined, 'autopilot'))
        result.auto_booked++
        return true
      } catch (e) {
        if (!(toDomainError(e) instanceof DomainError)) throw e // the core refused the booking: leave it as a suggestion for a person
      }
    }
    createProposal(db, input)
    result.proposals++
    return true
  }

  // ---------------------------------------------------------------- run
  const WAITING = `status = 'open' AND manual = 0 AND NOT EXISTS (SELECT 1 FROM proposals p WHERE p.bank_tx_id = bank_transactions.id AND p.status = 'pending')`
  const ask: Line[] = []
  // one unit of work without a pause: no request can change the books between reading them and storing the suggestions
  tx(db, () => {
    for (const t of all<BankTransaction>(db, `SELECT * FROM bank_transactions WHERE ${WAITING} ORDER BY date, id`)) { // oldest first: earlier payments claim invoices first
      const [dir, name, text] = [Math.sign(t.amount_cents), normName(t.counterparty_name), fold(`${t.counterparty_name ?? ''} ${t.description}`)]
      const open = invoices.filter((o) => o.dir === dir && o.rest > 0)
      const c: Line = {
        t, dir, name, text, amount: Math.abs(t.amount_cents), open, named: open.filter((o) => o.numbers.some((n) => n.test(text))),
        byIban: (t.counterparty_iban != null && ibanOwners.get(normalizeIban(t.counterparty_iban))) || new Set(),
        byName: new Set(contacts.filter((k) => sameName(k.norm, name)).map((k) => k.id)),
      }
      // a line that names an invoice is about that invoice: when the amounts do not fit, a person decides, not a cost account
      const m = byInvoice(c) ?? (c.named.length ? null : byAccount(c))
      if (m === 'ask') ask.push(c)
      else if (!m || !store(c, m)) result.unmatched++
    }
  })

  let settings = opts.useModel && ask.length ? getSetting<AiSettings | null>(db, 'ai', null) : null
  if (settings && !(await aiStatus(settings)).available) settings = null
  for (const c of ask) {
    const s = settings && (await suggestAccount({ description: c.t.description, counterparty: c.t.counterparty_name, amountCents: c.t.amount_cents, accounts: costAccounts, fallbackCode: fallback!.code }, settings))
    const cost = s && s.certainty !== 'unsure' ? costAccounts.find((a) => a.code === s.code) : undefined
    // the model takes seconds: by now the line may have been explained by hand
    if (!cost || !get(db, `SELECT 1 FROM bank_transactions WHERE id = ? AND ${WAITING}`, c.t.id) || !store(c, onAccount(c, cost, [ev('warning', s!.reason, 'allocations.0.account_id'), noTax], { engine: s!.engine })))
      result.unmatched++
  }
  return result
}
