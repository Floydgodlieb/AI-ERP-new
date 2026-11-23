// Seeded fuzzing of the whole kernel through its public API. Each seed plays a few months of a small company:
// random documents, payments, bank lines, stock corrections, journal entries, purchase orders and tax returns,
// mixed with operations that must be refused. After every batch the books must prove themselves.
// A failure prints the seed and the operations that led to it; the same seed replays the same sequence.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import { addDays, daysBetween, endOfMonth } from '../../shared/dates'
import { DomainError, toDomainError } from '../../shared/errors'
import { mulDiv } from '../../shared/money'
import type { Invoice } from '../../shared/types'
import { all, get, getSetting, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { importBankTransactions, linkToManual, reconcile, unreconcile } from './bank'
import { createInvoice, creditInvoice, deleteInvoice, postInvoice, updateInvoice } from './documents'
import { setRate } from './fx'
import { verifyBooks } from './integrity'
import { adjustStock } from './inventory'
import { accountBalance, accountByRole, controlOf, postManualEntry, reverseEntry } from './ledger'
import { createContact, createItem, listAccounts } from './masterdata'
import { recordPayment } from './payments'
import { billFromPurchaseOrder, createPurchaseOrder, setPurchaseOrderStatus } from './purchasing'
import { agedItems, balanceSheet, profitAndLoss, trialBalance } from './reports'
import { computeTaxReturn, fileTaxReturn, listTaxReturns } from './taxreturn'

const SEEDS = Array.from({ length: 24 }, (_, i) => i + 1)
const OPERATIONS = 120
const BATCH = 10
const START = '2026-01-02'

/** mulberry32: a small deterministic generator. Its floats only pick things; every amount is an integer. */
function prng(seed: number) {
  let a = seed >>> 0
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1))
  return { int, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]): T => list[int(0, list.length - 1)] }
}

type Zone = 'nl' | 'eu' | 'us'
const SALE_TAX: Record<Zone, { goods: string[]; services: string[] }> = {
  nl: { goods: ['NL-S-21', 'NL-S-9', 'NL-S-9', 'NL-S-0'], services: ['NL-S-21', 'NL-S-21', 'NL-S-9', 'NL-S-0', 'NL-S-EX', 'NL-S-RC'] },
  eu: { goods: ['NL-S-EU-G'], services: ['NL-S-EU-S', 'NL-S-EU-S', 'NL-S-21'] },
  us: { goods: ['NL-S-EXP'], services: ['NL-S-OOS'] },
}
const PURCHASE_TAX: Record<Zone, { goods: string[]; services: string[] }> = {
  nl: { goods: ['NL-P-21', 'NL-P-9', 'NL-P-9', 'NL-P-0'], services: ['NL-P-21', 'NL-P-21', 'NL-P-9', 'NL-P-0', 'NL-P-RC'] },
  eu: { goods: ['NL-P-EU-G', 'NL-P-EU-G9'], services: ['NL-P-EU-S'] },
  us: { goods: ['NL-P-0'], services: ['NL-P-NEU-S', 'NL-P-0'] },
}

/** How often each kind of operation went through or was refused, over all seeds: proof that the fuzz reaches what it claims. */
const done = new Map<string, number>()
const refusals = new Map<string, number>()
const bump = (m: Map<string, number>, key: string) => m.set(key, (m.get(key) ?? 0) + 1)

function play(seed: number): void {
  const { int, chance, pick } = prng(seed)
  const w = testDb()
  const db: DB = w.db
  const log: string[] = []
  let now = START
  let serial = 0

  const tc = (code: string) => taxCodeId(db, code)
  const q = <T>(sql: string, ...params: (string | number)[]) => all<T>(db, sql, ...params)
  const dump = () => JSON.stringify(q<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map(({ name }) => [name, q(`SELECT * FROM ${name} ORDER BY rowid`)]))
  const fail = (what: string): never => {
    throw new Error(`seed ${seed}, ${now}: ${what}\nlast operations:\n  ${log.slice(-40).join('\n  ')}`)
  }

  /** The operation is legal: it must go through. */
  function must<T>(label: string, fn: () => T): T {
    try {
      const result = fn()
      log.push(label)
      bump(done, label.split(' ')[0])
      return result
    } catch (e) {
      return fail(`${label} failed: ${e}`)
    }
  }
  /**
   * The operation is refused (never = it has to be). A refusal is an error a person can be shown, and leaves every
   * row of every table as it was. Returns true when the operation went through.
   */
  function attempt(label: string, fn: () => unknown, never = false): boolean {
    const before = dump()
    try {
      fn()
    } catch (e) {
      const err = toDomainError(e)
      const code = err instanceof DomainError ? err.code : e instanceof ZodError ? 'ZodError' : fail(`${label} threw something that is not a domain error: ${e}`)
      if (dump() !== before) fail(`${label} was refused with ${code} but changed the database`)
      log.push(`${label} -> refused: ${code}`)
      bump(refusals, `${label.split(' ')[0]} ${code}`)
      return false
    }
    if (never) fail(`${label} should have been refused`)
    log.push(label)
    bump(done, label.split(' ')[0])
    return true
  }
  const never = (label: string, fn: () => unknown) => attempt(label, fn, true)

  // ---------------------------------------------------------------- the company
  const customers: { id: number; zone: Zone }[] = [{ id: w.customerNl, zone: 'nl' }, { id: w.customerEu, zone: 'eu' },
    { id: createContact(db, { kind: 'customer', name: 'Roastery Inc', country: 'US', currency: 'USD' }).id, zone: 'us' }]
  const suppliers: { id: number; zone: Zone }[] = [{ id: w.supplierNl, zone: 'nl' }, { id: w.supplierEu, zone: 'eu' },
    { id: createContact(db, { kind: 'supplier', name: 'Bean Traders LLC', country: 'US', currency: 'USD' }).id, zone: 'us' }]
  const stockItems = [w.espresso, w.decaf, w.grinder]
  const services = [w.training]
  const ar = accountByRole(db, 'ar').id
  const ap = accountByRole(db, 'ap').id
  // accounts anything may be booked on: no sub-ledger proves them
  const free = listAccounts(db).filter((a) => !controlOf(db, a.id))
  const costs = free.filter((a) => a.type === 'expense').map((a) => a.id)
  const freeIds = free.map((a) => a.id)

  const lockDate = () => getSetting(db, 'lock_date', '')
  /** Posted and not settled. Half of the time only the ones that are already partly paid: those are the ones that get closed. */
  const openInvoices = () => {
    const open = q<Invoice>("SELECT * FROM invoices WHERE status = 'posted' AND gross_fc <> paid_fc ORDER BY id")
    const started = open.filter((i) => i.paid_fc !== 0)
    return started.length && chance(0.5) ? started : open
  }
  const postedInvoices = () => q<Invoice>("SELECT * FROM invoices WHERE status = 'posted' ORDER BY id")
  const bankLine = (date: string, amount_cents: number): number => {
    importBankTransactions(db, [{ bank_account_id: w.bank, date, amount_cents, counterparty_name: `Tegenpartij ${++serial}`, description: `regel ${serial}` }])
    return get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
  }
  /** What settling (part of) an open invoice looks like: the part, the money that moves and its direction on the bank. */
  const settlement = (inv: Invoice) => {
    const open = inv.gross_fc - inv.paid_fc
    const sign = Math.sign(open)
    // often a small part, so that invoices are settled in many steps
    const part = chance(0.4) ? Math.abs(open) : int(1, Math.max(1, Math.ceil(Math.abs(open) / pick([1, 3, 8]))))
    const foreign = inv.currency !== 'EUR'
    const cash = foreign ? Math.max(1, mulDiv(part, int(700_000, 1_200_000), 1_000_000)) : part
    return { sign, part, cash, foreign, dir: (inv.kind === 'sale' ? 1 : -1) * sign }
  }
  const accountAllocations = (n: number, dir: number) => Array.from({ length: n }, () => {
    const codes = (dir > 0) !== chance(0.1) ? ['NL-S-21', 'NL-S-9', 'NL-S-0'] : ['NL-P-21', 'NL-P-9', 'NL-P-0', 'NL-P-RC', 'NL-P-EU-S']
    return {
      type: 'account' as const, account_id: pick(freeIds), amount_cents: int(1, 500_00),
      tax_code_id: chance(0.5) ? tc(pick(codes)) : undefined, contact_id: chance(0.3) ? pick([...customers, ...suppliers]).id : undefined,
    }
  })

  // ---------------------------------------------------------------- legal operations
  const operations: Record<string, () => void> = {
    contact() {
      const zone = pick<Zone>(['nl', 'nl', 'eu', 'us'])
      const kind = pick(['customer', 'supplier'] as const)
      const id = must('contact', () => createContact(db, {
        kind, name: `Relatie ${++serial}`, country: zone === 'nl' ? 'NL' : zone === 'eu' ? 'BE' : 'US', currency: zone === 'us' ? 'USD' : 'EUR',
        vat_id: zone === 'eu' ? 'BE0812345603' : null, payment_terms_days: pick([0, 14, 30, 60]),
      })).id
      ;(kind === 'customer' ? customers : suppliers).push({ id, zone })
    },
    item() {
      const stock = chance(0.6)
      const id = must('item', () => createItem(db, {
        sku: `ART-${++serial}`, name_nl: `Artikel ${serial}`, name_en: `Item ${serial}`, kind: stock ? 'stock' : 'service',
        sales_price_cents: int(0, 500_00), purchase_price_cents: int(0, 300_00), purchase_tax_code_id: chance(0.5) ? tc(pick(['NL-P-21', 'NL-P-9'])) : null,
      })).id
      ;(stock ? stockItems : services).push(id)
    },
    rate() {
      must('rate', () => setRate(db, 'USD', now, int(800_000, 1_100_000)))
    },
    purchase() {
      const s = pick(suppliers)
      const lines = Array.from({ length: int(1, 4) }, () => chance(0.6)
        ? { description: 'inkoop', item_id: pick(stockItems), qty_milli: int(1, 30_000), unit_price_fc: int(1, 40_00), discount_bp: pick([0, 0, 0, 250, 1000]), tax_code_id: tc(pick(PURCHASE_TAX[s.zone].goods)) }
        : { description: 'kosten', qty_milli: pick([1000, 1000, 500, 2500, int(1, 9999)]), unit_price_fc: int(0, 500_00), tax_code_id: tc(pick(PURCHASE_TAX[s.zone].services)), account_id: chance(0.5) ? pick(costs) : undefined })
      const input = {
        kind: 'purchase' as const, contact_id: s.id, issue_date: now, lines, external_ref: chance(0.5) ? `F-${++serial}` : undefined,
        fx_rate_micro: s.zone === 'us' && chance(0.7) ? int(800_000, 1_100_000) : undefined,
      }
      const id = must('draft bill', () => createInvoice(db, input)).invoice.id
      if (chance(0.2)) must('redraft bill', () => updateInvoice(db, id, { ...input, lines: lines.slice(0, Math.max(1, lines.length - 1)) }))
      if (chance(0.08)) must('discard draft', () => deleteInvoice(db, id))
      else if (chance(0.92)) attempt('purchase', () => postInvoice(db, id))
    },
    sale() {
      const c = pick(customers)
      const onHand = new Map(q<{ id: number; on_hand_milli: number }>("SELECT id, on_hand_milli FROM items WHERE kind = 'stock' AND on_hand_milli > 0 ORDER BY id").map((i) => [i.id, i.on_hand_milli]))
      const lines: object[] = []
      for (let n = int(1, 4); n > 0; n--) {
        if (onHand.size && chance(0.6)) {
          const item = pick([...onHand.keys()])
          const qty = int(1, Math.min(onHand.get(item)!, 15_000))
          if (qty === onHand.get(item)) onHand.delete(item)
          else onHand.set(item, onHand.get(item)! - qty)
          lines.push({ description: 'verkoop', item_id: item, qty_milli: qty, unit_price_fc: int(1, 60_00), discount_bp: pick([0, 0, 0, 500, 1500, 10_000]), tax_code_id: tc(pick(SALE_TAX[c.zone].goods)) })
        } else {
          lines.push({ description: 'dienst', item_id: chance(0.5) ? pick(services) : undefined, qty_milli: pick([1000, 1000, 250, 7500, int(1, 9999)]), unit_price_fc: int(0, 300_00), tax_code_id: tc(pick(SALE_TAX[c.zone].services)) })
        }
      }
      if (chance(0.15)) lines.push({ description: 'korting', qty_milli: -1000, unit_price_fc: int(1, 5_00), tax_code_id: tc(pick(SALE_TAX[c.zone].services)) })
      const input = { kind: 'sale' as const, contact_id: c.id, issue_date: now, lines, fx_rate_micro: c.zone === 'us' && chance(0.7) ? int(800_000, 1_100_000) : undefined } as Parameters<typeof createInvoice>[1]
      const id = must('draft sale', () => createInvoice(db, input)).invoice.id
      if (chance(0.15)) must('redraft sale', () => updateInvoice(db, id, input))
      if (chance(0.92)) attempt('sale', () => postInvoice(db, id))
    },
    credit() {
      const candidates = q<{ id: number }>("SELECT id FROM invoices i WHERE status = 'posted' AND credit_of_id IS NULL AND NOT EXISTS (SELECT 1 FROM invoices c WHERE c.credit_of_id = i.id) ORDER BY i.id")
      if (candidates.length) attempt('credit', () => creditInvoice(db, pick(candidates).id, now))
    },
    payment() {
      const open = openInvoices()
      if (!open.length) return
      const inv = pick(open)
      const s = settlement(inv)
      const p = must('payment', () => recordPayment(db, { invoice_id: inv.id, date: now, bank_account_id: w.bank, amount_fc: s.sign * s.part, amount_cents: s.foreign ? s.sign * s.cash : undefined }))
      // the bank statement arrives later: the imported line is merged with the payment recorded by hand
      if (chance(0.25)) {
        const amount = get<{ amount_cents: number }>(db, 'SELECT amount_cents FROM bank_transactions WHERE id = ?', p.bank_tx_id)!.amount_cents
        const imported = bankLine(addDays(now, 1), amount)
        must('link', () => linkToManual(db, imported, p.bank_tx_id!))
      }
    },
    bankInvoice() {
      const open = openInvoices()
      if (!open.length) return
      const inv = pick(open)
      const s = settlement(inv)
      const extra = chance(0.35) ? accountAllocations(int(1, 2), s.dir) : []
      const total = s.cash + extra.reduce((sum, a) => sum + a.amount_cents, 0)
      // sometimes the statement is older than the lock date, or than the invoice it pays
      const line = bankLine(chance(0.3) ? addDays(now, -int(1, 45)) : now, s.dir * total)
      must(extra.length ? 'reconcileSplit' : 'reconcile', () => reconcile(db, {
        bank_tx_id: line, allocations: [{ type: 'invoice', invoice_id: inv.id, amount_cents: s.cash, amount_fc: s.foreign ? s.part : undefined }, ...extra],
      }))
    },
    bankAccount() {
      const dir = pick([1, -1, -1])
      const allocations = accountAllocations(int(1, 3), dir)
      const line = bankLine(chance(0.2) ? addDays(now, -int(1, 45)) : now, dir * allocations.reduce((sum, a) => sum + a.amount_cents, 0))
      if (chance(0.85)) must('reconcileAccount', () => reconcile(db, { bank_tx_id: line, allocations }))
    },
    unreconcile() {
      const lines = q<{ id: number }>("SELECT id FROM bank_transactions WHERE status = 'reconciled' ORDER BY id")
      if (lines.length) must('unreconcile', () => unreconcile(db, pick(lines).id))
    },
    stock() {
      const item = pick(stockItems)
      const { on_hand_milli } = get<{ on_hand_milli: number }>(db, 'SELECT on_hand_milli FROM items WHERE id = ?', item)!
      if (on_hand_milli > 0 && chance(0.5)) attempt('stockOut', () => adjustStock(db, { item_id: item, date: now, qty_milli: -int(1, on_hand_milli) }))
      else attempt('stockIn', () => adjustStock(db, { item_id: item, date: now, qty_milli: int(1, 20_000), unit_cost_cents: chance(0.7) ? int(1, 40_00) : undefined }))
    },
    journal() {
      const amount = int(1, 2_000_00)
      const [a, b] = [pick(freeIds), pick(freeIds)]
      if (chance(0.7)) {
        const part = int(0, amount)
        must('journal', () => postManualEntry(db, { date: now, description: `Memoriaal ${++serial}`, lines: [
          { account_id: a, debit_cents: amount }, { account_id: b, credit_cents: part }, { account_id: pick(freeIds), credit_cents: amount - part }] }))
      } else if (chance(0.5)) {
        // a receipt with input tax, typed in by hand
        const tax = mulDiv(amount, 2100, 10_000)
        must('journalTax', () => postManualEntry(db, { date: now, description: `Bon ${++serial}`, lines: [
          { account_id: pick(costs), debit_cents: amount, tax_code_id: tc('NL-P-21'), tax_kind: 'base' },
          { account_id: accountId(db, '1530'), debit_cents: tax, tax_code_id: tc('NL-P-21'), tax_kind: 'deduct' },
          { account_id: b, credit_cents: amount + tax }] }))
      } else {
        const tax = mulDiv(amount, 900, 10_000)
        must('journalTax', () => postManualEntry(db, { date: now, description: `Kasverkoop ${++serial}`, lines: [
          { account_id: a, debit_cents: amount + tax },
          { account_id: accountId(db, '8000'), credit_cents: amount, tax_code_id: tc('NL-S-9'), tax_kind: 'base' },
          { account_id: accountId(db, '1510'), credit_cents: tax, tax_code_id: tc('NL-S-9'), tax_kind: 'tax' }] }))
      }
    },
    reverse() {
      const entries = q<{ id: number }>("SELECT id FROM journal_entries e WHERE source_type = 'manual' AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reverses_id = e.id) ORDER BY e.id")
      if (entries.length) must('reverse', () => reverseEntry(db, pick(entries).id, now))
    },
    order() {
      const s = pick(suppliers)
      const input = { supplier_id: s.id, order_date: now, lines: Array.from({ length: int(1, 3) }, () => ({ item_id: pick(stockItems), qty_milli: int(1, 20_000), unit_price_fc: chance(0.7) ? int(1, 40_00) : undefined })) }
      const id = must('order', () => createPurchaseOrder(db, input)).order.id
      if (chance(0.15)) return void must('cancelOrder', () => setPurchaseOrderStatus(db, id, 'cancelled'))
      must('placeOrder', () => setPurchaseOrderStatus(db, id, 'ordered'))
      if (chance(0.2)) return
      const bill = must('billOrder', () => billFromPurchaseOrder(db, id))
      // the bill is dated today; most of the time it is moved to the day the goods came in
      if (chance(0.7)) must('redraft bill', () => updateInvoice(db, bill.invoice.id, {
        kind: 'purchase', contact_id: s.id, issue_date: now, po_id: id,
        lines: bill.lines.map((l) => ({ description: l.description, item_id: l.item_id, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc, tax_code_id: l.tax_code_id })),
      }))
      if (attempt('receiveOrder', () => postInvoice(db, bill.invoice.id)))
        expect(get<{ status: string }>(db, 'SELECT status FROM purchase_orders WHERE id = ?', id)!.status).toBe('received')
    },
    taxReturn() {
      const last = get<{ period_start: string; period_end: string }>(db, 'SELECT period_start, period_end FROM tax_returns ORDER BY period_end DESC LIMIT 1')
      // monthly returns; the first one starts before the oldest bank line a seed can bring in (45 days before the start)
      const from = last ? addDays(last.period_end, 1) : '2025-11-01'
      const to = endOfMonth(from)
      if (to < now) {
        const filed = must('taxReturn', () => fileTaxReturn(db, from, to))
        if (lockDate() !== to || filed.payable_cents % 100 !== 0) fail(`return ${from} - ${to}: lock ${lockDate()}, payable ${filed.payable_cents}`)
      } else if (last) {
        never('taxReturnAgain', () => fileTaxReturn(db, last.period_start, last.period_end))
        never('taxReturnGap', () => fileTaxReturn(db, addDays(from, 1), to))
      }
    },

    // -------------------------------------------------------------- operations that must be refused
    illegal() {
      const open = openInvoices()
      const posted = postedInvoices()
      const lock = lockDate()
      const stocked = q<{ id: number; on_hand_milli: number }>("SELECT id, on_hand_milli FROM items WHERE kind = 'stock' ORDER BY id")
      const journal = (date: string, account: number) => ({ date, description: 'mag niet', lines: [{ account_id: account, debit_cents: 5_00 }, { account_id: costs[0], credit_cents: 5_00 }] })
      const candidates: (() => void)[] = [
        () => never('overstock', () => adjustStock(db, { item_id: pick(stocked).id, date: now, qty_milli: -1_000_000_000 })),
        () => {
          const item = pick(stocked)
          const id = must('draft sale', () => createInvoice(db, { kind: 'sale', contact_id: w.customerNl, issue_date: now,
            lines: [{ description: 'te veel', item_id: item.id, qty_milli: item.on_hand_milli + 1, unit_price_fc: 10_00, tax_code_id: tc('NL-S-21') }] })).invoice.id
          never('oversell', () => postInvoice(db, id))
          must('discard draft', () => deleteInvoice(db, id))
        },
        () => never('controlJournal', () => postManualEntry(db, journal(now, pick([ar, ap, accountId(db, '1100'), accountId(db, '3000')])))),
        () => never('controlLine', () => createInvoice(db, { kind: 'purchase', contact_id: w.supplierNl, issue_date: now,
          lines: [{ description: 'mag niet', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: tc('NL-P-21'), account_id: pick([ar, ap, accountId(db, '1100'), accountId(db, '3000'), accountId(db, '1530')]) }] })),
        () => never('rawEntry', () => db.exec("INSERT INTO journal_entries(date, description, source_type, status, entry_no, hash) VALUES ('2026-01-01', 'x', 'manual', 'posted', 1, 'x')")),
      ]
      if (open.length) {
        const inv = pick(open)
        const over = inv.gross_fc - inv.paid_fc + Math.sign(inv.gross_fc - inv.paid_fc)
        candidates.push(() => never('overpay', () => recordPayment(db, { invoice_id: inv.id, date: now, bank_account_id: w.bank, amount_fc: over, amount_cents: over })))
        if (inv.currency === 'EUR') candidates.push(() => {
          const line = bankLine(now, (inv.kind === 'sale' ? 1 : -1) * over)
          never('overpayBank', () => reconcile(db, { bank_tx_id: line, allocations: [{ type: 'invoice', invoice_id: inv.id, amount_cents: Math.abs(over) }] }))
          const opposite = bankLine(now, (inv.kind === 'sale' ? -1 : 1) * over)
          never('wrongDirection', () => reconcile(db, { bank_tx_id: opposite, allocations: [{ type: 'invoice', invoice_id: inv.id, amount_cents: Math.abs(over) }] }))
          never('allocationMismatch', () => reconcile(db, { bank_tx_id: line, allocations: [{ type: 'account', account_id: costs[0], amount_cents: Math.abs(over) + 1 }] }))
        })
      }
      if (posted.length) {
        const inv = pick(posted)
        candidates.push(
          () => never('editPosted', () => updateInvoice(db, inv.id, { kind: inv.kind, contact_id: inv.contact_id, issue_date: now, lines: [{ description: 'x', qty_milli: 1000, unit_price_fc: 1, tax_code_id: tc(inv.kind === 'sale' ? 'NL-S-21' : 'NL-P-21') }] })),
          () => never('deletePosted', () => deleteInvoice(db, inv.id)),
          () => never('repost', () => postInvoice(db, inv.id)),
          () => never('rawInvoice', () => db.exec(`UPDATE invoices SET net_fc = net_fc + 1, gross_fc = gross_fc + 1 WHERE id = ${inv.id}`)),
          () => never('rawInvoiceLine', () => db.exec(`UPDATE invoice_lines SET qty_milli = qty_milli + 1 WHERE invoice_id = ${inv.id}`)),
          () => never('reverseInvoiceEntry', () => reverseEntry(db, inv.journal_entry_id!, now)),
        )
        const notes = posted.filter((i) => i.credit_of_id != null)
        if (notes.length) candidates.push(() => never('creditTwice', () => creditInvoice(db, pick(notes).credit_of_id!, now)), () => never('creditCredit', () => creditInvoice(db, pick(notes).id, now)))
      }
      if (get(db, 'SELECT 1 FROM journal_lines')) candidates.push(() => never('rawLedger', () => db.exec('UPDATE journal_lines SET debit_cents = debit_cents + 1 WHERE debit_cents > 0')))
      if (get(db, 'SELECT 1 FROM payments')) candidates.push(() => never('rawPayment', () => db.exec('UPDATE payments SET amount_cents = amount_cents + 1')), () => never('rawPaymentDelete', () => db.exec('DELETE FROM payments')))
      if (get(db, 'SELECT 1 FROM stock_moves')) candidates.push(() => never('rawStock', () => db.exec('DELETE FROM stock_moves')))
      if (lock) {
        const date = chance(0.5) ? lock : addDays(lock, -int(1, 40))
        candidates.push(
          () => never('lockedJournal', () => postManualEntry(db, journal(date, costs[1]))),
          () => never('lockedStock', () => adjustStock(db, { item_id: w.espresso, date, qty_milli: 1000, unit_cost_cents: 14_00 })),
          () => {
            const id = must('draft sale', () => createInvoice(db, { kind: 'sale', contact_id: w.customerNl, issue_date: date, lines: [{ description: 'te laat', qty_milli: 1000, unit_price_fc: 10_00, tax_code_id: tc('NL-S-21') }] })).invoice.id
            never('lockedSale', () => postInvoice(db, id))
            must('discard draft', () => deleteInvoice(db, id))
          },
          () => never('rawReturn', () => db.exec('UPDATE tax_returns SET payable_cents = payable_cents + 100')),
        )
        if (open.length) candidates.push(() => never('lockedPayment', () => {
          const inv = pick(open)
          recordPayment(db, { invoice_id: inv.id, date, bank_account_id: w.bank, amount_fc: Math.sign(inv.gross_fc - inv.paid_fc), amount_cents: Math.sign(inv.gross_fc - inv.paid_fc) })
        }))
        if (posted.some((i) => i.credit_of_id == null)) candidates.push(() => never('lockedCredit', () => creditInvoice(db, pick(posted.filter((i) => i.credit_of_id == null)).id, date)))
      }
      for (let n = int(1, 3); n > 0; n--) pick(candidates)()
    },
  }
  const WEIGHTS: [keyof typeof operations, number][] = [
    ['contact', 2], ['item', 2], ['rate', 2], ['purchase', 14], ['sale', 16], ['credit', 5], ['payment', 9], ['bankInvoice', 9], ['bankAccount', 6],
    ['unreconcile', 4], ['stock', 5], ['journal', 6], ['reverse', 3], ['order', 4], ['taxReturn', 5], ['illegal', 12],
  ]
  const deck = WEIGHTS.flatMap(([name, weight]) => Array.from({ length: weight }, () => name))

  // ---------------------------------------------------------------- the proof after every batch
  function prove(): void {
    const report = verifyBooks(db)
    if (!report.ok) fail(`verifyBooks: ${report.checks.filter((c) => !c.ok).map((c) => `${c.key} (${c.detail})`).join('; ')}`)
    for (const asOf of ['9999-12-31', now, addDays(START, int(0, daysBetween(START, now)))]) {
      const tb = trialBalance(db, { to: asOf })
      const net = tb.rows.reduce((sum, r) => sum + r.closing_cents, 0)
      if (net !== 0 || tb.debit_cents !== tb.credit_cents) fail(`trial balance at ${asOf}: ${net}, debit ${tb.debit_cents}, credit ${tb.credit_cents}`)
      const bs = balanceSheet(db, asOf)
      if (bs.assets_cents !== bs.liabilities_cents + bs.equity_cents) fail(`balance sheet at ${asOf}: ${bs.assets_cents} <> ${bs.liabilities_cents} + ${bs.equity_cents}`)
      const [receivable, payable] = [agedItems(db, 'sale', asOf).total.total_cents, agedItems(db, 'purchase', asOf).total.total_cents]
      if (receivable !== accountBalance(db, ar, asOf)) fail(`receivables at ${asOf}: ageing ${receivable} <> ledger ${accountBalance(db, ar, asOf)}`)
      if (payable !== 0 - accountBalance(db, ap, asOf)) fail(`payables at ${asOf}: ageing ${payable} <> ledger ${0 - accountBalance(db, ap, asOf)}`)
    }
    const result = profitAndLoss(db, '2026-01-01', '2026-12-31').net_result_cents
    if (result !== balanceSheet(db, '2026-12-31').current_result_cents) fail(`profit and loss ${result} <> result on the balance sheet`)
    if (q('PRAGMA foreign_key_check').length) fail('a foreign key points nowhere')
    // a settled invoice leaves nothing behind on receivables or payables, whatever rates it was paid at
    const residue = q<{ number: string }>(`SELECT number FROM invoices i WHERE status = 'posted' AND paid_fc = gross_fc
      AND gross_cents <> COALESCE((SELECT SUM(amount_cents) FROM payments p WHERE p.invoice_id = i.id), 0)`)
    if (residue.length) fail(`settled invoices with a remainder in the ledger: ${residue.map((r) => r.number).join(', ')}`)
    // a document is booked on its own date, for its own total, on the control account of its kind
    const adrift = q<{ number: string }>(`SELECT i.number FROM invoices i JOIN journal_entries e ON e.id = i.journal_entry_id
      WHERE e.date <> i.issue_date OR i.gross_cents * (CASE i.kind WHEN 'sale' THEN 1 ELSE -1 END)
         <> COALESCE((SELECT SUM(l.debit_cents - l.credit_cents) FROM journal_lines l WHERE l.entry_id = e.id AND l.account_id = (CASE i.kind WHEN 'sale' THEN ${ar} ELSE ${ap} END)), 0)`)
    if (adrift.length) fail(`documents that differ from their entry: ${adrift.map((r) => r.number).join(', ')}`)
    // a credit note undoes its invoice: the same goods come back, and for a sale at the cost they left for
    const returns = q<{ number: string }>(`SELECT o.number FROM invoices c JOIN invoices o ON o.id = c.credit_of_id
      JOIN (SELECT l.invoice_id, SUM(m.qty_milli) AS qty, SUM(m.value_cents) AS value FROM stock_moves m JOIN invoice_lines l ON l.id = m.invoice_line_id GROUP BY l.invoice_id) a ON a.invoice_id = o.id
      JOIN (SELECT l.invoice_id, SUM(m.qty_milli) AS qty, SUM(m.value_cents) AS value FROM stock_moves m JOIN invoice_lines l ON l.id = m.invoice_line_id GROUP BY l.invoice_id) b ON b.invoice_id = c.id
      WHERE a.qty + b.qty <> 0 OR (o.kind = 'sale' AND a.value + b.value <> 0)`)
    if (returns.length) fail(`credit notes that do not undo the stock of their invoice: ${returns.map((r) => r.number).join(', ')}`)
    // self-assessed tax is owed and deductible for the same amount
    const lopsided = q<{ code: string }>(`SELECT t.code FROM gl g JOIN tax_codes t ON t.id = g.tax_code_id
      WHERE t.direction = 'purchase' AND t.treatment = 'reverse_charge' AND g.tax_kind IN ('tax', 'deduct') GROUP BY t.id HAVING SUM(g.amount_cents) <> 0`)
    if (lopsided.length) fail(`reverse charge that is not owed and deducted alike: ${lopsided.map((r) => r.code).join(', ')}`)
    // tax due sits on the output or self-assessment account of its tax code, deductible tax on its input account
    const misplaced = q<{ code: string }>(`SELECT DISTINCT t.code FROM gl g JOIN tax_codes t ON t.id = g.tax_code_id
      WHERE g.tax_kind IN ('tax', 'deduct') AND NOT ((g.account_id IS t.rc_account_id AND g.tax_kind = 'tax')
        OR (g.account_id IS t.tax_account_id AND g.tax_kind = CASE t.direction WHEN 'sale' THEN 'tax' ELSE 'deduct' END))`)
    if (misplaced.length) fail(`tax lines on the wrong account or with the wrong tag: ${misplaced.map((r) => r.code).join(', ')}`)
    // a filed return still says what the ledger says about its period: nothing reached a closed period afterwards
    for (const r of listTaxReturns(db)) {
      const again = computeTaxReturn(db, r.from, r.to)
      if (again.raw_payable_cents !== r.raw_payable_cents || again.payable_cents !== r.payable_cents || JSON.stringify(again.boxes) !== JSON.stringify(r.boxes))
        fail(`the ledger of the filed period ${r.from} - ${r.to} changed after filing`)
    }
  }

  for (let n = 1; n <= OPERATIONS; n++) {
    now = addDays(now, int(0, 3))
    operations[pick(deck)]()
    if (n % BATCH === 0) prove()
  }
  bump(done, 'seed')
}

describe('kernel fuzz', () => {
  beforeAll(() => {
    process.env.HELDER_TODAY = '2026-11-16'
  })
  afterAll(() => {
    delete process.env.HELDER_TODAY
  })

  it.each(SEEDS)('seed %i: books stay provable through 120 random operations', (seed) => {
    play(seed)
  })

  it('reached every kind of operation, and every kind of refusal', () => {
    expect(done.get('seed')).toBe(SEEDS.length)
    const few = (m: Map<string, number>, keys: string[], min: number) => keys.filter((k) => (m.get(k) ?? 0) < min).map((k) => `${k}: ${m.get(k) ?? 0}`)
    expect(few(done, ['purchase', 'sale', 'credit', 'payment', 'reconcile', 'reconcileSplit', 'reconcileAccount', 'unreconcile', 'journal', 'journalTax', 'taxReturn'], 40)).toEqual([])
    expect(few(done, ['contact', 'item', 'rate', 'link', 'stockIn', 'stockOut', 'reverse', 'order', 'placeOrder', 'billOrder', 'receiveOrder', 'cancelOrder', 'redraft', 'discard'], 10)).toEqual([])
    expect(few(refusals, [
      'overpay OVERPAYMENT', 'overpayBank OVERPAYMENT', 'wrongDirection WRONG_DIRECTION', 'allocationMismatch ALLOCATION_MISMATCH', 'overstock INSUFFICIENT_STOCK', 'oversell INSUFFICIENT_STOCK',
      'controlJournal CONTROL_ACCOUNT', 'controlLine CONTROL_ACCOUNT', 'editPosted DOCUMENT_IMMUTABLE', 'deletePosted DOCUMENT_IMMUTABLE', 'repost DOCUMENT_IMMUTABLE',
      'rawLedger LEDGER_IMMUTABLE', 'rawEntry LEDGER_GUARD', 'rawInvoice DOCUMENT_IMMUTABLE', 'rawInvoiceLine DOCUMENT_IMMUTABLE', 'rawPayment PAYMENT_IMMUTABLE', 'rawPaymentDelete PAYMENT_IMMUTABLE',
      'rawStock STOCK_IMMUTABLE', 'rawReturn TAX_RETURN_IMMUTABLE', 'reverseInvoiceEntry NOT_REVERSIBLE', 'creditTwice ALREADY_CREDITED', 'creditCredit NOT_CREDITABLE',
      'lockedJournal PERIOD_LOCKED', 'lockedStock PERIOD_LOCKED', 'lockedSale PERIOD_LOCKED', 'lockedPayment PERIOD_LOCKED', 'lockedCredit PERIOD_LOCKED',
      'taxReturnAgain TAX_PERIOD_NOT_CONTIGUOUS', 'taxReturnGap TAX_PERIOD_NOT_CONTIGUOUS',
    ], 3)).toEqual([])
    // nothing was refused for a reason this test does not know about
    const known = /^(purchase (LEDGER_EMPTY)|sale (LEDGER_EMPTY|CUSTOMER_VAT_ID_REQUIRED)|credit (INSUFFICIENT_STOCK|CUSTOMER_VAT_ID_REQUIRED)|stockIn (UNIT_COST_REQUIRED|LEDGER_EMPTY)|stockOut LEDGER_EMPTY|receiveOrder LEDGER_EMPTY)$/
    const expected = /^(overpay|overpayBank|wrongDirection|allocationMismatch|overstock|oversell|control|editPosted|deletePosted|repost|raw|reverseInvoiceEntry|creditTwice|creditCredit|locked|taxReturnAgain|taxReturnGap)/
    expect([...refusals.keys()].filter((k) => !known.test(k) && !expected.test(k))).toEqual([])
  })
})
