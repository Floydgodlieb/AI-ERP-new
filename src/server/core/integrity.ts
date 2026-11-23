// Proof that the books hang together: every sub-ledger is recomputed and compared with the general ledger.
// Read-only, so it can run against the live database at any time (npm run verify).
import type { L10n } from '../../shared/types'
import { all, type DB } from '../db'
import { accountBalance, accountByRole, verifyChain } from './ledger'
import { agedItems, balanceSheet } from './reports'
import { listTaxReturns, taxReturnHash } from './taxreturn'

export interface IntegrityCheck {
  key: string
  label: L10n
  ok: boolean
  detail: string // what is wrong: entry ids (#), account codes with 'ledger <> sub-ledger', numbers; empty when ok
}

const euro = (cents: number) => (cents / 100).toFixed(2)

/** One finding per row; each query returns only what is wrong. */
const findings = (db: DB, sql: string): string[] => all<{ finding: string }>(db, sql).map((r) => r.finding)

/** Accounts whose ledger balance differs from what their sub-ledger says. `rows` yields code, ledger, sub. */
const mismatches = (db: DB, rows: string): string[] =>
  findings(db, `SELECT printf('%s: %.2f <> %.2f', code, ledger / 100.0, sub / 100.0) AS finding FROM (${rows}) WHERE ledger <> sub`)

const LEDGER = 'COALESCE((SELECT SUM(amount_cents) FROM gl WHERE account_id = a.id), 0) AS ledger'

export function verifyBooks(db: DB): { ok: boolean; checks: IntegrityCheck[] } {
  const checks: IntegrityCheck[] = []
  const check = (key: string, nl: string, en: string, bad: string[]) =>
    checks.push({ key, label: { nl, en }, ok: bad.length === 0, detail: bad.slice(0, 10).join(', ') + (bad.length > 10 ? ` (+${bad.length - 10})` : '') })
  /** Open invoices against their control account; payables are a credit balance. */
  const control = (role: 'ar' | 'ap', kind: 'sale' | 'purchase'): string[] => {
    const account = accountByRole(db, role)
    const ledger = accountBalance(db, account.id) * (role === 'ar' ? 1 : -1)
    const open = agedItems(db, kind, '9999-12-31').total.total_cents
    return ledger === open ? [] : [`${account.code}: ${euro(ledger)} <> ${euro(open)}`]
  }

  check('entries_balance', 'Elke boeking is in evenwicht', 'Every entry balances',
    findings(db, "SELECT '#' || entry_id AS finding FROM journal_lines GROUP BY entry_id HAVING SUM(debit_cents) <> SUM(credit_cents)"))
  check('trial_balance', 'De saldibalans telt op tot nul', 'The trial balance adds up to zero',
    findings(db, "SELECT printf('%.2f', SUM(amount_cents) / 100.0) AS finding FROM gl HAVING COALESCE(SUM(amount_cents), 0) <> 0"))
  const bs = balanceSheet(db, '9999-12-31')
  check('balance_sheet', 'Activa = schulden + eigen vermogen + resultaat', 'Assets = liabilities + equity + result',
    bs.assets_cents === bs.liabilities_cents + bs.equity_cents ? [] : [`${euro(bs.assets_cents)} <> ${euro(bs.liabilities_cents + bs.equity_cents)}`])
  check('chain', 'Boekingsnummers zonder gaten en elk controlegetal klopt', 'Entry numbers without gaps and every check value is right',
    verifyChain(db).broken.map((id) => `#${id}`))
  check('no_building', 'Geen half geboekte boekingen', 'No half-posted entries',
    findings(db, "SELECT '#' || id AS finding FROM journal_entries WHERE status <> 'posted'"))
  // every number a sequence gave out must be on a document: sequence 'sale:2026' <-> numbers '2026-0001', 'purchase:2026' <-> 'INK-2026-0001'
  check('invoice_numbers', 'Factuurnummers zonder gaten', 'Invoice numbers without gaps',
    findings(db, `SELECT printf('%s: %d <> %d', name, issued, used) AS finding FROM (
      SELECT s.name, s.next - 1 AS issued,
             (SELECT COUNT(*) FROM invoices i WHERE i.kind = substr(s.name, 1, instr(s.name, ':') - 1)
                 AND i.number LIKE '%' || substr(s.name, instr(s.name, ':') + 1) || '-%') AS used
        FROM sequences s WHERE s.name LIKE 'sale:%' OR s.name LIKE 'purchase:%') WHERE issued <> used`))
  check('ar', 'Openstaande verkoopfacturen = Nog te ontvangen in de boeken', 'Open sales invoices = To receive in the books', control('ar', 'sale'))
  check('ap', 'Openstaande inkoopfacturen = Nog te betalen in de boeken', 'Open purchase bills = To pay in the books', control('ap', 'purchase'))
  check('stock_moves', 'Voorraad per product = alles wat erbij kwam en eraf ging', 'Stock per product = everything that came in and went out',
    findings(db, `SELECT i.sku AS finding FROM items i
      WHERE i.on_hand_milli <> (SELECT COALESCE(SUM(qty_milli), 0) FROM stock_moves m WHERE m.item_id = i.id)
         OR i.stock_value_cents <> (SELECT COALESCE(SUM(value_cents), 0) FROM stock_moves m WHERE m.item_id = i.id)`))
  check('inventory', 'Voorraadwaarde = voorraadrekeningen', 'Stock value = inventory accounts',
    mismatches(db, `SELECT a.code, ${LEDGER}, COALESCE((SELECT SUM(stock_value_cents) FROM items WHERE inventory_account_id = a.id), 0) AS sub
      FROM accounts a WHERE a.role = 'inventory' OR a.id IN (SELECT inventory_account_id FROM items WHERE inventory_account_id IS NOT NULL)`))
  check('invoices', 'Factuurtotaal = regels en betaald = betalingen', 'Invoice total = lines and paid = payments',
    findings(db, `SELECT COALESCE(i.number, '#' || i.id) AS finding FROM invoices i
      WHERE i.net_fc <> (SELECT COALESCE(SUM(net_fc), 0) FROM invoice_lines l WHERE l.invoice_id = i.id)
         OR i.paid_fc <> (SELECT COALESCE(SUM(amount_fc), 0) FROM payments p WHERE p.invoice_id = i.id)`))
  check('bank', 'Bankrekening in de boeken = verwerkte bankregels + beginbalans', 'Bank account in the books = processed bank lines + opening balance',
    mismatches(db, `SELECT a.code, COALESCE((SELECT SUM(amount_cents) FROM gl WHERE account_id = a.id AND source_type <> 'opening'), 0) AS ledger,
        COALESCE((SELECT SUM(amount_cents) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'reconciled'), 0) AS sub
      FROM bank_accounts b JOIN accounts a ON a.id = b.account_id`))
  // a settlement entry takes the tagged tax of its period off the tax accounts, so what is left is the tax of days no return covers
  check('tax_accounts', 'Belastingrekeningen = nog niet aangegeven belasting', 'Tax accounts = tax not yet filed',
    mismatches(db, `SELECT a.code, ${LEDGER}, COALESCE((SELECT SUM(g.amount_cents) FROM gl g WHERE g.account_id = a.id AND g.tax_kind IN ('tax', 'deduct')
          AND NOT EXISTS (SELECT 1 FROM tax_returns r WHERE g.date BETWEEN r.period_start AND r.period_end)), 0) AS sub
      FROM accounts a WHERE a.id IN (SELECT tax_account_id FROM tax_codes WHERE tax_account_id IS NOT NULL
                               UNION SELECT rc_account_id FROM tax_codes WHERE rc_account_id IS NOT NULL)`))
  check('tax_returns', 'Ingediende aangiften ongewijzigd', 'Filed returns unchanged',
    listTaxReturns(db).filter((r) => taxReturnHash(r) !== r.sha256).map((r) => `${r.from} - ${r.to}`))

  return { ok: checks.every((c) => c.ok), checks }
}
