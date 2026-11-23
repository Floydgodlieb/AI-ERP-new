// `npm run seed`: throw the books away and start again with the demo company as of today.
import { verifyBooks } from '../core/integrity'
import { today } from '../clock'
import { DB_PATH, deleteDbFiles, get, openDb } from '../db'
import { seedDemo, seedInboxReady } from './index'

console.log(`[helder] database file: ${DB_PATH}`)
deleteDbFiles()
const db = openDb()
const asOf = today()
const started = performance.now()
seedDemo(db, asOf)
const seconds = ((performance.now() - started) / 1000).toFixed(1)
await seedInboxReady(db) // the inbox documents are read after seedDemo returns; closing the database earlier would leave them unread

const made = get<Record<string, number>>(db, `SELECT
  (SELECT COUNT(*) FROM contacts WHERE kind = 'customer') AS customers,
  (SELECT COUNT(*) FROM contacts WHERE kind = 'supplier') AS suppliers,
  (SELECT COUNT(*) FROM items) AS items,
  (SELECT COUNT(*) FROM invoices WHERE kind = 'sale' AND status = 'posted') AS sales_invoices,
  (SELECT COUNT(*) FROM invoices WHERE kind = 'sale' AND status = 'draft') AS draft_invoices,
  (SELECT COUNT(*) FROM invoices WHERE kind = 'purchase') AS bills,
  (SELECT COUNT(*) FROM purchase_orders) AS purchase_orders,
  (SELECT COUNT(*) FROM bank_transactions) AS bank_lines,
  (SELECT COUNT(*) FROM bank_transactions WHERE status = 'open') AS open_bank_lines,
  (SELECT COUNT(*) FROM tax_returns) AS tax_returns,
  (SELECT COUNT(*) FROM proposals) AS proposals,
  (SELECT COUNT(*) FROM journal_entries) AS journal_entries`)!
console.log(`[helder] demo company as of ${asOf}, seeded in ${seconds} s`)
for (const [what, n] of Object.entries(made)) console.log(`  ${what.replaceAll('_', ' ').padEnd(18)} ${n}`)

const report = verifyBooks(db)
for (const c of report.checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'}  ${c.label.nl} / ${c.label.en}${c.detail ? `: ${c.detail}` : ''}`)
console.log(report.ok ? 'De boeken kloppen / the books are sound' : 'De boeken kloppen NIET / the books are NOT sound')
db.close()
process.exit(report.ok ? 0 : 1)
