import { beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import type { Contact, JournalEntry, PurchaseOrder } from '../../shared/types'
import { all, get, run, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { getBankTransaction, importBankTransactions } from './bank'
import { createInvoice, getInvoice, postInvoice } from './documents'
import { accountBalance } from './ledger'
import { approveProposal, createProposal, getProposal, listProposals, rejectProposal, supersede, type ProposalInput } from './proposals'

let db: DB
let f: ReturnType<typeof testDb>
beforeEach(() => {
  f = testDb()
  db = f.db
})

/** The DomainError code, or 'ZodError' for a schema violation. */
const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : (e as Error).name
  }
  return 'no error'
}
const count = (table: string) => get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table}`)!.n
/** Everything an approval could have written. */
const trace = () => ['contacts', 'invoices', 'invoice_lines', 'purchase_orders', 'journal_entries', 'payments', 'audit_log'].map(count)
const actions = (from = 0) => all<{ actor: string; action: string }>(db, 'SELECT actor, action FROM audit_log WHERE id > ? ORDER BY id', from).map((r) => `${r.actor} ${r.action}`)
const lastAudit = () => get<{ id: number }>(db, 'SELECT COALESCE(MAX(id), 0) AS id FROM audit_log')!.id

const propose = (kind: ProposalInput['kind'], payload: unknown, rest: Partial<ProposalInput> = {}) =>
  createProposal(db, { kind, title: { nl: 'Voorstel', en: 'Proposal' }, payload, engine: 'rules', ...rest })
const billLine = (rest: object = {}) => ({ description: 'Verpakking', qty_milli: 2_000, unit_price_fc: 50_00, tax_code_id: taxCodeId(db, 'NL-P-21'), ...rest })
const billOf = (invoice: object = {}, rest: object = {}) =>
  ({ invoice: { kind: 'purchase', contact_id: f.supplierNl, issue_date: '2026-04-10', external_ref: 'F-1001', lines: [billLine()], ...invoice }, ...rest })
const newSupplier = { kind: 'supplier', name: 'Drukkerij De Pers B.V.', iban: 'NL91 ABNA 0417 1643 00', city: 'Haarlem' }
/** A posted sale of 102.85 and an open bank line for it. */
const paidSale = () => {
  const invoice = postInvoice(db, createInvoice(db, { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10',
    lines: [{ description: 'Training', qty_milli: 1_000, unit_price_fc: 85_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] }).invoice.id).invoice.id
  importBankTransactions(db, [{ bank_account_id: f.bank, date: '2026-04-28', amount_cents: 102_85, description: 'Factuur 2026-0001' }])
  return { invoice, bankTx: get<{ id: number }>(db, 'SELECT MAX(id) AS id FROM bank_transactions')!.id }
}
const match = (bankTx: number, invoice: number, amount_cents = 102_85) => ({ bank_tx_id: bankTx, allocations: [{ type: 'invoice', invoice_id: invoice, amount_cents }] })
const journal = (rest: object = {}) => ({
  date: '2026-04-30', description: 'Afschrijving inventaris april',
  lines: [{ account_id: accountId(db, '4870'), debit_cents: 125_00 }, { account_id: accountId(db, '0235'), credit_cents: 125_00 }], ...rest,
})

describe('createProposal', () => {
  it('stores a checked, pending suggestion with its evidence and writes an audit row in the name of the engine', () => {
    run(db, "INSERT INTO documents(filename, mime, size, sha256) VALUES ('factuur.pdf', 'application/pdf', 1, 'abc')")
    const evidence = [{ kind: 'check_ok' as const, text: { nl: 'IBAN klopt', en: 'IBAN is valid' }, field: 'new_contact.iban' }]
    const p = propose('bill', billOf(), { title: { nl: 'Inkoopfactuur F-1001', en: 'Bill F-1001' }, evidence, confidence: 90, engine: 'ollama:qwen3', dedupe_key: 'doc:1', document_id: 1 })
    expect(p).toMatchObject({
      kind: 'bill', status: 'pending', title_nl: 'Inkoopfactuur F-1001', title_en: 'Bill F-1001', evidence, confidence: 90, engine: 'ollama:qwen3',
      dedupe_key: 'doc:1', document_id: 1, bank_tx_id: null, result_type: null, result_id: null, decided_at: null,
    })
    // the payload is stored as the core will read it: defaults filled in
    expect(p.payload).toMatchObject({ invoice: { kind: 'purchase', contact_id: f.supplierNl, external_ref: 'F-1001', lines: [{ qty_milli: 2_000, discount_bp: 0 }] } })
    expect(getProposal(db, p.id)).toEqual(p)
    expect(actions().at(-1)).toBe('ai:ollama:qwen3 proposal.create')
    expect([count('invoices'), count('journal_entries')]).toEqual([0, 0])
  })

  it('a bank match knows its bank line', () => {
    const { invoice, bankTx } = paidSale()
    expect(propose('bank_match', match(bankTx, invoice))).toMatchObject({ bank_tx_id: bankTx, evidence: [], confidence: 0 })
  })

  it('the same dedupe key gives the existing row back, also after it was decided', () => {
    const first = propose('contact', newSupplier, { dedupe_key: 'contact:pers' })
    expect(propose('contact', { ...newSupplier, name: 'Een andere naam' }, { dedupe_key: 'contact:pers' })).toEqual(first)
    expect(count('proposals')).toBe(1)
    rejectProposal(db, first.id)
    expect(propose('contact', newSupplier, { dedupe_key: 'contact:pers' })).toMatchObject({ id: first.id, status: 'rejected' })
    expect(propose('contact', newSupplier, { dedupe_key: 'contact:pers-2' }).id).not.toBe(first.id)
    expect(propose('contact', newSupplier).id).not.toBe(propose('contact', newSupplier).id) // no key, no de-duplication
    expect(count('proposals')).toBe(4)
  })

  it('refuses payloads that bring their own totals or other unknown fields', () => {
    const refused = (payload: unknown, kind: ProposalInput['kind'] = 'bill') => {
      try {
        propose(kind, payload)
      } catch (e) {
        return e instanceof DomainError ? [e.code, e.details] : String(e)
      }
      return 'no error'
    }
    expect(refused(billOf({ gross_fc: 1 }))).toEqual(['UNKNOWN_FIELD', ['invoice.gross_fc']])
    expect(refused(billOf({ net_fc: 100_00, tax_fc: 0, paid_fc: 100_00, status: 'posted', number: 'INK-2026-0001' })))
      .toEqual(['UNKNOWN_FIELD', ['invoice.net_fc', 'invoice.tax_fc', 'invoice.paid_fc', 'invoice.status', 'invoice.number']])
    expect(refused(billOf({ lines: [billLine(), billLine({ net_fc: 1 })] }))).toEqual(['UNKNOWN_FIELD', ['invoice.lines[1].net_fc']])
    expect(refused(billOf({}, { approved: true }))).toEqual(['UNKNOWN_FIELD', ['approved']])
    expect(refused(billOf({ contact_id: null }, { new_contact: { ...newSupplier, active: 0 } }))).toEqual(['UNKNOWN_FIELD', ['new_contact.active']])
    expect(refused({ bank_tx_id: 1, allocations: [{ type: 'account', account_id: 1, amount_cents: 5_00, tax_cents: 5_00 }] }, 'bank_match')).toEqual(['UNKNOWN_FIELD', ['allocations[0].tax_cents']])
    expect(refused(journal({ entry_no: 1, hash: 'x' }), 'journal')).toEqual(['UNKNOWN_FIELD', ['entry_no', 'hash']])
    expect(count('proposals')).toBe(0)
  })

  it('refuses negative amounts, a wrong kind of document and anything else the schema does not allow', () => {
    expect(code(() => propose('bill', billOf({ lines: [billLine({ unit_price_fc: -50_00 })] })))).toBe('ZodError')
    expect(code(() => propose('bill', billOf({ lines: [billLine({ qty_milli: 0 })] })))).toBe('ZodError')
    expect(code(() => propose('bill', billOf({ lines: [] })))).toBe('ZodError')
    expect(code(() => propose('bank_match', { bank_tx_id: 1, allocations: [{ type: 'invoice', invoice_id: 1, amount_cents: -102_85 }] }))).toBe('ZodError')
    expect(code(() => propose('journal', journal({ lines: [{ account_id: 1, debit_cents: -5 }, { account_id: 2, credit_cents: -5 }] })))).toBe('ZodError')
    expect(code(() => propose('purchase_order', { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ item_id: f.espresso, qty_milli: -1_000 }] }))).toBe('ZodError')
    expect(code(() => propose('contact', { ...newSupplier, payment_terms_days: -1 }))).toBe('ZodError')
    expect(code(() => propose('reminder', { contact_id: f.customerNl, invoice_ids: [], subject: { nl: 'x', en: 'x' }, body: { nl: 'x', en: 'x' } }))).toBe('ZodError')
    expect(code(() => propose('bill', billOf({ kind: 'sale' })))).toBe('PROPOSAL_KIND_MISMATCH')
    expect(code(() => propose('invoice', billOf()))).toBe('PROPOSAL_KIND_MISMATCH')
    expect(code(() => propose('contact', billOf()))).toBe('ZodError')
    expect(code(() => propose('payment' as 'bill', billOf()))).toBe('ZodError')
    expect(code(() => propose('bill', billOf(), { confidence: 101 }))).toBe('ZodError')
    expect(code(() => propose('bill', billOf(), { engine: ' ' }))).toBe('ZodError')
    expect(code(() => propose('bill', billOf(), { document_id: 999 }))).toBe('CONSTRAINT')
    expect(code(() => propose('bank_match', match(999, 1)))).toBe('CONSTRAINT')
    expect(count('proposals')).toBe(0)
  })
})

describe('approveProposal', () => {
  it('bill with a new contact: creates the contact and a DRAFT bill linked to the source document; nothing is posted', () => {
    run(db, "INSERT INTO documents(filename, mime, size, sha256) VALUES ('factuur.pdf', 'application/pdf', 1, 'abc')")
    const p = propose('bill', billOf({ contact_id: null }, { new_contact: newSupplier }), { document_id: 1 })
    const from = lastAudit()
    const done = approveProposal(db, p.id)
    expect(done).toMatchObject({ status: 'approved', result_type: 'invoice' })
    expect(done.decided_at).toMatch(/^\d{4}-\d\d-\d\dT/)
    const contact = get<Contact>(db, "SELECT * FROM contacts WHERE name = 'Drukkerij De Pers B.V.'")!
    expect(contact).toMatchObject({ kind: 'supplier', iban: 'NL91ABNA0417164300', city: 'Haarlem' })
    const { invoice, lines } = getInvoice(db, done.result_id!)
    expect(invoice).toMatchObject({ kind: 'purchase', status: 'draft', number: null, contact_id: contact.id, external_ref: 'F-1001', document_id: 1, origin: 'ai_approved', gross_fc: 121_00, journal_entry_id: null })
    expect(lines).toHaveLength(1)
    expect(actions(from)).toEqual(['ai_approved contact.create', 'ai_approved invoice.create', 'user proposal.approve'])
    expect([count('journal_entries'), count('stock_moves'), accountBalance(db, accountId(db, '1600'))]).toEqual([0, 0, 0])
  })

  it('invoice for a known customer: a DRAFT sales invoice; a known contact wins over new_contact', () => {
    const p = propose('invoice', { invoice: { kind: 'sale', contact_id: f.customerNl, issue_date: '2026-04-10', lines: [{ item_id: f.training, description: 'Baristatraining', qty_milli: 3_000, unit_price_fc: 85_00, tax_code_id: taxCodeId(db, 'NL-S-21') }] },
      new_contact: { kind: 'customer', name: 'Dubbele klant' } })
    const contacts = count('contacts')
    const done = approveProposal(db, p.id)
    expect(getInvoice(db, done.result_id!).invoice).toMatchObject({ kind: 'sale', status: 'draft', contact_id: f.customerNl, origin: 'ai_approved', net_fc: 255_00, gross_fc: 308_55, document_id: null })
    expect([done.result_type, count('contacts'), count('journal_entries')]).toEqual(['invoice', contacts, 0])
  })

  it('a bill without a contact waits for one: the edited payload is checked, used and stored', () => {
    const p = propose('bill', billOf({ contact_id: null }))
    const before = trace()
    expect(code(() => approveProposal(db, p.id))).toBe('CONTACT_REQUIRED')
    expect(code(() => approveProposal(db, p.id, billOf({ gross_fc: 1 })))).toBe('UNKNOWN_FIELD')
    expect(code(() => approveProposal(db, p.id, billOf({ lines: [billLine({ unit_price_fc: -1 })] })))).toBe('ZodError')
    expect(code(() => approveProposal(db, p.id, billOf({ kind: 'sale' })))).toBe('PROPOSAL_KIND_MISMATCH')
    expect([trace(), getProposal(db, p.id).status]).toEqual([before, 'pending'])
    const done = approveProposal(db, p.id, billOf({ contact_id: f.supplierEu, lines: [billLine({ qty_milli: 3_000 })] }))
    expect(getInvoice(db, done.result_id!).invoice).toMatchObject({ contact_id: f.supplierEu, net_fc: 150_00, status: 'draft' })
    expect(done.payload).toMatchObject({ invoice: { contact_id: f.supplierEu, lines: [{ qty_milli: 3_000 }] } })
    expect(get<{ detail: string }>(db, "SELECT detail FROM audit_log WHERE action = 'proposal.approve'")!.detail).toBe(JSON.stringify({ kind: 'bill', result_type: 'invoice', result_id: done.result_id, edited: true }))
  })

  it('bank_match: reconciles the bank line', () => {
    const { invoice, bankTx } = paidSale()
    const done = approveProposal(db, propose('bank_match', match(bankTx, invoice)).id)
    expect(done).toMatchObject({ status: 'approved', result_type: 'bank_transaction', result_id: bankTx })
    const line = getBankTransaction(db, bankTx)
    expect(line.status).toBe('reconciled')
    expect(get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', line.journal_entry_id)).toMatchObject({ source_type: 'bank', source_id: bankTx, origin: 'ai_approved' })
    expect([getInvoice(db, invoice).open_fc, accountBalance(db, accountId(db, '1100')), accountBalance(db, accountId(db, '1300'))]).toEqual([0, 102_85, 0])
    expect(actions().slice(-2)).toEqual(['ai_approved bank.reconcile', 'user proposal.approve'])
  })

  it('purchase_order: a draft order', () => {
    const done = approveProposal(db, propose('purchase_order', { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ item_id: f.espresso, qty_milli: 40_000 }] }).id)
    expect(done.result_type).toBe('purchase_order')
    expect(get<PurchaseOrder>(db, 'SELECT * FROM purchase_orders WHERE id = ?', done.result_id)).toMatchObject({ status: 'draft', number: null, supplier_id: f.supplierNl, origin: 'ai_approved' })
    expect(get(db, 'SELECT qty_milli, unit_price_fc FROM purchase_order_lines')).toEqual({ qty_milli: 40_000, unit_price_fc: 14_00 })
  })

  it('journal: a posted manual entry', () => {
    const done = approveProposal(db, propose('journal', journal()).id)
    expect(done.result_type).toBe('journal_entry')
    expect(get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', done.result_id)).toMatchObject({ status: 'posted', entry_no: 1, source_type: 'manual', origin: 'ai_approved', date: '2026-04-30' })
    expect([accountBalance(db, accountId(db, '4870')), accountBalance(db, accountId(db, '0235'))]).toEqual([125_00, -125_00])
  })

  it('contact: a contact', () => {
    const done = approveProposal(db, propose('contact', newSupplier).id)
    expect(done.result_type).toBe('contact')
    expect(get<Contact>(db, 'SELECT * FROM contacts WHERE id = ?', done.result_id)).toMatchObject({ name: 'Drukkerij De Pers B.V.', kind: 'supplier', country: 'NL', payment_terms_days: 30 })
  })

  it('reminder: only the audit log shows it', () => {
    const { invoice } = paidSale()
    const reminder = { contact_id: f.customerNl, invoice_ids: [invoice], subject: { nl: 'Herinnering factuur 2026-0001', en: 'Reminder invoice 2026-0001' }, body: { nl: 'Beste klant', en: 'Dear customer' } }
    const p = propose('reminder', reminder)
    const before = trace()
    const from = lastAudit()
    expect(approveProposal(db, p.id)).toMatchObject({ status: 'approved', result_type: 'reminder', result_id: null })
    expect(actions(from)).toEqual(['ai_approved reminder.sent', 'user proposal.approve'])
    expect(get(db, "SELECT entity, entity_id, detail FROM audit_log WHERE action = 'reminder.sent'"))
      .toEqual({ entity: 'contact', entity_id: f.customerNl, detail: JSON.stringify({ invoice_ids: [invoice], subject: reminder.subject }) })
    expect(trace().slice(0, -1)).toEqual(before.slice(0, -1))
  })

  it('unknown ids are refused by the core: nothing is written and the proposal stays pending', () => {
    const { invoice, bankTx } = paidSale()
    const draft = createInvoice(db, { kind: 'sale', contact_id: f.customerEu, issue_date: '2026-04-10', lines: [{ description: 'x', qty_milli: 1_000, unit_price_fc: 1_00, tax_code_id: taxCodeId(db, 'NL-S-EU-S') }] }).invoice.id
    const reminder = (contact_id: number, invoice_id: number) => ({ contact_id, invoice_ids: [invoice_id], subject: { nl: 'x', en: 'x' }, body: { nl: 'x', en: 'x' } })
    const bad: [ProposalInput['kind'], unknown][] = [
      ['bill', billOf({ contact_id: 999 })],
      ['bill', billOf({ lines: [billLine({ tax_code_id: 999 })] })],
      ['bill', billOf({ lines: [billLine({ item_id: 999 })] })],
      ['bill', billOf({ contact_id: null, lines: [billLine({ account_id: 999 })] }, { new_contact: newSupplier })], // the new contact is not kept either
      ['bank_match', match(bankTx, 999)],
      ['bank_match', { bank_tx_id: bankTx, allocations: [{ type: 'account', account_id: 999, amount_cents: 102_85 }] }],
      ['purchase_order', { supplier_id: 999, order_date: '2026-04-01', lines: [{ item_id: f.espresso, qty_milli: 1_000 }] }],
      ['purchase_order', { supplier_id: f.supplierNl, order_date: '2026-04-01', lines: [{ item_id: 999, qty_milli: 1_000 }] }],
      ['journal', journal({ lines: [{ account_id: 999, debit_cents: 5_00 }, { account_id: accountId(db, '0235'), credit_cents: 5_00 }] })],
      ['reminder', reminder(999, invoice)],
      ['reminder', reminder(f.customerNl, 999)],
      ['reminder', reminder(f.customerEu, invoice)], // somebody else's invoice
      ['reminder', reminder(f.customerEu, draft)], // not an invoice yet
    ]
    const ids = bad.map(([kind, payload]) => propose(kind, payload).id)
    const before = trace()
    expect(ids.map((id) => code(() => approveProposal(db, id)))).toEqual([
      'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'CONSTRAINT', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND',
    ])
    expect(trace()).toEqual(before)
    expect(listProposals(db, { status: 'pending' })).toHaveLength(bad.length)
    expect([getBankTransaction(db, bankTx).status, getInvoice(db, invoice).open_fc]).toEqual(['open', 102_85])
    expect(code(() => approveProposal(db, 999))).toBe('NOT_FOUND')
  })

  it('a bank match the core refuses: more than is open, or a line that was reconciled in the meantime', () => {
    const { invoice, bankTx } = paidSale()
    const tooMuch = propose('bank_match', match(bankTx, invoice, 102_86))
    const exact = propose('bank_match', match(bankTx, invoice))
    const again = propose('bank_match', match(bankTx, invoice))
    expect(code(() => approveProposal(db, tooMuch.id))).toBe('ALLOCATION_MISMATCH')
    approveProposal(db, exact.id)
    expect(code(() => approveProposal(db, again.id))).toBe('ALREADY_RECONCILED')
    expect([getProposal(db, tooMuch.id).status, getProposal(db, again.id).status, count('payments')]).toEqual(['pending', 'pending', 1])
  })
})

describe('a proposal is decided once', () => {
  it('double approval is refused and creates nothing more', () => {
    const p = propose('contact', newSupplier)
    approveProposal(db, p.id)
    const before = trace()
    expect(code(() => approveProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect(code(() => approveProposal(db, p.id, { ...newSupplier, name: 'Nog een keer' }))).toBe('PROPOSAL_DECIDED')
    expect(code(() => rejectProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect([trace(), getProposal(db, p.id).status]).toEqual([before, 'approved'])
  })

  it('reject, then approve is refused', () => {
    const p = propose('journal', journal())
    const from = lastAudit()
    const rejected = rejectProposal(db, p.id)
    expect(rejected).toMatchObject({ status: 'rejected', result_type: null, result_id: null })
    expect(rejected.decided_at).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(actions(from)).toEqual(['user proposal.reject'])
    expect(code(() => approveProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect(code(() => rejectProposal(db, p.id))).toBe('PROPOSAL_DECIDED')
    expect(code(() => rejectProposal(db, 999))).toBe('NOT_FOUND')
    expect([count('journal_entries'), getProposal(db, p.id).status]).toEqual([0, 'rejected'])
  })
})

describe('listProposals and supersede', () => {
  it('lists newest first, filtered on status, kind, document and bank line', () => {
    run(db, "INSERT INTO documents(filename, mime, size, sha256) VALUES ('factuur.pdf', 'application/pdf', 1, 'abc')")
    const { invoice, bankTx } = paidSale()
    const a = propose('bill', billOf(), { document_id: 1 }).id
    const b = propose('bank_match', match(bankTx, invoice)).id
    const c = propose('contact', newSupplier).id
    rejectProposal(db, c)
    const ids = (filter?: Parameters<typeof listProposals>[1]) => listProposals(db, filter).map((p) => p.id)
    expect(ids()).toEqual([c, b, a])
    expect(ids({ status: 'pending' })).toEqual([b, a])
    expect(ids({ status: 'rejected' })).toEqual([c])
    expect(ids({ kind: 'bill' })).toEqual([a])
    expect(ids({ document_id: 1 })).toEqual([a])
    expect(ids({ bank_tx_id: bankTx })).toEqual([b])
    expect(ids({ status: 'pending', kind: 'contact' })).toEqual([])
    // only the known filters reach the SQL
    expect(ids({ 'id = id; DROP TABLE proposals; --': 1 } as never)).toEqual([c, b, a])
    expect(listProposals(db)[0].payload).toMatchObject({ name: 'Drukkerij De Pers B.V.' })
    expect(code(() => getProposal(db, 999))).toBe('NOT_FOUND')
  })

  it('supersede withdraws pending suggestions by key prefix and frees their keys', () => {
    const a = propose('contact', newSupplier, { dedupe_key: 'reorder:ESP-1KG:2026-04' }).id
    const b = propose('contact', newSupplier, { dedupe_key: 'reorder:DEC-1KG:2026-04' }).id
    const decided = propose('contact', newSupplier, { dedupe_key: 'reorder:GRND-01:2026-04' }).id
    const other = propose('contact', newSupplier, { dedupe_key: 'reorderX' }).id
    const noKey = propose('contact', newSupplier).id
    rejectProposal(db, decided)
    const from = lastAudit()
    expect(supersede(db, 'reorder:')).toBe(2)
    expect([a, b, decided, other, noKey].map((id) => getProposal(db, id).status)).toEqual(['superseded', 'superseded', 'rejected', 'pending', 'pending'])
    expect(actions(from)).toEqual(['system proposal.supersede'])
    expect(supersede(db, 'reorder:')).toBe(0)
    expect(code(() => approveProposal(db, a))).toBe('PROPOSAL_DECIDED')
    // the same suggestion can come back; a decided one cannot
    expect(propose('contact', newSupplier, { dedupe_key: 'reorder:ESP-1KG:2026-04' })).toMatchObject({ status: 'pending' })
    expect(propose('contact', newSupplier, { dedupe_key: 'reorder:GRND-01:2026-04' })).toMatchObject({ id: decided, status: 'rejected' })
    expect(count('proposals')).toBe(6)
  })

  it('the prefix is literal text, and an empty one is refused', () => {
    const a = propose('contact', newSupplier, { dedupe_key: 'bank_1:x' }).id
    const b = propose('contact', newSupplier, { dedupe_key: 'bankA1:x' }).id
    expect(supersede(db, 'bank_1')).toBe(1)
    expect(supersede(db, '%')).toBe(0)
    expect([getProposal(db, a).status, getProposal(db, b).status]).toEqual(['superseded', 'pending'])
    expect(() => supersede(db, '')).toThrow(RangeError)
    expect(getProposal(db, b).status).toBe('pending')
  })

  it('narrowed to a bank line, the suggestions of a line whose key starts the same stay', () => {
    importBankTransactions(db, Array.from({ length: 10 }, (_, i) => ({ bank_account_id: f.bank, date: '2026-04-28', amount_cents: 100 + i, description: `regel ${i}` })))
    const one = propose('bank_match', match(1, 1), { dedupe_key: 'bank:1' }).id
    const ten = propose('bank_match', match(10, 1), { dedupe_key: 'bank:10:invoice:1' }).id
    expect(supersede(db, 'bank:1', 1)).toBe(1)
    expect([getProposal(db, one).status, getProposal(db, ten).status]).toEqual(['superseded', 'pending'])
    // without the line the prefix alone decides
    expect(supersede(db, 'bank:1')).toBe(1)
    expect(getProposal(db, ten).status).toBe('superseded')
  })
})
