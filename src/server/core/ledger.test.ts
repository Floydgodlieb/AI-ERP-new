import { beforeEach, describe, expect, it } from 'vitest'
import { DomainError, toDomainError } from '../../shared/errors'
import { ACCOUNT_ROLES, type JournalEntry } from '../../shared/types'
import { all, get, setSetting, tx, type DB } from '../db'
import { accountId, taxCodeId, testDb } from '../testing'
import { accountBalance, accountByRole, nextNumber, postEntry, postManualEntry, reverseEntry, verifyChain, type EntryLine } from './ledger'

let db: DB
let bank: number, revenue: number, costs: number, vat21: number, inputVat: number
beforeEach(() => {
  db = testDb().db
  bank = accountId(db, '1000') // the cash account: a ledger account linked to a bank account takes no manual entries (CONTROL_ACCOUNT)
  revenue = accountId(db, '8000')
  costs = accountId(db, '4599')
  vat21 = accountId(db, '1500')
  inputVat = accountId(db, '1530')
})

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (e) {
    const d = toDomainError(e)
    return d instanceof DomainError ? d.code : `not a DomainError: ${e}`
  }
  return 'no error'
}
const dr = (account_id: number, cents: number, extra: Partial<EntryLine> = {}): EntryLine => ({ account_id, debit_cents: cents, credit_cents: 0, ...extra })
const cr = (account_id: number, cents: number, extra: Partial<EntryLine> = {}): EntryLine => ({ account_id, debit_cents: 0, credit_cents: cents, ...extra })
const sale = (cents = 100_00, date = '2026-05-10') => postEntry(db, { date, description: 'Verkoop', source_type: 'manual', lines: [dr(bank, cents), cr(revenue, cents)] })
const entry = (id: number) => get<JournalEntry>(db, 'SELECT * FROM journal_entries WHERE id = ?', id)!
const entryCount = () => get<{ n: number }>(db, 'SELECT COUNT(*) AS n FROM journal_entries')!.n

describe('postEntry', () => {
  it('posts a balanced entry: numbered, hashed, visible in gl', () => {
    const id = sale(121_00)
    const e = entry(id)
    expect(e).toMatchObject({ entry_no: 1, status: 'posted', origin: 'user', prev_hash: null, source_type: 'manual' })
    expect(e.hash).toMatch(/^[0-9a-f]{64}$/)
    expect(e.posted_at).toMatch(/^\d{4}-\d{2}-\d{2}T/)
    // JS numbers bind as REAL; the STRICT columns must still hold integers
    expect(get(db, 'SELECT typeof(e.entry_no) AS no, typeof(l.debit_cents) AS amount FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id LIMIT 1')).toEqual({ no: 'integer', amount: 'integer' })
    expect(accountBalance(db, bank)).toBe(121_00)
    expect(accountBalance(db, revenue)).toBe(-121_00)
  })

  it('drops zero-amount lines and stores tags and foreign amounts', () => {
    const { customerEu } = testDb() // ids are the same in every fixture database
    const id = postEntry(db, { date: '2026-05-10', description: 'USD', source_type: 'manual', lines: [
      dr(bank, 92_00, { currency: 'USD', amount_fc: 100_00, contact_id: customerEu }),
      cr(revenue, 92_00, { tax_code_id: taxCodeId(db, 'NL-S-EXP'), tax_kind: 'base', memo: 'export' }),
      dr(costs, 0),
    ] })
    const lines = all<Record<string, unknown>>(db, 'SELECT * FROM journal_lines WHERE entry_id = ? ORDER BY line_no', id)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ line_no: 1, currency: 'USD', amount_fc: 100_00, contact_id: customerEu })
    expect(lines[1]).toMatchObject({ line_no: 2, tax_kind: 'base', memo: 'export' })
  })

  it('refuses unbalanced, empty and malformed entries without leaving a trace', () => {
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 100), cr(revenue, 99)] }))).toBe('LEDGER_UNBALANCED')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [] }))).toBe('LEDGER_EMPTY')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 0), cr(revenue, 0)] }))).toBe('LEDGER_EMPTY')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 100)] }))).toBe('LEDGER_EMPTY')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 100.5), cr(revenue, 100.5)] }))).toBe('LEDGER_LINE_INVALID')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, -100), cr(revenue, -100)] }))).toBe('LEDGER_LINE_INVALID')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [{ account_id: bank, debit_cents: 100, credit_cents: 100 }, cr(revenue, 0)] }))).toBe('LEDGER_LINE_INVALID')
    expect(code(() => postEntry(db, { date: '2026-02-30', description: 'x', source_type: 'manual', lines: [dr(bank, 100), cr(revenue, 100)] }))).toBe('INVALID_DATE')
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 100), cr(999_999, 100)] }))).toBe('NOT_FOUND')
    expect(entryCount()).toBe(0)
  })

  it('refuses an inactive account', () => {
    db.prepare('UPDATE accounts SET active = 0 WHERE id = ?').run(costs)
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(costs, 100), cr(bank, 100)] }))).toBe('ACCOUNT_INACTIVE')
  })

  it('respects the period lock', () => {
    setSetting(db, 'lock_date', '2026-03-31')
    expect(code(() => sale(100, '2026-03-31'))).toBe('PERIOD_LOCKED')
    expect(code(() => sale(100, '2025-12-01'))).toBe('PERIOD_LOCKED')
    expect(entry(sale(100, '2026-04-01')).entry_no).toBe(1)
  })
})

describe('gapless numbering', () => {
  it('numbers entries 1, 2, 3 and survives a failed post', () => {
    expect(entry(sale()).entry_no).toBe(1)
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 5), cr(revenue, 4)] }))).toBe('LEDGER_UNBALANCED')
    // a later step of the same unit of work fails: the posted entry is rolled back with it
    expect(() => tx(db, () => {
      sale()
      throw new Error('boom')
    })).toThrow('boom')
    // the database itself refuses (foreign key), after the building entry was already inserted
    expect(code(() => postEntry(db, { date: '2026-05-10', description: 'x', source_type: 'manual', lines: [dr(bank, 5, { contact_id: 999_999 }), cr(revenue, 5)] }))).toBe('CONSTRAINT')
    expect(entry(sale()).entry_no).toBe(2)
    expect(entry(sale()).entry_no).toBe(3)
    expect(entryCount()).toBe(3)
    expect(get(db, "SELECT 1 FROM journal_entries WHERE status = 'building'")).toBeUndefined()
    expect(verifyChain(db)).toEqual({ ok: true, entries: 3, broken: [] })
  })

  it('nextNumber counts per sequence and gives a number back on rollback', () => {
    expect(nextNumber(db, 'sale', 2026)).toBe(1)
    expect(nextNumber(db, 'sale', 2026)).toBe(2)
    expect(nextNumber(db, 'sale', 2027)).toBe(1)
    expect(nextNumber(db, 'purchase', 2026)).toBe(1)
    expect(() => tx(db, () => {
      expect(nextNumber(db, 'sale', 2026)).toBe(3)
      throw new Error('boom')
    })).toThrow('boom')
    expect(nextNumber(db, 'sale', 2026)).toBe(3)
    expect(nextNumber(db, 'po')).toBe(1)
    expect(get<{ next: number }>(db, "SELECT next FROM sequences WHERE name = 'sale:2026'")!.next).toBe(4)
  })
})

describe('hash chain', () => {
  it('links every entry to the previous one and is reproducible from stored data', () => {
    const [a, b, c] = [sale(100), sale(200), sale(300)].map(entry)
    expect(a.prev_hash).toBeNull()
    expect(b.prev_hash).toBe(a.hash)
    expect(c.prev_hash).toBe(b.hash)
    expect(new Set([a.hash, b.hash, c.hash]).size).toBe(3)
    expect(verifyChain(db)).toEqual({ ok: true, entries: 3, broken: [] })
    expect(verifyChain(testDb().db)).toEqual({ ok: true, entries: 0, broken: [] })
  })

  it('detects a changed amount, description and a removed entry', () => {
    const ids = [sale(100), sale(200), sale(300)]
    // someone with direct file access first has to remove the guards
    db.exec('DROP TRIGGER jl_immutable_update; DROP TRIGGER je_immutable_update; DROP TRIGGER je_immutable_delete; DROP TRIGGER jl_immutable_delete')
    db.exec('SAVEPOINT tamper')
    db.prepare('UPDATE journal_lines SET debit_cents = 250, credit_cents = 0 WHERE entry_id = ? AND line_no = 1').run(ids[1])
    expect(verifyChain(db)).toEqual({ ok: false, entries: 3, broken: [ids[1]] })
    db.exec('ROLLBACK TO tamper')
    db.prepare("UPDATE journal_entries SET description = 'iets anders' WHERE id = ?").run(ids[0])
    expect(verifyChain(db).broken).toEqual([ids[0]])
    db.exec('ROLLBACK TO tamper')
    db.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(ids[1])
    db.prepare('DELETE FROM journal_entries WHERE id = ?').run(ids[1])
    expect(verifyChain(db)).toMatchObject({ ok: false, entries: 2, broken: [ids[2]] })
  })
})

describe('database guards surface as DomainError codes', () => {
  it('posted history cannot be changed or deleted', () => {
    const id = sale()
    expect(code(() => db.prepare('UPDATE journal_lines SET debit_cents = 1 WHERE entry_id = ?').run(id))).toBe('LEDGER_IMMUTABLE')
    expect(code(() => db.prepare('DELETE FROM journal_lines WHERE entry_id = ?').run(id))).toBe('LEDGER_IMMUTABLE')
    expect(code(() => db.prepare("UPDATE journal_entries SET description = 'x' WHERE id = ?").run(id))).toBe('LEDGER_IMMUTABLE')
    expect(code(() => db.prepare("UPDATE journal_entries SET date = '2026-01-01' WHERE id = ?").run(id))).toBe('LEDGER_IMMUTABLE')
    expect(code(() => db.prepare('DELETE FROM journal_entries WHERE id = ?').run(id))).toBe('LEDGER_IMMUTABLE')
    expect(code(() => db.prepare('INSERT INTO journal_lines(entry_id, line_no, account_id, debit_cents) VALUES (?, 9, ?, 5)').run(id, bank))).toBe('LEDGER_IMMUTABLE')
    expect(verifyChain(db).ok).toBe(true)
  })

  it('source_id can be linked once after posting', () => {
    const id = sale()
    db.prepare('UPDATE journal_entries SET source_id = 7 WHERE id = ?').run(id)
    expect(code(() => db.prepare('UPDATE journal_entries SET source_id = 8 WHERE id = ?').run(id))).toBe('LEDGER_IMMUTABLE')
    expect(verifyChain(db).ok).toBe(true)
  })

  it('the triggers stop what bypasses the posting engine', () => {
    expect(code(() => db.prepare("INSERT INTO journal_entries(date, description, source_type, status, entry_no, hash) VALUES ('2026-05-10', 'x', 'manual', 'posted', 1, 'h')").run())).toBe('LEDGER_GUARD')
    const raw = Number(db.prepare("INSERT INTO journal_entries(date, description, source_type) VALUES ('2026-05-10', 'x', 'manual')").run().lastInsertRowid)
    db.prepare('INSERT INTO journal_lines(entry_id, line_no, account_id, debit_cents) VALUES (?, 1, ?, 500)').run(raw, bank)
    db.prepare('INSERT INTO journal_lines(entry_id, line_no, account_id, credit_cents) VALUES (?, 2, ?, 400)').run(raw, revenue)
    const post = (no: number) => db.prepare("UPDATE journal_entries SET status = 'posted', entry_no = ?, posted_at = 'now', hash = 'h' WHERE id = ?").run(no, raw)
    expect(code(() => post(1))).toBe('LEDGER_UNBALANCED')
    db.prepare('INSERT INTO journal_lines(entry_id, line_no, account_id, credit_cents) VALUES (?, 3, ?, 100)').run(raw, revenue)
    expect(code(() => post(5))).toBe('LEDGER_SEQUENCE')
    setSetting(db, 'lock_date', '2026-12-31')
    expect(code(() => post(1))).toBe('PERIOD_LOCKED')
  })
})

describe('postManualEntry', () => {
  const journal = (lines: Parameters<typeof postManualEntry>[1]['lines']) => postManualEntry(db, { date: '2026-05-10', description: ' Correctie ', lines })

  it('posts, trims and writes one audit row', () => {
    const id = journal([{ account_id: costs, debit_cents: 50_00 }, { account_id: bank, credit_cents: 50_00 }])
    expect(entry(id)).toMatchObject({ source_type: 'manual', origin: 'user', description: 'Correctie', entry_no: 1 })
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'journal.post'")).toMatchObject([{ actor: 'user', entity: 'journal_entry', entity_id: id }])
    expect(entry(postManualEntry(db, { date: '2026-05-11', description: 'AI', lines: [{ account_id: costs, debit_cents: 1 }, { account_id: bank, credit_cents: 1 }] }, 'ai_approved')).origin).toBe('ai_approved')
  })

  it('needs a tax code on a tax account', () => {
    expect(code(() => journal([{ account_id: bank, debit_cents: 21_00 }, { account_id: vat21, credit_cents: 21_00 }]))).toBe('TAX_CODE_REQUIRED')
    expect(code(() => journal([{ account_id: inputVat, debit_cents: 21_00 }, { account_id: bank, credit_cents: 21_00 }]))).toBe('TAX_CODE_REQUIRED')
    expect(entryCount()).toBe(0)
    const id = journal([
      { account_id: bank, debit_cents: 121_00 },
      { account_id: revenue, credit_cents: 100_00, tax_code_id: taxCodeId(db, 'NL-S-21'), tax_kind: 'base' },
      { account_id: vat21, credit_cents: 21_00, tax_code_id: taxCodeId(db, 'NL-S-21'), tax_kind: 'tax' },
    ])
    expect(accountBalance(db, vat21)).toBe(-21_00)
    expect(entry(id).entry_no).toBe(1)
  })

  it('refuses tax details that do not fit the account', () => {
    const s21 = taxCodeId(db, 'NL-S-21')
    expect(code(() => journal([{ account_id: bank, debit_cents: 21_00 }, { account_id: vat21, credit_cents: 21_00, tax_code_id: s21, tax_kind: 'base' }]))).toBe('TAX_KIND_INVALID')
    expect(code(() => journal([{ account_id: bank, debit_cents: 21_00 }, { account_id: revenue, credit_cents: 21_00, tax_code_id: s21, tax_kind: 'tax' }]))).toBe('TAX_KIND_INVALID')
    expect(code(() => journal([{ account_id: bank, debit_cents: 21_00 }, { account_id: revenue, credit_cents: 21_00, tax_code_id: s21 }]))).toBe('TAX_KIND_INVALID')
    expect(code(() => journal([{ account_id: bank, debit_cents: 21_00 }, { account_id: revenue, credit_cents: 20_00 }]))).toBe('LEDGER_UNBALANCED')
    expect(() => journal([{ account_id: bank, debit_cents: 21_00 }])).toThrow() // schema: at least two lines
  })
})

describe('reverseEntry', () => {
  it('posts a mirror entry that keeps the tax tags, so the return nets to zero', () => {
    const s21 = taxCodeId(db, 'NL-S-21')
    const id = postManualEntry(db, { date: '2026-05-10', description: 'Verkoop', lines: [
      { account_id: bank, debit_cents: 121_00 },
      { account_id: revenue, credit_cents: 100_00, tax_code_id: s21, tax_kind: 'base' },
      { account_id: vat21, credit_cents: 21_00, tax_code_id: s21, tax_kind: 'tax' },
    ] })
    const rev = reverseEntry(db, id, '2026-05-20')
    expect(entry(rev)).toMatchObject({ source_type: 'reversal', reverses_id: id, date: '2026-05-20', entry_no: 2 })
    for (const account of [bank, revenue, vat21]) expect(accountBalance(db, account)).toBe(0)
    expect(accountBalance(db, bank, '2026-05-19')).toBe(121_00)
    expect(all(db, "SELECT tax_kind, SUM(debit_cents - credit_cents) AS net FROM journal_lines WHERE tax_code_id = ? GROUP BY tax_kind", s21))
      .toEqual([{ tax_kind: 'base', net: 0 }, { tax_kind: 'tax', net: 0 }])
    expect(all(db, "SELECT * FROM audit_log WHERE action = 'journal.reverse'")).toHaveLength(1)
    expect(verifyChain(db).ok).toBe(true)
  })

  it('refuses a second reversal, reversing a reversal, other sources and unknown entries', () => {
    const id = postManualEntry(db, { date: '2026-05-10', description: 'x', lines: [{ account_id: costs, debit_cents: 10 }, { account_id: bank, credit_cents: 10 }] })
    const rev = reverseEntry(db, id, '2026-05-11')
    expect(code(() => reverseEntry(db, id, '2026-05-12'))).toBe('ALREADY_REVERSED')
    expect(code(() => reverseEntry(db, rev, '2026-05-12'))).toBe('NOT_REVERSIBLE')
    const invoiceEntry = postEntry(db, { date: '2026-05-10', description: 'Factuur', source_type: 'invoice', lines: [dr(bank, 10), cr(revenue, 10)] })
    expect(code(() => reverseEntry(db, invoiceEntry))).toBe('NOT_REVERSIBLE')
    expect(code(() => reverseEntry(db, 999_999))).toBe('NOT_FOUND')
    expect(entryCount()).toBe(3)
  })

  it('cannot be dated in a closed period', () => {
    const id = postManualEntry(db, { date: '2026-05-10', description: 'x', lines: [{ account_id: costs, debit_cents: 10 }, { account_id: bank, credit_cents: 10 }] })
    setSetting(db, 'lock_date', '2026-06-30')
    expect(code(() => reverseEntry(db, id, '2026-06-30'))).toBe('PERIOD_LOCKED')
    expect(entry(reverseEntry(db, id, '2026-07-01')).reverses_id).toBe(id)
  })
})

describe('accountByRole', () => {
  it('resolves every role to an active account', () => {
    for (const role of ACCOUNT_ROLES) expect(accountByRole(db, role)).toMatchObject({ role, active: 1 })
    expect(accountByRole(db, 'ar').code).toBe('1300')
    expect(accountByRole(db, 'ap').code).toBe('1600')
    expect(accountByRole(db, 'vat_settlement').code).toBe('1590')
  })

  it('says so when a role is missing', () => {
    db.prepare("UPDATE accounts SET role = NULL WHERE role = 'suspense'").run()
    expect(code(() => accountByRole(db, 'suspense'))).toBe('ACCOUNT_ROLE_MISSING')
  })
})
