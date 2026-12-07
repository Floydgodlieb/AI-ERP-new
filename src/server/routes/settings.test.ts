import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiSettings, CompanyProfile, Meta } from '../../shared/types'
import { createApp } from '../app'
import { initCompany } from '../core/company'
import { createInvoice, postInvoice } from '../core/documents'
import { listRates } from '../core/fx'
import { verifyBooks } from '../core/integrity'
import { postManualEntry } from '../core/ledger'
import { all, get, getSetting, openDb, resetDb, run, setSetting, type DB } from '../db'
import { AUTOPILOT_DEFAULTS } from '../insights/settings'
import { registerPack } from '../jurisdictions'
import { nl } from '../jurisdictions/nl'
import { seedDemo } from '../seed'
import { accountId, taxCodeId, TEST_COMPANY, testDb } from '../testing'
import type { AiStatusView, BankAccountView, CompanyView } from './settings'

// the demo company is another module's work: here it is a stub, so these tests see exactly what the reset leaves behind
vi.mock('../seed', () => ({ seedDemo: vi.fn() }))

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => {
  delete process.env.HELDER_TODAY
  vi.mocked(seedDemo).mockReset()
})

const HEADERS = { host: 'localhost', 'x-helder': '1', 'content-type': 'application/json' }

function client(db: DB) {
  const app = createApp({ db })
  return async <T = any>(method: string, path: string, body?: unknown) => {
    const res = await app.request(`/api/settings${path}`, { method, headers: HEADERS, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, body: (await res.json()) as T }
  }
}

const rowCounts = (db: DB): Record<string, number> => Object.fromEntries(
  all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .map((t) => [t.name, get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${t.name}`)!.n]))
const schemaOf = (db: DB) => all(db, 'SELECT type, name, sql FROM sqlite_master ORDER BY type, name')
const auditOf = (db: DB, action: string) => all<{ actor: string; detail: string }>(db, 'SELECT actor, detail FROM audit_log WHERE action = ? ORDER BY id', action)
  .map((a) => ({ actor: a.actor, detail: JSON.parse(a.detail) }))

/** A port on this machine where nothing listens. */
const closedPort = () => new Promise<number>((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address() as { port: number }
    server.close(() => done(port))
  })
})

/** Books with something in every corner: a manual entry, a posted sales invoice and a draft. */
function usedBooks() {
  const f = testDb()
  postManualEntry(f.db, { date: '2026-11-02', description: 'Kantoorartikelen', lines: [{ account_id: accountId(f.db, '4599'), debit_cents: 50_00 }, { account_id: accountId(f.db, '8100'), credit_cents: 50_00 }] })
  const sale = () => createInvoice(f.db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-11-03', lines: [{ description: 'Advies', qty_milli: 1000, unit_price_fc: 100_00, tax_code_id: taxCodeId(f.db, 'NL-S-21') }] }).invoice.id
  postInvoice(f.db, sale())
  sale()
  return f
}

// invented, but every identifier passes its check
const OWN_COMPANY: CompanyProfile = {
  name: 'Bakkerij De Zonnebloem V.O.F.', legal_form: 'vof', jurisdiction: 'NL', base_currency: 'EUR',
  company_no: '85998877', vat_id: 'NL859988776B01', iban: 'NL94BANK0502030405', email: '', phone: '',
  street: 'Dorpsstraat 1', postal_code: '3981 AA', city: 'Bunnik', country: 'NL', vat_period: 'month',
}

describe('GET /api/settings/meta', () => {
  it('has every field of Meta and stays fast when Ollama does not answer', async () => {
    const { db, bank } = testDb()
    setSetting(db, 'ai', { ...getSetting<AiSettings | null>(db, 'ai', null)!, base_url: `http://127.0.0.1:${await closedPort()}` })
    const call = client(db)
    run(db, "UPDATE accounts SET active = 0 WHERE code = '8100'")

    const started = performance.now()
    const { status, body } = await call<Meta>('GET', '/meta')
    expect(performance.now() - started).toBeLessThan(300)

    expect(status).toBe(200)
    expect(Object.keys(body).sort()).toEqual(['accounts', 'ai', 'bank_accounts', 'company', 'lock_date', 'tax_codes', 'today'])
    expect(body.company).toEqual(TEST_COMPANY)
    expect([body.today, body.lock_date]).toEqual(['2026-11-16', null])
    expect(body.accounts).toHaveLength(nl.accounts.length - 1) // only the active ones
    expect(body.accounts.find((a) => a.code === '1300')).toMatchObject({ name_nl: 'Debiteuren', type: 'asset', grp: 'receivables', role: 'ar', active: 1 })
    expect(body.accounts.some((a) => a.code === '8100')).toBe(false)
    expect(body.tax_codes.map((t) => t.code)).toEqual(nl.taxCodes.map((t) => t.code))
    expect(body.bank_accounts).toEqual([{ id: bank, name: 'Zakelijke rekening', iban: 'NL12BANK0123456789', currency: 'EUR', account_id: accountId(db, '1100') }])
    expect(body.ai).toEqual({ available: false, engine: 'rules', model: null })

    setSetting(db, 'lock_date', '2026-09-30')
    expect((await call<Meta>('GET', '/meta')).body.lock_date).toBe('2026-09-30')
  })

  it('answers on an empty database too', async () => {
    const { status, body } = await client(openDb(':memory:'))<Meta>('GET', '/meta')
    expect(status).toBe(200)
    expect(body).toEqual({ company: null, today: '2026-11-16', lock_date: null, accounts: [], tax_codes: [], bank_accounts: [], ai: { available: false, engine: 'rules', model: null } })
  })

  it('names the model Ollama will use and asks Ollama once per 30 seconds', async () => {
    const { db } = testDb()
    const call = client(db)
    const asked: string[] = []
    const ollama = createHttpServer((req, res) => {
      asked.push(req.url!)
      res.end(JSON.stringify({ models: [{ name: 'llama3.2:latest', size: 2_000_000_000, capabilities: ['completion'] }] }))
    }).listen(0, '127.0.0.1')
    await once(ollama, 'listening')
    await call('PUT', '/ai', { model: 'llama3.2', base_url: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}` })

    expect((await call<Meta>('GET', '/meta')).body.ai).toEqual({ available: true, engine: 'ollama', model: 'llama3.2:latest' })
    await call('GET', '/meta')
    expect(asked).toEqual(['/api/tags'])

    // the settings screen asks again, and meta shares that answer
    const { body } = await call<AiStatusView>('GET', '/ai/status')
    expect(body).toMatchObject({ available: true, engine: 'ollama', model: 'llama3.2:latest', enabled: true, reachable: true, vision: false, models: [{ name: 'llama3.2:latest' }] })
    await call('GET', '/meta')
    expect(asked).toHaveLength(2)

    // other settings are another question
    await call('PUT', '/ai', { enabled: false })
    expect((await call<Meta>('GET', '/meta')).body.ai).toEqual({ available: false, engine: 'rules', model: null })
    expect(asked).toHaveLength(2) // switched off: Ollama is not asked at all
    ollama.closeAllConnections()
    ollama.close()
  })
})

describe('/api/settings/company', () => {
  it('gives the company with the pick-list of its country', async () => {
    const { body } = await client(testDb().db)<CompanyView>('GET', '/company')
    expect(body).toEqual({ company: TEST_COMPANY, locked: false, pack: { code: 'NL', name: nl.name, base_currency: 'EUR', legal_forms: nl.legalForms } })
    expect((await client(openDb(':memory:'))<CompanyView>('GET', '/company')).body).toMatchObject({ company: null, locked: false, pack: { code: 'NL' } })
  })

  it('refuses identifiers that fail their check and input of the wrong shape, and stores nothing', async () => {
    const { db } = testDb()
    const call = client(db)
    const put = async (patch: object) => {
      const { status, body } = await call('PUT', '/company', { ...TEST_COMPANY, ...patch })
      return [status, body.error?.code, body.error?.details?.field]
    }
    expect(await put({ company_no: '1234567' })).toEqual([422, 'INVALID_COMPANY_NO', 'company_no'])
    expect(await put({ vat_id: 'NL812345679B01' })).toEqual([422, 'INVALID_VAT_ID', 'vat_id'])
    expect(await put({ iban: 'NL13BANK0123456789' })).toEqual([422, 'INVALID_IBAN', 'iban'])
    expect(await put({ legal_form: 'gmbh' })).toEqual([422, 'INVALID_COMPANY', 'legal_form'])
    expect(await put({ base_currency: 'USD' })).toEqual([422, 'INVALID_COMPANY', 'legal_form'])
    expect((await put({ jurisdiction: 'XX' })).slice(0, 2)).toEqual([422, 'UNKNOWN_JURISDICTION'])
    for (const bad of [{ name: ' ' }, { street: '' }, { vat_period: 'week' }, { email: 'geen adres' }, { country: 'Nederland' }, { owner: 'x' }, { name: undefined }])
      expect((await put(bad)).slice(0, 2), JSON.stringify(bad)).toEqual([400, 'INVALID_INPUT'])
    expect(getSetting(db, 'company', null)).toEqual(TEST_COMPANY)
    expect(auditOf(db, 'settings.update')).toEqual([])
    expect((await client(openDb(':memory:'))('PUT', '/company', TEST_COMPANY)).body.error.code).toBe('NO_COMPANY')
  })

  it('stores a change with normalised identifiers and an audit row', async () => {
    const { db } = testDb()
    const { status, body } = await client(db)<CompanyView>('PUT', '/company', {
      ...TEST_COMPANY, name: 'Noordkade Koffie V.O.F.', legal_form: 'vof', vat_period: 'month', email: '',
      company_no: '8123 4567', vat_id: 'nl 8123.45.678 b01', iban: 'nl12 bank 0123 4567 89',
    })
    const stored = { ...TEST_COMPANY, name: 'Noordkade Koffie V.O.F.', legal_form: 'vof', vat_period: 'month', email: '' }
    expect([status, body.company]).toEqual([200, stored])
    expect(getSetting(db, 'company', null)).toEqual(stored)
    expect(auditOf(db, 'settings.update')).toEqual([{ actor: 'user', detail: { key: 'company', changed: ['name', 'legal_form', 'email', 'vat_period'] } }])
  })

  it('fixes legal form and country once something is posted, and the country pack and currency from the start', async () => {
    const f = usedBooks()
    const call = client(f.db)
    const put = async (patch: object) => {
      const { status, body } = await call('PUT', '/company', { ...TEST_COMPANY, ...patch })
      return [status, body.error?.code, body.error?.details?.fields]
    }
    expect((await call<CompanyView>('GET', '/company')).body.locked).toBe(true)
    expect(await put({ legal_form: 'vof' })).toEqual([409, 'COMPANY_LOCKED', ['legal_form']])
    expect(await put({ country: 'BE', legal_form: 'vof' })).toEqual([409, 'COMPANY_LOCKED', ['legal_form', 'country']])
    expect(await put({ city: 'Haarlem', vat_period: 'month' })).toEqual([200, undefined, undefined])
    expect(getSetting<CompanyProfile | null>(f.db, 'company', null)).toMatchObject({ city: 'Haarlem', vat_period: 'month', legal_form: 'bv', country: 'NL' })

    // a second country exists, but its chart was never loaded here: also refused before anything is posted
    registerPack({ ...nl, code: 'ZZ' })
    const fresh = testDb().db
    const { status, body } = await client(fresh)('PUT', '/company', { ...TEST_COMPANY, jurisdiction: 'ZZ' })
    expect([status, body.error.code, body.error.details.fields]).toEqual([409, 'COMPANY_LOCKED', ['jurisdiction']])
    expect(getSetting(fresh, 'company', null)).toEqual(TEST_COMPANY)
  })
})

describe('/api/settings/ai', () => {
  it('accepts an Ollama address on this machine only', async () => {
    const { db } = testDb()
    const call = client(db)
    const defaults = { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 180_000 }
    expect((await call('GET', '/ai')).body).toEqual(defaults)

    for (const base_url of ['http://example.com:11434', 'https://127.0.0.1:11434', 'http://127.0.0.1@evil.example', 'http://localhost.evil.example', 'http://192.168.1.10:11434',
      'http://127.0.0.1:11434/proxy', 'http://127.0.0.1:11434?x=1', 'http://user:pw@127.0.0.1:11434', 'ftp://localhost', 'localhost:11434', '']) {
      const { status, body } = await call('PUT', '/ai', { base_url })
      expect([status, body.error?.code, body.error?.details?.field], base_url).toEqual([422, 'AI_URL_NOT_LOCAL', 'base_url'])
    }
    for (const bad of [{ timeout_ms: 10 }, { timeout_ms: 1.5 }, { enabled: 'yes' }, { api_key: 'x' }, { base_url: 5 }])
      expect((await call('PUT', '/ai', bad)).status, JSON.stringify(bad)).toBe(400)
    expect(getSetting(db, 'ai', null)).toEqual(defaults)
    expect(auditOf(db, 'settings.update')).toEqual([])

    // only what is sent changes; the address is stored as an origin
    const next = { enabled: true, base_url: 'http://localhost:11500', model: 'gemma3:4b', timeout_ms: 60_000 }
    expect((await call('PUT', '/ai', { base_url: ' http://localhost:11500/ ', model: 'gemma3:4b', timeout_ms: 60_000 })).body).toEqual(next)
    expect((await call('PUT', '/ai', { model: '' })).body).toEqual({ ...next, model: null })
    expect((await call('GET', '/ai')).body).toEqual({ ...next, model: null })
    expect(auditOf(db, 'settings.update')).toEqual([{ actor: 'user', detail: { key: 'ai', ...next } }, { actor: 'user', detail: { key: 'ai', ...next, model: null } }])
    expect((await client(openDb(':memory:'))('GET', '/ai')).body.error.code).toBe('NO_COMPANY')
  })

  it('says what works when Ollama is not there', async () => {
    const { db } = testDb()
    const call = client(db)
    await call('PUT', '/ai', { base_url: `http://127.0.0.1:${await closedPort()}` })
    const { status, body } = await call<AiStatusView>('GET', '/ai/status')
    expect(status).toBe(200)
    expect(body).toMatchObject({ available: false, engine: 'rules', model: null, models: [], enabled: true, reachable: false, vision: false })
    expect(body.features.map((f) => f.key)).toEqual(['documents', 'scans', 'categorize', 'commands', 'briefing', 'numbers'])
    for (const f of body.features) expect([f.label.nl, f.label.en, f.without_model.nl, f.without_model.en].every((t) => t.length > 5)).toBe(true)
  })
})

describe('/api/settings/autopilot', () => {
  it('is off until switched on, keeps what is not sent and audits the change', async () => {
    const { db } = testDb()
    const call = client(db)
    expect((await call('GET', '/autopilot')).body).toEqual(AUTOPILOT_DEFAULTS)
    expect(AUTOPILOT_DEFAULTS.auto_book_exact).toBe(false)

    const next = { ...AUTOPILOT_DEFAULTS, auto_book_exact: true, auto_book_max_cents: 1_000_00 }
    const put = await call('PUT', '/autopilot', { auto_book_exact: true, auto_book_max_cents: 1_000_00 })
    expect([put.status, put.body]).toEqual([200, next])
    expect((await call('GET', '/autopilot')).body).toEqual(next)
    expect((await call('PUT', '/autopilot', { reminder_after_days: 14 })).body).toEqual({ ...next, reminder_after_days: 14 })
    expect(auditOf(db, 'settings.update')).toEqual([{ actor: 'user', detail: { key: 'autopilot', ...next } }, { actor: 'user', detail: { key: 'autopilot', ...next, reminder_after_days: 14 } }])

    for (const bad of [{ auto_book_max_cents: -1 }, { auto_book_max_cents: 10.5 }, { auto_book_exact: 1 }, { reminder_after_days: 400 }, { auto_post_invoices: true }])
      expect((await call('PUT', '/autopilot', bad)).status, JSON.stringify(bad)).toBe(400)
    expect((await call('GET', '/autopilot')).body).toEqual({ ...next, reminder_after_days: 14 })
    expect((await client(openDb(':memory:'))('PUT', '/autopilot', { auto_book_exact: true })).body.error.code).toBe('NO_COMPANY')
  })
})

describe('/api/settings/bank-accounts and /fx', () => {
  it('lists and adds bank accounts with their ledger account', async () => {
    const { db, bank } = testDb()
    const call = client(db)
    const first = { id: bank, name: 'Zakelijke rekening', iban: 'NL12BANK0123456789', currency: 'EUR', account_id: accountId(db, '1100'), account_code: '1100' }
    expect((await call('GET', '/bank-accounts')).body).toEqual([first])

    const { status, body } = await call<BankAccountView>('POST', '/bank-accounts', { name: 'Spaarrekening', iban: 'nl04 bank 0417 1643 00' })
    expect([status, body]).toEqual([201, { id: body.id, name: 'Spaarrekening', iban: 'NL04BANK0417164300', currency: 'EUR', account_id: accountId(db, '1101'), account_code: '1101' }])
    expect((await call('GET', '/bank-accounts')).body).toEqual([first, body])
    expect((await call<Meta>('GET', '/meta')).body.bank_accounts.map((b) => b.name)).toEqual(['Zakelijke rekening', 'Spaarrekening'])

    const post = async (input: object) => {
      const r = await call('POST', '/bank-accounts', input)
      return [r.status, r.body.error.code]
    }
    expect(await post({ name: 'Dubbel', iban: 'NL04BANK0417164300' })).toEqual([409, 'IBAN_EXISTS'])
    expect(await post({ name: 'Fout', iban: 'NL05BANK0417164300' })).toEqual([422, 'INVALID_IBAN'])
    expect(await post({ name: '', iban: 'NL04BANK0417164300' })).toEqual([400, 'INVALID_INPUT'])
    expect(await post({ name: 'Extra', iban: 'NL04BANK0417164300', currency: 'USD' })).toEqual([400, 'INVALID_INPUT'])
    expect(all(db, 'SELECT id FROM bank_accounts')).toHaveLength(2)
  })

  it('lists and sets exchange rates', async () => {
    const { db } = testDb()
    const call = client(db)
    expect((await call('GET', '/fx')).body).toEqual([{ currency: 'USD', date: '2025-01-01', rate_micro: 920_000 }])

    const put = await call('PUT', '/fx', { currency: 'USD', date: '2026-11-01', rate_micro: 865_000 })
    await call('PUT', '/fx', { currency: 'GBP', date: '2026-11-01', rate_micro: 1_190_000 })
    await call('PUT', '/fx', { currency: 'USD', date: '2026-11-01', rate_micro: 870_000 }) // the same day again: replaced
    const rates = [{ currency: 'GBP', date: '2026-11-01', rate_micro: 1_190_000 }, { currency: 'USD', date: '2026-11-01', rate_micro: 870_000 }, { currency: 'USD', date: '2025-01-01', rate_micro: 920_000 }]
    expect([put.status, put.body]).toEqual([200, [{ currency: 'USD', date: '2026-11-01', rate_micro: 865_000 }, rates[2]]])
    expect((await call('GET', '/fx')).body).toEqual(rates)
    expect(listRates(db)).toEqual(rates)
    expect(auditOf(db, 'fx_rate.set')).toHaveLength(3)
    expect(auditOf(db, 'fx_rate.set')[0]).toEqual({ actor: 'user', detail: { currency: 'USD', date: '2026-11-01', rate_micro: 865_000 } })

    const eur = await call('PUT', '/fx', { currency: 'EUR', date: '2026-11-01', rate_micro: 1_000_000 })
    expect([eur.status, eur.body.error.code]).toEqual([422, 'INVALID_FX_RATE'])
    for (const bad of [{ currency: 'usd', date: '2026-11-01', rate_micro: 1 }, { currency: 'USD', date: '2026-02-30', rate_micro: 1 }, { currency: 'USD', date: '2026-11-01', rate_micro: 0.92 }, { currency: 'USD', date: '2026-11-01', rate_micro: 0 }])
      expect((await call('PUT', '/fx', bad)).status, JSON.stringify(bad)).toBe(400)
    expect(listRates(db)).toEqual(rates)
    expect(auditOf(db, 'fx_rate.set')).toHaveLength(3)
  })
})

describe('POST /api/settings/reset-demo', () => {
  it('refuses without confirmation and leaves the books alone', async () => {
    const { db } = usedBooks()
    const before = rowCounts(db)
    const call = client(db)
    for (const body of [{}, { confirm: false }, { confirm: 'true' }, { confirm: true, also: 1 }]) expect((await call('POST', '/reset-demo', body)).status, JSON.stringify(body)).toBe(400)
    expect(rowCounts(db)).toEqual(before)
    expect(before.journal_entries).toBe(2)
    expect(seedDemo).not.toHaveBeenCalled()
  })

  it('empties everything, puts the schema back as new and loads the demo company', async () => {
    const { db } = usedBooks()
    expect(get(db, 'SELECT 1 FROM journal_entries WHERE entry_no = 1')).toBeTruthy()

    const { status, body } = await client(db)<Meta>('POST', '/reset-demo', { confirm: true })
    expect(status).toBe(200)
    expect(seedDemo).toHaveBeenCalledTimes(1)
    expect(seedDemo).toHaveBeenCalledWith(db, '2026-11-16')
    expect(body).toMatchObject({ company: null, today: '2026-11-16', accounts: [], bank_accounts: [] }) // the stub seed loads nothing

    // the posted entries, the documents and the audit log are gone: every table is empty
    expect(Object.values(rowCounts(db)).every((n) => n === 0), JSON.stringify(rowCounts(db))).toBe(true)
    expect(rowCounts(db)).toMatchObject({ journal_entries: 0, journal_lines: 0, invoices: 0, audit_log: 0, settings: 0, sequences: 0 })
    expect(schemaOf(db)).toEqual(schemaOf(openDb(':memory:')))
    expect(get(db, 'PRAGMA foreign_keys')).toEqual({ foreign_keys: 1 })

    // and it is a working database: books can be kept in it, and its guards are back
    initCompany(db, TEST_COMPANY)
    expect(verifyBooks(db).ok).toBe(true)
    const entry = postManualEntry(db, { date: '2026-11-02', description: 'Opnieuw', lines: [{ account_id: accountId(db, '4599'), debit_cents: 10_00 }, { account_id: accountId(db, '8100'), credit_cents: 10_00 }] })
    expect(get(db, 'SELECT entry_no FROM journal_entries WHERE id = ?', entry)).toEqual({ entry_no: 1 }) // numbering starts again
    expect(() => run(db, 'DELETE FROM journal_entries WHERE id = ?', entry)).toThrow(/LEDGER_IMMUTABLE/)
    expect(verifyBooks(db)).toMatchObject({ ok: true })
  })

  it('leaves an empty database, not half a company, when loading the demo company fails', async () => {
    const { db } = usedBooks()
    vi.mocked(seedDemo).mockImplementationOnce((d) => {
      initCompany(d, TEST_COMPANY)
      throw new Error('seed failed')
    })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { status, body } = await client(db)('POST', '/reset-demo', { confirm: true })
    logged.mockRestore()
    expect([status, body.error.code]).toEqual([500, 'INTERNAL'])
    expect(Object.values(rowCounts(db)).every((n) => n === 0)).toBe(true)
  })
})

describe('resetDb', () => {
  it('removes the uploaded files of this database and no other file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'helder-reset-'))
    const db = openDb(join(dir, 'helder.db'))
    try {
      const own = 'a'.repeat(64)
      const foreign = 'b'.repeat(64)
      mkdirSync(join(dir, 'uploads'))
      for (const name of [own, foreign, 'notes.txt']) writeFileSync(join(dir, 'uploads', name), 'x')
      writeFileSync(join(dir, 'keep.txt'), 'x')
      run(db, "INSERT INTO documents(filename, mime, size, sha256, path) VALUES ('factuur.pdf', 'application/pdf', 1, ?, ?)", own, own)
      // a row that points outside the upload folder is not followed
      run(db, "INSERT INTO documents(filename, mime, size, sha256, path) VALUES ('x', 'text/plain', 1, 'c', '../keep.txt')")

      resetDb(db)
      expect(existsSync(join(dir, 'uploads', own))).toBe(false)
      expect(['uploads/' + foreign, 'uploads/notes.txt', 'keep.txt', 'helder.db'].map((f) => existsSync(join(dir, f)))).toEqual([true, true, true, true])
      expect(rowCounts(db).documents).toBe(0)
      expect(schemaOf(db)).toEqual(schemaOf(openDb(':memory:')))
      initCompany(db, TEST_COMPANY)
      expect(verifyBooks(db).ok).toBe(true)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('POST /api/settings/start-fresh', () => {
  const bank = { name: 'Betaalrekening', iban: 'NL04 BANK 0417 1643 00' }

  it('checks everything before it throws the books away', async () => {
    const { db } = usedBooks()
    const before = rowCounts(db)
    const call = client(db)
    const post = async (body: object) => {
      const r = await call('POST', '/start-fresh', body)
      return [r.status, r.body.error?.code, r.body.error?.details?.field]
    }
    expect((await post({ company: OWN_COMPANY, bank })).slice(0, 2)).toEqual([400, 'INVALID_INPUT'])
    expect((await post({ confirm: true, company: OWN_COMPANY })).slice(0, 2)).toEqual([400, 'INVALID_INPUT'])
    expect((await post({ confirm: true, company: { ...OWN_COMPANY, name: '' }, bank })).slice(0, 2)).toEqual([400, 'INVALID_INPUT'])
    expect(await post({ confirm: true, company: { ...OWN_COMPANY, vat_id: 'NL859988777B01' }, bank })).toEqual([422, 'INVALID_VAT_ID', 'vat_id'])
    expect(await post({ confirm: true, company: { ...OWN_COMPANY, legal_form: 'nv' }, bank })).toEqual([422, 'INVALID_COMPANY', 'legal_form'])
    expect(await post({ confirm: true, company: OWN_COMPANY, bank: { ...bank, iban: 'NL05BANK0417164300' } })).toEqual([422, 'INVALID_IBAN', 'bank.iban'])
    expect(rowCounts(db)).toEqual(before)
    expect(getSetting(db, 'company', null)).toEqual(TEST_COMPANY)
  })

  it('leaves the own company with one bank account and nothing else', async () => {
    const { db } = usedBooks()
    const { status, body } = await client(db)<Meta>('POST', '/start-fresh', { confirm: true, company: { ...OWN_COMPANY, vat_id: 'nl859988776b01' }, bank })
    expect(status).toBe(201)
    expect(body.company).toEqual(OWN_COMPANY)
    expect(body.bank_accounts).toEqual([{ id: 1, name: 'Betaalrekening', iban: 'NL04BANK0417164300', currency: 'EUR', account_id: accountId(db, '1100') }])
    expect(body.accounts).toHaveLength(nl.accounts.length)
    expect([body.lock_date, body.tax_codes.length]).toEqual([null, nl.taxCodes.length])

    const counts = rowCounts(db)
    expect(counts).toMatchObject({ bank_accounts: 1, accounts: nl.accounts.length, audit_log: 2, settings: 2 })
    for (const table of ['invoices', 'invoice_lines', 'journal_entries', 'journal_lines', 'contacts', 'items', 'documents', 'payments', 'bank_transactions', 'purchase_orders', 'proposals', 'stock_moves', 'tax_returns', 'sequences', 'fx_rates'])
      expect(counts[table], table).toBe(0)
    expect(all<{ action: string }>(db, 'SELECT action FROM audit_log ORDER BY id').map((a) => a.action)).toEqual(['company.init', 'bank_account.create'])
    expect(getSetting(db, 'company', null)).toEqual(OWN_COMPANY)
    expect(verifyBooks(db).ok).toBe(true)
    expect(seedDemo).not.toHaveBeenCalled()
  })
})
