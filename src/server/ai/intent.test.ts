import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings } from '../../shared/types'
import { Intent, parseCommand, resolvePeriod } from './intent'
import { blankIntent } from './rules/intent'

const TODAY = '2026-11-16' // a Monday in November: "maart" is 4 months ahead, "januari" 2
const NO_LEVERS = { growth_bp: null, payment_delay_days: null, hire_monthly_cents: null, hire_start_month: null, one_off_cents: null, one_off_month: null }
const line = (description: string, qty_milli: number, unit_price_cents: number | null = null) => ({ description, qty_milli, unit_price_cents })
const want = (intent: Intent['intent'], slots: Partial<Intent> = {}): Intent => ({ ...blankIntent(intent), ...slots })

// ---------------------------------------------------------------- the pattern parser

const RULE_CASES: [string, Intent][] = [
  // sales invoices
  ['factuur Bakkerij Jansen 3 uur à €85', want('create_sales_invoice', { contact_name: 'Bakkerij Jansen', lines: [line('uur', 3000, 8500)] })],
  ['Factureer De Vries 2,5 uur consultancy à 80 euro', want('create_sales_invoice', { contact_name: 'De Vries', lines: [line('uur consultancy', 2500, 8000)] })],
  ['maak een factuur voor Café De Gouden Lepel: 10 x Espresso 1kg à 24,50 en 2 uur training à €85',
    want('create_sales_invoice', { contact_name: 'Café De Gouden Lepel', lines: [line('Espresso 1kg', 10000, 2450), line('uur training', 2000, 8500)] })],
  ['invoice Acme for 5 x Espresso beans at 12.50', want('create_sales_invoice', { contact_name: 'Acme', lines: [line('Espresso beans', 5000, 1250)] })],
  ['bill Brasserie Lumière 3 hours training at €85 each.', want('create_sales_invoice', { contact_name: 'Brasserie Lumière', lines: [line('hours training', 3000, 8500)] })],
  ['factuur voor Jansen', want('create_sales_invoice', { contact_name: 'Jansen' })],
  // purchase orders
  ['bestel 50 kg Espresso bonen bij Branderij Van Dijk', want('create_purchase_order', { contact_name: 'Branderij Van Dijk', lines: [line('kg Espresso bonen', 50000)] })],
  ['bestel 12 Decaf 1kg à 15,50 bij Branderij Van Dijk', want('create_purchase_order', { contact_name: 'Branderij Van Dijk', lines: [line('Decaf 1kg', 12000, 1550)] })],
  ['order 20 boxes of cups from Packaging Co', want('create_purchase_order', { contact_name: 'Packaging Co', lines: [line('boxes of cups', 20000)] })],
  // questions about figures
  ['omzet per klant dit kwartaal', want('query', { metric: 'revenue', group_by: 'customer', period: 'this_quarter' })],
  ['kosten vorige maand', want('query', { metric: 'expenses', period: 'last_month' })],
  ['winst Q3', want('query', { metric: 'profit', period: 'q3' })],
  ['derde kwartaal omzet', want('query', { metric: 'revenue', period: 'q3' })],
  ['wat was mijn omzet in oktober?', want('query', { metric: 'revenue', period: 'm10' })],
  ['kosten mei 2025', want('query', { metric: 'expenses', period: 'm5', year: 2025 })],
  ['marge per product 2025', want('query', { metric: 'margin', group_by: 'product', period: 'full_year', year: 2025 })],
  ['omzet per maand 2026', want('query', { metric: 'revenue', group_by: 'month', period: 'full_year', year: 2026 })],
  ['revenue by customer last quarter', want('query', { metric: 'revenue', group_by: 'customer', period: 'last_quarter' })],
  ['What was our profit in Q2 2025?', want('query', { metric: 'profit', period: 'q2', year: 2025 })],
  ['expenses by supplier this year', want('query', { metric: 'expenses', group_by: 'supplier', period: 'this_year' })],
  ['hoeveel btw moet ik betalen', want('query', { metric: 'vat_due' })],
  ['how much VAT do I have to pay this quarter?', want('query', { metric: 'vat_due', period: 'this_quarter' })],
  ['wie moet mij nog betalen', want('query', { metric: 'receivables' })],
  ['openstaande facturen', want('query', { metric: 'receivables' })],
  ['toon openstaande facturen', want('query', { metric: 'receivables' })], // "toon" + no page name is a question
  ['who still owes us money?', want('query', { metric: 'receivables' })],
  ['wat moet ik nog betalen aan leveranciers', want('query', { metric: 'payables' })],
  ['voorraad Espresso 1kg', want('query', { metric: 'stock_level', sku: 'Espresso 1kg' })],
  ['how many grinders do we have in stock?', want('query', { metric: 'stock_level', sku: 'grinders' })],
  ['banksaldo', want('query', { metric: 'cash_balance' })],
  ['hoe lang kunnen we nog vooruit', want('query', { metric: 'cash_runway' })],
  ['runway', want('query', { metric: 'cash_runway' })],
  // navigation
  ['ga naar bank', want('navigate', { page: 'bank' })],
  ['open btw', want('navigate', { page: 'tax' })],
  ['go to the VAT return', want('navigate', { page: 'tax' })],
  ['Open instellingen', want('navigate', { page: 'settings' })],
  // what if
  ['wat als ik in maart iemand aanneem voor 4.500 per maand', want('what_if', { levers: { ...NO_LEVERS, hire_monthly_cents: 450_000, hire_start_month: 4 } })],
  ['what if we hire someone in January 2027 for 4,500 a month', want('what_if', { levers: { ...NO_LEVERS, hire_monthly_cents: 450_000, hire_start_month: 2 } })],
  ['wat als de omzet 10% daalt en klanten 14 dagen later betalen', want('what_if', { levers: { ...NO_LEVERS, growth_bp: -1000, payment_delay_days: 14 } })],
  ['what if revenue grows 2.5%', want('what_if', { levers: { ...NO_LEVERS, growth_bp: 250 } })],
  ['wat als klanten 2 weken eerder betalen', want('what_if', { levers: { ...NO_LEVERS, payment_delay_days: -14 } })],
  ['wat als ik volgende maand 20k investeer in een machine', want('what_if', { levers: { ...NO_LEVERS, one_off_cents: 2_000_000, one_off_month: 1 } })],
  ['wat als ik de prijzen 5% verhoog', want('what_if', { levers: NO_LEVERS })], // no price lever: not read as revenue growth
  // not a command
  ['hallo daar', want('unknown')],
  ['order status', want('unknown')],
  ['', want('unknown')],
]

describe('parseCommand without a model', () => {
  it.each(RULE_CASES)('%s', async (text, expected) => {
    const r = await parseCommand(text, null, { today: TODAY })
    expect(r).toEqual({ intent: expected, engine: 'rules' })
    expect(Intent.parse(r.intent)).toEqual(r.intent)
  })
})

// ---------------------------------------------------------------- resolvePeriod

describe('resolvePeriod', () => {
  const range = (from: string, to: string) => ({ from, to })

  it('resolves every token for a date in the middle of a quarter', () => {
    const on = (p: Parameters<typeof resolvePeriod>[0], year: number | null = null) => resolvePeriod(p, year, '2026-11-18') // a Wednesday
    expect(on('today')).toEqual(range('2026-11-18', '2026-11-18'))
    expect(on('this_week')).toEqual(range('2026-11-16', '2026-11-22'))
    expect(on('this_month')).toEqual(range('2026-11-01', '2026-11-30'))
    expect(on('last_month')).toEqual(range('2026-10-01', '2026-10-31'))
    expect(on('this_quarter')).toEqual(range('2026-10-01', '2026-12-31'))
    expect(on('last_quarter')).toEqual(range('2026-07-01', '2026-09-30'))
    expect(on('this_year')).toEqual(range('2026-01-01', '2026-12-31'))
    expect(on('last_year')).toEqual(range('2025-01-01', '2025-12-31'))
    expect(on('q1')).toEqual(range('2026-01-01', '2026-03-31'))
    expect(on('q2')).toEqual(range('2026-04-01', '2026-06-30'))
    expect(on('q3')).toEqual(range('2026-07-01', '2026-09-30'))
    expect(resolvePeriod('m10', null, '2026-11-17')).toEqual(range('2026-10-01', '2026-10-31'))
    expect(resolvePeriod('m12', null, '2026-11-17')).toEqual(range('2025-12-01', '2025-12-31')) // not started yet this year
    expect(resolvePeriod('m2', 2024, '2026-11-17')).toEqual(range('2024-02-01', '2024-02-29'))
    expect(on('q4')).toEqual(range('2026-10-01', '2026-12-31'))
    expect(on('q1', 2025)).toEqual(range('2025-01-01', '2025-03-31'))
  })

  it('switches quarter exactly on the boundary', () => {
    expect(resolvePeriod('this_quarter', null, '2026-03-31')).toEqual(range('2026-01-01', '2026-03-31'))
    expect(resolvePeriod('this_quarter', null, '2026-04-01')).toEqual(range('2026-04-01', '2026-06-30'))
    expect(resolvePeriod('last_quarter', null, '2026-04-01')).toEqual(range('2026-01-01', '2026-03-31'))
    expect(resolvePeriod('last_quarter', null, '2026-12-31')).toEqual(range('2026-07-01', '2026-09-30'))
  })

  it('crosses the year end going back', () => {
    expect(resolvePeriod('last_month', null, '2026-01-15')).toEqual(range('2025-12-01', '2025-12-31'))
    expect(resolvePeriod('last_quarter', null, '2026-02-10')).toEqual(range('2025-10-01', '2025-12-31'))
    expect(resolvePeriod('this_week', null, '2026-01-01')).toEqual(range('2025-12-29', '2026-01-04'))
  })

  it('handles month lengths', () => {
    expect(resolvePeriod('last_month', null, '2024-03-31')).toEqual(range('2024-02-01', '2024-02-29'))
    expect(resolvePeriod('last_month', null, '2026-03-31')).toEqual(range('2026-02-01', '2026-02-28'))
  })

  it('full_year and none take the written year, else the current one', () => {
    expect(resolvePeriod('full_year', 2025, TODAY)).toEqual(range('2025-01-01', '2025-12-31'))
    expect(resolvePeriod('full_year', null, TODAY)).toEqual(range('2026-01-01', '2026-12-31'))
    expect(resolvePeriod('none', null, TODAY)).toEqual(range('2026-01-01', '2026-12-31'))
    expect(resolvePeriod('none', 2024, TODAY)).toEqual(range('2024-01-01', '2024-12-31'))
  })
})

// ---------------------------------------------------------------- a fake Ollama daemon (as in engine.test.ts)

const MODEL_BLANK = {
  intent: 'unknown', contact_name: null, lines: [], amount: null, invoice_number: null, sku: null, metric: 'none', group_by: 'none', period: 'none', year: null,
  page: 'none', growth_pct: null, payment_delay_days: null, hire_monthly_cost: null, hire_start_month: null, one_off_cost: null, one_off_month: null,
}

describe('parseCommand with a model', () => {
  let server: Server
  let settings: AiSettings
  let reply: unknown // what the model "generates"
  let calls: any[]

  beforeEach(async () => {
    calls = []
    server = createServer((req, res) => {
      if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'llama3.1:latest', size: 1000, capabilities: ['completion'] }] }))
      let raw = ''
      req.on('data', (c) => (raw += c)).on('end', () => {
        calls.push(JSON.parse(raw))
        res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(reply) }, done: true, done_reason: 'stop', prompt_eval_count: 5000 }))
      })
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    settings = { enabled: true, base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: null, timeout_ms: 0 }
  })
  afterEach(() => {
    server.closeAllConnections()
    server.close()
  })
  const ask = (text: string) => parseCommand(text, settings, { today: TODAY })

  it('sends the command as the user message and converts the model numbers in code', async () => {
    reply = { ...MODEL_BLANK, intent: 'create_sales_invoice', contact_name: ' Jansen BV ', lines: [{ description: 'uur consultancy', quantity: 2.5, unit_price: 80 }, { description: 'reiskosten', quantity: 1, unit_price: null }] }
    const r = await ask('  factureer Jansen BV 2,5 uur consultancy à €80 en reiskosten ')
    expect(r).toEqual({
      engine: 'ollama:llama3.1:latest',
      intent: want('create_sales_invoice', { contact_name: 'Jansen BV', lines: [line('uur consultancy', 2500, 8000), line('reiskosten', 1000)] }),
    })
    expect(Intent.parse(r.intent)).toEqual(r.intent)
    expect(calls).toHaveLength(1)
    expect(calls[0].messages[0].content).toMatch(/^You convert one command/)
    expect(calls[0].messages[1]).toEqual({ role: 'user', content: 'factureer Jansen BV 2,5 uur consultancy à €80 en reiskosten' })
    expect(calls[0].options.num_predict).toBe(400)
    expect(calls[0].format.required).toEqual(Object.keys(MODEL_BLANK))
    expect(calls[0].format.properties.intent.enum).toContain('what_if')
    expect(calls[0].format.properties.page.enum).toEqual(['none', 'overview', 'inbox', 'sales', 'purchases', 'inventory', 'bank', 'forecast', 'books', 'tax', 'contacts', 'settings'])
  })

  it('turns an expense amount into cents and keeps the query slots', async () => {
    reply = { ...MODEL_BLANK, intent: 'record_expense', contact_name: 'Shell', amount: 45.9 }
    expect((await ask('getankt bij Shell €45,90')).intent).toEqual(want('record_expense', { contact_name: 'Shell', amount_cents: 4590 }))
    reply = { ...MODEL_BLANK, intent: 'query', metric: 'margin', group_by: 'product', period: 'q3', year: 2025, sku: '' }
    expect((await ask('marge per product Q3 2025')).intent).toEqual(want('query', { metric: 'margin', group_by: 'product', period: 'q3', year: 2025 }))
    expect((await ask('marge per product dit jaar')).intent.year).toBeNull() // a year that is not written is dropped
  })

  it('keeps a stock correction to zero, and drops other lines without a quantity or a name', async () => {
    reply = { ...MODEL_BLANK, intent: 'adjust_stock', sku: 'ESP-1KG', lines: [{ description: '', quantity: 0, unit_price: null }] }
    expect((await ask('voorraad corrigeren ESP-1KG naar 0')).intent).toEqual(want('adjust_stock', { sku: 'ESP-1KG', lines: [line('', 0)] }))
    reply = { ...MODEL_BLANK, intent: 'create_sales_invoice', contact_name: 'Jansen', lines: [{ description: 'uur', quantity: 0, unit_price: 85 }, { description: ' ', quantity: 2, unit_price: 85 }] }
    expect((await ask('factuur Jansen')).intent.lines).toEqual([])
    reply = { ...MODEL_BLANK, intent: 'create_sales_invoice', contact_name: 'Jansen', lines: [{ description: 'Filterpapier', quantity: 2, unit_price: 80 }, { description: 'advies', quantity: 1, unit_price: 1250 }] }
    expect((await ask('factuur Jansen 2 x Filterpapier en 1 advies à € 1.250,00')).intent.lines).toEqual([line('Filterpapier', 2000), line('advies', 1000, 125_000)]) // a price that is not written is dropped
  })

  it('converts what-if levers: percent to basis points, calendar month to months ahead', async () => {
    reply = { ...MODEL_BLANK, intent: 'what_if', growth_pct: -12.5, payment_delay_days: 14, hire_monthly_cost: 4500, hire_start_month: 3, one_off_cost: 20000, one_off_month: 11 }
    expect((await ask('wat als ...')).intent).toEqual(want('what_if', {
      levers: { growth_bp: -1250, payment_delay_days: 14, hire_monthly_cents: 450_000, hire_start_month: 4, one_off_cents: 2_000_000, one_off_month: 0 },
    }))
    reply = { ...MODEL_BLANK, intent: 'what_if', hire_monthly_cost: 4500, hire_start_month: 13 } // not a month
    expect((await ask('wat als ...')).intent.levers).toEqual({ ...NO_LEVERS, hire_monthly_cents: 450_000 })
  })

  it('keeps page only for navigate, and levers only for what_if', async () => {
    reply = { ...MODEL_BLANK, intent: 'navigate', page: 'forecast' }
    expect((await ask('laat de prognose zien')).intent).toEqual(want('navigate', { page: 'forecast' }))
    reply = { ...MODEL_BLANK, intent: 'query', metric: 'revenue', page: 'sales', growth_pct: 10 }
    expect((await ask('omzet')).intent).toEqual(want('query', { metric: 'revenue' }))
  })

  it('uses the patterns when the model says unknown, names no page or gives no lever', async () => {
    reply = MODEL_BLANK
    expect(await ask('open btw')).toEqual({ intent: want('navigate', { page: 'tax' }), engine: 'rules' })
    reply = { ...MODEL_BLANK, intent: 'navigate' }
    expect(await ask('ga naar bank')).toEqual({ intent: want('navigate', { page: 'bank' }), engine: 'rules' })
    reply = { ...MODEL_BLANK, intent: 'what_if', metric: 'profit' } // seen live on "wat is ..."
    expect(await ask('wat is de zin van het leven')).toEqual({ intent: want('unknown'), engine: 'rules' })
    expect(await ask('wat als mijn grootste klant wegvalt')).toEqual({ intent: want('what_if', { levers: NO_LEVERS }), engine: 'rules' })
    expect(calls).toHaveLength(4)
  })

  it('reports the model when neither it nor the patterns understand', async () => {
    reply = MODEL_BLANK
    expect(await ask('wat is de zin van het leven')).toEqual({ intent: want('unknown'), engine: 'ollama:llama3.1:latest' })
  })

  it('falls back to the patterns on output that breaks the schema', async () => {
    reply = { ...MODEL_BLANK, intent: 'dance' }
    expect(await ask('omzet per klant dit kwartaal')).toEqual({ intent: want('query', { metric: 'revenue', group_by: 'customer', period: 'this_quarter' }), engine: 'rules' })
    reply = { ...MODEL_BLANK, intent: 'query', year: 2025.5 }
    expect((await ask('banksaldo')).engine).toBe('rules')
  })

  it('falls back when the daemon is down or AI is off, and never asks the model about nothing', async () => {
    reply = { ...MODEL_BLANK, intent: 'query', metric: 'profit' }
    expect((await parseCommand('banksaldo', { ...settings, base_url: 'http://127.0.0.1:9' }, { today: TODAY })).engine).toBe('rules')
    expect((await parseCommand('banksaldo', { ...settings, enabled: false }, { today: TODAY })).intent.metric).toBe('cash_balance')
    expect(await ask('   ')).toEqual({ intent: want('unknown'), engine: 'rules' })
    expect(calls).toHaveLength(0)
  })
})

// ---------------------------------------------------------------- the real daemon (HELDER_OLLAMA_TEST=1)

type Slots = Partial<Omit<Intent, 'lines' | 'levers'>> & { lines?: [number, number | null][]; levers?: Partial<NonNullable<Intent['levers']>> }
const LIVE_CASES: [string, Intent['intent'], Slots][] = [
  ['Maak een factuur voor Bakkerij Jansen: 3 uur advies à €85', 'create_sales_invoice', { contact_name: 'Bakkerij Jansen', lines: [[3000, 8500]] }],
  ['factureer De Vries 2,5 uur consultancy à 80 euro', 'create_sales_invoice', { contact_name: 'De Vries', lines: [[2500, 8000]] }],
  ['invoice Acme Ltd for 5 x espresso beans at 12.50 each', 'create_sales_invoice', { contact_name: 'Acme Ltd', lines: [[5000, 1250]] }],
  ['bestel 50 kg espresso bonen bij Branderij Van Dijk', 'create_purchase_order', { contact_name: 'Branderij Van Dijk', lines: [[50000, null]] }],
  ['order 20 boxes of cups from Packaging Co', 'create_purchase_order', { contact_name: 'Packaging Co', lines: [[20000, null]] }],
  ['getankt bij Shell voor €45,90', 'record_expense', { amount_cents: 4590 }],
  ['I spent 12.50 on parking', 'record_expense', { amount_cents: 1250 }],
  ['betaling ontvangen op factuur 2026-0012 van €1.250,00', 'record_payment', { amount_cents: 125_000, invoice_number: '2026-0012' }],
  ['nieuwe klant toevoegen: Café Zonnehoek', 'create_contact', { contact_name: 'Café Zonnehoek' }],
  ['voorraad corrigeren van ESP-1KG naar 40', 'adjust_stock', { sku: 'ESP-1KG', lines: [[40000, null]] }],
  ['omzet per klant dit kwartaal', 'query', { metric: 'revenue', group_by: 'customer', period: 'this_quarter' }],
  ['wat waren de kosten vorige maand?', 'query', { metric: 'expenses', period: 'last_month' }],
  ['winst Q3 2025', 'query', { metric: 'profit', period: 'q3', year: 2025 }],
  ['marge per product dit jaar', 'query', { metric: 'margin', group_by: 'product', period: 'this_year' }],
  ['hoeveel btw moet ik betalen?', 'query', { metric: 'vat_due' }],
  ['wie moet mij nog betalen?', 'query', { metric: 'receivables' }],
  ['what do we still owe our suppliers?', 'query', { metric: 'payables' }],
  ['banksaldo', 'query', { metric: 'cash_balance' }],
  ['hoe lang kunnen we nog vooruit?', 'query', { metric: 'cash_runway' }],
  ['voorraad espresso bonen', 'query', { metric: 'stock_level', sku: 'espresso bonen' }],
  ['revenue by month 2025', 'query', { metric: 'revenue', group_by: 'month', period: 'full_year', year: 2025 }],
  ['ga naar bank', 'navigate', { page: 'bank' }],
  ['open btw', 'navigate', { page: 'tax' }],
  ['go to settings', 'navigate', { page: 'settings' }],
  ['wat als ik in maart iemand aanneem voor 4.500 per maand', 'what_if', { levers: { hire_monthly_cents: 450_000, hire_start_month: 4 } }],
  ['what if revenue drops 20% and customers pay 14 days later', 'what_if', { levers: { growth_bp: -2000, payment_delay_days: 14 } }],
  ['wat als ik in januari 20.000 euro investeer in een nieuwe machine', 'what_if', { levers: { one_off_cents: 2_000_000, one_off_month: 2 } }],
  ['wat is de zin van het leven', 'unknown', {}],
]

describe.skipIf(process.env.HELDER_OLLAMA_TEST !== '1')('live Ollama: commands', () => {
  it('maps Dutch and English commands to intents', async () => {
    const live: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: 'llama3.1', timeout_ms: 0 }
    let intentOk = 0, slotsOk = 0, byModel = 0
    const ms: number[] = []
    for (const [text, intent, slots] of LIVE_CASES) {
      const started = performance.now()
      const r = await parseCommand(text, live, { today: TODAY })
      ms.push(Math.round(performance.now() - started))
      if (r.engine !== 'rules') byModel++
      const got: Record<string, unknown> = { ...r.intent, lines: r.intent.lines.map((l) => [l.qty_milli, l.unit_price_cents]) }
      const sameIntent = r.intent.intent === intent
      // period and year count as what they resolve to: full_year without a year is this_year
      const dates = (p: Intent['period'] = 'none', y: number | null = null) => JSON.stringify(resolvePeriod(p, y, TODAY))
      const sameSlots = sameIntent && dates(r.intent.period, r.intent.year) === dates(slots.period, slots.year) && Object.entries(slots).every(([k, v]) =>
        k === 'period' || k === 'year' ? true
        : k === 'levers' ? Object.entries(v as object).every(([lk, lv]) => (r.intent.levers as Record<string, unknown> | null)?.[lk] === lv)
        : typeof v === 'string' ? String(got[k]).toLowerCase() === v.toLowerCase()
        : JSON.stringify(got[k]) === JSON.stringify(v))
      if (sameIntent) intentOk++
      if (sameSlots) slotsOk++
      else console.log(`[live] miss: "${text}" via ${r.engine} ->`, JSON.stringify(r.intent))
    }
    const n = LIVE_CASES.length
    console.log(`[live] intent ${intentOk}/${n}, intent+slots ${slotsOk}/${n}, answered by the model ${byModel}/${n}; ms avg ${Math.round(ms.reduce((a, b) => a + b, 0) / n)}, min ${Math.min(...ms)}, max ${Math.max(...ms)}`)
    expect(byModel).toBeGreaterThan(n / 2)
    expect(intentOk / n).toBeGreaterThanOrEqual(0.85)
  }, 600_000)
})
