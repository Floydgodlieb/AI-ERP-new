import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { proposeBankMatches } from '../ai/bankmatch'
import { certaintyOf, documentNote, ingestDocument, processDocument } from '../ai/pipeline'
import { parseBankFile } from '../bank/parse'
import { importBankTransactions } from '../core/bank'
import { verifyBooks } from '../core/integrity'
import { all, get, openDb, type DB } from '../db'
import { validateUbl } from '../einvoice/ubl'
import { seedDemo, seedInboxReady } from './index'
import { inboxFiles, sampleFiles, type Sample } from './samples'

const asOf = '2026-11-16'
const text = (f: Sample) => new TextDecoder().decode(f.bytes)

/** What the inbox made of a document: the proposal's kind, certainty and contact (null = a new one is proposed). */
function outcome(db: DB, documentId: number) {
  const p = get<{ kind: string; confidence: number; payload: string; status: string }>(db, 'SELECT kind, confidence, payload, status FROM proposals WHERE document_id = ?', documentId)
  if (!p) return null
  const { invoice, new_contact } = JSON.parse(p.payload)
  const contact = invoice.contact_id == null ? null : get<{ name: string }>(db, 'SELECT name FROM contacts WHERE id = ?', invoice.contact_id)!.name
  return { kind: p.kind, certainty: certaintyOf(p.confidence), contact, status: p.status, is_new: new_contact != null }
}

describe('sample documents', () => {
  let db: DB
  let samples: Sample[]
  beforeAll(async () => {
    vi.stubEnv('HELDER_TODAY', asOf) // the pipeline checks dates against today
    db = openDb(':memory:')
    seedDemo(db, asOf)
    await seedInboxReady(db)
    samples = sampleFiles(db, asOf)
  }, 120_000)
  afterAll(() => vi.unstubAllEnvs())

  it('the inbox opens with a proposal of every certainty, an order and the planted duplicate; the small clean bill is accepted at once', () => {
    const inbox = inboxFiles(db, asOf)
    const docs = all<{ id: number; filename: string; status: string; error: string | null }>(db, 'SELECT id, filename, status, error FROM documents ORDER BY id')
    expect(docs.map((d) => [d.filename, d.status, d.error])).toEqual(inbox.map((f) => [f.name, 'processed', null]))
    // autopilot accepts a faultless bill from a known supplier up to EUR 500 (on by default): the clean Lindhout bill
    const auto = (f: (typeof inbox)[number]) => f.expect!.kind === 'bill' && f.expect!.certainty === 'sure'
    expect(docs.map((d) => outcome(db, d.id))).toEqual(inbox.map((f) => ({ ...f.expect, status: auto(f) ? 'approved' : 'pending', is_new: f.expect!.contact === null })))
    expect(inbox.map((f) => f.expect!.certainty).sort()).toEqual(['check', 'sure', 'sure', 'unsure'])
    expect(inbox.map((f) => f.expect!.kind).sort()).toEqual(['bill', 'bill', 'bill', 'invoice'])
    const pending = all<{ dedupe_key: string | null; engine: string }>(db, "SELECT dedupe_key, engine FROM proposals WHERE status = 'pending'")
    expect(pending).toHaveLength(4)
    expect(pending.filter((p) => p.dedupe_key === 'seed:duplicate-bill')).toHaveLength(1)
    expect(pending.every((p) => p.engine === 'rules')).toBe(true) // no model was asked
    expect(verifyBooks(db).ok).toBe(true)
  })

  it('every document sample ends as the README says', async () => {
    const documents = samples.filter((f) => f.expect)
    expect(documents.map((f) => f.name.slice(2))).toEqual([
      'factuur-verpakkingshuis.pdf', 'factuur-nieuwe-leverancier.pdf', 'factuur-telfout.pdf', 'creditnota-lindhout.pdf', 'invoice-usd.pdf', 'bestelling-espressobar.eml', 'e-factuur-lindhout.xml',
    ])
    for (const f of documents) {
      const { document, existing } = ingestDocument(db, { filename: f.name, mime: f.mime, bytes: f.bytes })
      expect(existing, f.name).toBe(false) // not one of the documents that are already in the inbox
      const done = await processDocument(db, document.id, { settings: null })
      expect([f.name, done.status, documentNote(done)]).toEqual([f.name, 'processed', null])
      expect(outcome(db, document.id), f.name).toEqual({ ...f.expect, status: 'pending', is_new: f.expect!.contact === null })
    }
    const payload = (name: string) => JSON.parse(get<{ payload: string }>(db, 'SELECT p.payload FROM proposals p JOIN documents d ON d.id = p.document_id WHERE d.filename = ?', name)!.payload).invoice
    const mixed = payload('1-factuur-verpakkingshuis.pdf')
    expect(mixed.lines.every((l: { item_id: number | null }) => l.item_id != null)).toBe(true) // booked on the stock items
    expect(new Set(mixed.lines.map((l: { tax_code_id: number }) => l.tax_code_id)).size).toBe(2) // 9% and 21%
    expect(payload('4-creditnota-lindhout.pdf').lines[0].qty_milli).toBe(-6000)
    expect(payload('5-invoice-usd.pdf')).toMatchObject({ currency: 'USD', lines: [{ qty_milli: 140_000, unit_price_fc: 15_20 }] })
    expect(payload('6-bestelling-espressobar.eml').lines.map((l: { item_id: number | null }) => l.item_id != null)).toEqual([true, true, true, true])

    const readme = text(samples.find((f) => f.name === 'README.md')!)
    expect(readme).toContain(asOf)
    for (const f of samples.filter((s) => s.name !== 'README.md')) expect(readme.split(`\`${f.name}\``).length, f.name).toBe(3) // once in each language
  })

  it('the e-invoice is valid UBL', () => {
    expect(validateUbl(text(samples.find((f) => f.name.endsWith('.xml') && f.expect)!))).toEqual([])
  })

  it('the bank statements import without warnings and the matcher explains their lines', async () => {
    const account = get<{ id: number; iban: string }>(db, 'SELECT id, iban FROM bank_accounts')!
    const statements = samples.filter((f) => f.name.includes('bankafschrift'))
    const formats = statements.map((f) => {
      const parsed = parseBankFile(f.name, f.bytes)
      expect([f.name, parsed.warnings, parsed.iban]).toEqual([f.name, [], account.iban])
      expect(parsed.rows.length, f.name).toBeGreaterThanOrEqual(6)
      expect(parsed.rows.every((r) => r.date === asOf)).toBe(true)
      expect(importBankTransactions(db, parsed.rows.map((r) => ({ ...r, bank_account_id: account.id })))).toEqual({ inserted: parsed.rows.length, duplicates: 0 })
      expect(parsed.rows.some((r) => r.amount_cents > 0) && parsed.rows.some((r) => r.amount_cents < 0)).toBe(true)
      return parsed.format
    })
    expect(formats).toEqual(['camt053', 'ing_csv'])

    const before = get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id - 14
    await proposeBankMatches(db, { useModel: false })
    const lines = all<{ id: number; matched: number }>(db,
      "SELECT t.id, EXISTS (SELECT 1 FROM proposals p WHERE p.bank_tx_id = t.id AND p.status = 'pending' AND p.kind = 'bank_match') AS matched FROM bank_transactions t WHERE t.id > ? ORDER BY t.id", before)
    expect(lines).toHaveLength(14)
    expect(lines.filter((l) => l.matched).length).toBeGreaterThanOrEqual(12)
    // no invoice is paid twice: neither by two sample lines nor by a sample line and a line of the seeded statement
    const settled = all<{ payload: string }>(db, "SELECT payload FROM proposals WHERE kind = 'bank_match' AND status = 'pending'")
      .flatMap((p) => (JSON.parse(p.payload).allocations as { type: string; invoice_id?: number }[]).filter((a) => a.type === 'invoice').map((a) => a.invoice_id))
    expect(new Set(settled).size).toBe(settled.length)
  })

  it('the same demo company gives the same bytes', async () => {
    const again = openDb(':memory:')
    seedDemo(again, asOf)
    await seedInboxReady(again)
    const second = sampleFiles(again, asOf)
    expect(second.map((f) => f.name)).toEqual(samples.map((f) => f.name))
    for (const [i, f] of second.entries()) expect(Buffer.from(f.bytes).equals(Buffer.from(samples[i].bytes)), f.name).toBe(true)
    expect(inboxFiles(again, asOf).map((f) => Buffer.from(f.bytes).toString('base64'))).toEqual(inboxFiles(db, asOf).map((f) => Buffer.from(f.bytes).toString('base64')))
  }, 120_000)
})
