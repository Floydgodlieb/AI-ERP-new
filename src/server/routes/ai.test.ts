import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { formatMoney } from '../../shared/money'
import type { InvoiceProposalPayload } from '../../shared/types'
import { INVOICES } from '../ai/fixtures'
import { documentQueueIdle, ingestDocument } from '../ai/pipeline'
import { writeTextPdf } from '../ai/textpdf'
import { createApp } from '../app'
import { importBankTransactions } from '../core/bank'
import { computeTotals, createInvoice, getInvoice, postInvoice } from '../core/documents'
import { createProposal } from '../core/proposals'
import { all, get, run, setSetting, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import type { ApproveAllResult, CommandResponse, DocumentDetail, DocumentView, ProposalView, UploadedDocument } from './ai'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HOST = { host: 'localhost', 'x-helder': '1' }
const eur = (cents: number, locale: 'nl-NL' | 'en-GB' = 'nl-NL') => formatMoney(cents, 'EUR', locale)
const count = (db: DB, table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((t) => [t.name, count(db, t.name)]))
const text = (content: string, name: string, type = 'text/plain') => new File([content], name, { type })

/** The test company with the model switched off, so the queue reads by rules and never calls a daemon. */
function setup() {
  const f = testDb()
  setSetting(f.db, 'ai', { enabled: false, base_url: 'http://127.0.0.1:9', model: null, timeout_ms: 0 })
  const app = createApp({ db: f.db })
  const call = async <T = any>(method: string, path: string, body?: unknown, headers: Record<string, string> = HOST) => {
    const res = await app.request(`/api/ai${path}`, {
      method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json()) as T }
  }
  /** Drop files and wait until the queue has read them. */
  const upload = async (...files: File[]) => {
    const form = new FormData()
    for (const file of files) form.append('files', file)
    const res = await app.request('/api/ai/documents', { method: 'POST', headers: HOST, body: form })
    const out = { status: res.status, body: (await res.json()) as UploadedDocument[] & { error?: { code: string } } }
    await documentQueueIdle(f.db)
    return out
  }
  const file = (id: number | string, query = '') => app.request(`/api/ai/documents/${id}/file${query}`, { headers: HOST })
  return { ...f, app, call, upload, file }
}

// A bill from the test company's own supplier (testing.ts: supplierNl) for two of its stock products.
const BILL = `Branderij Van Dijk B.V.
Havenstraat 5, 1506 PJ Zaandam
KvK 85998877 | BTW NL859988776B01
IBAN NL94 BANK 0502 0304 05

FACTUUR
Factuurnummer: VD-2026-0412
Factuurdatum: 10-11-2026
Vervaldatum: 10-12-2026

Aan: Noordkade Koffie B.V., Noordkade 12, 1013 AB Amsterdam

Omschrijving                    Aantal    Prijs     BTW    Bedrag
Espressobonen 1 kg                 40    € 14,00     9%   €   560,00
Decafbonen 1 kg                    10    € 15,50     9%   €   155,00

Subtotaal excl. BTW                                       €   715,00
BTW 9% over € 715,00                                      €    64,35
Totaal te betalen                                         €   779,35
`
const LETTER = 'Beste relatie,\n\nPer 1 januari verhuizen wij naar een nieuw adres.\n\nMet vriendelijke groet,\nDe directie'
const UNKNOWN_SUPPLIER = INVOICES[0] // Groothandel De Linde B.V.: not a contact of the test company
const ORDER = [
  'From: =?UTF-8?Q?Caf=C3=A9_De_Gouden_Lepel?= <inkoop@goudenlepel.example>', 'Subject: Bestelling', 'Date: Thu, 12 Nov 2026 10:00:00 +0100',
  'Content-Type: text/plain; charset="UTF-8"', '', 'Graag bestellen wij:', '', '- 10 x Espressobonen 1 kg', '- 2 x Koffiemolen', '', 'Groet,', 'Eva',
].join('\r\n')

describe('/api/ai/documents', () => {
  it('stores what is dropped, answers at once and reads it in the background', async () => {
    const s = setup()
    const form = new FormData()
    form.append('files', text(BILL, 'factuur.txt'))
    form.append('files', text(LETTER, 'C:\\Users\\eva\\brief.txt'))
    const res = await s.app.request('/api/ai/documents', { method: 'POST', headers: HOST, body: form })
    expect(res.status).toBe(201)
    const uploaded = (await res.json()) as UploadedDocument[]
    // nothing has been read yet: the rows say where they are in line
    expect(uploaded).toMatchObject([
      { id: 1, filename: 'factuur.txt', mime: 'text/plain', size: new TextEncoder().encode(BILL).length, status: 'new', kind: 'unknown', existing: false, proposal_id: null, note: null, progress: { state: 'queued', ahead: 0 } },
      { id: 2, filename: 'brief.txt', status: 'new', existing: false, progress: { state: 'queued', ahead: 1, text: { nl: 'Wacht op verwerking (1 ervoor)' } } },
    ])
    for (const key of ['text', 'path', 'error']) expect(uploaded[0]).not.toHaveProperty(key)

    await documentQueueIdle(s.db)
    expect((await s.call('GET', '/status')).body.queue).toBe(0)
    const list = await s.call<DocumentView[]>('GET', '/documents')
    expect(list.body).toMatchObject([ // newest first
      { id: 2, status: 'processed', kind: 'other', proposal_id: null, progress: { state: 'done' }, note: { en: expect.stringContaining('neither an invoice nor an order') } },
      { id: 1, status: 'processed', kind: 'purchase_invoice', proposal_id: 1, progress: { state: 'done' }, note: null },
    ])
    expect((await s.call('GET', '/documents?status=failed')).body).toEqual([])
    expect((await s.call('GET', '/documents?status=processed')).body).toHaveLength(2)
    expect((await s.call('GET', '/documents?status=')).body).toHaveLength(2)
    expect((await s.call('GET', '/documents?status=gelezen')).status).toBe(400)

    const detail = await s.call<DocumentDetail>('GET', '/documents/1')
    expect(detail.body).toMatchObject({ id: 1, filename: 'factuur.txt', proposal_id: 1, progress: { state: 'done', text: { nl: 'Klaar', en: 'Done' } }, text: BILL })
    expect((await s.call('GET', '/documents/99')).body.error.code).toBe('NOT_FOUND')
    expect((await s.call('GET', '/documents/abc')).status).toBe(400)
  })

  it('returns the first document when the same file is dropped again, and retries one that failed', async () => {
    const s = setup()
    const first = await s.upload(text(BILL, 'factuur.txt'))
    const again = await s.upload(text(BILL, 'factuur (1).txt'))
    expect(again.status).toBe(201)
    expect(again.body).toMatchObject([{ id: first.body[0].id, filename: 'factuur.txt', existing: true, status: 'processed', proposal_id: 1 }])
    expect([count(s.db, 'documents'), count(s.db, 'proposals')]).toEqual([1, 1])

    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3])], 'bon.png', { type: 'image/png' })
    await s.upload(photo)
    expect((await s.call<DocumentView>('GET', '/documents/2')).body).toMatchObject({ status: 'failed', note: { nl: "Om foto's en scans te lezen is een lokaal vision-model nodig." }, progress: { state: 'failed' } })
    expect((await s.upload(photo)).body).toMatchObject([{ id: 2, existing: true, status: 'new' }]) // back in line
    expect((await s.call<DocumentView>('GET', '/documents/2')).body.status).toBe('failed') // and read again, with the same outcome
  })

  it('refuses a request without files, with an empty or oversized file, or from another site - and then stores nothing', async () => {
    const s = setup()
    expect(await s.call('POST', '/documents', { filename: 'x' })).toMatchObject({ status: 400, body: { error: { code: 'NO_FILE' } } })
    expect(await s.upload(text(BILL, 'factuur.txt'), text('', 'leeg.txt'))).toMatchObject({ status: 400, body: { error: { code: 'FILE_EMPTY' } } })
    expect(await s.upload(text(BILL, 'factuur.txt'), new File([new Uint8Array(15 * 1024 * 1024 + 1)], 'groot.pdf'))).toMatchObject({ status: 400, body: { error: { code: 'FILE_TOO_LARGE' } } })
    // the whole request is weighed before it is read
    const form = new FormData()
    form.append('files', text(BILL, 'factuur.txt'))
    const huge = await s.app.request('/api/ai/documents', { method: 'POST', headers: { ...HOST, 'content-length': String(121 * 1024 * 1024) }, body: form })
    expect([huge.status, (await huge.json()).error.code]).toEqual([400, 'FILE_TOO_LARGE'])

    const foreign = await s.app.request('/api/ai/documents', { method: 'POST', headers: { host: 'localhost' }, body: form })
    expect(foreign.status).toBe(403)
    expect(count(s.db, 'documents')).toBe(0)
  })

  it('serves the original bytes for viewing, and only PDFs and images as what they are', async () => {
    const s = setup()
    const pdf = new Uint8Array(writeTextPdf(['Factuur 1']))
    const served = async (file: File) => {
      const [{ id }] = (await s.upload(file)).body
      const res = await s.file(id)
      expect(res.status).toBe(200)
      expect(res.headers.get('x-content-type-options')).toBe('nosniff')
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array(await file.arrayBuffer()))
      return [res.headers.get('content-type'), res.headers.get('content-disposition')]
    }
    expect(await served(new File([pdf], 'factuur.pdf', { type: 'application/pdf' }))).toEqual(['application/pdf', `inline; filename="factuur.pdf"; filename*=UTF-8''factuur.pdf`])
    expect((await served(new File([pdf, ' '], 'scan.PDF', { type: 'application/octet-stream' })))[0]).toBe('application/pdf') // by its extension
    expect((await served(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9])], 'bon.png', { type: 'image/png' })))[0]).toBe('image/png')
    // anything a browser could run is plain text: a page, a drawing with script, XML, an e-mail with an HTML part
    const PLAIN = 'text/plain; charset=utf-8'
    expect((await served(text('<script>alert(1)</script>', 'pagina.html', 'text/html')))[0]).toBe(PLAIN)
    expect((await served(text('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', 'logo.svg', 'image/svg+xml')))[0]).toBe(PLAIN)
    expect((await served(text('<?xml version="1.0"?><Invoice/>', 'factuur.xml', 'application/xml')))[0]).toBe(PLAIN)
    expect((await served(text(ORDER, 'bestelling.eml', 'message/rfc822')))[0]).toBe(PLAIN)
    expect((await served(text('<html><script>alert(2)</script></html>', 'nep.pdf.html', 'application/xhtml+xml')))[0]).toBe(PLAIN)
    // a name with quotes and accents stays one header value
    expect(await served(text('x', 'Factuur "één" (2).txt'))).toEqual([PLAIN, `inline; filename="Factuur __n (2).txt"; filename*=UTF-8''Factuur%20%C3%A9%C3%A9n%20%282%29.txt`])
  })

  it('cannot be made to read another path', async () => {
    const s = setup()
    await s.upload(text(BILL, '..\\..\\package.json'))
    expect((await s.call<DocumentView>('GET', '/documents/1')).body.filename).toBe('package.json') // only a name to show
    expect(await (await s.file(1, '?path=../../package.json&file=C:/Windows/win.ini')).text()).toBe(BILL)
    for (const id of ['..%2F..%2Fpackage.json', '..', '1%2F..%2F..', '1;2', '%2e%2e', '0', '-1']) expect((await s.file(id)).status, id).not.toBe(200)

    // even a row that was tampered with: the stored name is the file's own sha256 or nothing
    for (const path of ['../../package.json', 'package.json', 'C:\\Windows\\win.ini', '/etc/passwd', `${'a'.repeat(64)}/../x`]) {
      run(s.db, 'UPDATE documents SET path = ? WHERE id = 1', path)
      const res = await s.file(1)
      expect([res.status, (await res.json()).error.code], path).toEqual([404, 'NOT_FOUND'])
    }
    // and a tampered name cannot add a header
    const { document } = ingestDocument(s.db, { filename: 'b.txt', mime: 'text/plain', bytes: new TextEncoder().encode('b') })
    run(s.db, 'UPDATE documents SET filename = ? WHERE id = ?', 'x"\r\nSet-Cookie: a=b\r\n\r\n<script>', document.id)
    const res = await s.file(document.id)
    expect([res.status, res.headers.get('set-cookie'), await res.text()]).toEqual([200, null, 'b'])
    expect(res.headers.get('content-disposition')).toBe(`inline; filename="x___Set-Cookie: a=b____<script>"; filename*=UTF-8''x%22%0D%0ASet-Cookie%3A%20a%3Db%0D%0A%0D%0A%3Cscript%3E`)
  })
})

describe('/api/ai/proposals', () => {
  it('lists proposals ready to show: names, totals by the core, certainty, evidence and the consequence of approving', async () => {
    const s = setup()
    await s.upload(text(BILL, 'factuur.txt'), text(UNKNOWN_SUPPLIER.text, 'de-linde.txt'))
    const before = rowCounts(s.db)
    const list = await s.call<ProposalView[]>('GET', '/proposals?status=pending&kind=bill')
    expect(list.status).toBe(200)
    expect(list.body.map((p) => p.id)).toEqual([2, 1]) // newest first
    const [unknown, known] = list.body
    const stock = get<{ name_nl: string; name_en: string }>(s.db, "SELECT name_nl, name_en FROM accounts WHERE code = '3000'")!

    expect(known).toMatchObject({
      id: 1, kind: 'bill', status: 'pending', certainty: 'sure', confidence: 95, engine: 'rules', result: null,
      title: { nl: 'Inkoopfactuur VD-2026-0412 van Branderij Van Dijk B.V.', en: 'Bill VD-2026-0412 from Branderij Van Dijk B.V.' },
      document: { id: 1, filename: 'factuur.txt', mime: 'text/plain' },
      display: {
        type: 'invoice', contact: { id: s.supplierNl, name: 'Branderij Van Dijk B.V.', is_new: false }, currency: 'EUR',
        issue_date: '2026-11-10', due_date: '2026-12-10', external_ref: 'VD-2026-0412', problem: null,
        lines: [
          { description: 'Espressobonen 1 kg', qty_milli: 40_000, unit_price_fc: 14_00, discount_bp: 0, net_fc: 560_00, item: { id: s.espresso, sku: 'ESP-1KG', name_en: 'Espresso beans 1 kg' }, account: { code: '3000', ...stock }, tax_code: { code: 'NL-P-9', rate_bp: 900 } },
          { description: 'Decafbonen 1 kg', qty_milli: 10_000, unit_price_fc: 15_50, net_fc: 155_00, item: { sku: 'DEC-1KG' }, account: { code: '3000' }, tax_code: { code: 'NL-P-9' } },
        ],
        tax_lines: [{ code: 'NL-P-9', rate_bp: 900, base_fc: 715_00, tax_fc: 64_35, name_nl: expect.any(String), name_en: expect.any(String) }],
        net_fc: 715_00, tax_fc: 64_35, gross_fc: 779_35,
      },
      consequence: {
        nl: `Maak een concept-inkoopfactuur van ${eur(779_35)} (${eur(64_35)} btw) van Branderij Van Dijk B.V. op 3000 ${stock.name_nl}. Er wordt nog niets geboekt.`,
        en: `Create a draft bill of ${eur(779_35, 'en-GB')} (${eur(64_35, 'en-GB')} VAT) from Branderij Van Dijk B.V. on 3000 ${stock.name_en}. Nothing is posted yet.`,
      },
    })
    expect(known.evidence.map((e) => e.text.en)).toContain('Supplier recognised by VAT number: Branderij Van Dijk B.V.')
    // the totals shown are the ones the core computes for this payload
    const { net_fc, tax_fc, gross_fc } = computeTotals(s.db, (known.payload as InvoiceProposalPayload).invoice as Parameters<typeof computeTotals>[1])
    expect(known.display).toMatchObject({ net_fc, tax_fc, gross_fc })

    const t = UNKNOWN_SUPPLIER.truth
    expect(unknown).toMatchObject({
      id: 2, certainty: 'check', document: { id: 2, filename: 'de-linde.txt' },
      display: { contact: { id: null, name: 'Groothandel De Linde B.V.', is_new: true }, net_fc: t.net_cents, tax_fc: t.vat_cents, gross_fc: t.gross_cents, problem: null },
      consequence: { nl: `Maak een concept-inkoopfactuur van ${eur(t.gross_cents!)} (${eur(t.vat_cents!)} btw) van Groothandel De Linde B.V. op 4599 Overige kosten. Groothandel De Linde B.V. komt bij je contacten. Er wordt nog niets geboekt.` },
    })
    expect(unknown.evidence.some((e) => e.kind === 'warning' && e.field === 'new_contact')).toBe(true)

    expect((await s.call('GET', '/proposals?kind=invoice')).body).toEqual([])
    expect((await s.call('GET', '/proposals?status=approved')).body).toEqual([])
    expect((await s.call('GET', '/proposals?status=&kind=')).body).toHaveLength(2)
    expect((await s.call('GET', '/proposals?kind=iets')).status).toBe(400)
    expect((await s.call('GET', '/proposals/1')).body).toEqual(known)
    expect((await s.call('GET', '/proposals/99')).body.error.code).toBe('NOT_FOUND')
    expect(rowCounts(s.db)).toEqual(before) // reading writes nothing
  })

  it('approves into a draft and says where it is; a second approval is refused', async () => {
    const s = setup()
    await s.upload(text(BILL, 'factuur.txt'))
    expect((await s.call('POST', '/proposals/1/approve', undefined, { host: 'localhost' })).status).toBe(403) // not from another site
    const approved = await s.call<ProposalView>('POST', '/proposals/1/approve')
    expect(approved.status).toBe(200)
    const id = approved.body.result!.id!
    expect(approved.body).toMatchObject({ id: 1, status: 'approved', result_type: 'invoice', result: { type: 'invoice', id, href: `/purchases/${id}`, label: { nl: 'Inkoopfactuur', en: 'Bill' } } })
    const { invoice } = getInvoice(s.db, id)
    expect(invoice).toMatchObject({ kind: 'purchase', status: 'draft', number: null, origin: 'ai_approved', document_id: 1, contact_id: s.supplierNl, net_fc: 715_00, tax_fc: 64_35, gross_fc: 779_35 })
    expect(count(s.db, 'journal_entries')).toBe(0) // posting is a separate step by a person

    expect(await s.call('POST', '/proposals/1/approve')).toMatchObject({ status: 409, body: { error: { code: 'PROPOSAL_DECIDED' } } })
    expect(await s.call('POST', '/proposals/1/reject')).toMatchObject({ status: 409, body: { error: { code: 'PROPOSAL_DECIDED' } } })
    expect(await s.call('POST', '/proposals/99/approve')).toMatchObject({ status: 404 })
    expect(count(s.db, 'invoices')).toBe(1)
    expect((await s.call<ProposalView[]>('GET', '/proposals?status=approved')).body).toMatchObject([{ id: 1, result: { href: `/purchases/${id}` } }])
  })

  it('creates the unknown supplier when its bill is approved', async () => {
    const s = setup()
    await s.upload(text(UNKNOWN_SUPPLIER.text, 'de-linde.txt'))
    const { body } = await s.call<ProposalView>('POST', '/proposals/1/approve', {})
    const { invoice, contact } = getInvoice(s.db, body.result!.id!)
    expect(contact).toMatchObject({ kind: 'supplier', name: 'Groothandel De Linde B.V.', iban: 'NL91ABNA0417164300', city: 'Utrecht' })
    expect(invoice).toMatchObject({ status: 'draft', gross_fc: UNKNOWN_SUPPLIER.truth.gross_cents })
    expect(count(s.db, 'contacts')).toBe(5)
    expect(body.display).toMatchObject({ contact: { name: 'Groothandel De Linde B.V.' } })
  })

  it('takes an edited payload through the same checks, and never approves the unedited one by accident', async () => {
    const s = setup()
    await s.upload(text(BILL, 'factuur.txt'))
    const payload = (await s.call<ProposalView>('GET', '/proposals/1')).body.payload as InvoiceProposalPayload
    const refused = async (body: unknown, code: string) => {
      expect(await s.call('POST', '/proposals/1/approve', body), code).toMatchObject({ status: 400, body: { error: { code } } })
      expect([(await s.call<ProposalView>('GET', '/proposals/1')).body.status, count(s.db, 'invoices')]).toEqual(['pending', 0])
    }
    await refused('{"payload": ', 'INVALID_INPUT') // cut-off JSON
    await refused(payload, 'INVALID_INPUT') // the payload at the top level
    await refused({ payload: { ...payload, invoice: { ...payload.invoice, gross_fc: 1 } } }, 'UNKNOWN_FIELD') // totals are never input
    await refused({ payload: { ...payload, invoice: { ...payload.invoice, kind: 'sale' } } }, 'PROPOSAL_KIND_MISMATCH')
    await refused({ payload: { ...payload, invoice: { ...payload.invoice, lines: [] } } }, 'INVALID_INPUT')

    const half = { ...payload, invoice: { ...payload.invoice, lines: [{ ...payload.invoice.lines[0], qty_milli: 20_000 }] } }
    const approved = await s.call<ProposalView>('POST', '/proposals/1/approve', { payload: half })
    expect(approved.body).toMatchObject({ status: 'approved', display: { net_fc: 280_00, gross_fc: 305_20 } })
    expect(getInvoice(s.db, approved.body.result!.id!).invoice).toMatchObject({ status: 'draft', net_fc: 280_00, tax_fc: 25_20, gross_fc: 305_20 })
  })

  it('rejects, after which nothing can be approved', async () => {
    const s = setup()
    await s.upload(text(BILL, 'factuur.txt'))
    expect((await s.call<ProposalView>('POST', '/proposals/1/reject')).body).toMatchObject({ id: 1, status: 'rejected', result: null })
    expect(await s.call('POST', '/proposals/1/approve')).toMatchObject({ status: 409, body: { error: { code: 'PROPOSAL_DECIDED' } } })
    expect(count(s.db, 'invoices')).toBe(0)
    expect((await s.call<DocumentView>('GET', '/documents/1')).body.proposal_id).toBe(1)
    expect((await s.call('GET', '/proposals?status=pending')).body).toEqual([])
  })

  it('approve-all takes only what passed every check, and reports what it left', async () => {
    const s = setup()
    await s.upload(text(BILL, 'factuur.txt'), text(UNKNOWN_SUPPLIER.text, 'de-linde.txt'), text(ORDER, 'bestelling.eml', 'message/rfc822'))
    expect((await s.call<ProposalView[]>('GET', '/proposals')).body.map((p) => [p.id, p.kind, p.certainty])).toEqual([[3, 'invoice', 'sure'], [2, 'bill', 'check'], [1, 'bill', 'sure']])
    expect((await s.call('POST', '/proposals/approve-all', { soort: 'bill' })).status).toBe(400)

    const orders = await s.call<ApproveAllResult>('POST', '/proposals/approve-all', { kind: 'invoice' })
    expect(orders.body).toMatchObject({ approved: [{ id: 3, status: 'approved', result: { type: 'invoice', label: { nl: 'Verkoopfactuur' } } }], skipped: [] })
    const sale = getInvoice(s.db, orders.body.approved[0].result!.id!).invoice
    expect(orders.body.approved[0].result!.href).toBe(`/sales/${sale.id}`)
    expect(sale).toMatchObject({ kind: 'sale', status: 'draft', contact_id: s.customerNl, net_fc: 245_00 + 698_00 })

    // a proposal at the highest certainty that the core refuses stays pending, with the core's reason
    setSetting(s.db, 'lock_date', '2026-10-31')
    createProposal(s.db, {
      kind: 'journal', title: { nl: 'Correctie oktober', en: 'October correction' }, engine: 'autopilot', confidence: 95,
      payload: { date: '2026-10-15', description: 'Correctie', lines: [{ account_id: accountId(s.db, '4599'), debit_cents: 100_00 }, { account_id: accountId(s.db, '4300'), credit_cents: 100_00 }] },
    })
    const rest = await s.call<ApproveAllResult>('POST', '/proposals/approve-all')
    expect(rest.status).toBe(200)
    expect(rest.body.approved.map((p) => p.id)).toEqual([1])
    expect(rest.body.skipped).toEqual([
      { id: 2, title: { nl: 'Inkoopfactuur 2026-10417 van Groothandel De Linde B.V.', en: 'Bill 2026-10417 from Groothandel De Linde B.V.' }, reason: { nl: 'Vraagt eerst om een blik van jou', en: 'Needs a look from you first' } },
      { id: 4, title: { nl: 'Correctie oktober', en: 'October correction' }, reason: { nl: 'Deze datum valt in een afgesloten periode', en: expect.any(String) } },
    ])
    expect((await s.call<ProposalView[]>('GET', '/proposals?status=pending')).body.map((p) => p.id)).toEqual([4, 2])
    expect([count(s.db, 'invoices'), count(s.db, 'journal_entries')]).toEqual([2, 0])
    expect((await s.call<ApproveAllResult>('POST', '/proposals/approve-all', {})).body.approved).toEqual([]) // nothing is approved twice
  })

  it('shows and approves the other kinds of proposal with their own sentence and link', async () => {
    const s = setup()
    const { invoice: draft } = createInvoice(s.db, { kind: 'sale', contact_id: s.customerNl, issue_date: '2026-11-02', lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(s.db, 'NL-S-21') }] })
    const sold = postInvoice(s.db, draft.id).invoice
    importBankTransactions(s.db, [
      { bank_account_id: s.bank, date: '2026-11-12', amount_cents: 121_00, counterparty_name: 'Café De Gouden Lepel', description: `Factuur ${sold.number}` },
      { bank_account_id: s.bank, date: '2026-11-13', amount_cents: 121_00, counterparty_name: 'Iemand anders', description: 'Storting' },
    ])
    const match = { bank_tx_id: 1, allocations: [{ type: 'invoice', invoice_id: sold.id, amount_cents: 121_00 }] }
    const make = (kind: 'bank_match' | 'purchase_order' | 'journal' | 'contact' | 'reminder', payload: unknown) =>
      createProposal(s.db, { kind, title: { nl: `Voorstel ${kind}`, en: `Proposal ${kind}` }, engine: 'autopilot', confidence: 60, payload }).id
    const ids = {
      bank_match: make('bank_match', match),
      purchase_order: make('purchase_order', { supplier_id: s.supplierNl, order_date: '2026-11-16', lines: [{ item_id: s.espresso, qty_milli: 50_000 }] }),
      journal: make('journal', { date: '2026-11-10', description: 'Correctie vracht', lines: [{ account_id: accountId(s.db, '4599'), debit_cents: 100_00 }, { account_id: accountId(s.db, '4300'), credit_cents: 100_00 }] }),
      contact: make('contact', { kind: 'customer', name: 'Bakkerij Zonnebloem' }),
      reminder: make('reminder', { contact_id: s.customerNl, invoice_ids: [sold.id], subject: { nl: 'Herinnering', en: 'Reminder' }, body: { nl: 'Beste', en: 'Dear' } }),
    }
    const shown = Object.fromEntries((await s.call<ProposalView[]>('GET', '/proposals?status=pending')).body.map((p) => [p.kind, p]))
    expect(shown.bank_match).toMatchObject({
      certainty: 'check', document: null,
      display: { type: 'bank_match', bank_tx: { id: 1, date: '2026-11-12', amount_cents: 121_00 }, allocations: [{ amount_cents: 121_00, invoice: { id: sold.id, number: sold.number, contact_name: 'Café De Gouden Lepel' }, account: null }] },
      consequence: { nl: `Boek de bankregel van 12 nov 2026 (${eur(121_00)}) op factuur ${sold.number} van Café De Gouden Lepel.` },
    })
    expect(shown.purchase_order).toMatchObject({
      display: { type: 'purchase_order', supplier: { id: s.supplierNl, name: 'Branderij Van Dijk B.V.' }, lines: [{ item: { sku: 'ESP-1KG' }, qty_milli: 50_000, unit_price_fc: 14_00, net_fc: 700_00 }], total_fc: 700_00 },
      consequence: { nl: `Maak een conceptbestelling van ${eur(700_00)} bij Branderij Van Dijk B.V. Er wordt nog niets besteld.` },
    })
    expect(shown.journal).toMatchObject({
      display: { type: 'journal', date: '2026-11-10', lines: [{ account: { code: '4599' }, debit_cents: 100_00 }, { account: { code: '4300' }, credit_cents: 100_00 }], total_cents: 100_00 },
      consequence: { nl: `Boek direct ${eur(100_00)} op 2026-11-10: Correctie vracht.`, en: `Post ${eur(100_00, 'en-GB')} on 2026-11-10 right away: Correctie vracht.` },
    })
    expect(shown.contact).toMatchObject({ display: { type: 'contact', name: 'Bakkerij Zonnebloem' }, consequence: { nl: 'Voeg Bakkerij Zonnebloem toe aan je contacten.', en: 'Add Bakkerij Zonnebloem to your contacts.' } })
    expect(shown.reminder).toMatchObject({
      display: { type: 'reminder', contact: { id: s.customerNl, name: 'Café De Gouden Lepel' }, invoices: [{ id: sold.id, number: sold.number }] },
      consequence: { nl: 'Leg vast dat Café De Gouden Lepel is herinnerd aan 1 factuur. Helder verstuurt zelf geen e-mail.' },
    })

    // an edited bank match must stay with its own bank line
    expect(await s.call('POST', `/proposals/${ids.bank_match}/approve`, { payload: { ...match, bank_tx_id: 2 } })).toMatchObject({ status: 400, body: { error: { code: 'PROPOSAL_MISMATCH' } } })
    const result = async (id: number) => (await s.call<ProposalView>('POST', `/proposals/${id}/approve`, {})).body.result
    expect(await result(ids.bank_match)).toEqual({ type: 'bank_transaction', id: 1, href: '/bank?tx=1', label: { nl: 'Bankregel', en: 'Bank line' } })
    expect(await result(ids.purchase_order)).toMatchObject({ type: 'purchase_order', href: '/purchases?tab=orders' })
    expect(await result(ids.journal)).toMatchObject({ type: 'journal_entry', href: expect.stringMatching(/^\/books\?entry=\d+$/) })
    const contact = await result(ids.contact)
    expect(contact).toMatchObject({ type: 'contact', href: `/contacts/${contact!.id}` })
    expect(await result(ids.reminder)).toEqual({ type: 'reminder', id: null, href: `/contacts/${s.customerNl}`, label: { nl: 'Herinnering', en: 'Reminder' } })
  })

  it('says why a proposal cannot be approved as it is, instead of a total', async () => {
    const s = setup()
    await s.upload(text(INVOICES.find((x) => x.name === 'en_gbp')!.text, 'invoice.txt'))
    // no contact chosen and none to create
    const id = createProposal(s.db, {
      kind: 'bill', title: { nl: 'Bon', en: 'Receipt' }, engine: 'rules', confidence: 25,
      payload: { invoice: { kind: 'purchase', contact_id: null, issue_date: '2026-11-10', lines: [{ description: 'Koffie', qty_milli: 1000, unit_price_fc: 3_50, tax_code_id: taxCodeId(s.db, 'NL-P-9') }] } },
    }).id
    const shown = (await s.call<ProposalView>('GET', `/proposals/${id}`)).body
    expect(shown).toMatchObject({
      certainty: 'unsure', display: { contact: null, gross_fc: 3_82, problem: { nl: 'kies eerst een contact' } },
      consequence: { nl: 'Dit voorstel kan zo niet worden goedgekeurd: kies eerst een contact', en: 'This proposal cannot be approved as it is: choose a contact first' },
    })
    expect(await s.call('POST', `/proposals/${id}/approve`)).toMatchObject({ status: 422, body: { error: { code: 'CONTACT_REQUIRED' } } })
    // the pound invoice shows its total (the document's own currency); approval stops at the missing exchange rate
    expect((await s.call<ProposalView>('GET', '/proposals/1')).body).toMatchObject({ display: { currency: 'GBP', gross_fc: 3102_60, contact: { is_new: true } } })
    expect(await s.call('POST', '/proposals/1/approve')).toMatchObject({ status: 422, body: { error: { code: 'FX_RATE_MISSING' } } })
    expect([count(s.db, 'invoices'), count(s.db, 'contacts')]).toEqual([0, 4])
  })
})

describe('/api/ai/status', () => {
  it('reports the engine in use and what is waiting', async () => {
    const s = setup()
    expect(await s.call('GET', '/status')).toEqual({ status: 200, body: { available: false, engine: 'rules', model: null, models: [], queue: 0 } })
  })
})

describe('/api/ai/command', () => {
  it('answers a question from the books and writes nothing', async () => {
    const s = setup()
    postInvoice(s.db, createInvoice(s.db, { kind: 'sale', contact_id: s.customerNl, issue_date: '2026-11-02',
      lines: [{ item_id: s.training, description: 'Training', qty_milli: 2_000, unit_price_fc: 85_00, tax_code_id: taxCodeId(s.db, 'NL-S-21') }] }).invoice.id)
    const before = rowCounts(s.db)
    const { status, body } = await s.call<CommandResponse>('POST', '/command', { text: 'omzet deze maand per klant' })
    expect(status).toBe(200)
    expect(body).toMatchObject({
      kind: 'answer', engine: 'rules', understood: { intent: 'query', metric: 'revenue', group_by: 'customer', period: 'this_month' },
      metric: 'revenue', value: 170_00, unit: 'cents', from: '2026-11-01', to: '2026-11-30', label: { nl: 'Omzet', en: 'Revenue' },
      rows: [{ key: String(s.customerNl), label: { nl: 'Café De Gouden Lepel' }, value: 170_00 }],
    })
    expect(rowCounts(s.db)).toEqual(before)
  })

  it('turns a command into one proposal, shown as the inbox shows it, and approval makes a draft', async () => {
    const s = setup()
    const { status, body } = await s.call<CommandResponse>('POST', '/command', { text: 'invoice Café De Gouden Lepel 2 ESP-1KG', lang: 'en' })
    expect(status).toBe(200)
    expect(body).toMatchObject({
      kind: 'draft', proposal_id: 1, href: '/inbox?proposal=1', title: { en: 'Invoice for Café De Gouden Lepel' },
      proposal: { id: 1, kind: 'invoice', status: 'pending', certainty: 'sure', display: { type: 'invoice', contact: { id: s.customerNl }, gross_fc: 53_41, lines: [{ description: 'Espresso beans 1 kg' }] } },
    })
    expect([count(s.db, 'proposals'), count(s.db, 'invoices'), count(s.db, 'journal_entries')]).toEqual([1, 0, 0])
    expect((await s.call<ProposalView>('POST', '/proposals/1/approve')).body.result).toMatchObject({ type: 'invoice', href: '/sales/1' })
    expect(get(s.db, 'SELECT status, gross_fc FROM invoices WHERE id = 1')).toEqual({ status: 'draft', gross_fc: 53_41 })
  })

  it('asks back with a pick-list, takes the pick, and refuses commitments', async () => {
    const s = setup()
    const asked = (await s.call<CommandResponse>('POST', '/command', { text: 'factuur Jansen 2 ESP-1KG' })).body
    expect(asked).toMatchObject({ kind: 'clarify', question: { nl: 'Welke klant bedoel je met "Jansen"?' } })
    const picks = asked.kind === 'clarify' ? asked.options[0].picks : {}
    expect((await s.call<CommandResponse>('POST', '/command', { text: 'factuur Jansen 2 ESP-1KG', picks })).body).toMatchObject({ kind: 'draft', proposal: { display: { contact: { id: picks.contact_id } } } })
    const before = rowCounts(s.db)
    for (const text of ['boek factuur 1', 'verstuur de factuur naar Jansen', 'betaal alle leveranciers', 'pay all suppliers'])
      expect((await s.call<CommandResponse>('POST', '/command', { text })).body, text).toMatchObject({ kind: 'refused' })
    expect(rowCounts(s.db)).toEqual(before)
  })

  it('checks its input', async () => {
    const s = setup()
    const code = async (body: unknown, headers?: Record<string, string>) => {
      const r = await s.call('POST', '/command', body, headers)
      return [r.status, r.body.error?.code]
    }
    expect(await code({})).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: '   ' })).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: 'x'.repeat(501) })).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: 'omzet', lang: 'de' })).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: 'omzet', sql: 'SELECT 1' })).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: 'omzet', picks: { contact_id: '1 OR 1=1' } })).toEqual([400, 'INVALID_INPUT'])
    expect(await code({ text: 'factuur Jansen 2 ESP-1KG', picks: { contact_id: 9999 } })).toEqual([404, 'NOT_FOUND'])
    expect(await code({ text: 'omzet' }, { host: 'localhost' })).toEqual([403, 'FORBIDDEN'])
    expect(count(s.db, 'proposals')).toBe(0)
  })
})
