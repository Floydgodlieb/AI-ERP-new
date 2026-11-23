import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../app'
import { createInvoice, postInvoice } from '../core/documents'
import { all, type DB } from '../db'
import { taxCodeId, testDb } from '../testing'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function client(db: DB, headers: Record<string, string> = HEADERS) {
  const app = createApp({ db })
  return async (method: string, path: string, body?: unknown) => {
    // '/' is the collection itself: /api/contacts
    const res = await app.request(`/api/contacts${path.replace(/^\/(?=\?|$)/, '')}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: await res.json() }
  }
}

const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((t) => [t.name, all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)[0].n]))

/** A posted sales invoice of 100.00 + 21%. */
function sale(f: ReturnType<typeof testDb>, date: string, post = true): number {
  const { invoice } = createInvoice(f.db, {
    kind: 'sale', contact_id: f.customerNl, issue_date: date,
    lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }],
  })
  return post ? postInvoice(f.db, invoice.id).invoice.id : invoice.id
}

describe('/api/contacts', () => {
  it('lists by kind, text and active, with the open amounts', async () => {
    const f = testDb()
    const call = client(f.db)
    sale(f, '2026-10-01') // due 2026-10-31: overdue
    sale(f, '2026-11-10')
    const names = async (query: string) => ((await call('GET', query)).body as { name: string }[]).map((k) => k.name)

    const everyone = await call('GET', '/')
    expect(everyone.status).toBe(200)
    expect(everyone.body.map((k: { name: string }) => k.name)).toEqual(['Branderij Van Dijk B.V.', 'Brasserie Lumière BV', 'Café De Gouden Lepel', 'Kaffeemaschinen Müller GmbH'])
    expect(everyone.body[2]).toMatchObject({ id: f.customerNl, city: 'Utrecht', receivable_cents: 242_00, overdue_receivable_cents: 121_00, payable_cents: 0, overdue_payable_cents: 0 })
    expect(everyone.body[0]).toMatchObject({ receivable_cents: 0, payable_cents: 0 })

    expect(await names('?kind=customer')).toEqual(['Brasserie Lumière BV', 'Café De Gouden Lepel'])
    expect(await names('?kind=supplier')).toEqual(['Branderij Van Dijk B.V.', 'Kaffeemaschinen Müller GmbH'])
    expect(await names('?text=UTRECHT')).toEqual(['Café De Gouden Lepel']) // city
    expect(await names('?text=de812')).toEqual(['Kaffeemaschinen Müller GmbH']) // VAT id
    expect(await names('?kind=customer&text=dijk')).toEqual([])
    expect(await names('?active=false')).toEqual([])

    expect((await call('PUT', `/${f.supplierEu}`, { active: false })).body).toMatchObject({ id: f.supplierEu, active: 0 })
    expect(await names('?active=false')).toEqual(['Kaffeemaschinen Müller GmbH'])
    expect(await names('?kind=supplier&active=true')).toEqual(['Branderij Van Dijk B.V.'])
    expect(await names('?kind=supplier')).toHaveLength(2)

    for (const bad of ['?kind=friend', '?active=yes']) expect(await call('GET', bad)).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
  })

  it('shows one contact with what is open and its last ten documents', async () => {
    const f = testDb()
    const call = client(f.db)
    sale(f, '2026-10-01')
    for (let day = 1; day <= 10; day++) sale(f, `2026-11-${String(day).padStart(2, '0')}`, day % 2 === 0)

    const { status, body } = await call('GET', `/${f.customerNl}`)
    expect(status).toBe(200)
    expect(body.contact).toMatchObject({ id: f.customerNl, name: 'Café De Gouden Lepel', payment_terms_days: 30 })
    expect(body.open).toEqual({ receivable_cents: 6 * 121_00, payable_cents: 0, overdue_receivable_cents: 121_00, overdue_payable_cents: 0 })
    expect(body.documents).toHaveLength(10) // eleven exist; drafts count
    expect(body.documents[0]).toMatchObject({ issue_date: '2026-11-10', status: 'posted', contact_name: 'Café De Gouden Lepel', open_fc: 121_00 })
    expect(body.documents[1]).toMatchObject({ issue_date: '2026-11-09', status: 'draft' })

    expect(await call('GET', '/999')).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(await call('GET', '/abc')).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
  })

  it('creates a contact with defaults and refuses bad input', async () => {
    const f = testDb()
    const call = client(f.db)
    const made = await call('POST', '/', { kind: 'customer', name: '  Lunchroom De Brug  ', iban: 'nl04 bank 0417 1643 00' })
    expect(made.status).toBe(201)
    expect(made.body).toMatchObject({ name: 'Lunchroom De Brug', iban: 'NL04BANK0417164300', country: 'NL', payment_terms_days: 30, currency: 'EUR', active: 1, vat_id: null })
    expect((await call('GET', `/${made.body.id}`)).body.contact.name).toBe('Lunchroom De Brug')

    const before = rowCounts(f.db)
    const invalid = await call('POST', '/', { kind: 'customer' })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error).toMatchObject({ code: 'INVALID_INPUT', message: { nl: 'De invoer klopt niet', en: 'The input is not valid' } })
    expect(invalid.body.error.details[0].path).toEqual(['name'])
    expect(await call('POST', '/', { kind: 'customer', name: 'X', payment_terms_days: 12.5 })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    // domain refusals keep their own code and status
    expect(await call('POST', '/', { kind: 'supplier', name: 'X', iban: 'NL00BANK0000000000' })).toMatchObject({ status: 422, body: { error: { code: 'INVALID_IBAN' } } })
    expect(await call('POST', '/', { kind: 'supplier', name: 'X', vat_id: 'NL123456789B01' })).toMatchObject({ status: 422, body: { error: { code: 'INVALID_VAT_ID' } } })
    const res = await createApp({ db: f.db }).request('/api/contacts', { method: 'POST', headers: HEADERS, body: '{not json' })
    expect(res.status).toBe(400)
    expect(rowCounts(f.db)).toEqual(before)
  })

  it('changes only the fields that are sent', async () => {
    const f = testDb()
    const call = client(f.db)
    const changed = await call('PUT', `/${f.customerEu}`, { phone: '+32 3 555 01 00', payment_terms_days: 14 })
    expect(changed.status).toBe(200)
    expect(changed.body).toMatchObject({
      id: f.customerEu, phone: '+32 3 555 01 00', payment_terms_days: 14,
      name: 'Brasserie Lumière BV', country: 'BE', vat_id: 'BE0812345603', city: 'Antwerpen', email: 'compta@lumiere.example', active: 1,
    })
    expect((await call('PUT', `/${f.customerEu}`, { email: null })).body).toMatchObject({ email: null, phone: '+32 3 555 01 00', country: 'BE' })

    const before = rowCounts(f.db)
    expect(await call('PUT', `/${f.customerEu}`, { active: 'no' })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('PUT', `/${f.customerEu}`, { name: '' })).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('PUT', `/${f.customerEu}`, [1])).toMatchObject({ status: 400, body: { error: { code: 'INVALID_INPUT' } } })
    expect(await call('PUT', `/${f.customerNl}`, { iban: 'NL00BANK0000000000' })).toMatchObject({ status: 422, body: { error: { code: 'INVALID_IBAN' } } })
    expect(await call('PUT', '/999', { name: 'X' })).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
    expect(rowCounts(f.db)).toEqual(before)
  })

  it('tells what Helder knows about a contact', async () => {
    const f = testDb()
    const call = client(f.db)
    for (const date of ['2026-08-03', '2026-09-01', '2026-10-01']) sale(f, date)
    const { status, body } = await call('GET', `/${f.customerNl}/knowledge`)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      contact_id: f.customerNl,
      sale: { account: { code: '8000', count: 3, total: 3, certainty: 'sure' }, tax_code: { code: 'NL-S-21' }, amount: { median_cents: 121_00, count: 3 }, payment: null },
      open: { receivable_cents: 363_00, overdue_receivable_cents: 363_00 },
    })
    expect(body.ibans).toHaveLength(1)
    expect(body.last_documents).toHaveLength(3)
    expect(await call('GET', '/999/knowledge')).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } })
  })

  it('reads write nothing, and a change without the X-Helder header is refused', async () => {
    const f = testDb()
    sale(f, '2026-10-01')
    const before = rowCounts(f.db)
    const call = client(f.db)
    for (const path of ['/', '/?kind=customer&text=lepel&active=true', `/${f.customerNl}`, `/${f.customerNl}/knowledge`]) expect((await call('GET', path)).status).toBe(200)

    const stranger = client(f.db, { host: 'localhost', 'content-type': 'application/json' })
    expect(await stranger('POST', '/', { kind: 'customer', name: 'Indringer' })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(await stranger('PUT', `/${f.customerNl}`, { name: 'Indringer' })).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } })
    expect(rowCounts(f.db)).toEqual(before)
  })
})
