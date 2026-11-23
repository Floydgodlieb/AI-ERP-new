// The counters against the lists their links open, on the year of overview.fixture.ts.
import { afterAll, describe, expect, it } from 'vitest'
import { listBankTransactions, unreconcile } from '../core/bank'
import { listInvoices, postInvoice } from '../core/documents'
import { approveProposal, listProposals } from '../core/proposals'
import { all, get } from '../db'
import { counts } from './counts'
import { stockAdvice } from './detectors'
import { shopYear, undone } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

describe('counts', () => {
  const clean = shopYear()
  const planted = shopYear(true)

  it('counts exactly what the lists behind the links show', () => {
    for (const { db } of [clean, planted]) {
      const n = counts(db)
      expect(n.proposals).toBe(listProposals(db, { status: 'pending' }).length)
      expect(n.bank_open).toBe(listBankTransactions(db, { status: 'open' }).length)
      expect(n.drafts).toBe(listInvoices(db, { status: 'draft' }).length)
      expect(n.overdue_receivables).toBe(listInvoices(db, { kind: 'sale', overdue: true }).length)
      expect(n.reorder).toBe(stockAdvice(db).filter((a) => a.reorder).length)
    }
    // last 30 days, clean: 10 documents (6 sales, 4 bills) + 12 bank lines (7 receipts, 3 bills paid, phone, VAT)
    expect(counts(clean.db)).toEqual({ checked: 22, proposals: 1, bank_open: 2, drafts: 1, reorder: 0, overdue_receivables: 0 })
    // planted: 10 documents (6 sales, 4 bills: no rent, the printer twice) + 8 bank lines (5 receipts, 2 bills paid, phone)
    expect(counts(planted.db)).toEqual({ checked: 18, proposals: 1, bank_open: 2, drafts: 1, reorder: 1, overdue_receivables: 3 })
  })

  it('moves with the work: a draft posted, a proposal approved', () => {
    const { db } = clean
    undone(db, () => {
      postInvoice(db, listInvoices(db, { status: 'draft' })[0].id)
      approveProposal(db, listProposals(db, { status: 'pending' })[0].id)
      expect(counts(db)).toEqual({ checked: 24, proposals: 0, bank_open: 2, drafts: 0, reorder: 0, overdue_receivables: 0 })
    })
    expect(counts(db).checked).toBe(22)
  })

  it('does not count a payment that was recorded by hand and undone as a bank line to explain', () => {
    const { db } = clean
    undone(db, () => {
      unreconcile(db, get<{ id: number }>(db, 'SELECT id FROM bank_transactions WHERE manual = 1 ORDER BY date DESC, id DESC LIMIT 1')!.id)
      expect(all(db, "SELECT id FROM bank_transactions WHERE status = 'open'")).toHaveLength(3)
      expect(counts(db)).toMatchObject({ bank_open: 2, checked: 21 })
    })
  })

  it('reads only', () => {
    const before = clean.db.prepare('SELECT total_changes() AS n').get()
    counts(clean.db)
    expect(clean.db.prepare('SELECT total_changes() AS n').get()).toEqual(before)
  })
})
