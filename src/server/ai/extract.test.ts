import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings } from '../../shared/types'
import { checkExtraction } from './checks'
import { extractInvoice } from './extract'
import { FIXTURES, ORDERS, score } from './fixtures'
import { parseByRules } from './rules/invoice'

// ---------------------------------------------------------------- a fake Ollama daemon (as in engine.test.ts)

let server: Server
let settings: AiSettings
let calls: any[] // chat request bodies
let tagCalls: number
let chat: (body: any) => { status?: number; body: unknown }

const says = (data: unknown, extra: object = {}) => ({
  body: { message: { role: 'assistant', content: JSON.stringify(data) }, done: true, done_reason: 'stop', prompt_eval_count: 5000, ...extra },
})

beforeEach(async () => {
  calls = []
  tagCalls = 0
  chat = () => ({ status: 500, body: { error: 'no reply set' } })
  server = createServer((req, res) => {
    if (req.url === '/api/tags') {
      tagCalls++
      return res.end(JSON.stringify({ models: [{ name: 'llama3.1:latest', size: 1000, capabilities: ['completion'] }] }))
    }
    let raw = ''
    req.on('data', (c) => (raw += c)).on('end', () => {
      calls.push(JSON.parse(raw))
      const reply = chat(calls.at(-1))
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body))
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  settings = { enabled: true, base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: null, timeout_ms: 0 }
})
afterEach(() => {
  server.closeAllConnections()
  server.close()
})

const fixture = (name: string) => FIXTURES.find((f) => f.name === name)!
const mixed = fixture('nl_mixed_rates')

// What the model answers for the fixtures, in its own shape: decimals, a VAT row per rate, a payment term.
const MIXED = {
  document_type: 'invoice',
  supplier_name: 'Groothandel De Linde B.V.', supplier_company_number: '30123456', supplier_vat_id: 'NL001234567B01', supplier_iban: 'NL91ABNA0417164300',
  invoice_number: '2026-10417', invoice_date: '2026-11-03', due_date: '2026-12-03', payment_term_days: 30, currency: 'EUR',
  lines: [
    { description: 'Biologische koffiebonen 1kg', quantity: 120, unit_price: 12.5, vat_rate_percent: 9, line_total_excl_vat: 1500 },
    { description: 'Papieren bekers 250 st.', quantity: 10, unit_price: 18.9, vat_rate_percent: 21, line_total_excl_vat: 189 },
    { description: 'Bezorgkosten', quantity: 1, unit_price: 35, vat_rate_percent: 21, line_total_excl_vat: 35 },
  ],
  vat_breakdown: [{ vat_rate_percent: 9, vat_amount: 135 }, { vat_rate_percent: 21, vat_amount: 47.04 }],
  total_excl_vat: 1724, total_incl_vat: 1906.04,
}

describe('extractInvoice with a model', () => {
  it('sends the research prompt and schema, and converts the answer in code', async () => {
    chat = () => says(MIXED)
    const r = await extractInvoice(mixed.text, settings)
    expect(r).toEqual({ extracted: mixed.truth, engine: 'ollama:llama3.1:latest' })

    expect(calls).toHaveLength(1)
    const [system, user] = calls[0].messages
    expect(system.content).toMatch(/^You are a data-extraction engine for supplier invoices written in Dutch, English or German\.\nRules:\n- Copy values from the document\. Never calculate/)
    expect(system.content).toMatch(/"\(customer\)" is the customer the invoice is addressed to\. It is never the supplier\./)
    expect(system.content).toMatch(/Without VAT both are the same\.\nReturn only JSON\.$/)
    expect(user).toEqual({ role: 'user', content: `Invoice text:\n"""\n${mixed.text}\n"""` })
    expect(calls[0].options.num_predict).toBe(4000)
    expect(calls[0].format.required).toEqual([
      'document_type', 'supplier_name', 'supplier_company_number', 'supplier_vat_id', 'supplier_iban', 'invoice_number', 'invoice_date', 'due_date',
      'payment_term_days', 'currency', 'lines', 'vat_breakdown', 'total_excl_vat', 'total_incl_vat',
    ])
    expect(calls[0].format.properties.currency).toEqual({ type: 'string', enum: ['EUR', 'USD', 'GBP'] })
    expect(calls[0].format.properties.document_type.enum).toEqual(['invoice', 'credit_note', 'quotation', 'order_confirmation', 'delivery_note', 'reminder', 'statement', 'other'])
    expect(calls[0].format.properties.lines.items.required).toEqual(['description', 'quantity', 'unit_price', 'vat_rate_percent', 'line_total_excl_vat'])
  })

  it('keeps the same system prompt for every invoice (prefix cache)', async () => {
    chat = () => says(MIXED)
    await extractInvoice(mixed.text, settings)
    await extractInvoice(fixture('en_gbp').text, settings)
    expect(calls[1].messages[0].content).toBe(calls[0].messages[0].content)
  })

  it('does in code what the model gets wrong: invented KvK, its own due date, spaces in the IBAN, missing line rates', async () => {
    const f = fixture('nl_services_term_discount')
    chat = () => says({
      document_type: 'invoice',
      supplier_name: 'Installatiebedrijf Van Dijk V.O.F.',
      supplier_company_number: '12345678', // made from the VAT digits, as measured
      supplier_vat_id: 'NL123456789B01', supplier_iban: 'NL20 INGB 0001 2345 67',
      invoice_number: '26-0931', invoice_date: '2026-11-05',
      due_date: '2026-11-20', // computed by the model, and wrong
      payment_term_days: 14, currency: 'EUR',
      lines: [
        { description: 'Arbeid monteur (uren)', quantity: 2.5, unit_price: 68, vat_rate_percent: null, line_total_excl_vat: 170 },
        { description: 'Materiaal: koperleiding 15mm', quantity: 12, unit_price: 4.35, vat_rate_percent: null, line_total_excl_vat: 52.2 },
        { description: 'Korting vaste klant', quantity: 1, unit_price: -20, vat_rate_percent: null, line_total_excl_vat: -20 },
      ],
      vat_breakdown: [{ vat_rate_percent: 21, vat_amount: 42.46 }],
      total_excl_vat: 202.2, total_incl_vat: 244.66,
    })
    expect((await extractInvoice(f.text, settings)).extracted).toEqual({ ...f.truth, vat_rows: [{ rate_bp: 2100, base_cents: 20220, vat_cents: 4246 }] })
  })

  it('stores a credit note with positive amounts', async () => {
    const f = fixture('nl_credit_note')
    chat = () => says({
      ...MIXED, document_type: 'credit_note', invoice_number: 'CN-2026-0057', invoice_date: '2026-11-12', due_date: null, payment_term_days: null,
      lines: [
        { description: 'Retour: Papieren bekers 250 st.', quantity: -4, unit_price: 18.9, vat_rate_percent: 21, line_total_excl_vat: -75.6 },
        { description: 'Retour: Biologische koffiebonen 1kg', quantity: -10, unit_price: 12.5, vat_rate_percent: 9, line_total_excl_vat: -125 },
      ],
      vat_breakdown: [{ vat_rate_percent: 9, vat_amount: -11.25 }, { vat_rate_percent: 21, vat_amount: -15.88 }],
      total_excl_vat: -200.6, total_incl_vat: -227.73,
    })
    const r = await extractInvoice(f.text, settings)
    expect(r.extracted).toEqual(f.truth)
    expect(checkExtraction(r.extracted, { today: '2026-11-16' }).certainty).toBe('sure')
  })

  it('no VAT rows and net = gross: VAT 0; e-mail and country come from the rules', async () => {
    const f = fixture('eu_reverse_charge')
    chat = () => says({
      document_type: 'invoice',
      supplier_name: 'Kaffeetechnik Brandt GmbH', supplier_company_number: null, supplier_vat_id: 'DE811907980',
      supplier_iban: 'DE89170400440532013000', // llama3.1's actual answer: one digit off; the rules' reading replaces it
      invoice_number: 'RE-2026-1187', invoice_date: '2026-11-02', due_date: '2026-12-02', payment_term_days: null, currency: 'EUR',
      lines: [
        { description: 'Espresso grinder EK-43 burr set', quantity: 2, unit_price: 185, vat_rate_percent: null, line_total_excl_vat: 370 },
        { description: 'Group head gasket 58 mm (10 pcs)', quantity: 5, unit_price: 24.8, vat_rate_percent: null, line_total_excl_vat: 124 },
        { description: 'Freight DHL Express', quantity: 1, unit_price: 39.5, vat_rate_percent: null, line_total_excl_vat: 39.5 },
      ],
      vat_breakdown: [], total_excl_vat: 533.5, total_incl_vat: 533.5,
    })
    const r = await extractInvoice(f.text, settings)
    expect(score(r.extracted, f.truth).misses).toEqual(['party.street', 'party.postal_code', 'party.city']) // the rules read Dutch addresses only
    expect(r.extracted).toMatchObject({ vat_cents: 0, due_date: '2026-12-02', party: { email: 'info@kaffeetechnik-brandt.example', country: 'DE' } })
  })

  it('replaces identifiers that are not printed in the document by what the rules read, and reads a date the model left as printed', async () => {
    chat = () => says({ ...MIXED, supplier_company_number: '001234567', supplier_vat_id: 'NL999999999B99', supplier_iban: 'NL91ABNA0417164800', invoice_number: 'INV-1', invoice_date: '03-11-2026', due_date: 'unknown', payment_term_days: null })
    const { extracted } = await extractInvoice(mixed.text, settings)
    expect(extracted.party).toMatchObject({ name: 'Groothandel De Linde B.V.', company_no: null, vat_id: 'NL001234567B01', iban: 'NL91ABNA0417164300', country: 'NL' })
    expect(extracted).toMatchObject({ number: '2026-10417', issue_date: '2026-11-03', due_date: '2026-12-03' }) // the term printed on the page
  })

  it('an unprinted identifier the rules cannot find either becomes null; null from the model stays null', async () => {
    const text = mixed.text.replace('IBAN NL91 ABNA 0417 1643 00 | ', '').replace('Factuurnummer: 2026-10417\n', '')
    chat = () => says({ ...MIXED, supplier_vat_id: null, supplier_company_number: null })
    const { extracted } = await extractInvoice(text, settings)
    expect(extracted.party).toMatchObject({ iban: null, vat_id: null, company_no: null, country: 'NL' }) // the country still comes from the rules' reading
    expect(extracted.number).toBeNull()
  })

  it('converts decimals that are not exact in binary, and survives absurd values', async () => {
    chat = () => says({
      ...MIXED,
      lines: [
        { description: '  ', quantity: 0.1 + 0.2, unit_price: 4.35, vat_rate_percent: 5.5, line_total_excl_vat: 0.1 + 0.2 },
        { description: 'barcode', quantity: 8719000012345000, unit_price: 1e300, vat_rate_percent: 21, line_total_excl_vat: 1.15 },
      ],
    })
    const { extracted } = await extractInvoice(mixed.text, settings)
    expect(extracted.lines).toEqual([
      { description: '-', qty_milli: 300, unit_price_cents: 435, net_cents: 30, vat_rate_bp: 550 },
      { description: 'barcode', qty_milli: null, unit_price_cents: null, net_cents: 115, vat_rate_bp: 2100 },
    ])
    expect(() => checkExtraction(extracted, { today: '2026-11-16' })).not.toThrow()
  })
})

describe('fallback to the rules', () => {
  const rules = { extracted: parseByRules(mixed.text), engine: 'rules' }

  it.each([
    ['output cut off', () => says(MIXED, { done_reason: 'length' })],
    ['HTTP 500', () => ({ status: 500, body: { error: 'boom' } })],
    ['schema-invalid output', () => says({ ...MIXED, total_incl_vat: '1906,04' })],
    ['truncated prompt', () => says(MIXED, { prompt_eval_count: 20 })],
  ])('%s', async (_, reply) => {
    chat = reply
    expect(await extractInvoice(mixed.text, settings)).toEqual(rules)
    expect(calls).toHaveLength(1)
  })

  it('daemon down', async () => {
    server.close()
    expect(await extractInvoice(mixed.text, settings)).toEqual(rules)
  })

  it('no settings or AI switched off: no request at all', async () => {
    expect(await extractInvoice(mixed.text, null)).toEqual(rules)
    expect(await extractInvoice(mixed.text, { ...settings, enabled: false })).toEqual(rules)
    expect([tagCalls, calls.length]).toEqual([0, 0])
  })

  it.each(FIXTURES)('$name: rules only gives the rules reading', async (f) => {
    expect(await extractInvoice(f.text, null)).toEqual({ extracted: parseByRules(f.text), engine: 'rules' })
  })
})

describe('document type comes from the rules', () => {
  it('other text is not sent to the model', async () => {
    const r = await extractInvoice('Beste klant,\n\nPer 1 januari wijzigen onze openingstijden.', settings)
    expect(r).toMatchObject({ engine: 'rules', extracted: { doc_type: 'other', lines: [], number: null } })
    expect([tagCalls, calls.length]).toEqual([0, 0])
  })

  it('an order e-mail gets the order prompt; sender, date and address come from the rules', async () => {
    const f = ORDERS[0]
    chat = () => says({ customer_name: 'Café De Brug', lines: [{ description: 'Biologische koffiebonen 1kg', quantity: 20 }, { description: 'Papieren bekers 250 st.', quantity: 6 }, { description: 'Losse thee Earl Grey', quantity: 2.5 }, { description: ' ', quantity: null }] })
    expect(await extractInvoice(f.text, settings)).toEqual({ extracted: f.truth, engine: 'ollama:llama3.1:latest' })
    expect(calls[0].messages[0].content).toMatch(/^You are a data-extraction engine for e-mails in which a customer orders products/)
    expect(calls[0].messages[1].content).toBe(`E-mail:\n"""\n${f.text}\n"""`)
    expect(calls[0].options.num_predict).toBe(400)
    expect(calls[0].format.required).toEqual(['customer_name', 'lines'])
  })

  it('an order: the sender name stands in when the model finds no customer; a line without quantity stays without', async () => {
    chat = () => says({ customer_name: null, lines: [{ description: 'Espressomachine', quantity: null }] })
    const { extracted } = await extractInvoice(ORDERS[0].text, settings)
    expect(extracted.party.name).toBe('Café De Brug')
    expect(extracted.lines).toEqual([{ description: 'Espressomachine', qty_milli: null, unit_price_cents: null, net_cents: null, vat_rate_bp: null }])
  })

  it('an order falls back to the rules as well', async () => {
    chat = () => says({ customer_name: 5 })
    expect(await extractInvoice(ORDERS[1].text, settings)).toEqual({ extracted: ORDERS[1].truth, engine: 'rules' })
  })
})

// ---------------------------------------------------------------- the real daemon (HELDER_OLLAMA_TEST=1)

describe.skipIf(process.env.HELDER_OLLAMA_TEST !== '1')('live Ollama over all fixtures', () => {
  it('reads the fixtures with llama3.1', async () => {
    const live: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: 'llama3.1', timeout_ms: 0 }
    const rows = []
    for (const f of FIXTURES) {
      const started = performance.now()
      const r = await extractInvoice(f.text, live)
      const ms = Math.round(performance.now() - started)
      const s = score(r.extracted, f.truth)
      const checked = checkExtraction(r.extracted, { today: '2026-11-16' })
      const afterChecks = score(checked.extracted, f.truth)
      rows.push({ name: f.name, engine: r.engine, ms, fields: s.fields, misses: s.misses, afterChecks: afterChecks.misses, certainty: checked.certainty, score: checked.score })
    }
    console.log(rows.map((r) => `${r.name}: ${r.fields - r.misses.length}/${r.fields} in ${r.ms} ms, ${r.certainty} (${r.score}) [${r.engine}]${r.misses.length ? ` misses: ${r.misses.join(', ')}` : ''}${r.afterChecks.join() !== r.misses.join() ? ` | after checks: ${r.afterChecks.join(', ') || 'none'}` : ''}`).join('\n'))
    const fields = rows.reduce((n, r) => n + r.fields, 0)
    const missed = rows.reduce((n, r) => n + r.misses.length, 0)
    console.log(`total: ${fields - missed}/${fields} fields (${((100 * (fields - missed)) / fields).toFixed(1)}%), ${rows.reduce((n, r) => n + r.ms, 0)} ms`)

    expect(rows.map((r) => r.engine)).toEqual(FIXTURES.map(() => 'ollama:llama3.1:latest'))
    expect(missed / fields).toBeLessThan(0.1)
    // whatever the model read, the document with the arithmetic error never passes as sure
    expect(rows.find((r) => r.name === 'nl_arithmetic_error')!.certainty).not.toBe('sure')
  }, 900_000)
})
