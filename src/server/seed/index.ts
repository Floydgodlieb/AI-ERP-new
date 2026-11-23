// The demo company: a coffee roaster and wholesaler with twelve months of history, so every chart, forecast and
// queue has something to show the moment Helder starts. The books are made day by day through the same core
// functions the screens use, so they obey every rule real books do. Nothing here writes a table itself.
import { addDays, addMonths, daysBetween, endOfMonth, monthKey, startOfMonth, startOfQuarter, startOfWeek, type ISODate } from '../../shared/dates'
import { mulDiv, toBase } from '../../shared/money'
import { ingestDocument, processDocument } from '../ai/pipeline'
import { importBankTransactions, reconcile } from '../core/bank'
import { createBankAccount, initCompany } from '../core/company'
import { createInvoice, creditInvoice, postInvoice } from '../core/documents'
import { rateOn, setRate } from '../core/fx'
import { adjustStock } from '../core/inventory'
import { postEntry, postManualEntry } from '../core/ledger'
import { createContact, createItem, listAccounts, listTaxCodes } from '../core/masterdata'
import { recordPayment } from '../core/payments'
import { createProposal } from '../core/proposals'
import { createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { fileTaxReturn } from '../core/taxreturn'
import { get, tx, type DB } from '../db'
import { inboxFiles } from './samples'
import { COMPANY, CUSTOMERS, ENERGY, EXTRAS, ITEMS, SEASON, SUPPLIERS, iban, kvk, nlIban, nlVat, type CustomerDef, type ItemDef, type SupplierDef } from './data'

export interface SeedStory { key: string; contact: string | null; skus: string[]; what: string }

/**
 * What is planted in the history for the insight detectors to find, and the state left for the user at asOf.
 * `contact` and `skus` are the names in the data; every day count is relative to asOf.
 */
export const seedStories: SeedStory[] = [
  { key: 'price_increase', contact: 'Scheldekaai Koffie-Import NV', skus: ['KOF-HUIS'], what: 'orders from 58 days ago cost 8% more per kg (9.80 -> 10.58); the sales price did not follow' },
  { key: 'margin_erosion', contact: null, skus: ['APP-ESP2', 'APP-MOL', 'APP-FLT'], what: 'equipment is sold at 8% discount from the start of the month before last and at 15% from the start of last month' },
  { key: 'slow_payer', contact: 'Pannenkoekenhuis De Koperen Pan', skus: [], what: 'paid 20 days after the invoice until 120 days ago and 50 days from 90 days ago (terms 14 days)' },
  { key: 'missing_subscription', contact: 'Brewflow ApS', skus: [], what: 'a monthly software bill of 189.00 that silently stopped: the one expected about 20 days ago never came' },
  { key: 'duplicate_bill', contact: 'Verpakkingshuis De Vouw B.V.', skus: [], what: 'pending bill proposal VP118204 repeats posted bill VP-118204 of 6 days ago' },
  { key: 'unusual_cost', contact: 'Klikwerk Media B.V.', skus: [], what: 'one bill of 6,950.00 excl. VAT 20 days ago, against about 420.00 every month' },
  { key: 'bad_debt', contact: 'Eetcafé De Gouden Karper', skus: [], what: 'paid nothing for invoices from 150 days ago and placed its last order 75 days ago' },
  { key: 'run_out', contact: null, skus: ITEMS.filter((i) => i.story === 'runout').map((i) => i.sku), what: 'ordered hand to mouth for two months: less in stock than sells during the lead time, nothing on order' },
  { key: 'slow_mover', contact: null, skus: ['APP-PERC'], what: 'no sale in the last 100 days, still in stock' },
]

const OPEN_DAYS = 10 // bank lines of the last days stay unexplained, as work for the matcher
const VOLUME = 1 // scales every coffee order: at 1 a year sells about EUR 1.4 million
const HOLIDAYS = ['01-01', '04-27', '12-25', '12-26']
const MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december']
const STREETS = ['Dorpsstraat', 'Marktplein', 'Stationsweg', 'Kerkstraat', 'Havenkade', 'Molenweg', 'Nieuwstraat', 'Lindelaan', 'Brugstraat', 'Parkweg']
const FOREIGN_BBAN: Record<string, string> = { BE: '9990', DE: '9999000000', GB: 'DEMO999900' }
const SHARES = [[1], [0.6, 0.4], [0.5, 0.3, 0.2]] // how a customer splits an order over its favourite coffees

type Allocations = Parameters<typeof reconcile>[1]['allocations']
type Customer = CustomerDef & { id: number; n: number; iban: string | null; perWeek: number; lastPlan: string }
type Supplier = SupplierDef & { id: number; iban: string | null; ref: number }
type Item = ItemDef & { id: number; stock: boolean; lead: number; open: number; onHand: number; onOrder: number; wanted: number[]; lastOrder: number }
interface Wanted { sku: string; qty: number; discount?: number } // whole units
interface Buy { it: Item; qty: number; price: number } // thousandths

/** Build the demo company in an empty database. The same `asOf` always gives the same books. */
export function seedDemo(db: DB, asOf: ISODate): void {
  const inbox = simulatedClock((setDay) => tx(db, () => build(db, asOf, setDay)))
  // Reading a PDF cannot be done synchronously, so the documents are stored with the books and read right after
  // this call returns (rules only, no model). One chain per database: a reset during reading never reads twice.
  reading.set(db, inbox.reduce((p, id) => p.then(() => processDocument(db, id, { settings: null })).then(() => {}, (e) => console.error(`[helder] demo document ${id} was skipped`, e)), seedInboxReady(db)))
}

const reading = new WeakMap<DB, Promise<void>>()
/** Resolves when the documents seedDemo left in the inbox have been read and have their proposals (a second or so). */
export const seedInboxReady = (db: DB): Promise<void> => reading.get(db) ?? Promise.resolve()

/**
 * The ledger stamps every entry with the wall clock and hashes that stamp, so two seeds would never have the same
 * chain. Seeding is one synchronous call: for its duration `new Date()` is the simulated day, which makes the books
 * reproducible and lets history look posted on the day it happened.
 */
function simulatedClock<T>(run: (setDay: (d: ISODate) => void) => T): T {
  const Real = Date
  let now = 0
  class Simulated extends Real {
    constructor(...args: unknown[]) {
      super(...((args.length ? args : [now]) as [number]))
    }
    static now() {
      return now
    }
  }
  globalThis.Date = Simulated as unknown as DateConstructor
  try {
    return run((d) => { now = Real.parse(`${d}T09:00:00Z`) })
  } finally {
    globalThis.Date = Real
  }
}

function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Returns the ids of the documents left in the inbox, still to be read. */
function build(db: DB, asOf: ISODate, setDay: (d: ISODate) => void): number[] {
  const start = startOfMonth(addMonths(asOf, -12))
  setDay(start)
  const random = mulberry32(Number(asOf.replaceAll('-', '')))
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1))
  const chance = (p: number) => random() < p
  const pick = <T>(list: T[]): T => list[int(0, list.length - 1)]
  const ago = (days: number) => addDays(asOf, -days)
  const weekday = (d: ISODate) => daysBetween(startOfWeek(d), d) + 1 // 1 = Monday
  const isWorkday = (d: ISODate) => weekday(d) <= 5 && !HOLIDAYS.includes(d.slice(5))
  const workday = (d: ISODate): ISODate => (isWorkday(d) ? d : workday(addDays(d, 1)))
  const monthName = (d: ISODate) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`
  const slug = (name: string) => name.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '').slice(0, 20)
  const address = (country: string, i: number) => ({
    street: `${STREETS[i % STREETS.length]} ${int(1, 180)}`,
    postal_code: country === 'NL' ? `${int(1011, 9990)} ${'ABDEGHJKLMNPRSTVWXZ'[int(0, 18)]}${'ABDEGHJKLMNPRSTVWXZ'[int(0, 18)]}` : country === 'GB' ? 'NR2 4DX' : String(int(country === 'DE' ? 10_000 : 1000, country === 'DE' ? 99_999 : 9999)),
  })

  // ---------------------------------------------------------------- the company and its master data

  initCompany(db, COMPANY)
  const bankAccount = createBankAccount(db, { name: 'Zakelijke rekening', iban: COMPANY.iban })
  const acc = Object.fromEntries(listAccounts(db).map((a) => [a.code, a.id]))
  const tc = Object.fromEntries(listTaxCodes(db).map((t) => [t.code, t.id]))

  let rate = 920_000 // EUR per USD, one rate a month
  for (let m = start; m <= asOf; m = addMonths(m, 1)) {
    setRate(db, 'USD', m, rate)
    rate += int(-14_000, 14_000)
  }

  const customers: Customer[] = CUSTOMERS.map((def, i) => {
    const nl = def.country === 'NL'
    const business = def.type !== 'consumer'
    const contact = createContact(db, {
      kind: 'customer', name: def.name, city: def.city, country: def.country, payment_terms_days: def.terms, ...address(def.country, i),
      company_no: nl && business ? kvk(i + 1) : null, vat_id: def.vat ?? (nl && business ? nlVat(i + 1) : null),
      iban: !business ? null : nl ? nlIban(i + 1) : iban(def.country, FOREIGN_BBAN[def.country] + String(10_000_019 * (i + 1)).slice(0, 8)),
      email: business ? `administratie@${slug(def.name)}.example` : null,
    }, 'seed')
    return { ...def, id: contact.id, n: i, iban: contact.iban, perWeek: def.days.length / def.every, lastPlan: '' }
  })

  const suppliers = new Map<string, Supplier>(SUPPLIERS.map((def, i) => {
    const nl = def.country === 'NL'
    const contact = createContact(db, {
      kind: 'supplier', name: def.name, city: def.city, country: def.country, payment_terms_days: def.terms, currency: def.currency ?? 'EUR', ...address(def.country, i + 3),
      company_no: nl ? kvk(40 + i) : null, vat_id: def.vat ?? (nl ? nlVat(40 + i) : null), iban: def.iban === undefined ? nlIban(40 + i) : def.iban,
      email: `facturen@${slug(def.name)}.example`,
    }, 'seed')
    return [def.key, { ...def, id: contact.id, iban: contact.iban, ref: 20_000 + int(0, 60_000) }]
  }))

  const items = new Map<string, Item>(ITEMS.map((def) => {
    const stock = def.cat !== 'Diensten'
    const sup = def.sup ? suppliers.get(def.sup)! : null
    const item = createItem(db, {
      sku: def.sku, name_nl: def.nl, name_en: def.en, kind: stock ? 'stock' : 'service', category: def.cat, unit: def.unit, sales_price_cents: def.price,
      purchase_price_cents: sup?.currency ? toBase(def.cost, rateOn(db, sup.currency, start)) : def.cost,
      sales_tax_code_id: tc[def.stc], purchase_tax_code_id: def.ptc ? tc[def.ptc] : null, revenue_account_id: stock ? null : acc['8100'],
      supplier_id: sup?.id, lead_time_days: sup?.lead, min_order_qty_milli: (def.moq ?? 1) * 1000,
    }, 'seed')
    return [def.sku, { ...def, id: item.id, stock, lead: sup?.lead ?? 0, open: def.open ?? 0, onHand: 0, onOrder: 0, wanted: [], lastOrder: -99 }]
  }))
  // the opening stock of a coffee is six average weeks of what its customers drink
  for (const c of customers) c.coffee.forEach((code, i) => { items.get(`KOF-${code}`)!.open += c.perWeek * 0.9 * c.kg * VOLUME * SHARES[c.coffee.length - 1][i] * 6 })

  // ---------------------------------------------------------------- what the simulation keeps track of

  let day = 0 // days since start
  let growth = 1
  let kgSold = 0 // since the last bill for bags and labels
  let shipments = 0 // since the last bill of the parcel service
  let loan = 72_000_00
  const agenda = new Map<ISODate, ((d: ISODate) => void)[]>()
  const bankLines = new Map<ISODate, { amount_cents: number; counterparty_name: string; counterparty_iban: string | null; description: string; allocations: Allocations | null; always: boolean }[]>()
  const unpaid: { c: Customer; number: string; gross: number }[] = [] // sales invoices that nobody pays before asOf
  /** Nothing after asOf happens: an invoice whose payment would fall later simply stays open. */
  const on = <T>(map: Map<ISODate, T[]>, date: ISODate, value: T) => {
    if (date > asOf) return
    if (!map.has(date)) map.set(date, [])
    map.get(date)!.push(value)
  }
  const at = (date: ISODate, fn: (d: ISODate) => void) => on(agenda, date, fn)
  /** A line on the bank statement. `allocations` explain it, unless it falls in the last days (or `always`). */
  const bank = (date: ISODate, amount: number, name: string, ibanNo: string | null, description: string, allocations: Allocations | null, always = false) =>
    on(bankLines, date, { amount_cents: amount, counterparty_name: name, counterparty_iban: ibanNo, description, allocations, always })
  const toAccount = (code: string, amount: number, taxCode?: string): Allocations[number] => ({ type: 'account', account_id: acc[code], amount_cents: amount, tax_code_id: taxCode ? tc[taxCode] : null })
  /** A cost the bank collects by itself, with no bill. */
  const debit = (d: ISODate, amount: number, name: string, n: number, description: string, account: string, taxCode?: string) =>
    bank(workday(d), -amount, name, nlIban(n), description, [toAccount(account, amount, taxCode)])
  const taxOffice = (d: ISODate, amount: number, description: string, account: string, always = false) =>
    bank(d, -amount, 'Belastingdienst', nlIban(90), `${description} betalingskenmerk ${int(1000, 9999)} ${int(1000, 9999)} ${int(1000, 9999)} ${int(1000, 9999)}`, [toAccount(account, Math.abs(amount))], always)

  // ---------------------------------------------------------------- purchases

  const costOf = (it: Item, d: ISODate) => (it.story === 'price' && d >= ago(58) ? mulDiv(it.cost, 108, 100) : it.cost)

  /** Post a bill and plan its payment around the due date. A foreign bill is paid at the rate of that day. */
  function bill(s: Supplier, d: ISODate, lines: Parameters<typeof createInvoice>[1]['lines'], po: number | null = null, ref = `${s.key}-${(s.ref += int(3, 40))}`): void {
    const inv = postInvoice(db, createInvoice(db, { kind: 'purchase', contact_id: s.id, issue_date: d, external_ref: ref, po_id: po, lines }, 'seed').invoice.id, 'seed').invoice
    const payOn = workday(addDays(inv.due_date, -int(0, 2)))
    if (payOn > asOf) return
    const eur = s.currency ? toBase(inv.gross_fc, rateOn(db, s.currency, payOn)) : inv.gross_cents
    bank(payOn, -eur, s.name, s.iban, s.currency ? `Invoice ${ref} ${s.currency} ${(inv.gross_fc / 100).toFixed(2)}` : `Factuur ${ref}`, [{ type: 'invoice', invoice_id: inv.id, amount_cents: eur, amount_fc: inv.gross_fc }])
  }
  const cost = (key: string, d: ISODate, description: string, net: number, account: string, taxCode = 'NL-P-21') =>
    bill(suppliers.get(key)!, d, [{ description, qty_milli: 1000, unit_price_fc: net, tax_code_id: tc[taxCode], account_id: acc[account] }])

  /** Goods arrive with their bill. */
  function deliver(s: Supplier, d: ISODate, lines: Buy[], po: number | null): void {
    bill(s, d, lines.map((l) => ({ item_id: l.it.id, description: l.it.nl, qty_milli: l.qty, unit_price_fc: l.price, tax_code_id: tc[l.it.ptc!] })), po)
    for (const l of lines) {
      l.it.onHand += l.qty
      if (po) l.it.onOrder -= l.qty
    }
  }

  function purchase(s: Supplier, d: ISODate, lines: Buy[], arrives = addDays(d, s.lead! + int(-1, 2))): void {
    const po = createPurchaseOrder(db, { supplier_id: s.id, order_date: d, expected_date: addDays(d, s.lead!), lines: lines.map((l) => ({ item_id: l.it.id, qty_milli: l.qty, unit_price_fc: l.price })) }, 'seed').order.id
    setPurchaseOrderStatus(db, po, 'ordered', 'seed')
    for (const l of lines) {
      l.it.onOrder += l.qty
      l.it.lastOrder = day
    }
    at(arrives, (arrived) => deliver(s, arrived, lines, po))
  }

  /** Sales per day over the last four weeks, in thousandths. Before there is history the opening stock counts as six weeks of sales. */
  const perDay = (it: Item) => {
    let sum = 0
    for (let i = day - 28; i < day; i++) sum += i < 0 ? (it.open * 1000) / 42 : it.wanted[i] ?? 0
    return sum / 28
  }
  const lots = (qty: number, it: Item) => Math.ceil(qty / ((it.moq ?? 1) * 1000)) * (it.moq ?? 1) * 1000

  /** The weekly round: order from each supplier what will not last until the delivery after this one. */
  function reorder(d: ISODate): void {
    const toEnd = daysBetween(d, asOf)
    for (const s of suppliers.values()) {
      if (!s.lead || addDays(d, s.lead + 2) > asOf) continue // would arrive after asOf: that order is the user's to place
      const last = addDays(d, s.lead + 9) > asOf // no later order arrives in time, so this one has to last well past asOf
      const lines = [...items.values()].filter((it) => it.sup === s.key).flatMap((it): Buy[] => {
        const sells = perDay(it)
        const have = it.onHand + it.onOrder
        let qty: number
        // the planted stock risk: from two months and a lead time before asOf each order only bridges to the next one, and the last leaves under half a lead time at asOf
        if (it.story === 'runout' && toEnd <= 60 + s.lead!) qty = Math.ceil((sells * Math.min(s.lead! + 14, toEnd + 0.4 * s.lead!) - have) / 1000) * 1000
        else {
          if (it.story === 'slow' && toEnd < 130) return []
          // the price detector compares the latest purchase with the five before it: more than three at the new price and the new price is the usual one
          if (it.story === 'price' && day - it.lastOrder < 24) return []
          const cover = s.lead! + 14 + (last ? toEnd - 4 : 0)
          const floor = (it.min ?? 0) * 1000
          if (have > Math.max(floor, sells * cover)) return []
          qty = lots(Math.max(2 * floor, sells * (cover + (last ? 14 : 28))) - have, it)
        }
        return qty > 0 ? [{ it, qty, price: costOf(it, d) }] : []
      })
      if (lines.length) purchase(s, d, lines)
    }
  }

  // ---------------------------------------------------------------- sales

  const describe = (c: Customer, number: string) => [
    `Factuur ${number}`, number, `fact. ${number.replace('-', '')}`, `Betaling factuurnr ${number} klantnr ${1000 + c.id}`, `inv ${number} ${c.city}`, `F${number.replace('-', ' ')} bedankt`,
  ][c.n % 6]
  const payer = (c: Customer) => (c.n % 3 === 0 ? c.name.toUpperCase() : c.name)

  function payDate(c: Customer, issue: ISODate): ISODate | null {
    if (c.story === 'bad' && issue > ago(150)) return null
    const days = c.story === 'drift' ? Math.min(50, Math.max(20, 20 + daysBetween(ago(120), issue))) : c.pay
    const spread = c.story === 'drift' ? 1 : c.pay > 40 ? 5 : 3
    return workday(addDays(issue, Math.max(1, days + int(-spread, spread))))
  }

  const saleLine = (c: Customer, it: Item, qty: number, discount = 0) => ({
    item_id: it.id, description: it.nl, qty_milli: qty, unit_price_fc: it.price, discount_bp: discount,
    ...(c.country === 'NL' ? { tax_code_id: tc[it.stc] } : c.country === 'GB' ? { tax_code_id: tc['NL-S-EXP'], account_id: acc['8020'] } : { tax_code_id: tc['NL-S-EU-G'], account_id: acc['8010'] }),
  })

  /** Invoice an order and plan what happens to the invoice: paid at the counter, credited, paid later or never. */
  function invoice(c: Customer, d: ISODate, lines: Parameters<typeof createInvoice>[1]['lines'], onCredit?: () => void, payOn = payDate(c, d)): void {
    const inv = postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: c.id, issue_date: d, lines }, 'seed').invoice.id, 'seed').invoice
    shipments++
    if (c.type === 'consumer') return void recordPayment(db, { invoice_id: inv.id, date: d, bank_account_id: bankAccount.id, amount_fc: inv.gross_fc }, 'seed')
    if (onCredit && chance(0.004)) return at(addDays(d, 3), (credited) => { // delivered wrong: credited in full
      creditInvoice(db, inv.id, credited, 'seed')
      onCredit()
    })
    if (payOn && payOn <= asOf) bank(payOn, inv.gross_cents, payer(c), c.iban, describe(c, inv.number!), [{ type: 'invoice', invoice_id: inv.id, amount_cents: inv.gross_cents }])
    else if (payOn) unpaid.push({ c, number: inv.number!, gross: inv.gross_cents })
  }

  function sell(c: Customer, d: ISODate, wanted: Wanted[]): void {
    const sold = wanted.flatMap((w) => {
      const it = items.get(w.sku)!
      let qty = w.qty * 1000
      if (it.stock) {
        it.wanted[day] = (it.wanted[day] ?? 0) + qty
        qty = Math.min(qty, it.onHand) // sold out: the customer gets what is there
        it.onHand -= qty
        if (it.cat === 'Koffie') kgSold += qty
      }
      return qty > 0 ? [{ it, qty, line: saleLine(c, it, qty, w.discount) }] : []
    })
    if (sold.length) invoice(c, d, sold.map((s) => s.line), () => { for (const s of sold) if (s.it.stock) s.it.onHand += s.qty })
  }

  const countFactor = (d: ISODate) => 1 + (SEASON[Number(d.slice(5, 7)) - 1] / 100 - 1) * 0.33 // a busy month brings more orders and bigger ones
  const equipmentDiscount = (d: ISODate) => (d >= addMonths(startOfMonth(asOf), -1) ? 1500 : d >= addMonths(startOfMonth(asOf), -2) ? 800 : 0)

  function order(c: Customer, d: ISODate): Wanted[] {
    const size = c.kg * VOLUME * growth * (SEASON[Number(d.slice(5, 7)) - 1] / 100 / countFactor(d))
    const lines: Wanted[] = c.coffee.map((code, i) => ({ sku: `KOF-${code}`, qty: Math.max(1, Math.round(size * SHARES[c.coffee.length - 1][i] * (0.8 + 0.4 * random()))) }))
    const extras = EXTRAS[c.type]
    if (chance(extras.chance)) {
      let r = random() * extras.lines.reduce((sum, x) => sum + x[1], 0)
      const [sku, , most] = extras.lines.find((x) => (r -= x[1]) < 0) ?? extras.lines[0]
      lines.push({ sku, qty: int(1, most) })
    }
    if (c.country !== 'NL' || c.type === 'consumer') return lines
    const discount = equipmentDiscount(d)
    if (c.type === 'cafe' && chance(0.035)) lines.push({ sku: 'APP-MOL', qty: 1, discount })
    if (c.type !== 'cafe' && chance(0.03)) lines.push({ sku: 'APP-FLT', qty: 1, discount })
    if ((c.type === 'office' || c.plan) && d < ago(100) && chance(0.02)) lines.push({ sku: 'APP-PERC', qty: 1, discount })
    if (c.type === 'cafe' && chance(0.03)) lines.push({ sku: 'DNS-OND', qty: 1 })
    if (chance(0.015)) lines.push({ sku: 'DNS-TRAIN', qty: int(2, 4) })
    if (c.plan && c.lastPlan !== monthKey(d)) {
      c.lastPlan = monthKey(d)
      lines.push({ sku: 'DNS-ABO', qty: 1 })
    }
    return lines
  }

  // ---------------------------------------------------------------- what comes back every month (day 0 = the last day)

  function payroll(d: ISODate): void {
    const gross = d.slice(0, 4) > start.slice(0, 4) ? 23_072_00 : 22_400_00 // a raise in January
    const social = mulDiv(gross, 20, 100)
    const withheld = mulDiv(gross, 30, 100)
    postManualEntry(db, { date: d, description: `Loonjournaal ${monthName(d)}`, lines: [
      { account_id: acc['4000'], debit_cents: gross }, { account_id: acc['4010'], debit_cents: social },
      { account_id: acc['1700'], credit_cents: gross - withheld }, { account_id: acc['1710'], credit_cents: withheld + social },
    ] }, 'seed')
    bank(workday(d), -(gross - withheld), 'Salarissen', null, `Salarisbetaling ${monthName(d)} 6 medewerkers`, [toAccount('1700', gross - withheld)])
    taxOffice(workday(addDays(addMonths(d, 1), 2)), withheld + social, `Loonheffingen ${monthName(d)}`, '1710')
  }

  const monthly: [number, (d: ISODate) => void][] = [
    [1, (d) => cost('VG', d, `Huur bedrijfsruimte Roosterkade 14, ${monthName(d)}`, 3650_00, '4100')],
    [1, (d) => {
      const interest = mulDiv(loan, 55, 10_000)
      loan -= 1200_00
      bank(workday(d), -(1200_00 + interest), 'Kredietbank Merwede', nlIban(91), `Lening 40.18.332 aflossing en rente ${monthName(d)}`, [toAccount('0711', 1200_00), toAccount('9010', interest)])
    }],
    [2, (d) => debit(d, 412_00, 'Polderzeker Verzekeringen', 92, `Incasso bedrijfsverzekering polis 7741920 ${monthName(d)}`, '4540', 'NL-P-0')],
    [5, (d) => debit(d, 71_39, 'Kassakoppel B.V.', 93, `Incasso abonnement kassasoftware ${monthName(d)}`, '4535', 'NL-P-21')],
    [8, (d) => cost('SE', d, `Gas en elektra ${monthName(addMonths(d, -1))}`, mulDiv(1280_00, ENERGY[Number(d.slice(5, 7)) - 1] * int(96, 104), 10_000), '4120')],
    [12, (d) => cost('KM', d, `Online advertenties ${monthName(d)}`, 420_00 + int(-30, 30) * 100, '4400')],
    [12, (d) => debit(d, 118_58, 'Belnet Zakelijk', 94, `Incasso internet en telefonie ${monthName(d)}`, '4510', 'NL-P-21')],
    [15, (d) => cost('AC', d, `Administratie en advies ${monthName(d)}`, 450_00, '4550')],
    [18, (d) => {
      if (kgSold) cost('VH', d, 'Koffiezakken met ventiel en etiketten', mulDiv(kgSold, 42, 1000), '7000')
      kgSold = 0
    }],
    [25, payroll],
    [27, (d) => debit(d, 1028_50, 'Wielink Autolease B.V.', 95, `Incasso lease bestelbus V-418-KD ${monthName(d)}`, '4200', 'NL-P-21')],
    [0, (d) => {
      if (shipments) cost('PD', d, `Pakketzendingen ${monthName(d)}: ${shipments} zendingen`, shipments * 9_40, '4300')
      shipments = 0
    }],
    [0, (d) => void postManualEntry(db, { date: d, description: `Afschrijving inventaris ${monthName(d)}`, lines: [{ account_id: acc['4870'], debit_cents: 1150_00 }, { account_id: acc['0235'], credit_cents: 1150_00 }] }, 'seed')],
    [0, (d) => debit(d, 24_95, 'Kredietbank Merwede', 91, `Kosten zakelijk betalen ${monthName(d)}`, '4580')],
  ]
  // the software subscription that silently stopped: the bill expected about 20 days ago never came
  const subscriptionDay = Math.min(28, Number(ago(20).slice(8)))
  const firstMissed = `${ago(20).slice(0, 8)}${String(subscriptionDay).padStart(2, '0')}`

  // ---------------------------------------------------------------- day one: where the books begin

  postEntry(db, { date: start, description: 'Beginbalans', source_type: 'opening', origin: 'seed', lines: [
    { account_id: bankAccount.account_id, debit_cents: 48_000_00, credit_cents: 0 },
    { account_id: acc['0230'], debit_cents: 138_000_00, credit_cents: 0 },
    { account_id: acc['0235'], debit_cents: 0, credit_cents: 41_400_00 },
    { account_id: acc['0711'], debit_cents: 0, credit_cents: loan },
    { account_id: acc['0800'], debit_cents: 0, credit_cents: 18_000_00 },
    { account_id: acc['0840'], debit_cents: 0, credit_cents: 54_600_00 },
  ] })
  // stock comes in as bills and receivables as invoices, so both tie to their sub-ledgers from the first day
  for (const s of suppliers.values()) {
    const lines = [...items.values()].filter((it) => it.sup === s.key).map((it) => ({ it, qty: lots(it.open * 1000, it), price: it.cost }))
    if (lines.length) deliver(s, start, lines, null)
  }
  for (const c of customers) {
    if (c.pay < 12) continue
    // what these customers still owed when the books were moved to Helder: no revenue and no VAT of this year
    invoice(c, start, [{ description: `Openstaande posten per ${addDays(start, -1)} (beginbalans)`, qty_milli: 1000, unit_price_fc: Math.round((c.perWeek * c.kg * VOLUME * c.pay) / 7) * 19_00, tax_code_id: tc['NL-S-EX'], account_id: acc['0840'] }],
      undefined, workday(addDays(start, int(3, Math.max(5, c.pay)))))
  }
  shipments = 0

  // ---------------------------------------------------------------- planted for the user to find at asOf (see seedStories)

  const packaging = [
    { description: 'Koffiezakken 1 kg met ventiel (doos 500)', qty_milli: 6000, unit_price_fc: 142_00, tax_code_id: tc['NL-P-21'], account_id: acc['7000'] },
    { description: 'Etiketten huismelange (rol 1000)', qty_milli: 4000, unit_price_fc: 38_50, tax_code_id: tc['NL-P-21'], account_id: acc['7000'] },
  ]
  at(ago(6), (d) => bill(suppliers.get('VH')!, d, packaging, null, 'VP-118204'))
  at(ago(20), (d) => cost('KM', d, 'Beursstand, drukwerk en campagne Koffiebeurs Utrecht', 6950_00, '4400'))
  at(addDays(start, 170), (d) => cost('SK', d, 'Kwaliteitskeuring en cuppingsessie nieuwe oogst', 1250_00, '7100', 'NL-P-EU-S'))
  at(ago(4), (d) => bank(d, 1250_00, 'J. Hoogland-Smit', nlIban(96), 'Zoals afgesproken', null)) // matches nothing
  at(ago(1), (d) => bank(d, -318_45, 'Bouwmarkt Hamerslag', nlIban(97), 'Pinbetaling pas 004 Bouwmarkt Hamerslag Dordrecht', null)) // matches nothing
  at(ago(3), (d) => {
    const [a, b] = unpaid.filter((u) => u.c === customers[0])
    if (b) bank(d, a.gross + b.gross, payer(a.c), a.c.iban, `Facturen ${a.number} en ${b.number}`, null) // one transfer for two invoices
    const part = unpaid.find((u) => u.c === customers[5])
    if (part) bank(d, mulDiv(part.gross, 1, 2), payer(part.c), part.c.iban, `Deelbetaling ${part.number}, rest volgt eind van de maand`, null)
  })
  at(ago(2), (d) => { // the one order that is on its way
    const s = suppliers.get('SK')!
    purchase(s, d, ['KOF-HUIS', 'KOF-DARK'].map((sku) => items.get(sku)!).map((it) => ({ it, qty: lots(Math.max(1, perDay(it) * 28), it), price: costOf(it, d) })), addDays(asOf, 5))
  })

  // ---------------------------------------------------------------- day by day

  for (let d = start; d <= asOf; d = addDays(d, 1), day++) {
    setDay(d)
    const dom = Number(d.slice(8))
    if (dom === 1) {
      growth = 1 + 0.005 * (daysBetween(start, d) / 30.44)
      // two or three espresso machines a month, each installed on site
      const cafes = customers.filter((c) => c.country === 'NL' && c.type === 'cafe' && c.story !== 'bad')
      for (let i = int(2, 3); i > 0; i--) {
        const c = pick(cafes)
        at(workday(addDays(d, int(0, 27))), (sold) => {
          if (items.get('APP-ESP2')!.onHand >= 1000) sell(c, sold, [{ sku: 'APP-ESP2', qty: 1, discount: equipmentDiscount(sold) }, { sku: 'DNS-INST', qty: 1 }])
        })
      }
    }
    for (const fn of agenda.get(d) ?? []) fn(d) // deliveries first: what arrives today can be sold today
    if (weekday(d) === 1) reorder(d)
    for (const [onDay, fn] of monthly) if (onDay === dom || (onDay === 0 && d === endOfMonth(d))) fn(d)
    if (dom === subscriptionDay && d < firstMissed) cost('BF', d, `Brewflow Pro subscription ${d.slice(0, 7)}`, 189_00, '4535', 'NL-P-EU-S')

    // the btw return goes in on the 25th after the quarter and is paid four days later
    const quarterEnd = addDays(startOfQuarter(d), -1)
    if (d === addDays(quarterEnd, 25) && quarterEnd >= start && addMonths(quarterEnd, 1) < asOf) {
      const filed = fileTaxReturn(db, startOfQuarter(quarterEnd), quarterEnd, 'seed')
      if (filed.payable_cents) taxOffice(addDays(quarterEnd, 29), filed.payable_cents, `Omzetbelasting ${Math.ceil(Number(quarterEnd.slice(5, 7)) / 3)}e kwartaal ${quarterEnd.slice(0, 4)}`, '1590', true)
    }
    if (d === addDays(startOfQuarter(d), 2)) { // stock count: a few units are always missing
      const countable = [...items.values()].filter((it) => it.cat === 'Koffie' || it.cat === 'Accessoires')
      for (const it of [pick(countable), pick(countable)]) {
        const missing = int(1, 3) * 1000
        if (it.onHand < 5 * missing) continue
        adjustStock(db, { item_id: it.id, date: d, qty_milli: -missing, memo: 'Voorraadtelling: minder geteld dan in de administratie' }, 'seed')
        it.onHand -= missing
      }
    }

    if (isWorkday(d)) {
      const week = Math.floor(day / 7)
      for (const c of customers) {
        if (!c.days.includes(weekday(d)) || (c.every === 2 && week % 2 !== c.n % 2)) continue
        if (c.story === 'bad' && d > ago(75)) continue
        if (chance(0.9 * countFactor(d))) sell(c, d, order(c, d))
      }
    }

    const lines = bankLines.get(d) ?? []
    if (!lines.length) continue
    const reference = (i: number) => `${d.replaceAll('-', '')}${String(i + 1).padStart(4, '0')}`
    importBankTransactions(db, lines.map((l, i) => ({
      bank_account_id: bankAccount.id, date: d, external_id: reference(i),
      amount_cents: l.amount_cents, counterparty_name: l.counterparty_name, counterparty_iban: l.counterparty_iban, description: l.description,
    })), 'seed')
    lines.forEach((l, i) => {
      if (!l.allocations || (d > ago(OPEN_DAYS) && !l.always)) return
      const id = get<{ id: number }>(db, 'SELECT id FROM bank_transactions WHERE bank_account_id = ? AND external_id = ?', bankAccount.id, reference(i))!.id
      reconcile(db, { bank_tx_id: id, allocations: l.allocations }, 'seed')
    })
  }

  // ---------------------------------------------------------------- left on the user's desk

  for (const c of [customers[3], customers[7], customers[20]])
    createInvoice(db, { kind: 'sale', contact_id: c.id, issue_date: asOf, lines: order(c, asOf).map((w) => saleLine(c, items.get(w.sku)!, w.qty * 1000, w.discount)) }, 'seed')

  const supplier = suppliers.get('VH')!
  createProposal(db, {
    kind: 'bill', engine: 'rules', confidence: 35, dedupe_key: 'seed:duplicate-bill',
    title: { nl: `Inkoopfactuur ${supplier.name} VP118204`, en: `Bill ${supplier.name} VP118204` },
    payload: { invoice: { kind: 'purchase', contact_id: supplier.id, issue_date: ago(6), external_ref: 'VP118204', lines: packaging } },
    evidence: [
      { kind: 'check_ok', field: 'invoice.contact_id', text: { nl: 'Leverancier herkend aan het IBAN', en: 'Supplier recognised by its IBAN' } },
      { kind: 'check_ok', text: { nl: 'De regels tellen op tot het totaal van de factuur', en: 'The lines add up to the total of the bill' } },
      { kind: 'warning', field: 'invoice.external_ref', text: {
        nl: 'Lijkt op factuur VP-118204 van dezelfde leverancier: zelfde datum, zelfde bedrag en bijna hetzelfde nummer. Mogelijk dubbel.',
        en: 'Looks like bill VP-118204 from the same supplier: same date, same amount and nearly the same number. Possibly a duplicate.',
      } },
    ],
  })

  // the inbox is not empty on first start: one bill of each certainty and a customer's order, next to the duplicate above
  return inboxFiles(db, asOf).map((f) => ingestDocument(db, { filename: f.name, mime: f.mime, bytes: f.bytes }).document.id)
}
