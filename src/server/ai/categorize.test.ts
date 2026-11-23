import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings } from '../../shared/types'
import { suggestAccount, type AccountOption, type CategorizeInput } from './categorize'

// The cost accounts of the NL pack, without hints, plus one account a payment must never land on.
const acc = (code: string, name_nl: string, name_en: string, hint?: string): AccountOption => ({ code, name_nl, name_en, hint })
const NL = [
  acc('4000', 'Brutolonen', 'Gross wages'),
  acc('4100', 'Huur bedrijfspand', 'Rent'),
  acc('4120', 'Gas, water, elektra', 'Utilities'),
  acc('4880', 'Afschrijvingskosten vervoermiddelen', 'Depreciation vehicles'),
  acc('4200', "Leasekosten auto's", 'Vehicle lease'),
  acc('4300', 'Uitgaande vrachtkosten', 'Outbound freight'),
  acc('4400', 'Marketing en reclame', 'Marketing and advertising'),
  acc('4450', 'Reis- en verblijfkosten', 'Travel'),
  acc('4510', 'Telefoon en internet', 'Phone and internet'),
  acc('4530', 'Kantoorartikelen', 'Office supplies'),
  acc('4535', 'Software en automatisering', 'Software and IT'),
  acc('4540', 'Verzekeringen', 'Insurance'),
  acc('4550', 'Administratie- en accountantskosten', 'Accounting fees'),
  acc('4580', 'Bankkosten', 'Bank charges'),
  acc('4599', 'Overige kosten', 'Other costs'),
]
const input = (description: string, over: Partial<CategorizeInput> = {}): CategorizeInput => ({ description, accounts: NL, fallbackCode: '4599', ...over })

describe('suggestAccount: history', () => {
  it('is sure from three bookings that are at least 80% of the history', async () => {
    const r = await suggestAccount(input('Factuur 2231', { counterparty: 'Drukkerij Peters', history: [{ code: '4530', count: 1 }, { code: '4400', count: 4 }] }), null)
    expect(r).toEqual({
      code: '4400',
      certainty: 'sure',
      reason: { nl: '4 van de 5 eerdere boekingen van Drukkerij Peters staan op 4400 Marketing en reclame', en: '4 of 5 earlier bookings for Drukkerij Peters are on 4400 Marketing and advertising' },
      engine: 'rules',
    })
  })

  it('asks for a check on thin or mixed history', async () => {
    expect((await suggestAccount(input('x', { history: [{ code: '4400', count: 2 }] }), null)).certainty).toBe('check') // too few
    expect(await suggestAccount(input('x', { history: [{ code: '4400', count: 3 }, { code: '4530', count: 2 }] }), null)).toMatchObject({ code: '4400', certainty: 'check' }) // 60%
    expect(await suggestAccount(input('x', { history: [{ code: '4400', count: 2 }, { code: '4530', count: 2 }] }), null)).toMatchObject({ code: '4400', certainty: 'check' }) // tie: first
    expect((await suggestAccount(input('x', { history: [{ code: '4400', count: 3 }] }), null)).reason.nl).toBe('3 van de 3 eerdere boekingen van dit contact staan op 4400 Marketing en reclame')
  })

  it('counts bookings on accounts outside the list against certainty, and never suggests them', async () => {
    const r = await suggestAccount(input('x', { history: [{ code: '7000', count: 20 }, { code: '4400', count: 3 }] }), null)
    expect(r).toMatchObject({ code: '4400', certainty: 'check' })
    expect(r.reason.en).toMatch(/^3 of 23 /)
    expect(await suggestAccount(input('x', { history: [{ code: '7000', count: 20 }, { code: '4400', count: 0 }] }), null)).toMatchObject({ code: '4599', certainty: 'unsure' })
  })

  it('beats a keyword', async () => {
    expect(await suggestAccount(input('Shell tankpas', { counterparty: 'Shell', history: [{ code: '4450', count: 6 }] }), null)).toMatchObject({ code: '4450', certainty: 'sure' })
  })
})

describe('suggestAccount: keywords', () => {
  const CASES: [string, string, string][] = [
    // counterparty, description, expected code
    ['Shell Utrecht', 'Betaalautomaat pas 012', '4200'],
    ['BP Express', 'tanken', '4200'],
    ['Q-Park', 'Parkeergeld Amsterdam', '4200'],
    ['KPN B.V.', 'Factuur 88231 zakelijk mobiel', '4510'],
    ['Ziggo Zakelijk', 'Internet november', '4510'],
    ['Microsoft Ireland', 'Microsoft 365 Business', '4535'],
    ['', 'Softwarelicentie boekjaar 2026', '4535'],
    ['Vastgoed Noord B.V.', 'Huur november Noordkade 12', '4100'],
    ['Vattenfall', 'Termijnbedrag', '4120'],
    ['', 'Energierekening oktober', '4120'],
    ['Nationale-Nederlanden', 'Premie bedrijfsaansprakelijkheid', '4540'],
    ['', 'Autoverzekering bestelbus', '4540'],
    ['', 'Kosten zakelijk betalingsverkeer oktober', '4580'],
    ['NS Groep', 'Treinkaartje Utrecht-Amsterdam', '4450'],
    ['Booking.com', 'Hotel Rotterdam', '4450'],
    ['Staples', 'Toner en enveloppen', '4530'],
    ['Google Ads', 'Campagne najaar', '4400'],
    ['Vistaprint', 'Flyers', '4400'],
    ['PostNL', 'Zakelijke pakketten', '4300'],
    ['DHL Parcel', 'Shipping week 44', '4300'],
    ['J. de Boer', 'Salaris oktober', '4000'],
    ['Administratiekantoor Smit', 'Jaarrekening 2025', '4550'],
  ]
  it.each(CASES)('%s | %s -> %s', async (counterparty, description, code) => {
    expect(await suggestAccount(input(description, { counterparty }), null)).toMatchObject({ code, certainty: 'check', engine: 'rules' })
  })

  it('gives the word and the account as the reason, in both languages', async () => {
    expect((await suggestAccount(input('Brandstofkosten week 46'), null)).reason).toEqual({ nl: '"brandstof" hoort meestal bij 4200 Leasekosten auto\'s', en: '"brandstof" usually belongs to 4200 Vehicle lease' })
  })

  it('finds the account by name in any chart: no account numbers are built in', async () => {
    const other = [acc('6990', 'Diverse kosten', 'Sundries'), acc('6120', 'Brandstof', 'Fuel'), acc('6300', 'Verpakkingsmateriaal', 'Packaging'), acc('6200', 'Telecom', 'Telecom')]
    const pick = async (description: string) => (await suggestAccount({ description, accounts: other, fallbackCode: '6990' }, null)).code
    expect(await pick('Shell Zwolle')).toBe('6120')
    expect(await pick('Rajapack verzenddozen')).toBe('6300')
    expect(await pick('Vodafone factuur')).toBe('6200')
    expect(await pick('Salaris oktober')).toBe('6990') // this chart has no wage account
  })

  it("matches short names as whole words only, and an account's own hint before the built-in words", async () => {
    expect((await suggestAccount(input('Upsell training'), null)).code).toBe('4599') // not "ups"
    expect((await suggestAccount(input('Essential oils'), null)).code).toBe('4599') // not "essent"
    const hinted = [...NL, acc('7000', 'Inkoopwaarde van de omzet', 'Cost of sales', 'koffiebonen, Branderij Van Dijk, bekers')]
    expect(await suggestAccount(input('Shell: 200 bekers', { accounts: hinted }), null)).toMatchObject({ code: '7000', reason: { en: '"bekers" usually belongs to 7000 Cost of sales' } })
  })

  it('falls back, unsure, when nothing is recognised', async () => {
    expect(await suggestAccount(input('Bloemen voor de opening', { counterparty: 'Bloemist Roos' }), null)).toEqual({
      code: '4599',
      certainty: 'unsure',
      reason: { nl: 'Geen eerdere boekingen en geen herkenbare woorden gevonden', en: 'No earlier bookings and no recognisable words found' },
      engine: 'rules',
    })
    expect((await suggestAccount(input('Rajapack verzenddozen'), null)).code).toBe('4599') // the NL chart has no packaging account
  })
})

// ---------------------------------------------------------------- a fake Ollama daemon (as in engine.test.ts)

describe('suggestAccount: the model', () => {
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

  it('is asked only for what history and keywords leave, and may only pick from the list', async () => {
    reply = { account_code: '4400' }
    const r = await suggestAccount(input('Bloemen voor de opening', { counterparty: 'Bloemist Roos', amountCents: -4590 }), settings)
    expect(r).toEqual({
      code: '4400',
      certainty: 'check',
      reason: { nl: 'Voorstel van het lokale AI-model op basis van de omschrijving', en: 'Suggested by the local AI model from the description' },
      engine: 'ollama:llama3.1:latest',
    })
    expect(calls).toHaveLength(1)
    expect(calls[0].format).toEqual({ type: 'object', properties: { account_code: { type: 'string', enum: NL.map((a) => a.code) } }, required: ['account_code'] })
    expect(calls[0].messages[1].content).toBe('Transaction: Bloemist Roos | Bloemen voor de opening | amount 45.90')
    expect(calls[0].options.num_predict).toBe(64)
    const system: string = calls[0].messages[0].content
    expect(system).toContain('\n4510 Telefoon en internet / Phone and internet (kpn, vodafone, ziggo,') // built-in words as the hint
    expect(system).toContain('\n4599 Overige kosten / Other costs\n') // no cost type, no hint
    expect(system).toContain('\n4880 Afschrijvingskosten vervoermiddelen / Depreciation vehicles\n') // not the fuel words
    expect(system).toContain('Use 4599 when nothing fits.')
    expect(system).not.toContain('*')

    await suggestAccount(input('Shell Utrecht'), settings)
    await suggestAccount(input('x', { history: [{ code: '4400', count: 3 }] }), settings)
    expect(calls).toHaveLength(1)
  })

  it("shows an account's own hint instead of the built-in words", async () => {
    reply = { account_code: '4599' }
    await suggestAccount(input('Bloemen', { accounts: [acc('4510', 'Telefoon en internet', 'Phone and internet', 'Belfabriek, Voys'), acc('4599', 'Overige kosten', 'Other costs')] }), settings)
    expect(calls[0].messages[0].content).toContain('\n4510 Telefoon en internet / Phone and internet (Belfabriek, Voys)\n')
    expect(calls[0].messages[1].content).toBe('Transaction: Bloemen')
  })

  it('is unsure when the model itself picks the fallback account', async () => {
    reply = { account_code: '4599' }
    expect(await suggestAccount(input('Bloemen voor de opening'), settings)).toEqual({
      code: '4599',
      certainty: 'unsure',
      reason: { nl: 'Het lokale AI-model vond geen passende rekening', en: 'The local AI model found no fitting account' },
      engine: 'ollama:llama3.1:latest',
    })
  })

  it('falls back to the rules answer on a code outside the list, a dead daemon or an empty list', async () => {
    reply = { account_code: '9999' }
    expect(await suggestAccount(input('Bloemen voor de opening'), settings)).toMatchObject({ code: '4599', certainty: 'unsure', engine: 'rules' })
    reply = { account_code: '4400' }
    expect(await suggestAccount(input('Bloemen voor de opening'), { ...settings, base_url: 'http://127.0.0.1:9' })).toMatchObject({ code: '4599', engine: 'rules' })
    expect(await suggestAccount(input('Bloemen voor de opening', { accounts: [] }), settings)).toMatchObject({ code: '4599', engine: 'rules' })
    expect(calls).toHaveLength(1)
  })
})

// ---------------------------------------------------------------- the real daemon (HELDER_OLLAMA_TEST=1)

// Transactions the keywords do not catch: this is the model's share of the work.
const LIVE_CASES: [string, string, string][] = [
  ['Gulf Zwolle', 'pompbon 41,2 liter euro95', '4200'],
  ['ANWB', 'Wegenwacht zakelijk', '4200'],
  ['Lebara', 'sim only bundel', '4510'],
  ['Voys', 'VoIP-centrale en belminuten', '4510'],
  ['Hetzner Online', 'cloud server CX31', '4535'],
  ['Canva', 'Canva Pro jaarplan', '4535'],
  ['Exact Online', 'boekhoudpakket maandbedrag', '4535'],
  ['Stichting Pensioenfonds Vastgoed', 'kantoorruimte Q4 Noordkade 12', '4100'],
  ['Stedin', 'netbeheer elektra', '4120'],
  ['Oxxio', 'voorschot stroom en gas', '4120'],
  ['Unive', 'inventaris- en goederendekking', '4540'],
  ['Rabobank', 'afsluitprovisie en pakketkosten', '4580'],
  ['Greenwheels', 'rit naar klant Den Haag', '4450'],
  ['Van der Valk', 'overnachting beurs Eindhoven', '4450'],
  ['Bol.com', 'ordners, nietmachine en plakband', '4530'],
  ['Hema', 'pennen en notitieblokken', '4530'],
  ['TikTok For Business', 'campagne november bereik', '4400'],
  ['De Persgroep', 'paginagrote annonce regiokrant', '4400'],
  ['Budbee', 'bezorging pakketten aan klanten week 45', '4300'],
  ['Loonbureau Fiscount', 'verwerking loonstroken', '4550'],
  ['KroesVisser', 'samenstellen jaarcijfers en fiscale aangifte', '4550'],
  ['Bloemist Roos', 'boeket opening nieuwe vestiging', '4599'],
]

describe.skipIf(process.env.HELDER_OLLAMA_TEST !== '1')('live Ollama: account picks', () => {
  it('picks accounts for transactions without a keyword', async () => {
    const live: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: 'llama3.1', timeout_ms: 0 }
    let ok = 0, byModel = 0
    const ms: number[] = []
    for (const [counterparty, description, code] of LIVE_CASES) {
      const started = performance.now()
      const r = await suggestAccount(input(description, { counterparty }), live)
      ms.push(Math.round(performance.now() - started))
      if (r.engine !== 'rules') byModel++
      if (r.code === code) ok++
      else console.log(`[live] miss: ${counterparty} | ${description} -> ${r.code} (${r.certainty}, ${r.engine}), expected ${code}`)
    }
    const n = LIVE_CASES.length
    console.log(`[live] account picks ${ok}/${n}, answered by the model ${byModel}/${n}; ms avg ${Math.round(ms.reduce((a, b) => a + b, 0) / n)}, min ${Math.min(...ms)}, max ${Math.max(...ms)}`)
    expect(byModel).toBeGreaterThan(n / 2)
    expect(ok / n).toBeGreaterThanOrEqual(0.6)
  }, 600_000)
})
