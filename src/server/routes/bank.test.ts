import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BankTransaction } from '../../shared/types'
import { createApp } from '../app'
import { MAX_BANK_FILE_BYTES } from '../bank/parse'
import { importBankTransactions, reconcile } from '../core/bank'
import { createBankAccount } from '../core/company'
import { createInvoice, getInvoice, postInvoice } from '../core/documents'
import { verifyBooks } from '../core/integrity'
import { recordPayment } from '../core/payments'
import { createProposal, getProposal } from '../core/proposals'
import { all, tx, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import type { BankAccountRow, BankImportResult, BankTxDetail, BankTxList, BankTxOptions } from './bank'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const fixture = (name: string) => readFileSync(new URL(`../bank/fixtures/${name}`, import.meta.url))
const GUARD = { host: 'localhost', 'x-helder': '1' }

function client(db: DB) {
  const app = createApp({ db })
  const call = async <T = any>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/bank${path}`, { method, headers: { ...GUARD, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as T }
  }
  const upload = async (content: Uint8Array<ArrayBuffer> | string | null, fields: Record<string, string> = {}, headers: Record<string, string> = GUARD) => {
    const form = new FormData()
    if (content != null) form.set('file', new File([content], 'export.bin'))
    for (const [k, v] of Object.entries(fields)) form.set(k, v)
    const res = await app.request('/api/bank/import', { method: 'POST', headers, body: form })
    return { status: res.status, body: (await res.json()) as any }
  }
  return { call, upload }
}

const lineCount = (db: DB, bankAccountId?: number) =>
  all<BankTransaction>(db, 'SELECT * FROM bank_transactions').filter((t) => bankAccountId == null || t.bank_account_id === bankAccountId).length

/** A statement that names no IBAN, with one line of 10.00 in. */
const anonymous = (ref: string, ccy = 'EUR') => `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
<Acct><Id><Othr><Id>123456789</Id></Othr></Id></Acct>
<Ntry><Amt Ccy="${ccy}">10.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>2026-11-02</Dt></BookgDt><AcctSvcrRef>${ref}</AcctSvcrRef></Ntry>
</Stmt></BkToCstmrStmt></Document>`

/**
 * Three open sales invoices and one bill, and four bank lines:
 *   a  2026-0001  Gouden Lepel  121.00      l1  +121.00  Brasserie Lumiere, its own IBAN, "betaling"
 *   b  2026-0002  Gouden Lepel  242.00      l2  +242.00  "Onbekend", "factuur 2026-0001"
 *   c  2026-0003  Lumière       121.00      l3    -9.95  bank charges
 *   d  INK-2026-0001 Van Dijk   152.60      l4  -152.60  "Branderij Van Dijk", "VD-1001"
 */
function scenario() {
  const f = testDb()
  const sale = (contact_id: number, net: number, code: string) => postInvoice(f.db, createInvoice(f.db, {
    kind: 'sale', contact_id, issue_date: '2026-10-20',
    lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: net, tax_code_id: taxCodeId(f.db, code) }],
  }).invoice.id).invoice.id
  const a = sale(f.customerNl, 100_00, 'NL-S-21')
  const b = sale(f.customerNl, 200_00, 'NL-S-21')
  const c = sale(f.customerEu, 121_00, 'NL-S-EU-S')
  const d = postInvoice(f.db, createInvoice(f.db, {
    kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-10-21', external_ref: 'VD-1001',
    lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 140_00, tax_code_id: taxCodeId(f.db, 'NL-P-9'), account_id: accountId(f.db, '4599') }],
  }).invoice.id).invoice.id
  importBankTransactions(f.db, [
    { bank_account_id: f.bank, date: '2026-11-02', amount_cents: 121_00, counterparty_name: 'Brasserie Lumiere', counterparty_iban: 'BE44 9990 1234 5645', description: 'betaling', external_id: 'L1' },
    { bank_account_id: f.bank, date: '2026-11-03', amount_cents: 242_00, counterparty_name: 'Onbekend', description: 'factuur 2026-0001', external_id: 'L2' },
    { bank_account_id: f.bank, date: '2026-11-04', amount_cents: -9_95, description: 'Kosten betaalpakket', external_id: 'L3' },
    { bank_account_id: f.bank, date: '2026-11-05', amount_cents: -152_60, counterparty_name: 'Branderij Van Dijk', description: 'VD-1001', external_id: 'L4' },
  ])
  const [l1, l2, l3, l4] = all<{ id: number }>(f.db, 'SELECT id FROM bank_transactions ORDER BY id').map((t) => t.id)
  return { ...f, ...client(f.db), a, b, c, d, l1, l2, l3, l4 }
}

describe('POST /api/bank/import', () => {
  it('imports a statement into the account it names, and nothing the second time', async () => {
    const f = testDb()
    const { upload, call } = client(f.db)
    const first = await upload(fixture('camt053-v02.xml'))
    expect(first.status).toBe(200)
    const result = first.body as BankImportResult
    expect(result).toMatchObject({ inserted: 5, duplicates: 0, format: 'camt053', account: { id: f.bank, name: 'Zakelijke rekening', iban: 'NL12BANK0123456789' } })
    expect(result.warnings.map((w) => w.nl)).toEqual([expect.stringMatching(/^1 nog niet definitieve regel/)])

    expect((await upload(fixture('camt053-v02.xml'))).body).toMatchObject({ inserted: 0, duplicates: 5 })
    expect(lineCount(f.db)).toBe(5)

    const list = (await call<BankTxList>('GET', '/transactions')).body
    expect(list.header).toEqual({ total: 5, matched: 0, open: 5, open_in_cents: 739_80, open_out_cents: 1526_00 + 120_99 + 229_01 + 9_95 })
    expect(list.rows[0]).toMatchObject({ date: '2026-07-31', amount_cents: -9_95, status: 'open', invoice_numbers: [], proposal_id: expect.any(Number) }) // bank charges: the matcher ran after the import
  })

  it('reads the CSV layouts through the same door', async () => {
    const f = testDb()
    const { upload } = client(f.db)
    expect((await upload(fixture('ing.csv'))).body).toMatchObject({ inserted: 3, duplicates: 0, format: 'ing_csv', account: { id: f.bank }, warnings: [] })
    expect((await upload(fixture('ing.csv'))).body).toMatchObject({ inserted: 0, duplicates: 3 })
    expect((await upload(fixture('rabobank.csv'))).body).toMatchObject({ inserted: 3, format: 'rabobank_csv' }) // other references: the core's known limit
  })

  it('chooses the account: the one in the file, else the one given, else the only one', async () => {
    const f = testDb()
    const { upload } = client(f.db)
    expect((await upload(anonymous('R1'))).body).toMatchObject({ inserted: 1, account: { id: f.bank } })

    const second = createBankAccount(f.db, { name: 'Spaarrekening', iban: 'NL13BANK0999000111' }).id
    const undecided = await upload(anonymous('R2'))
    expect([undecided.status, undecided.body.error.code]).toEqual([422, 'BANK_ACCOUNT_REQUIRED'])
    expect((await upload(anonymous('R2'), { bank_account_id: String(second) })).body).toMatchObject({ inserted: 1, account: { id: second, name: 'Spaarrekening' } })
    const unknownId = await upload(anonymous('R3'), { bank_account_id: '999' })
    expect([unknownId.status, unknownId.body.error.code]).toEqual([404, 'NOT_FOUND'])
    expect((await upload(anonymous('R3'), { bank_account_id: 'x' })).status).toBe(400)

    // the file knows better than the form
    expect((await upload(fixture('ing.csv'), { bank_account_id: String(second) })).body).toMatchObject({ inserted: 3, account: { id: f.bank } })
    const stranger = await upload(fixture('ing.csv').toString('utf8').replaceAll('NL12BANK0123456789', 'NL42BANK0700100200'))
    expect([stranger.status, stranger.body.error.code, stranger.body.error.details]).toEqual([422, 'BANK_ACCOUNT_UNKNOWN', { iban: 'NL42BANK0700100200' }])
    expect([lineCount(f.db, f.bank), lineCount(f.db, second)]).toEqual([4, 1])
  })

  it('refuses what it cannot take, and writes nothing', async () => {
    const f = testDb()
    const { upload } = client(f.db)
    const refused = async (content: Uint8Array<ArrayBuffer> | string | null, headers?: Record<string, string>) => {
      const r = await upload(content, {}, headers)
      return [r.status, r.body.error.code]
    }
    expect(await refused(null)).toEqual([400, 'BANK_FILE_MISSING'])
    expect(await refused(':20:MT940')).toEqual([422, 'BANK_FILE_UNSUPPORTED'])
    expect(await refused(anonymous('R1', 'USD'))).toEqual([422, 'BANK_FILE_CURRENCY'])
    expect(await refused(new Uint8Array(MAX_BANK_FILE_BYTES + 1))).toEqual([422, 'BANK_FILE_TOO_LARGE']) // by the parser
    // too much is refused while it comes in, whatever it is: here it is not even a file
    const flood = await upload(null, { junk: 'x'.repeat(MAX_BANK_FILE_BYTES + 200_000) })
    expect([flood.status, flood.body.error.code]).toEqual([422, 'BANK_FILE_TOO_LARGE'])
    expect(await refused(fixture('ing.csv'), { host: 'localhost' })).toEqual([403, 'FORBIDDEN'])
    const unsupported = await upload('hello')
    expect(unsupported.body.error.message.nl).toMatch(/CAMT\.053.*ING.*Rabobank/)
    expect(lineCount(f.db)).toBe(0)
  })
})

describe('GET /api/bank/transactions and /accounts', () => {
  it('counts matched and open lines for the filter, whatever the status tab', async () => {
    const s = scenario()
    const list = async (query = '') => (await s.call<BankTxList>('GET', `/transactions${query}`)).body
    const ids = (l: BankTxList) => l.rows.map((r) => r.id)

    expect((await list()).header).toEqual({ total: 4, matched: 0, open: 4, open_in_cents: 363_00, open_out_cents: 162_55 })
    reconcile(s.db, { bank_tx_id: s.l3, allocations: [{ type: 'account', account_id: accountId(s.db, '4580'), amount_cents: 9_95 }] })
    reconcile(s.db, { bank_tx_id: s.l1, allocations: [{ type: 'invoice', invoice_id: s.c, amount_cents: 121_00 }] })
    const header = { total: 4, matched: 2, open: 2, open_in_cents: 242_00, open_out_cents: 152_60 }

    const everything = await list()
    expect(everything.header).toEqual(header)
    expect(ids(everything)).toEqual([s.l4, s.l3, s.l2, s.l1]) // newest first
    expect(everything.rows.map((r) => r.invoice_numbers)).toEqual([[], [], [], ['2026-0003']])
    expect(everything.next_offset).toBeNull()

    const open = await list('?status=open')
    expect([ids(open), open.header]).toEqual([[s.l4, s.l2], header])
    expect(ids(await list('?status=reconciled'))).toEqual([s.l3, s.l1])

    const dijk = await list('?text=dijk')
    expect([ids(dijk), dijk.header]).toEqual([[s.l4], { total: 1, matched: 0, open: 1, open_in_cents: 0, open_out_cents: 152_60 }])
    expect(ids(await list('?from=2026-11-03&to=2026-11-04'))).toEqual([s.l3, s.l2])
    expect(ids(await list(`?bank_account_id=${s.bank}&status=all`))).toHaveLength(4)
    expect((await list('?bank_account_id=999')).header.total).toBe(0)

    const page1 = await list('?limit=3')
    expect([ids(page1), page1.next_offset, page1.header.total]).toEqual([[s.l4, s.l3, s.l2], 3, 4])
    const page2 = await list('?limit=3&offset=3')
    expect([ids(page2), page2.next_offset]).toEqual([[s.l1], null])

    for (const bad of ['?status=done', '?limit=0', '?limit=501', '?offset=-1', '?from=2026-13-01', '?bank_account_id=x'])
      expect((await s.call('GET', `/transactions${bad}`)).status, bad).toBe(400)
  })

  it('lists the accounts with what the books say is in them', async () => {
    const s = scenario()
    const second = createBankAccount(s.db, { name: 'Spaarrekening', iban: 'NL13BANK0999000111' }).id
    reconcile(s.db, { bank_tx_id: s.l3, allocations: [{ type: 'account', account_id: accountId(s.db, '4580'), amount_cents: 9_95 }] })
    recordPayment(s.db, { invoice_id: s.a, date: '2026-11-10', bank_account_id: s.bank, amount_fc: 121_00 }) // by hand: no bank line to explain

    const { status, body } = await s.call<BankAccountRow[]>('GET', '/accounts')
    expect(status).toBe(200)
    expect(body).toMatchObject([
      { id: s.bank, name: 'Zakelijke rekening', iban: 'NL12BANK0123456789', currency: 'EUR', balance_cents: 121_00 - 9_95, last_line_date: '2026-11-05', open_count: 3 },
      { id: second, name: 'Spaarrekening', balance_cents: 0, last_line_date: null, open_count: 0 },
    ])
  })
})

describe('explaining a line', () => {
  it('reconcile and unreconcile move the open amount of the invoice', async () => {
    const s = scenario()
    const done = await s.call<BankTxDetail>('POST', `/transactions/${s.l1}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.c, amount_cents: 121_00 }] })
    expect(done.status).toBe(200)
    expect(done.body).toMatchObject({
      transaction: { id: s.l1, status: 'reconciled' }, account: { id: s.bank, name: 'Zakelijke rekening' }, proposal: null,
      payments: [{ invoice_id: s.c, invoice_number: '2026-0003', invoice_kind: 'sale', contact_id: s.customerEu, contact_name: 'Brasserie Lumière BV', amount_fc: 121_00, amount_cents: 121_00 }],
    })
    expect(done.body.journal_entry_id).toBe(done.body.transaction.journal_entry_id)
    expect(done.body.journal_entry_id).toBeGreaterThan(0)
    expect(getInvoice(s.db, s.c).open_fc).toBe(0)
    expect((await s.call<BankTxDetail>('GET', `/transactions/${s.l1}`)).body).toEqual(done.body)

    const again = await s.call('POST', `/transactions/${s.l1}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.a, amount_cents: 121_00 }] })
    expect([again.status, again.body.error.code]).toEqual([409, 'ALREADY_RECONCILED'])

    const undone = await s.call<BankTxDetail>('POST', `/transactions/${s.l1}/unreconcile`)
    expect(undone.status).toBe(200)
    expect(undone.body).toMatchObject({ transaction: { id: s.l1, status: 'open' }, journal_entry_id: null, payments: [] })
    expect(getInvoice(s.db, s.c).open_fc).toBe(121_00)
    const twice = await s.call('POST', `/transactions/${s.l1}/unreconcile`)
    expect([twice.status, twice.body.error.code]).toEqual([409, 'NOT_RECONCILED'])
    // explained again: only the payment that stands now is shown, not the one that was undone
    const redone = await s.call<BankTxDetail>('POST', `/transactions/${s.l1}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.c, amount_cents: 121_00 }] })
    expect(redone.body.payments.map((p) => [p.invoice_number, p.amount_fc])).toEqual([['2026-0003', 121_00]])

    // one line over an invoice and an account with tax; a bill on money out
    const mixed = await s.call<BankTxDetail>('POST', `/transactions/${s.l2}/reconcile`, { allocations: [
      { type: 'invoice', invoice_id: s.a, amount_cents: 121_00 },
      { type: 'account', account_id: accountId(s.db, '8100'), amount_cents: 121_00, tax_code_id: taxCodeId(s.db, 'NL-S-21'), memo: 'Losse verkoop' },
    ] })
    expect([mixed.status, mixed.body.payments.map((p) => p.invoice_number)]).toEqual([200, ['2026-0001']])
    expect((await s.call('POST', `/transactions/${s.l4}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.d, amount_cents: 152_60 }] })).status).toBe(200)
    expect([getInvoice(s.db, s.a).open_fc, getInvoice(s.db, s.d).open_fc]).toEqual([0, 0])
    expect(verifyBooks(s.db).checks.filter((k) => !k.ok)).toEqual([])
  })

  it('passes on what the core refuses, and writes nothing', async () => {
    const s = scenario()
    const refused = async (path: string, body?: unknown) => {
      const r = await s.call('POST', path, body)
      return [r.status, r.body.error.code]
    }
    const before = all(s.db, 'SELECT * FROM journal_entries').length
    expect(await refused(`/transactions/${s.l1}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.c, amount_cents: 100_00 }] })).toEqual([422, 'ALLOCATION_MISMATCH'])
    expect(await refused(`/transactions/${s.l1}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.d, amount_cents: 121_00 }] })).toEqual([422, 'WRONG_DIRECTION'])
    expect(await refused(`/transactions/${s.l3}/reconcile`, { allocations: [{ type: 'account', account_id: accountId(s.db, '1300'), amount_cents: 9_95 }] })).toEqual([422, 'CONTROL_ACCOUNT'])
    expect(await refused(`/transactions/${s.l1}/reconcile`, { allocations: [] })).toEqual([400, 'INVALID_INPUT'])
    expect(await refused(`/transactions/${s.l1}/reconcile`, {})).toEqual([400, 'INVALID_INPUT'])
    expect(await refused('/transactions/999/reconcile', { allocations: [{ type: 'invoice', invoice_id: s.c, amount_cents: 121_00 }] })).toEqual([404, 'NOT_FOUND'])
    expect(await refused('/transactions/999/unreconcile')).toEqual([404, 'NOT_FOUND'])
    expect(await refused('/transactions/x/unreconcile')).toEqual([400, 'INVALID_INPUT'])
    expect((await s.call('GET', '/transactions/999')).status).toBe(404)
    expect((await s.call('GET', '/transactions/999/options')).status).toBe(404)
    expect(all(s.db, 'SELECT * FROM journal_entries').length).toBe(before)
    expect((await s.call<BankTxList>('GET', '/transactions')).body.header.open).toBe(4)
  })

  it('withdraws the pending suggestion for a line that is explained by hand, and no other', async () => {
    const f = testDb()
    const { call } = client(f.db)
    // ten lines, so that line 1 and line 10 have keys that start alike
    importBankTransactions(f.db, Array.from({ length: 10 }, (_, i) => ({ bank_account_id: f.bank, date: '2026-11-02', amount_cents: -10_00 - i, description: `Kosten ${i}` })))
    const charges = accountId(f.db, '4580')
    const suggest = (bankTxId: number, key: string) => createProposal(f.db, {
      kind: 'bank_match', title: { nl: 'Bankkosten', en: 'Bank charges' }, engine: 'rules', dedupe_key: key,
      payload: { bank_tx_id: bankTxId, allocations: [{ type: 'account', account_id: charges, amount_cents: 10_00 + bankTxId - 1 }] },
    }).id
    const p1 = suggest(1, 'bank:1:account')
    const p10 = suggest(10, 'bank:10:account')

    expect((await call<BankTxDetail>('GET', '/transactions/1')).body.proposal).toMatchObject({ id: p1, status: 'pending', payload: { bank_tx_id: 1 } })
    const open = (await call<BankTxList>('GET', '/transactions?status=open')).body
    expect(open.rows.filter((r) => r.proposal_id != null).map((r) => [r.id, r.proposal_id])).toEqual([[10, p10], [1, p1]])

    const done = await call<BankTxDetail>('POST', '/transactions/1/reconcile', { allocations: [{ type: 'account', account_id: charges, amount_cents: 10_00 }] })
    expect([done.status, done.body.proposal]).toEqual([200, null])
    expect([getProposal(f.db, p1).status, getProposal(f.db, p10).status]).toEqual(['superseded', 'pending'])
    // the key is free again: after an undo the same suggestion can come back
    await call('POST', '/transactions/1/unreconcile')
    expect(suggest(1, 'bank:1:account')).not.toBe(p1)
  })

  it('links the bank line to a payment that was recorded by hand', async () => {
    const s = scenario()
    const manual = recordPayment(s.db, { invoice_id: s.a, date: '2026-11-01', bank_account_id: s.bank, amount_fc: 121_00 }).bank_tx_id!
    const options = (await s.call<BankTxOptions>('GET', `/transactions/${s.l1}/options`)).body
    expect(options.manual_matches.map((t) => t.id)).toEqual([manual])
    expect((await s.call<BankTxOptions>('GET', `/transactions/${s.l2}/options`)).body.manual_matches).toEqual([])

    const wrong = await s.call('POST', `/transactions/${s.l2}/link`, { manual_tx_id: manual })
    expect([wrong.status, wrong.body.error.code]).toEqual([409, 'LINK_MISMATCH'])
    expect((await s.call('POST', `/transactions/${s.l1}/link`, {})).status).toBe(400)

    const linked = await s.call<BankTxDetail>('POST', `/transactions/${s.l1}/link`, { manual_tx_id: manual })
    expect(linked.status).toBe(200)
    expect(linked.body).toMatchObject({
      transaction: { id: manual, manual: 0, status: 'reconciled', date: '2026-11-02', counterparty_name: 'Brasserie Lumiere', external_id: 'L1' },
      payments: [{ invoice_number: '2026-0001' }],
    })
    expect((await s.call('GET', `/transactions/${s.l1}`)).status).toBe(404)
    expect(verifyBooks(s.db).checks.filter((k) => !k.ok)).toEqual([])
  })
})

describe('GET /api/bank/transactions/:id/options', () => {
  it('offers the open documents of the right direction, the most likely first, with the reasons', async () => {
    const s = scenario()
    const options = async (id: number) => (await s.call<BankTxOptions>('GET', `/transactions/${id}/options`)).body
    const ranked = (o: BankTxOptions) => o.invoices.map((i) => [i.invoice_id, i.reasons.map((r) => r.code)])

    // same amount twice: the payer decides
    const o1 = await options(s.l1)
    expect(o1.transaction).toMatchObject({ id: s.l1, amount_cents: 121_00 })
    expect(ranked(o1)).toEqual([[s.c, ['amount', 'iban', 'name']], [s.a, ['amount']], [s.b, []]])
    expect(o1.invoices[0]).toMatchObject({
      kind: 'sale', credit_note: false, number: '2026-0003', contact_id: s.customerEu, contact_name: 'Brasserie Lumière BV',
      currency: 'EUR', open_fc: 121_00, open_cents: 121_00, due_date: '2026-11-19',
      reasons: [{ code: 'amount', text: { nl: expect.any(String), en: expect.any(String) } }, { code: 'iban' }, { code: 'name' }],
    })

    // the invoice number in the text wins from the amount that happens to fit another invoice
    expect(ranked(await options(s.l2))).toEqual([[s.a, ['number']], [s.b, ['amount']], [s.c, []]])

    // money out: only what is to be paid; the supplier's own reference and a name the bank cut short count
    expect(ranked(await options(s.l4))).toEqual([[s.d, ['number', 'amount', 'name']]])
    expect(ranked(await options(s.l3))).toEqual([[s.d, []]])

    // a credit note is settled by money the other way
    const credit = postInvoice(s.db, createInvoice(s.db, {
      kind: 'purchase', contact_id: s.supplierNl, issue_date: '2026-10-25', external_ref: 'VD-C-9',
      lines: [{ description: 'Terug', qty_milli: -1000, unit_price_fc: 50_00, tax_code_id: taxCodeId(s.db, 'NL-P-9'), account_id: accountId(s.db, '4599') }],
    }).invoice.id).invoice.id
    const o2 = await options(s.l2)
    expect(o2.invoices.find((i) => i.invoice_id === credit)).toMatchObject({ kind: 'purchase', credit_note: true, open_fc: 54_50, open_cents: 54_50, reasons: [] })
    expect((await options(s.l4)).invoices.map((i) => i.invoice_id)).toEqual([s.d])

    // a part payment leaves the rest on offer; an account number that paid this customer before is known from then on
    importBankTransactions(s.db, [
      { bank_account_id: s.bank, date: '2026-11-06', amount_cents: 42_00, counterparty_iban: 'NL13BANK0999000111', description: 'deel', external_id: 'L5' },
      { bank_account_id: s.bank, date: '2026-11-07', amount_cents: 77_00, counterparty_iban: 'NL13BANK0999000111', description: 'rest', external_id: 'L6' },
    ])
    const [l5, l6] = [s.l4 + 1, s.l4 + 2]
    expect((await options(l6)).invoices.every((i) => i.reasons.length === 0)).toBe(true)
    expect((await s.call('POST', `/transactions/${l5}/reconcile`, { allocations: [{ type: 'invoice', invoice_id: s.b, amount_cents: 42_00 }] })).status).toBe(200)
    const o6 = await options(l6)
    expect(ranked(o6).slice(0, 3)).toEqual([[s.a, ['iban']], [s.b, ['iban']], [s.c, []]]) // a is due first
    expect(o6.invoices[1]).toMatchObject({ invoice_id: s.b, open_fc: 200_00, open_cents: 200_00 })
  })

  it('lists the accounts and tax codes a loose amount can be booked on: no control accounts, and every choice is accepted', async () => {
    const s = scenario()
    const o = (await s.call<BankTxOptions>('GET', `/transactions/${s.l3}/options`)).body
    const codes = o.accounts.map((a) => a.code)
    expect(codes).toEqual(expect.arrayContaining(['4580', '4599', '8100']))
    for (const control of ['1100', '1300', '1600', '3000']) expect(codes, control).not.toContain(control)
    expect(o.tax_codes.map((k) => k.code)).toEqual(expect.arrayContaining(['NL-P-21', 'NL-P-9', 'NL-P-0', 'NL-S-21', 'NL-P-EU-S']))
    expect(o.tax_codes.every((k) => k.active)).toBe(true)

    const undo = new Error('undo')
    const refusals: string[] = []
    const attempt = (label: string, bankTxId: number, amount: number, account_id: number, tax_code_id?: number) => {
      try {
        tx(s.db, () => {
          reconcile(s.db, { bank_tx_id: bankTxId, allocations: [{ type: 'account', account_id, amount_cents: amount, tax_code_id }] })
          throw undo
        })
      } catch (e) {
        if (e !== undo) refusals.push(`${label}: ${(e as Error).message}`)
      }
    }
    for (const a of o.accounts) attempt(a.code, s.l3, 9_95, a.id)
    for (const k of o.tax_codes) {
      attempt(`${k.code} out`, s.l3, 9_95, accountId(s.db, '4599'), k.id)
      attempt(`${k.code} in`, s.l2, 242_00, accountId(s.db, '8100'), k.id)
    }
    expect(refusals).toEqual([])
  })
})
