// How well does Helder's "ask or do" box understand one typed sentence? Scores aitest/sentences/labels.json against
// the fictional demo company, with the local model or with the patterns only.
//   npx tsx aitest/sentences.ts model|rules
// A sentence is right when the outcome is the expected kind and, for a draft, has the right customer or supplier,
// products, quantities and prices (from the price list unless a price was typed); for a question, the right figure
// and period. Every sentence also checks that nothing but a pending proposal (and its audit line) was written.
process.env.HELDER_TODAY = '2026-12-10'
import { readFileSync, writeFileSync } from 'node:fs'
import { runCommand, type CommandResult } from '../src/server/ai/command'
import { all, get, openDb, type DB } from '../src/server/db'
import { seedDemo, seedInboxReady } from '../src/server/seed'
import type { AiSettings } from '../src/shared/types'

interface Label { text: string; expect: CommandResult['kind']; contact?: string; lines?: [string, number, number?][]; metric?: string; period?: string; group_by?: string; href?: string; lever?: string }

const mode = process.argv[2]
if (mode !== 'model' && mode !== 'rules') throw new Error('usage: npx tsx aitest/sentences.ts model|rules')
const settings: AiSettings | null = mode === 'model' ? { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 60_000 } : null
const labels: Label[] = JSON.parse(readFileSync(new URL('./sentences/labels.json', import.meta.url), 'utf8'))

const db: DB = openDb(':memory:')
seedDemo(db, '2026-12-10')
await seedInboxReady(db)

const counts = () => Object.fromEntries(all<{ name: string }>(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map((t) => [t.name, get<{ n: number }>(db, `SELECT COUNT(*) AS n FROM "${t.name}"`)!.n]))
const sku = (id: number | null) => (id == null ? null : get<{ sku: string }>(db, 'SELECT sku FROM items WHERE id = ?', id)!.sku)
const price = (s: string) => get<{ p: number }>(db, 'SELECT sales_price_cents AS p FROM items WHERE sku = ?', s)!.p
const contactName = (id: number | null | undefined) => (id == null ? null : get<{ name: string }>(db, 'SELECT name FROM contacts WHERE id = ?', id)!.name)

function check(l: Label, out: CommandResult): string | null {
  if (out.kind !== l.expect) return `${out.kind} instead of ${l.expect}`
  const u = out.understood
  if (out.kind === 'draft') {
    if (!l.lines) return null
    const p = JSON.parse(get<{ payload: string }>(db, 'SELECT payload FROM proposals WHERE id = ?', out.proposal_id)!.payload)
    const doc = p.invoice ?? p
    const who = contactName(doc.contact_id ?? doc.supplier_id)
    if (who !== l.contact) return `contact ${who}`
    const got = (doc.lines as { item_id: number | null; qty_milli: number; unit_price_fc: number | null }[]).map((x) => [sku(x.item_id), x.qty_milli / 1000, x.unit_price_fc])
    if (got.length !== l.lines.length) return `lines ${JSON.stringify(got)}`
    for (const [i, [s, q, typed]] of l.lines.entries()) {
      const [gs, gq, gp] = got[i]
      if (gs !== s || gq !== q) return `line ${i + 1} ${JSON.stringify(got[i])}`
      if (p.invoice && gp !== (typed ?? price(s))) return `line ${i + 1} price ${gp}`
    }
  }
  if (out.kind === 'answer') {
    if (u.metric !== l.metric) return `metric ${u.metric}`
    if (l.period && u.period !== l.period) return `period ${u.period}`
    if (l.group_by && u.group_by !== l.group_by) return `group_by ${u.group_by}`
  }
  if (out.kind === 'navigate' && l.href && !out.href.startsWith(l.href)) return `href ${out.href}`
  if (out.kind === 'what_if' && l.lever && (out.levers as Record<string, unknown>)[l.lever] == null) return `levers ${JSON.stringify(out.levers)}`
  return null
}

if (settings) await runCommand(db, 'How much cash do we have?', 'en', { settings }) // load the model first, as before a demo
const rows: { text: string; right: boolean; why: string | null; ms: number; engine: string; wrote: string[] }[] = []
for (const l of labels) {
  const before = counts()
  const t = performance.now()
  const out = await runCommand(db, l.text, /[ëé]|\b(?:factuur|factureer|bestel|hoeveel|welke|wat|omzet|ga naar|boek|dien|maak)\b/i.test(l.text) ? 'nl' : 'en', { settings })
  const ms = Math.round(performance.now() - t)
  const after = counts()
  const wrote = Object.keys(after).filter((k) => after[k] !== before[k] && k !== 'proposals' && k !== 'audit_log') // the proposal and its line in the audit log
  const why = check(l, out) ?? (wrote.length ? `wrote ${wrote.join(', ')}` : null)
  rows.push({ text: l.text, right: !why, why, ms, engine: out.engine, wrote })
  if (why) console.log(`✗ ${l.text}  →  ${why}`)
}

const right = rows.filter((r) => r.right).length
const ms = rows.map((r) => r.ms).sort((a, b) => a - b)
const byKind = Object.fromEntries([...new Set(labels.map((l) => l.expect))].map((k) => [k, `${rows.filter((r, i) => labels[i].expect === k && r.right).length}/${labels.filter((l) => l.expect === k).length}`]))
const summary = { mode, right, of: rows.length, by_kind: byKind, wrote_outside_proposals: rows.filter((r) => r.wrote.length).length, model_used: rows.filter((r) => r.engine.startsWith('ollama')).length, median_ms: ms[ms.length >> 1], slowest_ms: ms[ms.length - 1] }
console.log(JSON.stringify(summary, null, 1))
writeFileSync(new URL(`./sentences/result-${mode}.json`, import.meta.url), JSON.stringify({ summary, rows }, null, 1))
