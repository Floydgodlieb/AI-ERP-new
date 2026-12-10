// How well does Helder read invoices? Scores the labelled PDFs of one set, with the local model or with fixed rules only.
//   npx tsx aitest/score.ts <folder> rules|model [repeats] [--quiet]
// --quiet prints totals only: the hidden set must not teach anyone what is in it. Labels: LABELS.md.
import { readFileSync, writeFileSync } from 'node:fs'
import { aiStatus } from '../src/server/ai/engine'
import { extractInvoice } from '../src/server/ai/extract'
import { certaintyOf, ingestDocument, processDocument, proposalOfDocument } from '../src/server/ai/pipeline'
import { withoutOwn } from '../src/server/ai/own'
import { readDocument } from '../src/server/ai/read'
import { createInvoice, postInvoice, previewTotals } from '../src/server/core/documents'
import { createContact } from '../src/server/core/masterdata'
import { get } from '../src/server/db'
import { accountId, taxCodeId, TEST_COMPANY, testDb } from '../src/server/testing'
import type { AiSettings, ExtractedInvoice } from '../src/shared/types'

interface Label {
  id: string; file: string; layout: string; language: string; type: 'invoice' | 'credit_note' | 'other'; wrong_on_purpose: boolean; note: string
  supplier: string; vat_id: string | null; company_no: string | null; iban: string | null; number: string; date: string; due_date: string | null; currency: string
  lines: { description: string; quantity: string | null; price: string | null; net: string | null; vat_rate: string | null }[]; net: string; vat: string; total: string
}
const [folder, mode, times = '1'] = process.argv.slice(2).filter((a) => !a.startsWith('--'))
const quiet = process.argv.includes('--quiet')
const labels: Label[] = JSON.parse(readFileSync(`${folder}/labels.json`, 'utf8'))
const settings: AiSettings | null = mode === 'model' ? { enabled: true, base_url: 'http://127.0.0.1:11434', model: null, timeout_ms: 180_000 } : null
if (settings && !(await aiStatus(settings)).available) throw new Error('Ollama does not answer: start it, or score with "rules"')
process.env.HELDER_TODAY = '2026-11-17'

/** A decimal text as a whole number of 1/scale; null when it has more digits than that (a price of 0.1234). */
const whole = (s: string | null, scale: number) => {
  if (s == null) return null
  const n = Number(s) * scale
  return Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : null
}
const bare = (s: string | null) => (s ?? '').toLowerCase().normalize('NFD').replace(/[^a-z0-9]/g, '')
// "Jansen B.V." and "Jansen" are the same supplier to a person
const company = (s: string | null) => bare((s ?? '').replace(/\b(b\.?\s?v\.?|v\.?\s?o\.?\s?f\.?|n\.?\s?v\.?|gmbh|ltd\.?|limited|inc\.?|llc|e\.?k\.?)(?=\s|,|$)/gi, ''))

/** Per field: right, wrong, or undefined when the document gives nothing to compare. */
function grade(l: Label, x: ExtractedInvoice): Record<string, boolean | undefined> {
  const type = x.doc_type === 'purchase_invoice' ? 'invoice' : x.doc_type
  if (l.type === 'other') return { type: type === 'other' }
  const abs = (n: number | null) => (n == null ? null : Math.abs(n))
  // every printed value must be there, in order; a line too many or too few makes the lines wrong
  const lines = (read: (r: ExtractedInvoice['lines'][number]) => number | null, label: (r: Label['lines'][number]) => number | null) => {
    if (!l.lines.some((r) => label(r) != null)) return undefined
    return x.lines.length === l.lines.length && l.lines.every((r, i) => label(r) == null || (l.type === 'credit_note' ? Math.abs(read(x.lines[i]) ?? NaN) === Math.abs(label(r)!) : read(x.lines[i]) === label(r)))
  }
  return {
    type: type === l.type,
    supplier: company(x.party.name) === company(l.supplier),
    vat_id: bare(x.party.vat_id) === bare(l.vat_id), company_no: bare(x.party.company_no) === bare(l.company_no), iban: bare(x.party.iban) === bare(l.iban),
    number: bare(x.number) === bare(l.number), date: x.issue_date === l.date, due_date: x.due_date === l.due_date, currency: (x.currency ?? 'EUR') === l.currency,
    net: abs(x.net_cents) === whole(l.net, 100), vat: abs(x.vat_cents) === whole(l.vat, 100), total: abs(x.gross_cents) === whole(l.total, 100),
    line_amounts: lines((r) => r.net_cents, (r) => whole(r.net, 100)), line_quantities: lines((r) => r.qty_milli, (r) => whole(r.quantity, 1000)),
    line_prices: lines((r) => r.unit_price_cents, (r) => whole(r.price, 100)), line_vat_rates: lines((r) => r.vat_rate_bp, (r) => whole(r.vat_rate, 100)),
  }
}

/**
 * The whole way to a proposal, for a supplier Helder has booked before (for a new one it never says "certain").
 * What counts is what would be booked: supplier, number, date and amounts.
 */
async function propose(l: Label, bytes: Uint8Array) {
  const { db } = testDb()
  if (l.type !== 'other') {
    const supplier = createContact(db, { kind: 'supplier', name: l.supplier, vat_id: l.vat_id, company_no: l.company_no, iban: l.iban, currency: l.currency, country: l.vat_id?.slice(0, 2) ?? 'NL' }).id
    for (const day of ['2026-06-01', '2026-07-01', '2026-08-01'])
      postInvoice(db, createInvoice(db, { kind: 'purchase', contact_id: supplier, issue_date: day, currency: l.currency, fx_rate_micro: 900_000, external_ref: `old ${day}`,
        lines: [{ description: 'Eerder', qty_milli: 1000, unit_price_fc: 12_34, tax_code_id: taxCodeId(db, 'NL-P-21'), account_id: accountId(db, '4599') }] }).invoice.id)
  }
  const doc = ingestDocument(db, { filename: l.file, mime: 'application/pdf', bytes }).document
  const started = performance.now()
  const done = await processDocument(db, doc.id, { settings })
  const ms = performance.now() - started
  const id = proposalOfDocument(db, doc.id)
  if (id == null) return { ms, certainty: 'none', right: l.type === 'other', why: done.error }
  const p = get<{ payload: string; confidence: number; evidence: string }>(db, 'SELECT payload, confidence, evidence FROM proposals WHERE id = ?', id)!
  const { invoice } = JSON.parse(p.payload)
  const t = previewTotals(db, invoice)
  // VAT of another country cannot be deducted: Helder must book it as part of the costs
  const foreign = l.vat_id != null && !l.vat_id.startsWith('NL') && Number(l.vat) > 0
  const who = invoice.contact_id == null ? null : get<{ name: string }>(db, 'SELECT name FROM contacts WHERE id = ?', invoice.contact_id)!.name
  const off = l.type === 'other' ? ['not an invoice'] : [
    who !== l.supplier && 'supplier', bare(invoice.external_ref) !== bare(l.number) && 'number', invoice.issue_date !== l.date && 'date', invoice.currency !== l.currency && 'currency',
    Math.abs(t.net_fc) !== whole(foreign ? l.total : l.net, 100) && 'net', Math.abs(t.tax_fc) !== (foreign ? 0 : whole(l.vat, 100)) && 'vat', Math.abs(t.gross_fc) !== whole(l.total, 100) && 'total',
    (t.gross_fc < 0) !== (l.type === 'credit_note') && 'sign',
  ].filter(Boolean)
  return { ms, certainty: certaintyOf(p.confidence), right: off.length === 0, why: off.join(', ') || null, evidence: JSON.parse(p.evidence).filter((e: any) => ['warning', 'check_failed'].includes(e.kind)).map((e: any) => e.text.en) }
}

const rows = []
for (const l of labels) {
  const bytes = new Uint8Array(readFileSync(`${folder}/${l.file}`))
  const page = (await readDocument(bytes.slice(), l.file, 'application/pdf')).text
  const text = withoutOwn(page, TEST_COMPANY, [TEST_COMPANY.iban]) ?? page
  const answers = []
  for (let i = 0; i < Number(times); i++) answers.push(await extractInvoice(text, settings))
  const fields = grade(l, answers[0].extracted)
  const same = answers.every((a) => JSON.stringify(a.extracted) === JSON.stringify(answers[0].extracted))
  rows.push({ label: l, engine: answers[0].engine, fields, same, extracted: answers[0].extracted, ...(await propose(l, bytes)) })
  if (!quiet) {
    const wrong = Object.entries(fields).filter(([, ok]) => ok === false).map(([f]) => f)
    const r = rows[rows.length - 1]
    console.log(`${l.id} ${l.language} ${l.type}${l.wrong_on_purpose ? ' (wrong on purpose)' : ''} [${l.layout}] ${r.engine} ${Math.round(r.ms / 100) / 10}s ${r.certainty}${r.right ? '' : ` NOT RIGHT: ${r.why}`}${same ? '' : ' UNSTABLE'}${wrong.length ? `\n      misread: ${wrong.join(', ')}` : ''}`)
  }
}

const pct = (n: number, of: number) => `${n}/${of} (${of ? Math.round((1000 * n) / of) / 10 : 0}%)`
const fieldNames = ['type', 'supplier', 'vat_id', 'company_no', 'iban', 'number', 'date', 'due_date', 'currency', 'net', 'vat', 'total', 'line_amounts', 'line_quantities', 'line_prices', 'line_vat_rates']
const graded = fieldNames.map((f) => ({ field: f, right: rows.filter((r) => r.fields[f]).length, of: rows.filter((r) => r.fields[f] != null).length }))
const bills = rows.filter((r) => r.label.type !== 'other')
const good = bills.filter((r) => !r.label.wrong_on_purpose)
const sure = rows.filter((r) => r.certainty === 'sure')
const ms = bills.map((r) => r.ms).sort((a, b) => a - b)
const summary = {
  set: folder.split(/[\\/]/).pop(), mode, engine: [...new Set(rows.map((r) => r.engine))], documents: rows.length, repeats: Number(times), fields: graded,
  all_fields: { right: graded.reduce((s, g) => s + g.right, 0), of: graded.reduce((s, g) => s + g.of, 0) },
  ready_to_book: { right: good.filter((r) => r.right).length, of: good.length },
  by_language: Object.fromEntries([...new Set(good.map((r) => r.label.language))].map((k) => [k, { right: good.filter((r) => r.label.language === k && r.right).length, of: good.filter((r) => r.label.language === k).length }])),
  certain: { right: sure.filter((r) => r.right && !r.label.wrong_on_purpose).length, of: sure.length },
  certain_but_wrong: sure.filter((r) => !r.right || r.label.wrong_on_purpose).length,
  mistakes_flagged: { right: bills.filter((r) => r.label.wrong_on_purpose && r.certainty !== 'sure').length, of: bills.filter((r) => r.label.wrong_on_purpose).length },
  same_every_time: { right: rows.filter((r) => r.same).length, of: rows.length },
  seconds: { median: Math.round(ms[ms.length >> 1] / 100) / 10, slowest: Math.round(ms[ms.length - 1] / 100) / 10 },
}
console.log(`\n${summary.set}, ${mode}: ${rows.length} documents, read by ${summary.engine.join(' + ')}`)
for (const g of graded) console.log(`  ${g.field.padEnd(16)} ${pct(g.right, g.of)}`)
for (const [k, v] of Object.entries({ 'all fields': summary.all_fields, 'ready to book': summary.ready_to_book, 'certain = right': summary.certain, 'mistakes flagged': summary.mistakes_flagged, 'same every time': summary.same_every_time })) console.log(`${k.padEnd(18)} ${pct(v.right, v.of)}`)
console.log(`certain but wrong  ${summary.certain_but_wrong}\nby language        ${JSON.stringify(summary.by_language)}\nseconds            median ${summary.seconds.median}, slowest ${summary.seconds.slowest}`)
writeFileSync(`${folder}/result-${mode}.json`, JSON.stringify(quiet ? { summary } : { summary, rows }, null, 1))
