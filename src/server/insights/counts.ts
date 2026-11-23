// The one place that counts what is waiting: the Today card, the nav badges and the queue headers all read this,
// so they can never disagree. Each number is the length of the list its link opens.
import { addDays } from '../../shared/dates'
import type { Counts } from '../../shared/types'
import { today } from '../clock'
import { get, type DB } from '../db'
import { stockAdvice, type StockAdvice } from './detectors'

/** Reads only. Pass `advice` when the caller already has it (it is the costly part). */
export function counts(db: DB, advice: StockAdvice[] = stockAdvice(db)): Counts {
  const now = today()
  const since = addDays(now, -30)
  const n = get<Omit<Counts, 'reorder'>>(db,
    // checked: documents and bank lines by their own date; a proposal has none, so by the day it was approved
    `SELECT (SELECT COUNT(*) FROM invoices WHERE status = 'posted' AND issue_date >= ?)
          + (SELECT COUNT(*) FROM bank_transactions WHERE status = 'reconciled' AND date >= ?)
          + (SELECT COUNT(*) FROM proposals WHERE status = 'approved' AND substr(decided_at, 1, 10) >= ?) AS checked,
            (SELECT COUNT(*) FROM proposals WHERE status = 'pending') AS proposals,
            (SELECT COUNT(*) FROM bank_transactions WHERE status = 'open' AND manual = 0) AS bank_open,
            (SELECT COUNT(*) FROM invoices WHERE status = 'draft') AS drafts,
            (SELECT COUNT(*) FROM invoices WHERE kind = 'sale' AND status = 'posted' AND gross_fc > paid_fc AND due_date < ?) AS overdue_receivables`,
    since, since, since, now)!
  return { ...n, reorder: advice.filter((a) => a.reorder).length }
}
