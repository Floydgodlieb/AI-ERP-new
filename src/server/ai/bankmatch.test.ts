import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BankReconcileInput, BankTransaction, Invoice } from '../../shared/types'
import { createApp } from '../app'
import { getBankTransaction, importBankTransactions, reconcile, unreconcile } from '../core/bank'
import { createBankAccount } from '../core/company'
import { createInvoice, getInvoice, postInvoice } from '../core/documents'
import { verifyBooks } from '../core/integrity'
import { controlOf } from '../core/ledger'
import { approveProposal, listProposals, rejectProposal, type Proposal } from '../core/proposals'
import { fileTaxReturn } from '../core/taxreturn'
import { get, setSetting, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { numberPattern, proposeBankMatches } from './bankmatch'

// the local model is never called from a test: one test switches this stand-in on
const model = vi.hoisted(() => ({ code: null as string | null }))
vi.mock('./engine', async (original) => ({
  ...(await original<typeof import('./engine')>()),
  aiStatus: async () => ({ available: model.code != null, engine: 'ollama', model: 'test', models: [] }),
}))
vi.mock('./categorize', async (original) => {
  const real = await original<typeof import('./categorize')>()
  return {
    ...real,
    suggestAccount: async (...args: Parameters<typeof real.suggestAccount>) =>
      model.code && args[1] ? { code: model.code, certainty: 'check', reason: { nl: 'Voorstel van het model', en: 'Suggested by the model' }, engine: 'ollama:test' } : real.suggestAccount(args[0], null),
  }
})

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => {
  delete process.env.HELDER_TODAY
  model.code = null
})

const LEPEL_IBAN = 'NL04BANK0417164300' // customerNl
const VANDIJK_IBAN = 'NL94BANK0502030405' // supplierNl
const SURE = 95
const CHECK = 60

function setup() {
  const f = testDb()
  const { db } = f
  const invoice = (kind: 'sale' | 'purchase', contact_id: number, net: number, more: { qty?: number; currency?: string; ref?: string; date?: string } = {}) =>
    postInvoice(db, createInvoice(db, {
      kind, contact_id, issue_date: more.date ?? '2026-10-20', currency: more.currency, external_ref: more.ref,
      lines: [{ description: 'Advies', qty_milli: more.qty ?? 1000, unit_price_fc: net, tax_code_id: taxCodeId(db, kind === 'sale' ? 'NL-S-21' : 'NL-P-21'), account_id: kind === 'sale' ? undefined : accountId(db, '4599') }],
    }).invoice.id).invoice as Invoice & { number: string } // posted: it has its number
  /** 100.00 net = 121.00 with VAT. */
  const sale = (contact_id: number, net = 100_00, more = {}) => invoice('sale', contact_id, net, more)
  let n = 0
  const line = (amount_cents: number, description = '', counterparty_name: string | null = null, counterparty_iban: string | null = null, bank_account_id = f.bank): number => {
    importBankTransactions(db, [{ bank_account_id, date: '2026-11-10', amount_cents, description, counterparty_name, counterparty_iban, external_id: `T${++n}` }])
    return get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
  }
  const proposal = (txId: number): Proposal | undefined => listProposals(db, { status: 'pending', bank_tx_id: txId })[0]
  const allocations = (p: Proposal | undefined) => (p!.payload as BankReconcileInput).allocations
  const open = (id: number) => getInvoice(db, id).open_fc
  const status = (txId: number) => getBankTransaction(db, txId).status
  return { ...f, invoice, sale, line, proposal, allocations, open, status, match: (useModel = false) => proposeBankMatches(db, { useModel }) }
}

const kinds = (p: Proposal | undefined) => p!.evidence.map((e) => e.kind)
const plain = (s: string) => s.replace(/ /g, ' ') // Intl puts a no-break space after the euro sign
const booksOk = (db: DB) => expect(verifyBooks(db).checks.filter((c) => !c.ok)).toEqual([])

describe('numberPattern', () => {
  it('ignores separators and leading zeros but not longer numbers', () => {
    const re = numberPattern('2026-0142')!
    for (const text of ['factuur 2026-0142', 'betaling 20260142', 'inv 2026/142 dank', 'ref 2026 0142.']) expect(re.test(text), text).toBe(true)
    for (const text of ['2026-01420', '12026-0142', '2026-0143', '2026 betaling 142']) expect(re.test(text), text).toBe(false)
    expect(numberPattern('12')).toBeNull()
    expect(numberPattern(null)).toBeNull()
  })
})

describe('tier a: invoice number and amount', () => {
  it('number + amount + account number is certain, and approving settles the invoice', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, `Betaling factuur ${inv.number}`, 'Cafe De Gouden Lepel', LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    const p = s.proposal(t)!
    expect(p).toMatchObject({ kind: 'bank_match', engine: 'rules', confidence: SURE, bank_tx_id: t })
    expect(p.dedupe_key).toMatch(new RegExp(`^bank:${t}:[0-9a-f]{16}$`))
    expect(plain(p.title_nl)).toBe(`Boek € 121,00 van Café De Gouden Lepel af op factuur ${inv.number}`)
    expect(p.title_en).toContain(`against invoice ${inv.number}`)
    expect(kinds(p)).toEqual(['check_ok', 'check_ok', 'check_ok'])
    expect(s.allocations(p)).toEqual([{ type: 'invoice', invoice_id: inv.id, amount_cents: 121_00 }])
    approveProposal(s.db, p.id)
    expect(s.status(t)).toBe('reconciled')
    expect(s.open(inv.id)).toBe(0)
    booksOk(s.db)
  })

  it('finds a number written differently, and is certain when the bank names no counterparty', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, `fact ${inv.number.replace('-', '')} dank`)
    await s.match()
    expect(s.proposal(t)).toMatchObject({ confidence: SURE })
    expect(kinds(s.proposal(t))).toEqual(['check_ok', 'check_ok', 'info'])
  })

  it('a name that contradicts makes it "check", with the failed check stated', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, inv.number, 'Slagerij Pietersen')
    await s.match()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(CHECK)
    expect(p.evidence.find((e) => e.kind === 'check_failed')!.text.nl).toContain('Slagerij Pietersen')
    expect(s.allocations(p)[0]).toMatchObject({ invoice_id: inv.id })
  })

  it("does not match another contact's invoice on its number when the amount differs", async () => {
    const s = setup()
    const other = s.sale(s.customerEu, 200_00)
    const t = s.line(121_00, other.number, 'Café De Gouden Lepel', LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(t)).toBeUndefined()
    // with an invoice of their own for that amount, that one is suggested, and the odd number is pointed out
    const own = s.sale(s.customerNl)
    await s.match()
    expect(s.allocations(s.proposal(t))).toEqual([{ type: 'invoice', invoice_id: own.id, amount_cents: 121_00 }])
    expect(s.proposal(t)!.confidence).toBe(CHECK)
    expect(kinds(s.proposal(t))).toContain('warning')
  })

  it('pays a bill on the supplier reference, and never suggests a document of the wrong direction', async () => {
    const s = setup()
    const bill = s.invoice('purchase', s.supplierNl, 100_00, { ref: 'VD-10017' })
    const wrong = s.line(121_00, 'VD-10017', 'Branderij Van Dijk', VANDIJK_IBAN) // money in cannot pay a bill
    const t = s.line(-121_00, 'Factuur VD 10017', 'Branderij Van Dijk', VANDIJK_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(wrong)).toBeUndefined()
    expect(s.proposal(t)).toMatchObject({ confidence: SURE })
    expect(s.proposal(t)!.title_nl).toContain('aan Branderij Van Dijk B.V. af op inkoopfactuur')
    approveProposal(s.db, s.proposal(t)!.id)
    expect(s.open(bill.id)).toBe(0)
    booksOk(s.db)
  })

  it('refunds a credit note: money out to the customer', async () => {
    const s = setup()
    const credit = s.sale(s.customerNl, 100_00, { qty: -1000 })
    expect(credit.gross_fc).toBe(-121_00)
    const wrong = s.line(121_00, credit.number, null, LEPEL_IBAN)
    const t = s.line(-121_00, `Terugbetaling ${credit.number}`, null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(wrong)).toBeUndefined()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(SURE)
    expect(p.title_nl).toContain(`creditfactuur ${credit.number}`)
    approveProposal(s.db, p.id)
    expect(s.open(credit.id)).toBe(0)
    booksOk(s.db)
  })
})

describe('tier b: amount and a known payer', () => {
  it('is certain for the only open invoice with that amount, by account number or by name', async () => {
    const s = setup()
    const a = s.sale(s.customerNl)
    const b = s.sale(s.customerEu, 300_00)
    const byIban = s.line(121_00, 'bedankt', null, LEPEL_IBAN)
    const byName = s.line(363_00, 'merci', 'BRASSERIE LUMIERE')
    expect(await s.match()).toEqual({ proposals: 2, auto_booked: 0, unmatched: 0 })
    expect(s.proposal(byIban)).toMatchObject({ confidence: SURE })
    expect(s.allocations(s.proposal(byIban))[0]).toMatchObject({ invoice_id: a.id })
    expect(s.proposal(byName)).toMatchObject({ confidence: SURE })
    expect(s.allocations(s.proposal(byName))[0]).toMatchObject({ invoice_id: b.id })
  })

  it('two invoices with the same amount are not certain without a number', async () => {
    const s = setup()
    const first = s.sale(s.customerNl, 100_00, { date: '2026-10-01' })
    s.sale(s.customerNl)
    const t = s.line(121_00, 'betaling', null, LEPEL_IBAN)
    await s.match()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(CHECK)
    expect(s.allocations(p)[0]).toMatchObject({ invoice_id: first.id }) // the oldest
    expect(p.evidence.find((e) => e.kind === 'warning')!.text.en).toContain('2 open invoices')
  })

  it('an equal amount from an unknown party is no match', async () => {
    const s = setup()
    s.sale(s.customerNl)
    const t = s.line(121_00, 'betaling', 'Slagerij Pietersen')
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(t)).toBeUndefined()
  })

  it('two bank lines do not both claim the same invoice', async () => {
    const s = setup()
    s.sale(s.customerNl)
    s.line(121_00, 'betaling', null, LEPEL_IBAN)
    s.line(121_00, 'betaling', null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 }) // also not on a later run
  })
})

describe('tier c: several invoices and part payments', () => {
  it('invoices of one contact that add up exactly are "check"; approving settles them all', async () => {
    const s = setup()
    const a = s.sale(s.customerNl)
    const b = s.sale(s.customerNl, 200_00)
    s.sale(s.customerNl, 50_00)
    const t = s.line(363_00, 'facturen oktober', null, LEPEL_IBAN)
    await s.match()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(CHECK)
    expect(s.allocations(p)).toEqual([{ type: 'invoice', invoice_id: a.id, amount_cents: 121_00 }, { type: 'invoice', invoice_id: b.id, amount_cents: 242_00 }])
    expect(p.title_nl).toContain(`${a.number}, factuur ${b.number}`)
    approveProposal(s.db, p.id)
    expect([s.open(a.id), s.open(b.id)]).toEqual([0, 0])
    booksOk(s.db)
  })

  it('named invoices that add up are certain; a sum from an unknown party is no match', async () => {
    const s = setup()
    const a = s.sale(s.customerNl)
    const b = s.sale(s.customerNl, 200_00)
    const unknown = s.line(363_00, 'betaling', 'Slagerij Pietersen')
    const t = s.line(363_00, `${a.number} en ${b.number}`, null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(unknown)).toBeUndefined()
    expect(s.proposal(t)).toMatchObject({ confidence: SURE })
    expect(s.allocations(s.proposal(t))).toHaveLength(2)
  })

  it('a part payment on a named invoice states what stays open', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(50_00, `Deel ${inv.number}`, null, LEPEL_IBAN)
    await s.match()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(CHECK)
    expect(plain(p.title_nl)).toContain('deelbetaling; € 71,00 blijft open')
    expect(p.evidence.find((e) => e.kind === 'warning')!.text.en).toContain('€71.00 stays open')
    approveProposal(s.db, p.id)
    expect(s.open(inv.id)).toBe(71_00)
    booksOk(s.db)
  })

  it('more money than a named invoice has open is left to a person, not booked as a cost', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    s.line(150_00, inv.number, null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 })
  })
})

describe('foreign currency', () => {
  it('is left to a person unless the amount is exactly what the books carry', async () => {
    const s = setup()
    const inv = s.sale(s.customerEu, 100_00, { currency: 'USD' }) // 121.00 USD at 0.92 = 111.32 EUR
    expect(inv.gross_cents).toBe(111_32)
    const face = s.line(121_00, inv.number, 'Brasserie Lumière BV')
    const near = s.line(110_00, inv.number, 'Brasserie Lumière BV')
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 2 })
    expect([s.proposal(face), s.proposal(near)]).toEqual([undefined, undefined])
    const tie = s.line(111_32, inv.number, 'Brasserie Lumière BV')
    await s.match()
    const p = s.proposal(tie)!
    expect(s.allocations(p)).toEqual([{ type: 'invoice', invoice_id: inv.id, amount_cents: 111_32, amount_fc: 121_00 }])
    expect(p.evidence.some((e) => e.text.en.includes('USD'))).toBe(true)
    approveProposal(s.db, p.id)
    expect(s.open(inv.id)).toBe(0)
    booksOk(s.db)
  })
})

describe('tier d: no invoice', () => {
  it('books like last time: "check" at first, certain after three identical bookings', async () => {
    const s = setup()
    const [software, vat] = [accountId(s.db, '4535'), taxCodeId(s.db, 'NL-P-21')]
    const booked = () => reconcile(s.db, { bank_tx_id: s.line(-24_20, 'abonnement', 'Wolkje Hosting'), allocations: [{ type: 'account', account_id: software, amount_cents: 24_20, tax_code_id: vat }] })
    booked()
    const t1 = s.line(-24_20, 'abonnement november', 'Wolkje Hosting')
    await s.match()
    const p1 = s.proposal(t1)!
    expect(p1).toMatchObject({ confidence: CHECK, engine: 'rules' })
    expect(s.allocations(p1)).toEqual([{ type: 'account', account_id: software, amount_cents: 24_20, tax_code_id: vat, memo: null }])
    expect(plain(p1.title_nl)).toBe('Boek € 24,20 aan Wolkje Hosting op 4535 Software en automatisering — btw € 4,20')
    approveProposal(s.db, p1.id)
    booked()
    const t2 = s.line(-30_25, 'abonnement december', 'WOLKJE HOSTING')
    const income = s.line(30_25, 'terug', 'Wolkje Hosting') // money in is not "the same as last time"
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(income)).toBeUndefined()
    expect(s.proposal(t2)).toMatchObject({ confidence: SURE })
    approveProposal(s.db, s.proposal(t2)!.id)
    expect(s.status(t2)).toBe('reconciled')
    booksOk(s.db)
  })

  it('a different account last time resets the count', async () => {
    const s = setup()
    const on = (code: string) => reconcile(s.db, { bank_tx_id: s.line(-10_00, 'kosten', 'Wolkje Hosting'), allocations: [{ type: 'account', account_id: accountId(s.db, code), amount_cents: 10_00 }] })
    on('4535'); on('4535'); on('4535'); on('4530')
    const t = s.line(-10_00, 'kosten', 'Wolkje Hosting')
    await s.match()
    expect(s.proposal(t)).toMatchObject({ confidence: CHECK })
    expect(s.allocations(s.proposal(t))[0]).toMatchObject({ account_id: accountId(s.db, '4530') })
  })

  it('falls back on keywords for costs, without VAT, as "check"', async () => {
    const s = setup()
    const t = s.line(-45_00, 'KPN factuur mobiel', 'KPN')
    await s.match()
    const p = s.proposal(t)!
    expect(p.confidence).toBe(CHECK)
    expect(s.allocations(p)).toEqual([{ type: 'account', account_id: accountId(s.db, '4510'), amount_cents: 45_00, memo: null }])
    approveProposal(s.db, p.id)
    booksOk(s.db)
  })

  it('never guesses: no proposal without a clue, and the model is only asked on request', async () => {
    const s = setup()
    const t = s.line(-45_00, 'xqzv 8841', 'Qwrt Zxcv')
    const income = s.line(45_00, 'xqzv 8841', 'Qwrt Zxcv')
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 2 })
    expect(await s.match(true)).toEqual({ proposals: 0, auto_booked: 0, unmatched: 2 }) // no model set up
    setSetting(s.db, 'ai', { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 1000 })
    model.code = '4530'
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 2 }) // not asked for
    expect(await s.match(true)).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(income)).toBeUndefined() // the model only knows costs
    expect(s.proposal(t)).toMatchObject({ confidence: CHECK, engine: 'ollama:test' })
    approveProposal(s.db, s.proposal(t)!.id)
    booksOk(s.db)
  })

  it('a transfer between own accounts goes through the transit account on both sides', async () => {
    const s = setup()
    const savings = createBankAccount(s.db, { name: 'Spaarrekening', iban: 'NL13BANK0999000111' }).id
    const out = s.line(-500_00, 'naar sparen', 'Noordkade Koffie', 'NL13BANK0999000111')
    const into = s.line(500_00, 'van betaalrekening', 'Noordkade Koffie', 'NL12BANK0123456789', savings)
    expect(await s.match()).toEqual({ proposals: 2, auto_booked: 0, unmatched: 0 })
    for (const t of [out, into]) {
      const p = s.proposal(t)!
      expect(p.confidence).toBe(SURE)
      expect(s.allocations(p)[0]).toMatchObject({ type: 'account', account_id: accountId(s.db, '2300') })
      approveProposal(s.db, p.id)
    }
    expect(get<{ b: number }>(s.db, 'SELECT COALESCE(SUM(debit_cents - credit_cents), 0) AS b FROM journal_lines WHERE account_id = ?', accountId(s.db, '2300'))!.b).toBe(0)
    booksOk(s.db)
  })

  it('a payment to the tax authority for exactly a filed return goes on the settlement account', async () => {
    const s = setup()
    s.sale(s.customerNl, 100_00, { date: '2026-08-10' })
    const filed = fileTaxReturn(s.db, '2026-07-01', '2026-09-30')
    expect(filed.payable_cents).toBe(21_00)
    const other = s.line(-99_00, 'Naheffing', 'Belastingdienst')
    const t = s.line(-21_00, 'Btw 3e kwartaal', 'Belastingdienst Apeldoorn')
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 1 })
    expect(s.proposal(other)).toBeUndefined() // not a cost, and no return says 99.00
    const p = s.proposal(t)!
    expect(p.confidence).toBe(SURE)
    expect(s.allocations(p)[0]).toMatchObject({ type: 'account', account_id: accountId(s.db, '1590') })
    approveProposal(s.db, p.id)
    expect(get<{ b: number }>(s.db, 'SELECT SUM(debit_cents - credit_cents) AS b FROM journal_lines WHERE account_id = ?', accountId(s.db, '1590'))!.b).toBe(0)
    booksOk(s.db)
  })

  it('never proposes a control account', async () => {
    const s = setup()
    s.line(-45_00, 'KPN', 'KPN')
    s.line(-500_00, 'sparen', null, 'NL13BANK0999000111')
    createBankAccount(s.db, { name: 'Spaarrekening', iban: 'NL13BANK0999000111' })
    await s.match()
    const picked = listProposals(s.db, { kind: 'bank_match' }).flatMap((p) => (p.payload as BankReconcileInput).allocations).filter((a) => a.type === 'account')
    expect(picked).toHaveLength(2)
    for (const a of picked) expect(controlOf(s.db, a.account_id)).toBeNull()
  })
})

describe('idempotency', () => {
  it('a second run creates nothing new, and a rejected suggestion is not made again', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, inv.number, null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 0 })
    expect(listProposals(s.db)).toHaveLength(1)
    rejectProposal(s.db, s.proposal(t)!.id)
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 })
    expect(listProposals(s.db)).toHaveLength(1)
    expect(s.status(t)).toBe('open')
  })

  it('skips lines recorded by hand and lines already explained', async () => {
    const s = setup()
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, inv.number, null, LEPEL_IBAN)
    reconcile(s.db, { bank_tx_id: t, allocations: [{ type: 'invoice', invoice_id: inv.id, amount_cents: 121_00 }] })
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 0 })
  })
})

describe('opt-in auto-booking of exact matches', () => {
  function exact(autopilot?: object) {
    const s = setup()
    if (autopilot) setSetting(s.db, 'autopilot', autopilot)
    const inv = s.sale(s.customerNl)
    return { s, inv, t: s.line(121_00, `Factuur ${inv.number}`, 'Café De Gouden Lepel', LEPEL_IBAN) }
  }

  it('is off by default: an exact match waits for a person', async () => {
    const { s, t } = exact()
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    expect(s.status(t)).toBe('open')
    expect(s.proposal(t)!.evidence.some((e) => e.field === 'auto')).toBe(false)
  })

  it('books at once when switched on: audited, marked, and undone by unreconcile', async () => {
    const { s, inv, t } = exact({ auto_book_exact: true })
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 1, unmatched: 0 })
    expect(s.status(t)).toBe('reconciled')
    expect(s.open(inv.id)).toBe(0)
    const [p] = listProposals(s.db, { bank_tx_id: t })
    expect(p).toMatchObject({ status: 'approved', confidence: SURE })
    expect(p!.evidence.find((e) => e.field === 'auto')!.text.nl).toContain('Automatisch geboekt')
    expect(get(s.db, "SELECT 1 FROM audit_log WHERE action = 'proposal.approve' AND entity_id = ?", p!.id)).toBeTruthy()
    booksOk(s.db)
    unreconcile(s.db, t)
    expect(s.open(inv.id)).toBe(121_00)
    booksOk(s.db)
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 1 }) // undone by a person: not booked again
    expect(s.status(t)).toBe('open')
  })

  it('respects the cap', async () => {
    const { s, t } = exact({ auto_book_exact: true, auto_book_max_cents: 120_99 })
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    expect(s.status(t)).toBe('open')
    setSetting(s.db, 'autopilot', { auto_book_exact: true, auto_book_max_cents: 121_00 })
    const inv2 = s.sale(s.customerNl, 10_00)
    const t2 = s.line(12_10, inv2.number, null, LEPEL_IBAN)
    expect(await s.match()).toEqual({ proposals: 0, auto_booked: 1, unmatched: 0 })
    expect(s.status(t2)).toBe('reconciled')
  })

  it('needs all three: no account number, no number in the text or a part payment is not booked', async () => {
    const s = setup()
    setSetting(s.db, 'autopilot', { auto_book_exact: true })
    const a = s.sale(s.customerNl)
    const b = s.sale(s.customerNl, 200_00)
    const c = s.sale(s.customerEu, 300_00)
    const d = s.sale(s.customerEu, 400_00)
    const lines = [
      s.line(121_00, a.number, 'Café De Gouden Lepel'), // name only
      s.line(242_00, 'betaling', null, LEPEL_IBAN), // no number
      s.line(100_00, c.number, null, 'BE44999012345645'), // part payment
      s.line(484_00, d.number, 'Slagerij Pietersen', 'NL13BANK0999000111'), // someone else's account
    ]
    expect(await s.match()).toEqual({ proposals: 4, auto_booked: 0, unmatched: 0 })
    for (const t of lines) expect(s.status(t)).toBe('open')
    expect(s.open(b.id)).toBe(242_00)
  })
})

describe('over HTTP', () => {
  const GUARD = { host: 'localhost', 'x-helder': '1' }
  const json = { ...GUARD, 'content-type': 'application/json' }

  it('POST /match runs the matcher; reconciling by hand withdraws the suggestion', async () => {
    const s = setup()
    const app = createApp({ db: s.db })
    const inv = s.sale(s.customerNl)
    const t = s.line(121_00, 'betaling', null, LEPEL_IBAN)
    const res = await app.request('/api/bank/match', { method: 'POST', headers: GUARD })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    const again = await app.request('/api/bank/match', { method: 'POST', headers: json, body: JSON.stringify({ use_model: true }) })
    expect(await again.json()).toEqual({ proposals: 0, auto_booked: 0, unmatched: 0 })
    expect((await app.request('/api/bank/match', { method: 'POST', headers: json, body: JSON.stringify({ use_model: 'yes' }) })).status).toBe(400)

    const id = s.proposal(t)!.id
    const done = await app.request(`/api/bank/transactions/${t}/reconcile`, {
      method: 'POST', headers: json, body: JSON.stringify({ allocations: [{ type: 'account', account_id: accountId(s.db, '2350'), amount_cents: 121_00 }] }),
    })
    expect(done.status).toBe(200)
    expect(s.proposal(t)).toBeUndefined()
    expect(listProposals(s.db, { bank_tx_id: t }).map((p) => [p.id, p.status])).toEqual([[id, 'superseded']])
    expect(s.open(inv.id)).toBe(121_00)
    // undone: the line is open again and the same suggestion may come back
    unreconcile(s.db, t)
    expect(await s.match()).toEqual({ proposals: 1, auto_booked: 0, unmatched: 0 })
    booksOk(s.db)
  })

  it('POST /import suggests at once', async () => {
    const s = setup()
    const app = createApp({ db: s.db })
    const inv = s.sale(s.customerNl)
    const form = new FormData()
    form.set('file', new File([`<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Acct><Id><IBAN>NL12BANK0123456789</IBAN></Id></Acct>
<Ntry><Amt Ccy="EUR">121.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-02</Dt></BookgDt><AcctSvcrRef>R1</AcctSvcrRef>
<NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Cafe De Gouden Lepel</Nm></Dbtr><DbtrAcct><Id><IBAN>${LEPEL_IBAN}</IBAN></Id></DbtrAcct></RltdPties><RmtInf><Ustrd>Factuur ${inv.number}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
<Ntry><Amt Ccy="EUR">7.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-02</Dt></BookgDt><AcctSvcrRef>R2</AcctSvcrRef></Ntry>
</Stmt></BkToCstmrStmt></Document>`], 'export.xml'))
    const res = await app.request('/api/bank/import', { method: 'POST', headers: GUARD, body: form })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ inserted: 2, match: { proposals: 1, auto_booked: 0, unmatched: 1 } })
    const [p] = listProposals(s.db, { status: 'pending', kind: 'bank_match' })
    expect(p).toMatchObject({ confidence: SURE })
    expect((p!.payload as BankReconcileInput).allocations[0]).toMatchObject({ invoice_id: inv.id })
  })
})

// keeps the type import honest: the matcher reads lines exactly as the core stores them
void (null as unknown as BankTransaction)
