import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings } from '../../shared/types'
import { writeBrief, type BriefInput } from './narrate'

const BRIEF: BriefInput = {
  lang: 'nl',
  facts: [
    { label: 'Omzet deze maand', value: '€ 12.400,00' },
    { label: 'Banksaldo', value: '€ 8.250,50' },
    { label: 'Btw-aangifte Q4', value: 'uiterlijk 31 januari 2027' },
    { label: 'Runway', value: '7 maanden' },
  ],
  highlights: [
    { nl: 'Café De Gouden Lepel is 34 dagen te laat met € 1.250,00', en: 'Café De Gouden Lepel is 34 days overdue with € 1,250.00' },
    { nl: 'Espresso 1kg raakt op: bestel uiterlijk 20 november.', en: 'Espresso 1kg is running out: order by 20 November.' },
  ],
}
const TEMPLATE_NL = 'Café De Gouden Lepel is 34 dagen te laat met € 1.250,00. Espresso 1kg raakt op: bestel uiterlijk 20 november. Omzet deze maand: € 12.400,00. Banksaldo: € 8.250,50.'

describe('writeBrief without a model', () => {
  it('puts the highlights first, then facts, four sentences at most', async () => {
    expect(await writeBrief(BRIEF, null)).toEqual({ text: TEMPLATE_NL, engine: 'rules' })
    expect(await writeBrief({ ...BRIEF, lang: 'en', facts: [] }, null)).toEqual({
      text: 'Café De Gouden Lepel is 34 days overdue with € 1,250.00. Espresso 1kg is running out: order by 20 November.',
      engine: 'rules',
    })
    expect((await writeBrief({ ...BRIEF, highlights: [] }, null)).text).toBe('Omzet deze maand: € 12.400,00. Banksaldo: € 8.250,50. Btw-aangifte Q4: uiterlijk 31 januari 2027. Runway: 7 maanden.')
  })

  it('says nothing when there is nothing to say', async () => {
    expect(await writeBrief({ lang: 'nl', facts: [], highlights: [] }, null)).toEqual({ text: '', engine: 'rules' })
  })
})

// ---------------------------------------------------------------- a fake Ollama daemon (as in engine.test.ts)

describe('writeBrief with a model', () => {
  let server: Server
  let settings: AiSettings
  let reply: unknown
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

  it('gives the model the facts in the asked language and uses its wording', async () => {
    const text = 'Café De Gouden Lepel staat al 34 dagen open voor € 1.250,00. Bestel Espresso 1kg uiterlijk 20 november. De omzet deze maand is € 12.400,00 en je kunt nog 7 maanden vooruit.'
    reply = { text: `  ${text}\n` }
    expect(await writeBrief(BRIEF, settings)).toEqual({ text, engine: 'ollama:llama3.1:latest' })
    expect(calls).toHaveLength(1)
    expect(calls[0].messages[1].content).toBe(
      'Language: Dutch\nHighlights:\n- Café De Gouden Lepel is 34 dagen te laat met € 1.250,00\n- Espresso 1kg raakt op: bestel uiterlijk 20 november.\n' +
      'Facts:\n- Omzet deze maand: € 12.400,00\n- Banksaldo: € 8.250,50\n- Btw-aangifte Q4: uiterlijk 31 januari 2027\n- Runway: 7 maanden',
    )
    expect(calls[0].format).toEqual({ type: 'object', properties: { text: { type: 'string' } }, required: ['text'] })

    reply = { text: 'Two invoices need attention.' }
    await writeBrief({ ...BRIEF, lang: 'en' }, settings)
    expect(calls[1].messages[1].content).toMatch(/^Language: English\nHighlights:\n- Café De Gouden Lepel is 34 days overdue with € 1,250\.00\n/)
    expect(calls[1].messages[0].content).toBe(calls[0].messages[0].content) // one system prompt: the prefix cache holds
  })

  it.each([
    ['an invented number', 'Café De Gouden Lepel is 34 dagen te laat met € 1.250,00. De omzet steeg met 12%.'],
    ['a rounded amount', 'De omzet deze maand is ruim € 12.400 en het banksaldo € 8.250,50.'],
    ['a converted amount', 'Café De Gouden Lepel is 34 dagen te laat met € 1250.00.'],
    ['a calculated number', 'Na betaling door Café De Gouden Lepel staat er € 9.500,50 op de bank.'],
    ['a changed date', 'Bestel Espresso 1kg uiterlijk 21 november.'],
    ['no text', '   '],
  ])('uses the template when the model returns %s', async (_what, text) => {
    reply = { text }
    expect(await writeBrief(BRIEF, settings)).toEqual({ text: TEMPLATE_NL, engine: 'rules' })
    expect(calls).toHaveLength(1)
  })

  it('keeps the first four sentences of a longer text', async () => {
    reply = { text: 'Eén: € 1.250,00 staat open. Twee!\nDrie? Vier. Vijf. Zes.' }
    expect((await writeBrief(BRIEF, settings)).text).toBe('Eén: € 1.250,00 staat open. Twee! Drie? Vier.')
  })

  it('accepts given numbers in any order and next to punctuation', async () => {
    reply = { text: 'Op de bank staat € 8.250,50. Aangifte Q4: 31 januari 2027; runway 7 maanden, omzet € 12.400,00.' }
    expect((await writeBrief(BRIEF, settings)).engine).toBe('ollama:llama3.1:latest')
  })

  it('uses the template on broken output or a dead daemon, and asks nothing when there are no facts', async () => {
    reply = { tekst: 'verkeerd veld' }
    expect(await writeBrief(BRIEF, settings)).toEqual({ text: TEMPLATE_NL, engine: 'rules' })
    expect(await writeBrief(BRIEF, { ...settings, base_url: 'http://127.0.0.1:9' })).toEqual({ text: TEMPLATE_NL, engine: 'rules' })
    expect(await writeBrief({ lang: 'nl', facts: [], highlights: [] }, settings)).toEqual({ text: '', engine: 'rules' })
    const nothing = { nl: 'Er wacht niets op je: alles is bijgewerkt', en: 'Nothing is waiting for you: everything is up to date' }
    expect(await writeBrief({ lang: 'nl', facts: [], highlights: [nothing] }, settings)).toEqual({ text: `${nothing.nl}.`, engine: 'rules' })
    expect(calls).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- the real daemon (HELDER_OLLAMA_TEST=1)

describe.skipIf(process.env.HELDER_OLLAMA_TEST !== '1')('live Ollama: briefing', () => {
  it('words the facts in Dutch and in English', async () => {
    const live: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: 'llama3.1', timeout_ms: 0 }
    const en: BriefInput = {
      lang: 'en',
      facts: [{ label: 'Revenue this month', value: '€ 12,400.00' }, { label: 'Bank balance', value: '€ 8,250.50' }, { label: 'VAT return Q4', value: 'due 31 January 2027' }, { label: 'Runway', value: '7 months' }],
      highlights: BRIEF.highlights,
    }
    for (const brief of [BRIEF, en]) {
      const started = performance.now()
      const r = await writeBrief(brief, live)
      console.log(`[live] brief ${brief.lang}: ${Math.round(performance.now() - started)} ms via ${r.engine}: ${r.text}`)
      expect(r.text.length).toBeGreaterThan(40)
    }
  }, 300_000)
})
