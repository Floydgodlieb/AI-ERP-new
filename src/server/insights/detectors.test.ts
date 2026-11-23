// Every detector on its planted case, and silent on a year in which nothing is wrong (overview.fixture.ts).
import { afterAll, describe, expect, it } from 'vitest'
import { importBankTransactions, reconcile } from '../core/bank'
import { packOf } from '../core/company'
import { createInvoice, listInvoices, postInvoice, updateInvoice } from '../core/documents'
import { adjustStock } from '../core/inventory'
import { billFromPurchaseOrder, createPurchaseOrder, setPurchaseOrderStatus } from '../core/purchasing'
import { agedItems, glLines, profitAndLoss } from '../core/reports'
import { computeTaxReturn } from '../core/taxreturn'
import { addDays } from '../../shared/dates'
import { buildCashForecast } from '../../shared/forecast'
import { all, get } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { counts } from './counts'
import { dismissInsight, insights, restoreInsight, stockAdvice, taxDue, type Insight } from './detectors'
import { cashForecastInput } from './forecastInput'
import { shopYear, TODAY, undone } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

const plain = (s: string) => s.replace(/ /g, ' ') // Intl puts a no-break space after the euro sign

describe('insights', () => {
  const clean = shopYear()
  const s = shopYear(true)
  const { db } = s
  const every = insights(db, Infinity)
  const find = (key: string): Insight => {
    const i = every.find((x) => x.key === key)
    if (!i) throw new Error(`no insight ${key}; there are: ${every.map((x) => x.key).join(', ')}`)
    return i
  }
  const nl = (key: string) => plain(find(key).body.nl)
  const en = (key: string) => plain(find(key).body.en)
  const billId = (ref: string) => listInvoices(db, { kind: 'purchase', text: ref }).find((b) => b.external_ref === ref)!.id

  it('says nothing about a year in which nothing is wrong', () => {
    expect(insights(clean.db, Infinity)).toEqual([])
    expect(stockAdvice(clean.db).map((a) => [a.item.sku, a.reorder, a.status.status, a.advice.days_of_cover])).toEqual([
      ['DEC-1KG', false, 'ok', null], ['ESP-1KG', false, 'ok', 39], ['GRND-01', false, 'ok', expect.any(Number)],
    ])
  })

  it('ranks by urgency, then by the money at stake, and returns at most eight', () => {
    const order = [
      `stockout:${s.espresso}`, 'overdue-receivables', 'tax-pay:2026-06-30', 'tax:2026-09-30', `duplicate:${billId('F-2041A')}`,
      `slow-payer:${s.customerNl}`, `price:${s.supplierNl}:${s.espresso}`, `missing:${s.landlord}`,
      `margin:${s.espresso}`, `slow-stock:${s.decaf}`, `unusual:bill:${billId('EN-10')}`, 'profit-tax:2026',
    ]
    expect(every.map((i) => i.key)).toEqual(order)
    expect(every.map((i) => i.severity)).toEqual([...Array(5).fill('act'), ...Array(6).fill('watch'), 'info'])
    expect(insights(db).map((i) => i.key)).toEqual(order.slice(0, 8))
  })

  it('makes every insight complete: both languages, the numbers, a formula and one action', () => {
    for (const i of every) {
      for (const text of [i.title.nl, i.title.en, i.body.nl, i.body.en, i.action.label.nl, i.action.label.en]) {
        expect(text.length, i.key).toBeGreaterThan(3)
        expect(text, i.key).not.toMatch(/undefined|NaN|null|\[object/)
      }
      for (const body of [i.body.nl, i.body.en]) if (body.includes('%')) expect(body, i.key).toContain('€') // no percentage without the amounts behind it
      expect(i.action.href, i.key).toMatch(/^\/(purchases|inventory|tax|forecast|sales|contacts|bank)\b/)
      expect(i.amount_cents, i.key).toBeGreaterThan(0)
      expect(i.figures.length, i.key).toBeGreaterThan(0)
      expect(i.why.terms.length, i.key).toBeGreaterThan(0)
      for (const t of i.why.terms) expect(i.why.expression, i.key).toContain(t.key) // the formula is about its own terms
    }
    expect(new Set(every.map((i) => i.key)).size).toBe(every.length)
  })

  it('stock running out: when it is empty, when to order and how much', () => {
    const i = find(`stockout:${s.espresso}`)
    expect(i).toMatchObject({ severity: 'act', due: TODAY, amount_cents: 3920_00, action: { href: `/purchases?tab=reorder&item=${s.espresso}` } })
    expect(i.title.nl).toBe('Espressobonen 1 kg raakt op')
    // 60 a week = 8.571 a day: 40 last 5 days; reorder point 8.571 x 7 + 19.739 safety = 79.736; + 28 days - 40 in stock = 279.724 -> 280
    expect(plain(i.body.nl)).toBe('Nog 40 stuks op voorraad. Je verkoopt er ongeveer 60 stuks per week, dus rond 24 oktober 2026 is het op. '
      + 'Leveren duurt 7 dagen: bestel uiterlijk 19 oktober 2026. Advies: 280 stuks bestellen (ongeveer € 3.920,00).')
    expect(plain(i.body.en)).toBe('40 pieces left in stock. You sell about 60 pieces a week, so it runs out around 24 October 2026. '
      + 'Delivery takes 7 days: order by 19 October 2026. Suggested order: 280 pieces (about €3,920.00).')
    expect(i.why.result).toMatchObject({ key: 'suggested_qty', value: 280_000 })
    expect(i.why.terms.map((t) => [t.key, t.value])).toEqual([['reorder_point', 79_736], ['daily_demand', 8_571], ['cover_days', 28], ['on_hand', 40_000], ['on_order', 0], ['min_order_qty', 1_000]])
    expect(counts(db).reorder).toBe(1)
  })

  it('stock running out: counts what is already on order', () => {
    const order = (qty_milli: number) => setPurchaseOrderStatus(db, createPurchaseOrder(db, { supplier_id: s.supplierNl, order_date: TODAY, lines: [{ item_id: s.espresso, qty_milli }] }).order.id, 'ordered')
    undone(db, () => {
      order(20_000) // 40 + 20 is still under the reorder point of 79.736
      const i = insights(db, Infinity).find((x) => x.key === `stockout:${s.espresso}`)!
      expect(plain(i.body.nl)).toContain('Er is al 20 stuks besteld.')
      expect(plain(i.body.nl)).toContain('Advies: 260 stuks bestellen')
      order(20_000) // 80 is above it
      expect(insights(db, Infinity).map((x) => x.key)).not.toContain(`stockout:${s.espresso}`)
      expect(counts(db).reorder).toBe(0)
    })
  })

  it('stock running out: says so when nothing is left', () => {
    undone(db, () => {
      adjustStock(db, { item_id: s.espresso, date: TODAY, qty_milli: -40_000 })
      const i = insights(db, Infinity).find((x) => x.key === `stockout:${s.espresso}`)!
      expect(i.title).toEqual({ nl: 'Espressobonen 1 kg is op', en: 'Espresso beans 1 kg is out of stock' })
      expect(plain(i.body.nl)).toBe('Niets meer op voorraad. Je verkoopt er ongeveer 60 stuks per week. Leveren duurt 7 dagen: bestel uiterlijk 19 oktober 2026. Advies: 320 stuks bestellen (ongeveer € 4.480,00).')
    })
  })

  it('stock that does not sell', () => {
    const i = find(`slow-stock:${s.decaf}`)
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 930_00, action: { href: `/inventory/${s.decaf}` } })
    expect(i.title.en).toBe('Decaf beans 1 kg is not selling')
    expect(nl(i.key)).toContain('Er ligt 60 stuks op voorraad, samen € 930,00 waard, en er is al 282 dagen niets van verkocht.')
    expect([i.why.expression, i.why.terms.map((t) => t.value), i.why.result.value]).toEqual(['on_hand * unit_cost', [60_000, 15_50], 930_00])
  })

  it('tax return to file and tax to pay: amount, date and days left', () => {
    const file = find('tax:2026-09-30')
    // Q3: 1a 219.87 -> 219, 1b 1568.70 -> 1568, 5b 1208.55 -> 1209
    expect(file).toMatchObject({ severity: 'act', due: '2026-10-31', amount_cents: 578_00, action: { href: '/tax' } })
    expect(file.amount_cents).toBe(computeTaxReturn(db, '2026-07-01', '2026-09-30').payable_cents)
    expect(file.title.nl).toBe('Btw-aangifte 3e kwartaal 2026 indienen')
    expect(nl(file.key)).toBe('Btw 3e kwartaal 2026: je moet € 578,00 betalen. Dien de aangifte uiterlijk 31 oktober 2026 in (nog 12 dagen).')
    expect(en(file.key)).toBe('VAT Q3 2026: you have €578.00 to pay. File the return by 31 October 2026 (12 days left).')
    expect([file.why.expression, file.why.terms.map((t) => t.value), file.why.result.value]).toEqual(['tax_on_sales - tax_on_purchases + rounding', [1788_57, 1208_55, -2_02], 578_00])

    const pay = find('tax-pay:2026-06-30')
    expect(pay).toMatchObject({ severity: 'act', due: '2026-07-31', amount_cents: 731_00 })
    expect(nl(pay.key)).toBe('De aangifte is ingediend. Betaal € 731,00 zo snel mogelijk: de uiterste datum was 31 juli 2026 (80 dagen geleden).')
    expect([pay.why.expression, pay.why.terms.map((t) => t.value), pay.why.result.value]).toEqual(['filed - paid', [731_00, 0], 731_00])

    expect(taxDue(db)).toMatchObject({ from: '2026-04-01', to: '2026-06-30', status: 'filed', amount_cents: 731_00, days_left: -80, label: { nl: '2e kwartaal 2026', en: 'Q2 2026' } })
    // nothing to file or pay: the card shows the running quarter
    expect(taxDue(clean.db)).toMatchObject({ from: '2026-10-01', to: '2026-12-31', due_date: '2027-01-31', status: 'current', days_left: 104, label: { nl: '4e kwartaal 2026', en: 'Q4 2026' } })
  })

  it('tax on the profit that is not provided for', () => {
    const i = find('profit-tax:2026')
    const profit = profitAndLoss(db, '2026-01-01', TODAY).net_result_cents
    expect(profit).toBe(10_794_55)
    expect(i).toMatchObject({ severity: 'info', amount_cents: packOf(db).corporateTax!(profit, 'bv'), action: { href: '/forecast' } })
    expect(i.amount_cents).toBe(2_050_96) // 19%
    expect(nl(i.key)).toContain('€ 10.794,55 winst')
    expect(nl(i.key)).toContain('naar schatting € 2.050,96')
    expect(-glLines(db, i.drill).total_cents).toBe(profit) // the lines behind the profit
  })

  it('invoices past their due date', () => {
    const i = find('overdue-receivables')
    const owed = agedItems(db, 'sale', TODAY).total
    // the café: 7 and 14 September, 1144.50 each; the brasserie: 15 August, 340.00
    expect(i).toMatchObject({ severity: 'act', amount_cents: 2629_00, action: { href: '/sales?filter=overdue' } })
    expect(i.amount_cents).toBe(owed.total_cents - owed.current_cents)
    expect(i.why.terms.reduce((sum, t) => sum + t.value, 0)).toBe(i.why.result.value)
    expect(i.title.nl).toBe('3 facturen zijn nog niet betaald en over de datum')
    expect(nl(i.key)).toMatch(/^Samen wacht je op € 2\.629,00\. Het langst wacht je op Brasserie Lumière BV: factuur 2026-\d{4} is 35 dagen over de datum\./)
  })

  it('a customer who pays later than before', () => {
    const i = find(`slow-payer:${s.customerNl}`)
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 8204_89, action: { href: `/contacts/${s.customerNl}` } })
    expect(i.amount_cents).toBe(agedItems(db, 'sale', TODAY).contacts.find((c) => c.contact_id === s.customerNl)!.total_cents)
    expect(nl(i.key)).toBe('De laatste drie facturen werden 15 dagen na de vervaldatum betaald; eerder was dat 10 dagen voor de vervaldatum. Er staat nog € 8.204,89 open. Neem contact op voordat het oploopt.')
    expect(i.why.terms.map((t) => t.value)).toEqual([15, -10])
    expect(i.why.result.value).toBe(25)
  })

  it('a product that earns less than it did', () => {
    const i = find(`margin:${s.espresso}`)
    // September: 4 x 60 x 17.50 = 4200.00 revenue, 3360.00 cost = 20%; June to August 42.86%; 22.86% of 4200.00
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 960_12, action: { href: `/inventory/${s.espresso}` }, drill: { item_id: s.espresso, from: '2026-09-01', to: '2026-09-30' } })
    expect(nl(i.key)).toContain('In september hield je € 840,00 over van € 4.200,00 omzet: 20%. In de drie maanden ervoor was dat 42,9%. Dat scheelt € 960,12 in een maand.')
    const lines = glLines(db, { ...i.drill, type: 'revenue' })
    expect(-lines.total_cents).toBe(4200_00)
  })

  it('a supplier who raised the price', () => {
    const i = find(`price:${s.supplierNl}:${s.espresso}`)
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 3920_00, action: { href: `/inventory/${s.espresso}` } }) // 1.40 x 2800
    expect(nl(i.key)).toContain('Sinds 2 oktober 2026 betaal je € 15,40 per stuk; eerder was dat € 14,00. Bij wat je in een jaar inkoopt (2.800 stuks) kost dat € 3.920,00 extra.')
    expect(i.title.en).toBe('Branderij Van Dijk B.V. charges more for Espresso beans 1 kg')
  })

  it('a bill that looks like one already booked', () => {
    const id = billId('F-2041A')
    const i = find(`duplicate:${id}`)
    expect(i).toMatchObject({ severity: 'act', amount_cents: 363_00, action: { href: `/purchases/${id}` } })
    expect(i.figures.map((t) => [t.key, t.value])).toEqual([['gross', 363_00], ['days_apart', 3], ['number_distance', 1]])
    expect(nl(i.key)).toBe('Factuur F-2041A van 9 oktober 2026 (€ 363,00) lijkt op factuur F-2041 van 6 oktober 2026: het bedrag is hetzelfde en het nummer bijna. Controleer dat je hem niet twee keer betaalt.')
  })

  it('a recurring bill that did not come', () => {
    const i = find(`missing:${s.landlord}`)
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 1200_00, action: { href: `/purchases/new?contact=${s.landlord}` } })
    expect(nl(i.key)).toContain('krijg je elke maand een factuur van ongeveer € 1.200,00. De volgende hoorde er rond 1 oktober 2026 te zijn, 18 dagen geleden.')
    expect(en(i.key)).toContain('sends you a bill of about €1,200.00 every month. The next one was expected around 1 October 2026, 18 days ago.')
    expect([i.why.expression, i.why.terms.map((t) => t.value), i.why.result.value]).toEqual(['median(bill_1, bill_2, bill_3)', [1200_00, 1200_00, 1200_00], 1200_00])
  })

  it('a cost far above what it usually is', () => {
    const id = billId('EN-10')
    const i = find(`unusual:bill:${id}`)
    // 800.00 + 21% against a median of 190.00 + 21% over nine months
    expect(i).toMatchObject({ severity: 'watch', amount_cents: 738_10, action: { href: `/purchases/${id}` } })
    expect(nl(i.key)).toBe('De factuur van 12 oktober 2026 is € 968,00. Normaal is dat rond € 229,90: € 738,10 meer dan je gewend bent. Kijk of het klopt.')
  })

  it('a cost far above what it usually is, straight from the bank', () => {
    undone(db, () => {
      importBankTransactions(db, [{ bank_account_id: s.bank, date: '2026-10-15', amount_cents: -480_00, counterparty_name: 'Belkabel Telecom', description: 'Belkabel Telecom' }])
      const id = get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id
      reconcile(db, { bank_tx_id: id, allocations: [{ type: 'account', account_id: accountId(db, '4510'), amount_cents: 480_00, tax_code_id: taxCodeId(db, 'NL-P-21') }] })
      const i = insights(db, Infinity).find((x) => x.key === `unusual:bank:${id}`)!
      expect(i).toMatchObject({ severity: 'watch', amount_cents: 419_50, action: { href: `/bank?tx=${id}` } })
      expect(plain(i.body.nl)).toBe('Op 15 oktober 2026 ging er € 480,00 van je rekening. Normaal is dat rond € 60,50: € 419,50 meer dan je gewend bent. Kijk of het klopt.')
      expect(plain(i.body.en)).toBe('On 15 October 2026 your account was charged €480.00. It is usually around €60.50: €419.50 more than you are used to. Check that it is right.')
    })
  })

  it('a cut list holds at most two of a kind; everything stays reachable', () => {
    undone(db, () => {
      for (const [date, ref] of [['2026-10-10', 'F-2041B'], ['2026-10-11', 'F-2041C']])
        postInvoice(db, createInvoice(db, { kind: 'purchase', contact_id: s.printer, issue_date: date, external_ref: ref,
          lines: [{ description: 'Flyers', qty_milli: 1000, unit_price_fc: 300_00, tax_code_id: taxCodeId(db, 'NL-P-21'), account_id: accountId(db, '4400') }] }).invoice.id)
      const duplicates = (list: Insight[]) => list.filter((i) => i.key.startsWith('duplicate:')).length
      expect(duplicates(insights(db, Infinity))).toBe(3)
      const top = insights(db)
      expect(duplicates(top)).toBe(2)
      expect(top).toHaveLength(8)
      expect(top.map((i) => i.key)).toContain(`price:${s.supplierNl}:${s.espresso}`) // the third duplicate would have pushed this out
    })
  })

  it('stock running out: more than two products become one insight that lists them', () => {
    undone(db, () => {
      adjustStock(db, { item_id: s.grinder, date: TODAY, qty_milli: -2_000 }) // sells one a month, none left
      for (let d = '2026-07-06'; d <= '2026-09-21'; d = addDays(d, 7)) // 12 weeks of 5 kg: the 60 kg decaf is gone
        postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: s.customerNl, issue_date: d,
          lines: [{ item_id: s.decaf, description: 'Decafbonen', qty_milli: 5_000, unit_price_fc: 26_50, tax_code_id: taxCodeId(db, 'NL-S-9') }] }).invoice.id)
      const list = insights(db, Infinity)
      expect(list.filter((i) => i.key.startsWith('stockout:'))).toEqual([])
      const i = list.find((x) => x.key === 'stockouts')!
      expect(i).toMatchObject({ severity: 'act', due: TODAY, amount_cents: 4316_00, action: { href: '/purchases?tab=reorder' } })
      expect(i.title).toEqual({ nl: '3 producten raken op', en: '3 products are running out' })
      expect(plain(i.body.nl)).toBe('Deze producten zijn bijna of helemaal op: Espressobonen 1 kg, Decafbonen 1 kg, Koffiemolen. De eerste moet uiterlijk 19 oktober 2026 besteld zijn. Advies: samen voor ongeveer € 4.316,00 bestellen.')
      expect(plain(i.body.en)).toBe('These products are nearly or completely out: Espresso beans 1 kg, Decaf beans 1 kg, Coffee grinder. The first has to be ordered by 19 October 2026. Suggested orders: about €4,316.00 in total.')
      expect([i.why.expression, i.why.terms.map((t) => t.value), i.why.result.value]).toEqual(['item_1 + item_2 + item_3', [3920_00, 186_00, 210_00], 4316_00])
      expect(counts(db).reorder).toBe(3)
    })
  })

  it('a bigger stock purchase than usual is not an unusual cost', () => {
    undone(db, () => {
      const id = postInvoice(db, createInvoice(db, { kind: 'purchase', contact_id: s.supplierNl, issue_date: '2026-10-16', external_ref: 'VD-2699',
        lines: [{ item_id: s.espresso, description: 'Espressobonen', qty_milli: 1_000_000, unit_price_fc: 14_00, tax_code_id: taxCodeId(db, 'NL-P-9') }] }).invoice.id).invoice.id
      const unusual = insights(db, Infinity).map((i) => i.key).filter((k) => k.startsWith('unusual:'))
      expect(unusual).not.toContain(`unusual:bill:${id}`)
      expect(unusual).toEqual([`unusual:bill:${billId('EN-10')}`]) // the energy bill is a cost and still is
    })
  })

  it('cash heading below zero, or below a month of operating costs: when, how much and the main driver', () => {
    const lease = (euros: number) => postInvoice(db, createInvoice(db, { kind: 'purchase', contact_id: s.printer, issue_date: TODAY, external_ref: `L-${euros}`,
      lines: [{ description: 'Verbouwing', qty_milli: 1000, unit_price_fc: euros * 100, tax_code_id: taxCodeId(db, 'NL-P-0'), account_id: accountId(db, '4400') }] }).invoice.id)
    expect(every.map((i) => i.key)).not.toContain('cash-dip')
    const dip = () => insights(db, Infinity).find((x) => x.key === 'cash-dip')!
    undone(db, () => {
      lease(30_000) // more than the bank holds when it falls due
      const i = dip()
      expect(i).toMatchObject({ severity: 'act', due: '2026-11-18', amount_cents: 422_78, action: { href: '/forecast' } })
      expect(i.title.nl).toBe('Je banksaldo komt onder nul')
      expect(plain(i.body.nl)).toBe('Rond 18 november 2026 komt je banksaldo naar verwachting onder nul. Het tekort loopt op tot € 422,78 rond 20 november 2026. '
        + 'Grootste uitgave tot dan: Nog te betalen (€ 31.694,00). Bekijk de prognose om te zien wat je kunt doen.')
      expect(plain(i.body.en)).toBe('Around 18 November 2026 your bank balance is expected to drop below zero. The shortfall grows to €422.78 around 20 November 2026. '
        + 'Largest expense until then: To pay (€31,694.00). Open the forecast to see what you can do.')
      expect(i.why).toEqual(buildCashForecast(cashForecastInput(db)).explain.minBalance)
    })
    undone(db, () => {
      lease(29_000) // leaves less than a month of costs (1442.06 on average)
      const i = dip()
      expect(i).toMatchObject({ severity: 'watch', due: '2026-11-20', amount_cents: 864_84, title: { en: 'Your bank balance is getting tight' } }) // 1442.06 - 577.22
      expect(plain(i.body.nl)).toBe('Rond 20 november 2026 staat er naar verwachting nog € 577,22 op je rekening. Dat is minder dan een maand aan bedrijfskosten (€ 1.442,06). '
        + 'Grootste uitgave tot dan: Nog te betalen (€ 30.694,00). Bekijk de prognose om te zien wat je kunt doen.')
      expect(i.figures.map((t) => [t.key, t.value])).toEqual([['balance', 577_22], ['buffer', 1442_06]])
    })
  })

  it('hides a dismissed insight until its date, and brings it back on request', () => {
    const keys = () => insights(db, Infinity).map((i) => i.key)
    undone(db, () => {
      expect(dismissInsight(db, 'overdue-receivables', '2026-11-01')).toEqual({ key: 'overdue-receivables', dismissed_until: '2026-11-01' })
      expect(keys()).not.toContain('overdue-receivables')
      expect(keys()).toHaveLength(every.length - 1)
      try {
        process.env.HELDER_TODAY = '2026-10-31'
        expect(keys()).not.toContain('overdue-receivables')
        process.env.HELDER_TODAY = '2026-11-01'
        expect(keys()).toContain('overdue-receivables')
      } finally {
        process.env.HELDER_TODAY = TODAY
      }
      restoreInsight(db, 'overdue-receivables')
      expect(keys()).toEqual(every.map((i) => i.key))

      expect(dismissInsight(db, 'profit-tax:2026').dismissed_until).toBe('2026-11-18') // 30 days
      expect(dismissInsight(db, 'profit-tax:2026', '2026-10-25').dismissed_until).toBe('2026-10-25') // the last word counts
      expect(all(db, 'SELECT * FROM insight_state')).toEqual([{ key: 'profit-tax:2026', dismissed_until: '2026-10-25' }])
    })
  })

  it('reads only', () => {
    const before = db.prepare('SELECT total_changes() AS n').get()
    insights(db, Infinity)
    expect(db.prepare('SELECT total_changes() AS n').get()).toEqual(before)
  })
})

describe('repeat orders', () => {
  it('two bills of the same amount are a possible duplicate, unless each answers its own purchase order', () => {
    const f = testDb()
    const line = { item_id: f.grinder, qty_milli: 2000, unit_price_fc: 210_00 }
    const ordered = (date: string, ref: string) => {
      process.env.HELDER_TODAY = date
      const po = createPurchaseOrder(f.db, { supplier_id: f.supplierEu, order_date: date, lines: [line] }).order.id
      setPurchaseOrderStatus(f.db, po, 'ordered')
      const { invoice, lines } = billFromPurchaseOrder(f.db, po)
      updateInvoice(f.db, invoice.id, { kind: 'purchase', contact_id: f.supplierEu, issue_date: date, external_ref: ref, po_id: po,
        lines: lines.map((l) => ({ item_id: l.item_id, description: l.description, qty_milli: l.qty_milli, unit_price_fc: l.unit_price_fc, tax_code_id: l.tax_code_id })) })
      return postInvoice(f.db, invoice.id).invoice.id
    }
    const loose = (date: string, ref: string) => {
      process.env.HELDER_TODAY = date
      return postInvoice(f.db, createInvoice(f.db, { kind: 'purchase', contact_id: f.supplierEu, issue_date: date, external_ref: ref,
        lines: [{ ...line, description: 'Koffiemolen', tax_code_id: taxCodeId(f.db, 'NL-P-EU-G') }] }).invoice.id).invoice.id
    }
    try {
      ordered('2026-09-01', 'RE-1001')
      ordered('2026-09-22', 'RE-1044')
      process.env.HELDER_TODAY = '2026-09-30'
      const duplicates = () => insights(f.db, Infinity).map((i) => i.key).filter((k) => k.startsWith('duplicate:'))
      expect(duplicates()).toEqual([])
      const again = loose('2026-09-25', 'RE-1051') // the same amount without an order of its own: still worth a look
      process.env.HELDER_TODAY = '2026-09-30'
      expect(duplicates()).toEqual([`duplicate:${again}`])
    } finally {
      process.env.HELDER_TODAY = TODAY
    }
  })
})
