// Findings of the financial-integrity, security and AI-safety review in the AI layer, each as the scenario that showed it.
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings, InvoiceProposalPayload } from '../../shared/types'
import { getInvoice } from '../core/documents'
import { approveProposal, getProposal, type Proposal } from '../core/proposals'
import { get, type DB } from '../db'
import { testDb } from '../testing'
import { runCommand, type CommandResult } from './command'
import { certaintyOf, documentNote, ingestDocument, processDocument, proposalOfDocument } from './pipeline'
import { readDocument } from './read'

beforeEach(() => void (process.env.HELDER_TODAY = '2026-11-16'))
afterEach(() => void delete process.env.HELDER_TODAY)

const payloadOf = (p: Proposal) => p.payload as InvoiceProposalPayload
const warnings = (p: Proposal) => p.evidence.filter((e) => e.kind === 'warning').map((e) => e.text.en)

async function drop(db: DB, filename: string, content: string, settings: AiSettings | null = null) {
  const { document } = ingestDocument(db, { filename, mime: filename.endsWith('.xml') ? 'application/xml' : 'text/plain', bytes: new TextEncoder().encode(content) })
  const doc = await processDocument(db, document.id, { settings })
  const id = proposalOfDocument(db, doc.id)
  return { doc, note: documentNote(doc), proposal: id == null ? null : getProposal(db, id) }
}

/** A fake Ollama daemon: `answer` gets the system prompt and the prompt of each chat call; null answers with an error. */
async function daemon<T>(answer: (system: string, prompt: string) => unknown, use: (settings: AiSettings, chats: () => number) => Promise<T>): Promise<T> {
  let chats = 0
  const server = createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'llama3.1:latest', size: 1000, capabilities: ['completion'] }] }))
    let body = ''
    req.on('data', (c) => (body += c)).on('end', () => {
      chats++
      const { messages } = JSON.parse(body) as { messages: { content: string }[] }
      const out = answer(messages[0].content, messages[1].content)
      if (out == null) return void res.writeHead(500).end()
      res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify(out) }, done: true, done_reason: 'stop', prompt_eval_count: 50_000 }))
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    return await use({ enabled: true, base_url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: null, timeout_ms: 0 }, () => chats)
  } finally {
    server.closeAllConnections()
    server.close()
  }
}
const isCategorise = (system: string) => system.startsWith('You are a Dutch bookkeeper')

// A bill from the test company's own supplier for two of its stock products (as in pipeline.test.ts).
const bill = (number: string) => `Branderij Van Dijk B.V.
Havenstraat 5, 1506 PJ Zaandam
KvK 85998877 | BTW NL859988776B01
IBAN NL94 BANK 0502 0304 05

FACTUUR
Factuurnummer: ${number}
Factuurdatum: 10-11-2026
Vervaldatum: 10-12-2026

Aan: Noordkade Koffie B.V., Noordkade 12, 1013 AB Amsterdam

Omschrijving                    Aantal    Prijs     BTW    Bedrag
Espressobonen 1 kg                 40    € 14,00     9%   €   560,00
Decafbonen 1 kg                    10    € 15,50     9%   €   155,00

Subtotaal excl. BTW                                       €   715,00
BTW 9% over € 715,00                                      €    64,35
Totaal te betalen                                         €   779,35
`
const BILL = bill('VD-2026-0412')
/** What a model that reads BILL faithfully answers. */
const READ = {
  document_type: 'invoice',
  supplier_name: 'Branderij Van Dijk B.V.', supplier_company_number: '85998877', supplier_vat_id: 'NL859988776B01', supplier_iban: 'NL94BANK0502030405',
  invoice_number: 'VD-2026-0412', invoice_date: '2026-11-10', due_date: '2026-12-10', payment_term_days: null, currency: 'EUR',
  lines: [
    { description: 'Espressobonen 1 kg', quantity: 40, unit_price: 14, vat_rate_percent: 9, line_total_excl_vat: 560 },
    { description: 'Decafbonen 1 kg', quantity: 10, unit_price: 15.5, vat_rate_percent: 9, line_total_excl_vat: 155 },
  ],
  vat_breakdown: [{ vat_rate_percent: 9, vat_amount: 64.35 }], total_excl_vat: 715, total_incl_vat: 779.35,
}

/** A UBL invoice of a supplier the test company does not know, with `n` service lines that hold no keyword. */
function ubl(n: number): string {
  const sample = readFileSync('samples/7-e-factuur-lindhout.xml', 'utf8')
  const head = sample.slice(0, sample.indexOf('<cac:InvoiceLine>'))
  const line = (i: number) => `<cac:InvoiceLine><cbc:ID>${i}</cbc:ID><cbc:InvoicedQuantity unitCode="C62">1</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="EUR">10.00</cbc:LineExtensionAmount><cac:Item><cbc:Name>Qwxz ${i}</cbc:Name><cac:ClassifiedTaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>21</cbc:Percent><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item><cac:Price><cbc:PriceAmount currencyID="EUR">10.00</cbc:PriceAmount></cac:Price></cac:InvoiceLine>`
  return `${head}${Array.from({ length: n }, (_, i) => line(i + 1)).join('')}</Invoice>`
}

describe('money-FIN-7: a credit note with negative lines and positive totals stays a credit', () => {
  it('becomes a negative draft, not a bill that books stock in', async () => {
    const f = testDb()
    const { proposal } = await drop(f.db, 'cn4.txt', `Branderij Van Dijk B.V.
Havenstraat 5, 1506 PJ Zaandam
KvK 85998877 | BTW NL859988776B01
IBAN NL94 BANK 0502 0304 05

CREDITNOTA
Creditnotanummer: CN-4
Datum: 10-11-2026

Aan: Noordkade Koffie B.V., Noordkade 12, 1013 AB Amsterdam

Omschrijving                    Aantal    Prijs     BTW    Bedrag
Espressobonen 1 kg                -40    € 14,00     9%   -€  560,00

Subtotaal excl. BTW                                       €   560,00
BTW 9%                                                    €    50,40
Totaal te crediteren                                      €   610,40
`)
    expect(proposal!.title_en).toBe('Credit note CN-4 from Branderij Van Dijk B.V.')
    expect(payloadOf(proposal!).invoice.lines).toMatchObject([{ item_id: f.espresso, qty_milli: -40_000, unit_price_fc: 14_00 }])
    expect(certaintyOf(proposal!.confidence)).toBe('unsure') // the document contradicts itself in sign, and says so
    expect(getInvoice(f.db, approveProposal(f.db, proposal!.id).result_id!).invoice.gross_fc).toBe(-610_40)
  })
})

describe('sec-SEC-1 and sec-SEC-6: a crafted file costs no time and never throws', () => {
  it('an HTML mail body of unclosed <br is read in linear time', async () => {
    const started = performance.now()
    const read = await readDocument(Buffer.from(`Content-Type: text/html\r\n\r\n${'<br'.repeat(80_000)}`), 'a.eml')
    expect(read.kind).toBe('email')
    expect(performance.now() - started).toBeLessThan(2_000) // was 9 s, four times as much for twice the size
  })

  it('an HTML mail body of empty tags or &nbsp; (a long run of spaces once stripped) is read in linear time', async () => {
    for (const piece of ['<b> ', '&nbsp;']) {
      const started = performance.now()
      const read = await readDocument(Buffer.from(`Content-Type: text/html\r\n\r\n${piece.repeat(200_000)}regel een<br>  regel twee  `), 'a.eml')
      expect(read.text).toBe('\n\nregel een\nregel twee')
      expect(performance.now() - started, piece).toBeLessThan(2_000) // was 21 s for 0.8 MB, hours for 15 MB
    }
  })

  it('deeply nested mail parts and a long run of XML declarations end as "cannot read this", not as an exception', async () => {
    const nested = Array.from({ length: 20_000 }, (_, i) => `Content-Type: multipart/mixed; boundary=b${i}\r\n\r\n--b${i}\r\n`).join('')
    expect(await readDocument(Buffer.from(nested), 'nested.eml')).toMatchObject({ kind: 'unsupported', text: '' })
    expect(await readDocument(Buffer.from('<?a?>'.repeat(2_500_000)), 'decl.xml')).toMatchObject({ kind: 'unsupported', text: '' })
  }, 30_000)
})

describe('sec-SEC-2: what approval stores on a new supplier is on the screen', () => {
  it('the IBAN, VAT id and company number of a new supplier are named in the evidence', async () => {
    const f = testDb()
    const { proposal } = await drop(f.db, 'nieuw.txt', BILL.replace('Branderij Van Dijk B.V.', 'Kantoorhandel Jansen B.V.').replace('KvK 85998877 | BTW NL859988776B01', 'KvK 30123456 | BTW NL806245426B01')
      .replace('NL94 BANK 0502 0304 05', 'NL91 ABNA 0417 1643 00'))
    expect(payloadOf(proposal!).new_contact).toMatchObject({ name: 'Kantoorhandel Jansen B.V.', iban: 'NL91ABNA0417164300', vat_id: 'NL806245426B01', company_no: '30123456' })
    expect(proposal!.evidence.find((e) => e.field === 'party.iban')!.text).toEqual({ nl: 'IBAN NL91ABNA0417164300 is geldig', en: 'IBAN NL91ABNA0417164300 is valid' })
    const fresh = proposal!.evidence.find((e) => e.field === 'new_contact')!
    expect(fresh.kind).toBe('warning')
    for (const stored of ['Kantoorhandel Jansen B.V.', 'NL91ABNA0417164300', 'NL806245426B01', '30123456']) {
      expect(fresh.text.nl).toContain(stored)
      expect(fresh.text.en).toContain(stored)
    }
  })
})

describe('sec-SEC-3: an e-invoice with more lines than a draft can hold', () => {
  it('fails at once with a sentence, before any line goes to the model', async () => {
    await daemon(() => ({ account_code: '4100' }), async (settings, chats) => {
      const f = testDb()
      const { doc, note, proposal } = await drop(f.db, 'groot.xml', ubl(250), settings)
      expect(doc.status).toBe('failed')
      expect(note!.en).toContain('more than 200 lines')
      expect(proposal).toBeNull()
      expect(chats()).toBe(0)
      // the limit itself still becomes a proposal
      expect((await drop(f.db, 'net.xml', ubl(200), null)).proposal).not.toBeNull()
    })
  })
})

describe('ai-AI-1: a model answer that is not what the page says is not "zeker"', () => {
  const read = (change: object) => daemon(() => ({ ...READ, ...change }), async (settings) => {
    const f = testDb()
    const { proposal } = await drop(f.db, 'factuur.txt', BILL, settings)
    expect(proposal!.engine).toBe('ollama:llama3.1:latest')
    expect(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM invoices')!.n).toBe(0)
    return proposal!
  })

  it('a faithful reading is still certain, and says what was compared with the page', async () => {
    const p = await read({})
    expect(certaintyOf(p.confidence)).toBe('sure')
    expect(p.evidence.filter((e) => e.field?.startsWith('page')).map((e) => [e.kind, e.field])).toEqual([['check_ok', 'page']])
  })

  const cases: [string, object, string][] = [
    ['quantity x 10 with matching totals', { lines: [{ ...READ.lines[0], quantity: 400, line_total_excl_vat: 5600 }, READ.lines[1]], vat_breakdown: [{ vat_rate_percent: 9, vat_amount: 517.95 }], total_excl_vat: 5755, total_incl_vat: 6272.95 }, 'invoice.lines'], // totals that are not on the page are replaced by the printed ones; the draft then differs from the document
    ['a dropped line with matching totals', { lines: [READ.lines[0]], vat_breakdown: [{ vat_rate_percent: 9, vat_amount: 50.4 }], total_excl_vat: 560, total_incl_vat: 610.4 }, 'invoice.lines'], // totals that are not on the page are replaced by the printed ones; the draft then differs from the document
    ['every amount negative', {
      lines: READ.lines.map((l) => ({ ...l, quantity: -l.quantity, line_total_excl_vat: -l.line_total_excl_vat })),
      vat_breakdown: [{ vat_rate_percent: 9, vat_amount: -64.35 }], total_excl_vat: -715, total_incl_vat: -779.35,
    }, 'page.gross_cents'],
    ['another currency', { currency: 'USD' }, 'page.currency'],
    ['another date', { invoice_date: '2025-01-10' }, 'page.issue_date'],
  ]
  for (const [name, change, field] of cases) {
    it(`${name}: a warning, and approve-all skips it`, async () => {
      const p = await read(change)
      expect(certaintyOf(p.confidence)).not.toBe('sure')
      expect(['warning', 'check_failed']).toContain(p.evidence.find((e) => e.field === field)?.kind)
    })
  }
})

describe('ai-AI-3: the model alone does not decide what kind of document it is, nor which date counts', () => {
  const readPage = (text: string, change: object) => daemon(() => ({ ...READ, ...change }), async (settings) => {
    const f = testDb()
    const { proposal } = await drop(f.db, 'doc.txt', text, settings)
    expect(proposal!.engine).toBe('ollama:llama3.1:latest')
    return proposal!
  })
  const warned = (p: Proposal, field: string) => {
    expect(certaintyOf(p.confidence)).not.toBe('sure')
    expect(p.evidence.find((e) => e.field === field)).toMatchObject({ kind: 'warning' })
  }

  it('a bill the model calls a credit note', async () => warned(await readPage(BILL, { document_type: 'credit_note' }), 'page.doc_type'))

  it('a credit note the model calls a bill', async () => {
    const credit = BILL.replace('FACTUUR', 'CREDITNOTA').replace('Factuurnummer', 'Creditnotanummer')
    warned(await readPage(credit, {}), 'page.doc_type')
  })

  it('a quotation the model calls a bill', async () => {
    const quote = BILL.replace('FACTUUR', 'OFFERTE').replace('Factuurnummer', 'Offertenummer').replace('Factuurdatum', 'Datum').replace(/Vervaldatum.*\n/, '')
    warned(await readPage(quote, {}), 'page.doc_type')
  })

  it('a delivery date taken for the invoice date', async () => {
    const delivered = BILL.replace('Vervaldatum', 'Leverdatum: 03-11-2026\nVervaldatum')
    warned(await readPage(delivered, { invoice_date: '03-11-2026' }), 'page.issue_date')
    expect(certaintyOf((await readPage(delivered, {})).confidence)).toBe('sure') // the labelled date is still certain
  })

  it('a subtotal that leaves out the last line, and a reader that leaves out the same line', async () => {
    // the lines add up to 715,00 + 45,00, but the document's own totals forget the bag of sugar
    const short = BILL.replace('Decafbonen 1 kg                    10    € 15,50     9%   €   155,00',
      'Decafbonen 1 kg                    10    € 15,50     9%   €   155,00\nRietsuiker 5 kg                     2    € 22,50     9%   €    45,00')
    const p = await readPage(short, {}) // the model reads the two lines that match the totals
    warned(p, 'page.lines')
    expect(p.evidence.find((e) => e.field === 'page.lines')!.text.en).toContain('Rietsuiker 5 kg')
    const f = testDb()
    const byRules = (await drop(f.db, 'short.txt', short)).proposal!
    expect(certaintyOf(byRules.confidence)).not.toBe('sure')
  })

  it('a subtotal per section is not a missing line', async () => {
    const sections = BILL
      .replace('€   560,00\n', '€   560,00\nSubtotaal bonen                                           €   560,00\n')
      .replace('€   155,00\n', '€   155,00\nSubtotaal decaf                                           €   155,00\n')
    const p = await readPage(sections, {})
    expect(p.evidence.filter((e) => e.field === 'page.lines')).toEqual([])
    expect(certaintyOf(p.confidence)).toBe('sure')
  })
})

describe('ai-AI-2: a command read by the model is only "zeker" when the patterns read the same', () => {
  const blank = {
    intent: 'create_sales_invoice', contact_name: 'Gouden Lepel', lines: [{ description: 'espressobonen 1 kg', quantity: 2, unit_price: null }], amount: null, invoice_number: null, sku: null,
    metric: 'none', group_by: 'none', period: 'none', year: null, page: 'none', growth_pct: null, payment_delay_days: null, hire_monthly_cost: null, hire_start_month: null, one_off_cost: null, one_off_month: null,
  }
  const run = (text: string, change: object) => daemon(() => ({ ...blank, ...change }), async (settings) => {
    const f = testDb()
    const out = await runCommand(f.db, text, 'nl', { settings })
    expect(out).toMatchObject({ kind: 'draft', engine: 'ollama:llama3.1:latest' })
    expect(get<{ n: number }>(f.db, 'SELECT COUNT(*) AS n FROM invoices')!.n).toBe(0)
    return getProposal(f.db, (out as Extract<CommandResult, { kind: 'draft' }>).proposal_id)
  })
  const SALE = 'factuur Gouden Lepel 2 espressobonen 1 kg'
  const line = (change: object) => ({ lines: [{ ...blank.lines[0], ...change }] })

  it('the same reading as the patterns stays certain', async () => {
    const p = await run(SALE, {})
    expect(certaintyOf(p.confidence)).toBe('sure')
    expect(payloadOf(p).invoice.lines).toMatchObject([{ qty_milli: 2000, unit_price_fc: 24_50 }])
  })

  for (const [name, change] of [
    ['a quantity', line({ quantity: 200 })], ['a customer', { contact_name: 'Brasserie Lumière BV' }], ['a product', line({ description: 'Koffiemolen' })], ['a price', line({ unit_price: 2 })],
  ] as [string, object][]) {
    it(`${name} that is not in the sentence asks for a look`, async () => {
      const p = await run(SALE, change)
      expect(certaintyOf(p.confidence)).toBe('check')
      expect(warnings(p).join(' ')).toContain('Read by the local AI model')
    })
  }

  it('a purchase order: another quantity asks for a look, a price of 0 that nobody typed is dropped', async () => {
    const order = { intent: 'create_purchase_order', contact_name: null }
    const many = await run('bestel 20 espressobonen 1 kg', { ...order, ...line({ quantity: 2000 }) })
    expect(certaintyOf(many.confidence)).toBe('check')
    const free = await run('bestel 20 espressobonen 1 kg', { ...order, ...line({ quantity: 20, unit_price: 0 }) })
    expect(free.payload).toMatchObject({ lines: [{ qty_milli: 20_000, unit_price_fc: null }] }) // the price list decides: 14.00
    expect(certaintyOf(free.confidence)).toBe('sure')
  })
})

describe('ai-AI-3 and ai-AI-4: the period that was asked for', () => {
  const period = async (text: string, today: string) => {
    process.env.HELDER_TODAY = today
    const out = await runCommand(testDb().db, text, 'nl', { settings: null })
    return out.kind === 'answer' ? [out.from, out.to] : out.kind
  }

  it('a month or quarter with "last year" keeps the month or quarter', async () => {
    expect(await period('omzet december vorig jaar', '2026-11-17')).toEqual(['2025-12-01', '2025-12-31'])
    expect(await period('revenue Q4 last year', '2026-11-17')).toEqual(['2025-10-01', '2025-12-31'])
    expect(await period('revenue Q3 last year', '2027-01-05')).toEqual(['2026-07-01', '2026-09-30'])
    expect(await period('omzet december vorig jaar', '2027-01-05')).toEqual(['2026-12-01', '2026-12-31'])
    expect(await period('omzet vorig jaar', '2026-11-17')).toEqual(['2025-01-01', '2025-12-31'])
    expect(await period('omzet q4 2025', '2026-11-17')).toEqual(['2025-10-01', '2025-12-31'])
  })

  it('a bare quarter is the latest one that has started', async () => {
    expect(await period('omzet Q4', '2027-01-05')).toEqual(['2026-10-01', '2026-12-31'])
    expect(await period('revenue fourth quarter', '2027-01-05')).toEqual(['2026-10-01', '2026-12-31'])
    expect(await period('omzet Q1', '2027-01-05')).toEqual(['2027-01-01', '2027-03-31'])
    expect(await period('omzet Q4', '2026-11-17')).toEqual(['2026-10-01', '2026-12-31'])
  })

  it('last week and yesterday are periods; a time phrase nobody knows is a question back, not the whole year', async () => {
    expect(await period('omzet vorige week', '2026-11-17')).toEqual(['2026-11-09', '2026-11-15'])
    expect(await period('revenue last week', '2026-11-17')).toEqual(['2026-11-09', '2026-11-15'])
    expect(await period('omzet gisteren', '2026-11-17')).toEqual(['2026-11-16', '2026-11-16'])
    expect(await period('revenue yesterday', '2027-01-01')).toEqual(['2026-12-31', '2026-12-31'])
    for (const text of ['omzet afgelopen 3 maanden', 'revenue last 30 days', 'omzet eerste halfjaar', 'omzet eergisteren', 'revenue past 2 weeks'])
      expect([text, await period(text, '2026-11-17')]).toEqual([text, 'clarify'])
    expect(await period('omzet', '2026-11-17')).toEqual(['2026-01-01', '2026-12-31']) // no period at all is still the year
  })
})

describe('ai-AI-5: a daemon that does not answer is asked once, not once per line', () => {
  const UNKNOWN = BILL.replace('Branderij Van Dijk B.V.', 'Qwxz Diensten B.V.').replace('KvK 85998877 | BTW NL859988776B01\n', '').replace('IBAN NL94 BANK 0502 0304 05\n', '')
    .replace('Espressobonen 1 kg', 'Qwxz alfa        ').replace('Decafbonen 1 kg', 'Qwxz beta      ')

  it('after a failed extraction the cost lines are not sent to the model', async () => {
    await daemon(() => null, async (settings, chats) => {
      const { proposal } = await drop(testDb().db, 'onbekend.txt', UNKNOWN, settings)
      expect(proposal).toMatchObject({ engine: 'rules' })
      expect(payloadOf(proposal!).invoice.lines).toHaveLength(2)
      expect(chats()).toBe(1) // the extraction itself
    })
  })

  it('the first cost line the model does not answer is the last one it is asked', async () => {
    await daemon(() => null, async (settings, chats) => {
      const { proposal } = await drop(testDb().db, 'twaalf.xml', ubl(12), settings)
      expect(payloadOf(proposal!).invoice.lines).toHaveLength(12)
      expect(chats()).toBe(1)
    })
    // a model that does answer is asked for every line
    await daemon((system) => (isCategorise(system) ? { account_code: '4100' } : null), async (settings, chats) => {
      await drop(testDb().db, 'twaalf.xml', ubl(12), settings)
      expect(chats()).toBe(12)
    })
  })
})

describe('ai-AI-6: a model answer with more lines than a draft can hold', () => {
  it('falls back to the reading by rules instead of failing the document', async () => {
    await daemon((system) => (isCategorise(system) ? null : { ...READ, lines: Array.from({ length: 300 }, () => READ.lines[0]) }), async (settings, chats) => {
      const { doc, proposal } = await drop(testDb().db, 'factuur.txt', BILL, settings)
      expect(doc.status).toBe('processed')
      expect(proposal).toMatchObject({ engine: 'rules', confidence: 95 })
      expect(payloadOf(proposal!).invoice.lines).toHaveLength(2)
      expect(chats()).toBe(1)
    })
  })
})
