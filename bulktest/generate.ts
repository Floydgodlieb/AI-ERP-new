// Bulk test, step 1: five years of a made-up trading company, booked through Helder's own functions. Writes
//   facts.jsonl + master.json   what happened (the only thing the second calculation gets)
//   helder.json                 what Helder makes of it, read from the API the screens use
// The same seed gives the same facts. Rules and file formats: RULES.md.
import { mkdirSync, writeFileSync } from 'node:fs'
import { createApp } from '../src/server/app'
import { importBankTransactions, reconcile, unreconcile } from '../src/server/core/bank'
import { createBankAccount, initCompany } from '../src/server/core/company'
import { createInvoice, creditInvoice, postInvoice } from '../src/server/core/documents'
import { verifyBooks } from '../src/server/core/integrity'
import { adjustStock } from '../src/server/core/inventory'
import { postEntry, postManualEntry } from '../src/server/core/ledger'
import { createContact, createItem, getItem } from '../src/server/core/masterdata'
import { fileTaxReturn } from '../src/server/core/taxreturn'
import { all, get, openDb } from '../src/server/db'
import { addDays, endOfQuarter } from '../src/shared/dates'
import { DomainError } from '../src/shared/errors'
import { mulDiv } from '../src/shared/money'
import type { Invoice } from '../src/shared/types'
import { accountId, taxCodeId, TEST_COMPANY } from '../src/server/testing'

const OUT = process.argv[2] ?? 'bulktest/out'
const SEED = Number(process.argv[3] ?? 2026)
const YEARS = Number(process.argv[4] ?? 5)
const FIRST = '2021-01-01'
const LAST = `${2020 + YEARS}-12-31`

// ------------------------------------------------------------------ chance, always the same for one seed
let state = SEED
const random = () => {
  state = (state + 0x6d2b79f5) | 0
  let t = Math.imul(state ^ (state >>> 15), 1 | state)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
}
const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1))
const chance = (p: number) => random() < p
const pick = <T>(xs: readonly T[]): T => xs[int(0, xs.length - 1)]

// ------------------------------------------------------------------ facts are text with a decimal point
const decimal = (n: number, digits: number) => {
  const s = String(Math.abs(n)).padStart(digits + 1, '0')
  return `${n < 0 ? '-' : ''}${s.slice(0, -digits)}.${s.slice(-digits)}`
}
const eur = (cents: number) => decimal(cents, 2)
const facts: object[] = []
const refused: Record<string, number> = {}
/** Let Helder do it; only what Helder accepted becomes a fact. */
function attempt<T>(what: string, run: () => T, fact: (r: T) => object): T | null {
  try {
    const r = run()
    facts.push(fact(r))
    return r
  } catch (e) {
    if (!(e instanceof DomainError)) throw e
    refused[`${what}: ${e.code}`] = (refused[`${what}: ${e.code}`] ?? 0) + 1
    return null
  }
}

// ------------------------------------------------------------------ the company
process.env.HELDER_TODAY = FIRST
const db = openDb(':memory:')
initCompany(db, TEST_COMPANY)
const bank = createBankAccount(db, { name: 'Bank', iban: TEST_COMPANY.iban }).id
const acc = (code: string) => accountId(db, code)
const vat = (code: string) => taxCodeId(db, code)

const person = (kind: 'customer' | 'supplier', name: string, country = 'NL', vat_id: string | null = null, currency = 'EUR', payment_terms_days = 30) =>
  ({ id: createContact(db, { kind, name, country, vat_id, currency, payment_terms_days }).id, name, country, vat_id, currency, terms: payment_terms_days })
const customers = [
  ...Array.from({ length: 34 }, (_, i) => person('customer', `Klant ${String(i + 1).padStart(2, '0')}`, 'NL', ['NL801122338B01', 'NL859988776B01'][i] ?? null, 'EUR', pick([0, 8, 14, 30, 30, 30, 60]))),
  person('customer', 'Client Bruxelles', 'BE', 'BE0812345603'), person('customer', 'Kunde Köln', 'DE', 'DE812345673'), person('customer', 'Client Lille', 'FR', 'FR83404833048'),
  person('customer', 'Cliente Milano', 'IT', 'IT00743110157', 'EUR', 60), person('customer', 'Client London', 'GB', null, 'GBP'), person('customer', 'Client New York', 'US', null, 'USD', 45),
]
const buy = {
  food: person('supplier', 'Leverancier food'), goods: person('supplier', 'Leverancier non-food', 'NL', null, 'EUR', 14),
  euGoods: person('supplier', 'Lieferant Hamburg', 'DE', 'DE811907980'), euFood: person('supplier', 'Leverancier Antwerpen', 'BE', 'BE0403170701', 'EUR', 45),
  usGoods: person('supplier', 'Supplier Texas', 'US', null, 'USD', 60), gbGoods: person('supplier', 'Supplier Leeds', 'GB', null, 'GBP'),
  euService: person('supplier', 'Software Dublin', 'IE', 'IE6388047V', 'EUR', 14), usService: person('supplier', 'Software Seattle', 'US', null, 'USD', 14),
  builder: person('supplier', 'Onderaannemer'), office: person('supplier', 'Kantoor en advies'),
}

interface Product { id: number; sku: string; stock: boolean; price: number; cost: number; saleVat: 'NL-S-9' | 'NL-S-21'; buyVat: string; supplier: (typeof buy)[keyof typeof buy]; step: number; revenue: string }
const sources = [
  ['FOOD', 'NL-S-9', 'NL-P-9', buy.food], ['GOOD', 'NL-S-21', 'NL-P-21', buy.goods], ['EUGO', 'NL-S-21', 'NL-P-EU-G', buy.euGoods],
  ['EUFO', 'NL-S-9', 'NL-P-EU-G9', buy.euFood], ['USGO', 'NL-S-9', 'NL-P-0', buy.usGoods], ['GBGO', 'NL-S-21', 'NL-P-0', buy.gbGoods],
] as const
const products: Product[] = sources.flatMap(([name, saleVat, buyVat, supplier]) => Array.from({ length: 4 }, (_, i) => {
  const cost = [int(3, 99), int(100, 999), int(1000, 9999), int(10_000, 89_999)][i] // from 3 cents to 900 euros
  const p = { sku: `${name}-${i + 1}`, stock: true, price: mulDiv(cost, int(130, 240), 100) + int(0, 1), cost, saleVat, buyVat, supplier, step: i % 2 ? 1000 : pick([1, 5, 125, 250]), revenue: '8000' }
  return { ...p, id: createItem(db, { sku: p.sku, name_nl: p.sku, name_en: p.sku, kind: 'stock', unit: p.step === 1000 ? 'pc' : 'kg' }).id }
}))
const services: Product[] = [['HOUR', 8500], ['VISIT', 12_495], ['PLAN', 1999]].map(([sku, price]) =>
  ({ id: createItem(db, { sku: String(sku), name_nl: String(sku), name_en: String(sku), kind: 'service', revenue_account_id: acc('8100') }).id, sku: String(sku), stock: false, price: Number(price), cost: 0, saleVat: 'NL-S-21', buyVat: '', supplier: buy.office, step: 250, revenue: '8100' }))
const onHand = (p: Product) => getItem(db, p.id).on_hand_milli

// ------------------------------------------------------------------ documents
interface Line { product?: Product; account?: string; qty: number; price: number; discount: number; vat: string }
interface Doc { key: string; id: number; kind: 'sale' | 'purchase'; date: string; due: string; who: { name: string }; currency: string; credited: boolean }
const docs: Doc[] = []
const rates: Record<string, number> = { EUR: 1_000_000, USD: 880_000, GBP: 1_150_000 } // euros for one unit, in millionths; they drift daily
const invoice = (id: number) => get<Invoice>(db, 'SELECT * FROM invoices WHERE id = ?', id)!
const later: Record<string, (() => void)[]> = {}
const on = (date: string, run: () => void) => void (later[date] ??= []).push(run)

function book(kind: 'sale' | 'purchase', date: string, who: (typeof customers)[number], lines: Line[]): Doc | null {
  const rate = rates[who.currency]
  const due = addDays(date, who.terms)
  const key = `${kind === 'sale' ? 'S' : 'P'}${docs.length + 1}`
  const r = attempt(kind, () => {
    const draft = createInvoice(db, {
      kind, contact_id: who.id, issue_date: date, currency: who.currency, fx_rate_micro: rate, external_ref: kind === 'purchase' ? key : null,
      lines: lines.map((l) => ({ item_id: l.product?.id, description: l.product?.sku ?? 'Regel', qty_milli: l.qty, unit_price_fc: l.price, discount_bp: l.discount, tax_code_id: vat(l.vat), account_id: l.account ? acc(l.account) : null })),
    })
    try {
      return postInvoice(db, draft.invoice.id).invoice
    } catch (e) {
      db.exec(`DELETE FROM invoice_lines WHERE invoice_id = ${draft.invoice.id}; DELETE FROM invoices WHERE id = ${draft.invoice.id}`)
      throw e
    }
  }, () => ({
    type: 'document', id: key, kind, date, due, contact: who.name, currency: who.currency, rate: decimal(rate, 6),
    lines: lines.map((l) => ({ sku: l.product?.sku ?? null, account: l.account ?? null, quantity: decimal(l.qty, 3), price: eur(l.price), discount_percent: decimal(l.discount, 2), vat: l.vat })),
  }))
  if (!r) return null
  const doc: Doc = { key, id: r.id, kind, date, due, who, currency: who.currency, credited: false }
  docs.push(doc)
  return doc
}

function credit(doc: Doc, date: string): void {
  const key = `${doc.key[0]}${docs.length + 1}`
  const r = attempt(`credit ${doc.kind}`, () => creditInvoice(db, doc.id, date), () => ({ type: 'credit_note', id: key, of: doc.key, date }))
  if (!r) return
  doc.credited = true
  const note: Doc = { ...doc, key, id: r.invoice.id, date, due: date, credited: true }
  docs.push(note)
  if (r.open_fc !== 0) on(addDays(date, int(3, 25)), () => settle([note], day)) // money back
}

// ------------------------------------------------------------------ bank
type Part = { doc: Doc; cents: number; fc: number } | { account: string; cents: number; vat?: string }
let bankNo = 0
const lastOfMonth = (d: string) => addDays(d, 1).slice(8) === '01'

function bankLine(date: string, sign: 1 | -1, parts: Part[]): void {
  const total = parts.reduce((s, p) => s + p.cents, 0)
  if (total <= 0) return
  const key = `B${++bankNo}`
  importBankTransactions(db, [{ bank_account_id: bank, date, amount_cents: sign * total, description: key, external_id: key }])
  const id = get<{ id: number }>(db, 'SELECT id FROM bank_transactions WHERE external_id = ?', key)!.id
  const allocations = parts.map((p) => 'doc' in p
    ? { type: 'invoice' as const, invoice_id: p.doc.id, amount_cents: p.cents, amount_fc: p.fc }
    : { type: 'account' as const, account_id: acc(p.account), amount_cents: p.cents, tax_code_id: p.vat ? vat(p.vat) : null })
  const fact = () => ({
    type: 'bank', id: key, date, amount: eur(sign * total),
    parts: parts.map((p) => 'doc' in p ? { document: p.doc.key, amount: eur(p.cents), amount_doc: eur(p.fc) } : { account: p.account, amount: eur(p.cents), vat: p.vat ?? null }),
  })
  if (!attempt('bank', () => reconcile(db, { bank_tx_id: id, allocations }), fact)) return
  if (chance(0.012)) on(addDays(day, int(0, 70)), () => {
    if (attempt('undo', () => unreconcile(db, id), () => ({ type: 'undo_bank', id: key }))) attempt('bank again', () => reconcile(db, { bank_tx_id: id, allocations }), fact)
  })
}

/** Pay what is open on these documents (all of one direction), now and then only a part of the first. */
function settle(list: Doc[], date: string): void {
  const parts: Part[] = []
  let sign: 1 | -1 | 0 = 0
  for (const doc of list) {
    const inv = invoice(doc.id)
    const open = inv.gross_fc - inv.paid_fc
    if (open === 0) continue
    const way = (doc.kind === 'sale') === open > 0 ? 1 : -1
    if (sign && sign !== way) { on(addDays(day, 1), () => settle([doc], day)); continue } // a credit note in the group: money the other way
    sign = way
    let fc = Math.abs(open)
    if (fc > 10 && chance(doc.currency === 'EUR' ? 0.08 : 0.5)) {
      fc = mulDiv(fc, int(1, 99), 100) || 1
      on(addDays(day, int(2, 40)), () => settle([doc], day))
    }
    const cents = doc.currency === 'EUR' ? fc : mulDiv(fc, rates[doc.currency], 1_000_000) + int(0, 1) // the bank rounds its own way
    if (cents > 0) parts.push({ doc, cents, fc })
  }
  if (parts.length && sign) {
    const early = addDays(date, -int(1, 35))
    bankLine(chance(0.04) && early > FIRST ? early : date, sign, parts)
  } // some lines reach the books late
}
const waiting = new Map<string, Doc[]>() // customers who pay several invoices at once
function planPayment(doc: Doc): void {
  if (chance(0.015)) return // never paid
  const when = addDays(doc.due < doc.date ? doc.date : doc.due, doc.kind === 'sale' ? pick([-9, -3, 0, 0, 1, 4, 9, 20, 45, 110]) : pick([-5, 0, 0, 2]))
  const date = when <= doc.date ? addDays(doc.date, 1) : when
  if (doc.currency === 'EUR' && chance(0.15)) {
    const group = waiting.get(doc.who.name) ?? []
    group.push(doc)
    waiting.set(doc.who.name, group)
    if (group.length >= 3) { waiting.delete(doc.who.name); on(date, () => settle(group, day)) }
  } else on(date, () => settle([doc], day))
}

// ------------------------------------------------------------------ one day
function sell(date: string): void {
  const who = chance(0.8) ? customers[int(0, 33)] : customers[int(34, customers.length - 1)]
  const abroad = who.country !== 'NL'
  const eu = who.vat_id != null
  const left = new Map<Product, number>()
  const lines: Line[] = []
  for (let n = pick([1, 1, 2, 2, 3, 4, 6, 12]); n > 0; n--) {
    const product = chance(0.12) ? pick(services) : pick(products)
    let qty = int(1, product.step === 1000 ? 24 : 400) * product.step
    if (product.stock) {
      const free = left.get(product) ?? onHand(product)
      if (free <= 0) continue
      if (qty > free || chance(0.03)) qty = free // sold out to the last gram
      left.set(product, free - qty)
    }
    const code = !abroad ? (product.stock && chance(0.01) ? 'NL-S-0' : product.saleVat) : eu ? (product.stock ? 'NL-S-EU-G' : 'NL-S-EU-S') : product.stock ? 'NL-S-EXP' : 'NL-S-OOS'
    const inCurrency = mulDiv(product.price, 1_000_000, rates[who.currency]) || 1
    lines.push({ product, qty, price: inCurrency, discount: chance(0.2) ? pick([250, 500, 750, 1000, 3333, 10_000]) : 0, vat: code })
  }
  if (who.currency !== 'EUR' && chance(0.3)) { // equal lines: the cent left over by the exchange rate must go to the first
    const same = { qty: 1000, price: int(1001, 9999), discount: 0, vat: 'NL-S-OOS' }
    lines.push({ ...same, account: '8100' }, { ...same, account: '8020' }, { ...same, account: '8000' })
  }
  if (!lines.length) return
  if (chance(0.06)) lines.push({ account: '8900', qty: -1000, price: int(1, 500), discount: 0, vat: lines[0].vat }) // a discount line
  if (!abroad && chance(0.01)) lines.push({ account: '8100', qty: 1000, price: int(1000, 90_000), discount: 0, vat: 'NL-S-EX' })
  if (!abroad && who.vat_id && chance(0.3)) lines.push({ account: '8100', qty: 1000, price: int(1000, 90_000), discount: 0, vat: 'NL-S-RC' })
  const doc = book('sale', date, who, lines)
  if (doc) planPayment(doc)
}

function restock(date: string): void {
  for (const supplier of new Set(products.map((p) => p.supplier))) {
    const short = products.filter((p) => p.supplier === supplier && onHand(p) < 60 * 400 * Math.min(p.step, 250))
    if (!short.length || !chance(0.5)) continue
    const lines: Line[] = short.map((product) => ({
      product, qty: int(200, 900) * (product.step === 1000 ? 1000 : 125) + (product.step === 1 ? int(0, 124) : 0),
      price: Math.max(1, mulDiv(mulDiv(product.cost, int(88, 115), 100), 1_000_000, rates[supplier.currency])), discount: chance(0.15) ? pick([100, 200, 1250]) : 0, vat: product.buyVat,
    }))
    if (chance(0.3)) lines.push({ account: '7200', qty: 1000, price: int(500, 25_000), discount: 0, vat: supplier.country === 'NL' ? 'NL-P-21' : 'NL-P-0' })
    const doc = book('purchase', date, supplier, lines)
    if (doc) planPayment(doc)
  }
}

function month(date: string): void {
  const bill = (who: (typeof customers)[number], account: string, cents: number, code: string) => {
    const doc = book('purchase', date, who, [{ account, qty: 1000, price: cents, discount: 0, vat: code }])
    if (doc) planPayment(doc)
  }
  bill(buy.office, '4100', 325_000, 'NL-P-21')
  bill(buy.office, '4550', int(20_000, 60_000), 'NL-P-21')
  bill(buy.euService, '4535', int(1999, 49_999), 'NL-P-EU-S')
  bill(buy.usService, '4535', int(1999, 29_999), 'NL-P-NEU-S')
  if (chance(0.4)) bill(buy.builder, '7100', int(50_000, 400_000), 'NL-P-RC')
  if (chance(0.15)) bill(buy.goods, '0230', int(100_000, 2_500_000), 'NL-P-21')
  bankLine(date, -1, [{ account: '4580', cents: int(995, 4999) }])
  bankLine(date, -1, [{ account: '4510', cents: int(2500, 19_999), vat: 'NL-P-21' }, { account: '4530', cents: int(100, 9999), vat: 'NL-P-9' }])
  if (chance(0.5)) bankLine(date, -1, [{ account: '4535', cents: int(500, 9999), vat: 'NL-P-EU-S' }])
  if (chance(0.5)) bankLine(date, 1, [{ account: '8000', cents: int(100, 99_999), vat: pick(['NL-S-21', 'NL-S-9']) }])
  if (chance(0.3)) bankLine(date, 1, [{ account: '4510', cents: int(100, 2500), vat: 'NL-P-21' }]) // a refund
}

function journal(date: string, lines: [string, number, number, string?, ('tax' | 'deduct' | 'base')?][]): void {
  attempt('journal', () => postManualEntry(db, {
    date, description: 'Memoriaal', lines: lines.map(([a, debit_cents, credit_cents, v, tax_kind]) => ({ account_id: acc(a), debit_cents, credit_cents, tax_code_id: v ? vat(v) : null, tax_kind: tax_kind ?? null })),
  }), () => ({ type: 'journal', date, lines: lines.map(([account, d, c, v, kind]) => ({ account, debit: eur(d), credit: eur(c), vat: v ?? null, kind: kind ?? null })) }))
}

function monthEnd(date: string): void {
  const gross = int(1_500_000, 2_200_000)
  const tax = mulDiv(gross, 31, 100)
  journal(date, [['4000', gross, 0], ['4010', mulDiv(gross, 18, 100), 0], ['1710', 0, tax + mulDiv(gross, 18, 100)], ['1700', 0, gross - tax]])
  bankLine(date, -1, [{ account: '1700', cents: gross - tax }])
  on(addDays(date, 20), () => bankLine(day, -1, [{ account: '1710', cents: tax + mulDiv(gross, 18, 100) }]))
  journal(date, [['4870', int(50_000, 90_000), 0], ['0235', 0, 0]].map((l, i, ls) => (i ? ['0235', 0, ls[0][1] as number] : l)) as [string, number, number][])
  for (let i = 0; i < 4; i++) {
    const p = pick(products)
    const up = chance(0.4)
    const qty = (up ? 1 : -1) * Math.min(int(1, 40) * p.step, up ? Infinity : onHand(p))
    const cost = up && (chance(0.5) || onHand(p) === 0) ? Math.max(1, p.cost) : null
    if (qty) attempt('count', () => adjustStock(db, { item_id: p.id, date, qty_milli: qty, unit_cost_cents: cost }), () => ({ type: 'stock_count', date, sku: p.sku, difference: decimal(qty, 3), cost_price: cost == null ? null : eur(cost) }))
  }
  if (chance(0.25)) { // private use corrected by hand
    const v = int(100, 9999)
    journal(date, [['4450', v, 0], ['1530', 0, v, 'NL-P-21', 'deduct']])
  }
}

// ------------------------------------------------------------------ run
const opening: [string, number, number][] = [['1100', 25_000_000, 0], ['0800', 0, 10_000_000], ['0711', 0, 15_000_000]]
attempt('opening', () => postEntry(db, { date: FIRST, description: 'Opening', source_type: 'opening', lines: opening.map(([a, debit_cents, credit_cents]) => ({ account_id: acc(a), debit_cents, credit_cents })) }),
  () => ({ type: 'opening', date: FIRST, lines: opening.map(([account, d, c]) => ({ account, debit: eur(d), credit: eur(c) })) }))

const started = performance.now()
const quarters: { from: string; to: string }[] = []
let day = FIRST
for (; day <= LAST; day = addDays(day, 1)) {
  process.env.HELDER_TODAY = day
  for (const c of ['USD', 'GBP']) rates[c] = Math.min(1_400_000, Math.max(700_000, rates[c] + int(-4000, 4000)))
  if (day.slice(8) === '01') month(day)
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  if (weekday === 1 || day === FIRST) restock(day)
  if (weekday % 6) for (let n = int(5, 17); n > 0; n--) sell(day)
  for (const run of later[day] ?? []) run() // also what is added to today while it runs
  delete later[day]
  if (chance(0.35)) {
    const doc = docs[docs.length - 1 - int(0, Math.min(400, docs.length - 1))]
    if (doc && !doc.credited) credit(doc, day)
  }
  if (lastOfMonth(day)) monthEnd(day)
  if (['01-20', '04-20', '07-20', '10-20'].includes(day.slice(5)) && day > '2021-02') {
    const to = addDays(`${day.slice(0, 7)}-01`, -1)
    const from = `${to.slice(0, 5)}${String(Number(to.slice(5, 7)) - 2).padStart(2, '0')}-01`
    const r = attempt('return', () => fileTaxReturn(db, from, to), () => ({ type: 'file_vat_return', from, to }))
    if (r) {
      quarters.push({ from, to })
      if (r.payable_cents) on(addDays(day, 8), () => bankLine(day, r.payable_cents > 0 ? -1 : 1, [{ account: '1590', cents: Math.abs(r.payable_cents) }]))
    }
  }
}
const seconds = (performance.now() - started) / 1000

// ------------------------------------------------------------------ what Helder makes of it
process.env.HELDER_TODAY = LAST
const app = createApp({ db })
const read = async (path: string): Promise<any> => {
  const res = await app.request(`/api${path}`, { headers: { host: 'localhost' } })
  if (res.status !== 200) throw new Error(`${path}: ${res.status} ${await res.text()}`)
  return res.json()
}
const out: Record<string, string> = {}
for (const d of docs) {
  const i = invoice(d.id)
  for (const k of ['net', 'tax', 'gross'] as const) {
    const name = k === 'tax' ? 'vat' : k
    out[`doc/${d.key}/${name}`] = eur(i[`${k}_fc`])
    out[`doc/${d.key}/${name}_eur`] = eur(i[`${k}_cents`])
  }
}
const pnl = (key: string, f: any) => {
  for (const [g, v] of Object.entries(f.groups)) out[`pl/${key}/${g}`] = eur(v as number)
  out[`pl/${key}/net_result`] = eur(f.net_result_cents)
}
for (let y = 2021; y < 2021 + YEARS; y++) {
  const year = await read(`/ledger/reports/profit-loss?from=${y}-01-01&to=${y}-12-31`)
  pnl(String(y), year)
  for (const m of year.months) pnl(m.month, m)
  for (let m = 1; m <= 12; m++) {
    const from = `${y}-${String(m).padStart(2, '0')}-01`
    const to = addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`, -1)
    for (const r of (await read(`/ledger/reports/trial-balance?from=${from}&to=${to}`)).rows)
      for (const k of ['debit', 'credit', 'closing']) out[`tb/${from.slice(0, 7)}/${r.code}/${k}`] = eur(r[`${k}_cents`])
    if (m % 3) continue
    const bs = await read(`/ledger/reports/balance-sheet?as_of=${to}`)
    for (const k of ['assets', 'liabilities', 'equity']) out[`bs/${to}/${k}`] = eur(bs[`${k}_cents`])
    out[`bs/${to}/year_result`] = eur(bs.current_result_cents)
    for (const a of bs.accounts) out[`bs/${to}/account/${a.code}`] = eur(a.amount_cents)
    for (const s of all<{ sku: string; q: number; v: number }>(db, 'SELECT i.sku, SUM(m.qty_milli) AS q, SUM(m.value_cents) AS v FROM stock_moves m JOIN items i ON i.id = m.item_id WHERE m.date <= ? GROUP BY i.id', to)) {
      out[`stock/${to}/${s.sku}/quantity`] = decimal(s.q, 3)
      out[`stock/${to}/${s.sku}/value`] = eur(s.v)
    }
    for (const [kind, name] of [['sale', 'receivable'], ['purchase', 'payable']])
      for (const c of (await read(`/ledger/reports/aged?kind=${kind}&as_of=${to}`)).contacts)
        for (const [k, age] of [['current', 'not_due'], ['days_1_30', '1-30'], ['days_31_60', '31-60'], ['days_61_90', '61-90'], ['days_90_plus', '90+'], ['total', 'total']])
          out[`open/${name}/${to}/${c.contact_name}/${age}`] = eur(c[`${k}_cents`])
  }
}
for (const d of all<{ date: string; debit: number }>(db, 'SELECT date, SUM(debit_cents) AS debit FROM gl GROUP BY date')) out[`day/${d.date}/debit`] = eur(d.debit)
const filed = await read('/tax/returns')
for (const { from, to } of quarters) {
  const q = `${to.slice(0, 4)}-Q${Number(to.slice(5, 7)) / 3}`
  if (endOfQuarter(from) !== to) throw new Error(`${from} - ${to} is not a quarter`)
  for (const b of filed.find((r: any) => r.to === to).boxes) {
    if (b.hasBase) { out[`vat/${q}/${b.code}/turnover`] = eur(b.base_cents); out[`vat_exact/${q}/${b.code}/turnover`] = eur(b.raw_base_cents) }
    if (b.hasTax) { out[`vat/${q}/${b.code}/vat`] = eur(b.tax_cents); if (!['5a', 'total'].includes(b.code)) out[`vat_exact/${q}/${b.code}/vat`] = eur(b.raw_tax_cents) }
  }
  for (const r of (await read(`/tax/ec-sales?from=${from}&to=${to}`)).rows) {
    out[`icp/${q}/${r.vat_id}/goods`] = eur(r.goods_cents)
    out[`icp/${q}/${r.vat_id}/services`] = eur(r.services_cents)
  }
}

mkdirSync(OUT, { recursive: true })
writeFileSync(`${OUT}/facts.jsonl`, facts.map((f) => JSON.stringify(f)).join('\n') + '\n')
writeFileSync(`${OUT}/master.json`, JSON.stringify({
  first_day: FIRST, last_day: LAST,
  accounts: all<{ code: string; type: string; group: string }>(db, 'SELECT code, type, grp AS "group" FROM accounts ORDER BY code'),
  contacts: [...customers, ...Object.values(buy)].map(({ name, country, vat_id }) => ({ name, country, vat_id })),
  products: [...products, ...services].map((p) => ({ sku: p.sku, stock: p.stock, revenue_account: p.revenue })),
}, null, 1))
writeFileSync(`${OUT}/helder.json`, JSON.stringify(out))
const integrity = verifyBooks(db)
const count = (type: string) => facts.filter((f: any) => f.type === type).length
console.log(JSON.stringify({
  seed: SEED, from: FIRST, to: LAST, facts: facts.length, documents: count('document'), credit_notes: count('credit_note'), bank_lines: count('bank'), undone: count('undo_bank'),
  counts: count('stock_count'), journals: count('journal'), returns: count('file_vat_return'), entries: get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n,
  journal_lines: get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_lines')!.n, figures: Object.keys(out).length, seconds: Math.round(seconds), integrity: integrity.ok, refused,
}, null, 1))
if (!integrity.ok) { console.error(integrity.checks.filter((c) => !c.ok)); process.exit(1) }
