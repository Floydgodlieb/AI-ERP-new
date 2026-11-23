// Autopilot on the planted year of overview.fixture.ts: espresso about to run out, the brasserie and the café behind on payment.
// The tests run in order on one company: each one continues where the one before stopped.
import { afterAll, describe, expect, it } from 'vitest'
import { addDays } from '../../shared/dates'
import type { PurchaseOrderInput, ReminderPayload } from '../../shared/types'
import { createApp } from '../app'
import { createInvoice, postInvoice } from '../core/documents'
import { createContact } from '../core/masterdata'
import { approveProposal, listProposals, rejectProposal, type Proposal } from '../core/proposals'
import { getPurchaseOrder } from '../core/purchasing'
import { all, get, setSetting, type DB } from '../db'
import { taxCodeId } from '../testing'
import { runAutopilot, type AutopilotResult } from './autopilot'
import { demandFor } from './demandInput'
import { shopYear, TODAY } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

const mine = (db: DB, kind: 'purchase_order' | 'reminder', status: Proposal['status'] = 'pending') => listProposals(db, { kind, status }).filter((p) => p.engine === 'autopilot')
const reminderFor = (db: DB, contactId: number, status: Proposal['status'] = 'pending') => mine(db, 'reminder', status).filter((p) => (p.payload as ReminderPayload).contact_id === contactId)
const n = (db: DB, table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
const overdue = (db: DB, contactId: number, days: number) => all<{ id: number; number: string }>(db,
  "SELECT id, number FROM invoices WHERE kind = 'sale' AND status = 'posted' AND gross_fc > paid_fc AND contact_id = ? AND due_date < ? ORDER BY due_date, id", contactId, addDays(TODAY, -days))

describe('runAutopilot', () => {
  const s = shopYear(true)
  const { db } = s
  // a customer outside the Dutch-speaking countries, 14 days overdue
  const german = createContact(db, { kind: 'customer', name: 'Rösterei Nordlicht GmbH', country: 'DE' }).id
  const germanInvoice = postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: german, issue_date: '2026-10-01', due_date: '2026-10-05',
    lines: [{ item_id: s.training, description: 'Barista training', qty_milli: 2000, unit_price_fc: 85_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] }).invoice.id).invoice
  const before = { entries: n(db, 'journal_entries'), reconciled: get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM bank_transactions WHERE status = 'reconciled'")!.n, orders: n(db, 'purchase_orders') }
  let first: AutopilotResult

  it('prepares proposals within two seconds and books nothing (auto-book is off)', async () => {
    const start = performance.now()
    const now = runAutopilot(db)
    first = await now.done
    expect(performance.now() - start).toBeLessThan(2000)
    expect(now.created).toBe(now.purchase_order + now.reminder)
    expect(first).toMatchObject({ purchase_order: 1, reminder: 3, auto_booked: 0, superseded: 0 })
    expect(first.created).toBe(first.purchase_order + first.reminder + first.bank_match)
    expect(n(db, 'journal_entries')).toBe(before.entries)
    expect(get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM bank_transactions WHERE status = 'reconciled'")!.n).toBe(before.reconciled)
    expect(n(db, 'purchase_orders')).toBe(before.orders)
    expect(all(db, "SELECT 1 FROM proposals WHERE engine = 'autopilot' AND status <> 'pending'")).toEqual([])
  })

  it('the reorder proposal carries the quantity and the arithmetic of the demand module', () => {
    const [p] = mine(db, 'purchase_order')
    const [d] = demandFor(db, TODAY, s.espresso)
    expect(d.advice.suggested_qty_milli).toBeGreaterThan(0)
    expect(p.payload).toMatchObject({ supplier_id: s.supplierNl, order_date: TODAY,
      lines: [{ item_id: s.espresso, qty_milli: d.advice.suggested_qty_milli, unit_price_fc: 14_00 }] })
    expect((p.payload as PurchaseOrderInput).lines).toHaveLength(1) // decaf does not sell, the grinders are not due
    expect(p.title_nl).toContain('Branderij Van Dijk B.V.')
    const text = p.evidence.find((e) => e.field === 'lines.0.qty_milli')!.text.en
    const q = (milli: number) => new Intl.NumberFormat('en-GB', { maximumFractionDigits: 3 }).format(milli / 1000)
    for (const part of [`demand ${q(d.demand.daily_milli)} per day`, `lead time ${d.item.lead_time_days} days`, `safety stock ${q(d.advice.safety_stock_milli)}`,
      `In stock ${q(d.on_hand_milli)}`, `on order ${q(d.on_order_milli)}`, `order ${q(d.advice.suggested_qty_milli)}`]) expect(text).toContain(part)
  })

  it('one reminder per customer, only for invoices past the threshold, in both languages', () => {
    const cafe = overdue(db, s.customerNl, 7)
    expect(cafe).toHaveLength(1)
    expect(overdue(db, s.customerNl, 0).length).toBeGreaterThan(1) // more are late, but not long enough
    const [p, ...more] = reminderFor(db, s.customerNl)
    expect(more).toEqual([])
    const r = p.payload as ReminderPayload
    expect(r.invoice_ids).toEqual(cafe.map((i) => i.id))
    for (const i of cafe) {
      expect(r.body.nl).toContain(i.number)
      expect(r.body.en).toContain(i.number)
    }
    const open = get<{ c: number }>(db, 'SELECT gross_fc - paid_fc AS c FROM invoices WHERE id = ?', cafe[0].id)!.c
    const money = (loc: string) => new Intl.NumberFormat(loc, { style: 'currency', currency: 'EUR' }).format(open / 100)
    expect(r.body.nl).toContain(money('nl-NL'))
    expect(r.body.en).toContain(money('en-GB'))
    expect(p.title_nl).toBe(`Betalingsherinnering aan Café De Gouden Lepel: 1 factuur, ${money('nl-NL')}`)
    expect(r.subject.nl).toBe(`Herinnering: factuur ${cafe[0].number}`)
    expect(r.body.nl).toContain('NL12BANK0123456789')

    const [eu] = reminderFor(db, s.customerEu)
    expect((eu.payload as ReminderPayload).invoice_ids).toEqual(overdue(db, s.customerEu, 7).map((i) => i.id))
    expect((eu.payload as ReminderPayload).invoice_ids).toHaveLength(1)
    expect(eu.evidence.some((e) => e.field === 'body.nl')).toBe(true) // Belgium: Dutch
    const [de] = reminderFor(db, german)
    expect((de.payload as ReminderPayload).invoice_ids).toEqual([germanInvoice.id])
    expect(de.evidence.some((e) => e.field === 'body.en')).toBe(true)
    expect((de.payload as ReminderPayload).body.en).toContain(`Dear Rösterei Nordlicht GmbH`)
  })

  it('a second run creates nothing (also over HTTP)', async () => {
    const proposals = n(db, 'proposals')
    expect(await runAutopilot(db).done).toEqual({ created: 0, bank_match: 0, purchase_order: 0, reminder: 0, auto_booked: 0, superseded: 0 })
    const app = createApp({ db })
    const res = await app.request('/api/insights/autopilot/run', { method: 'POST', headers: { host: 'localhost', 'x-helder': '1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ created: 0, bank_match: 0, purchase_order: 0, reminder: 0, auto_booked: 0, superseded: 0 })
    expect(n(db, 'proposals')).toBe(proposals)
    expect((await app.request('/api/insights/autopilot/run', { method: 'POST', headers: { host: 'localhost' } })).status).toBe(403)
  })

  it('withdraws a suggestion whose reason is gone and makes it again when it is back', async () => {
    setSetting(db, 'autopilot', { reminder_after_days: 400 })
    expect(await runAutopilot(db).done).toMatchObject({ created: 0, reminder: 0, superseded: 3 })
    expect(mine(db, 'reminder')).toEqual([])
    expect(mine(db, 'purchase_order')).toHaveLength(1)
    setSetting(db, 'autopilot', {})
    expect(await runAutopilot(db).done).toMatchObject({ created: 3, reminder: 3, superseded: 0 })
  })

  it('approving the reorder makes a draft purchase order for that supplier, and it is not suggested again', async () => {
    const [p] = mine(db, 'purchase_order')
    const done = approveProposal(db, p.id)
    expect(done.result_type).toBe('purchase_order')
    const po = getPurchaseOrder(db, done.result_id!)
    expect(po.order).toMatchObject({ supplier_id: s.supplierNl, status: 'draft' })
    expect(po.lines).toMatchObject([{ item_id: s.espresso, qty_milli: demandFor(db, TODAY, s.espresso)[0].advice.suggested_qty_milli }])
    expect(await runAutopilot(db).done).toMatchObject({ created: 0, purchase_order: 0 })
    // even under another key (next month) the item is waiting on a draft order
    process.env.HELDER_TODAY = '2026-11-02'
    expect(runAutopilot(db).purchase_order).toBe(0)
    process.env.HELDER_TODAY = TODAY
  })

  it('a rejected reminder stays away; an approved one is followed by a second reminder, but not within 14 days', async () => {
    rejectProposal(db, reminderFor(db, s.customerEu)[0].id)
    approveProposal(db, reminderFor(db, s.customerNl)[0].id)
    expect(await runAutopilot(db).done).toMatchObject({ created: 0, reminder: 0, superseded: 0 })
    expect(reminderFor(db, s.customerNl)).toEqual([])

    // decided_at is the real day the test runs; business time moves on to 20 days after that
    process.env.HELDER_TODAY = addDays(new Date().toISOString().slice(0, 10), 20)
    expect(runAutopilot(db).reminder).toBeGreaterThanOrEqual(1)
    const [second] = reminderFor(db, s.customerNl)
    expect(second.title_nl).toMatch(/^Tweede betalingsherinnering aan Café De Gouden Lepel/)
    expect((second.payload as ReminderPayload).body.nl).toContain('Ondanks onze eerdere herinnering')
    // the brasserie: the rejected reminder was about one invoice; by now a second one is overdue, so there is something new to say
    const eu = reminderFor(db, s.customerEu)[0].payload as ReminderPayload
    expect(eu.invoice_ids).toHaveLength(2)
    expect(eu.subject.nl).toMatch(/^Herinnering: facturen /)
    expect(eu.body.nl).toMatch(/Totaal: €\s680,00/) // formatMoney puts a no-break space after the euro sign
    expect(eu.body.en).toContain('Total: €680.00')
    process.env.HELDER_TODAY = TODAY
  })
})
