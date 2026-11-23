// `npm run verify`: the integrity report of the live database. Exit code 0 = sound, 1 = a check failed, 2 = could not run.
// The file is opened read-only, so running this can never change the books.
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { verifyBooks } from '../core/integrity'
import { DB_PATH } from '../db'

console.log(`[helder] database file: ${DB_PATH}`)
if (!existsSync(DB_PATH)) {
  console.error('[helder] er is nog geen administratie / there are no books yet: start the app once first')
  process.exit(2)
}
try {
  const report = verifyBooks(new DatabaseSync(DB_PATH, { readOnly: true }))
  for (const c of report.checks) console.log(`${c.ok ? 'OK  ' : 'FAIL'}  ${c.label.nl} / ${c.label.en}${c.detail ? `: ${c.detail}` : ''}`)
  console.log(report.ok ? 'De boeken kloppen / the books are sound' : 'De boeken kloppen NIET / the books are NOT sound')
  process.exit(report.ok ? 0 : 1)
} catch (e) {
  console.error(`[helder] ${e instanceof Error ? e.message : e}`)
  process.exit(2)
}
