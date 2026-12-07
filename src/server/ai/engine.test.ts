import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AiSettings } from '../../shared/types'
import { aiStatus, generateJson } from './engine'

// ---------------------------------------------------------------- a fake Ollama daemon

type Reply = { status?: number; delayMs?: number; body: unknown }
const model = (name: string, size = 1000, capabilities = ['completion']) => ({ name, size, capabilities })
const done = (data: unknown, extra: object = {}) => ({
  message: { role: 'assistant', content: typeof data === 'string' ? data : JSON.stringify(data) },
  done: true, done_reason: 'stop', prompt_eval_count: 500, ...extra,
})

let server: Server
let url: string
let tags: { models: ReturnType<typeof model>[] } | null // null: never answer
let chat: (body: any) => Reply
let calls: any[] // chat request bodies in arrival order
let tagCalls: number
let inFlight: number
let maxInFlight: number

beforeEach(async () => {
  tags = { models: [model('llama3.1:latest')] }
  chat = () => ({ body: done({ answer: 'ja' }) })
  calls = []
  tagCalls = inFlight = maxInFlight = 0
  server = createServer((req, res) => {
    if (req.url === '/api/tags') {
      tagCalls++
      if (tags) res.end(JSON.stringify(tags))
      return
    }
    let raw = ''
    req.on('data', (c) => (raw += c)).on('end', () => {
      const body = JSON.parse(raw)
      calls.push(body)
      maxInFlight = Math.max(maxInFlight, ++inFlight)
      const reply = chat(body)
      setTimeout(() => {
        inFlight--
        res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body))
      }, reply.delayMs ?? 0)
    })
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => {
  server.closeAllConnections()
  server.close()
})

const settings = (over: Partial<AiSettings> = {}): AiSettings => ({ enabled: true, base_url: url, model: null, timeout_ms: 0, ...over })
const SCHEMA = { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] }
const Answer = z.object({ answer: z.string() })
const ask = (over: Partial<Parameters<typeof generateJson<{ answer: string }>>[0]> = {}) =>
  generateJson({ settings: settings(), system: 'SYS', prompt: 'Is het waar?', schema: SCHEMA, parse: Answer, numPredict: 64, timeoutMs: 2000, ...over })

// ---------------------------------------------------------------- nothing leaves this computer

describe('models that run on Ollama\'s servers', () => {
  const cloud = [
    { ...model('gemma4:cloud'), remote_host: 'https://ollama.com:443', remote_model: 'gemma4' },
    { ...model('mistral-small3.2:latest'), remote_host: 'https://ollama.com:443' }, // an innocent name that Helder would prefer
    { ...model('mijn-model:latest'), remote_model: 'gemma4:31b' },
    model('gpt-oss:120b-cloud'), model('gemma4:cloud'), // marked by name only
  ]
  it.each([null, 'gemma4:cloud', 'mistral-small3.2', 'mijn-model'])('are never listed or asked (configured: %s)', async (configured) => {
    tags = { models: cloud }
    expect(await aiStatus(settings({ model: configured }))).toEqual({ available: false, engine: 'rules', model: null, models: [] })
    expect(await ask({ settings: settings({ model: configured }) })).toBeNull()
    expect(calls).toEqual([])

    tags = { models: [...cloud, model('llama3.1:latest')] }
    expect((await aiStatus(settings({ model: configured }))).models.map((m) => m.name)).toEqual(['llama3.1:latest'])
    expect((await ask({ settings: settings({ model: configured }) }))?.engine).toBe('ollama:llama3.1:latest')
  })
})

it('asks nothing at an address that is not on this computer, whatever the database says', async () => {
  for (const base_url of ['http://192.0.2.1:11434', 'https://ollama.com', 'http://127.0.0.1.example.com', 'http://localhost@192.0.2.1', url + '/elsewhere', ''])
    expect([await ask({ settings: settings({ base_url }) }), (await aiStatus(settings({ base_url }))).available], base_url).toEqual([null, false])
  expect([calls.length, tagCalls]).toEqual([0, 0])
})

it('does not send the document through a proxy that the computer is set up with', async () => {
  let proxied = 0
  const proxy = createServer((_req, res) => { proxied++; res.end('{}') }).on('connect', (_req, socket) => { proxied++; socket.destroy() }).listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  const address = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
  // a process of its own: Node reads these variables once, when it starts
  const script = `import { z } from 'zod'; import { generateJson } from './src/server/ai/engine.ts'
    await fetch(${JSON.stringify(url)} + '/api/tags').catch(() => {}) // control: an ordinary request does go through the proxy
    const r = await generateJson({ settings: ${JSON.stringify(settings())}, system: 'SYS', prompt: 'document', schema: {}, parse: z.object({ answer: z.string() }), numPredict: 9, timeoutMs: 5000 })
    console.log(r?.data.answer)`
  const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { env: { ...process.env, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: address, http_proxy: address, NO_PROXY: '', no_proxy: '' } })
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  await once(child, 'close')
  expect(out.trim()).toBe('ja')
  expect(proxied).toBe(1) // the control only
  proxy.closeAllConnections()
  proxy.close()
})

it('is not blocked by a program that answers with a protocol switch', async () => {
  const odd = createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify(tags))
    req.socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n')
  }).listen(0, '127.0.0.1')
  await once(odd, 'listening')
  expect(await ask({ settings: settings({ base_url: `http://127.0.0.1:${(odd.address() as AddressInfo).port}` }) })).toBeNull()
  expect((await ask())?.data).toEqual({ answer: 'ja' }) // the next question is answered
  odd.closeAllConnections()
  odd.close()
})

it('does not follow a redirect with the document in it', async () => {
  let reached = 0
  const other = createServer((_req, res) => { reached++; res.end(JSON.stringify(done({ answer: 'ja' }))) }).listen(0, '127.0.0.1')
  await once(other, 'listening')
  const front = createServer((req, res) => {
    if (req.url === '/api/tags') return void res.end(JSON.stringify(tags))
    res.writeHead(307, { Location: `http://127.0.0.1:${(other.address() as AddressInfo).port}/api/chat` }).end()
  }).listen(0, '127.0.0.1')
  await once(front, 'listening')
  expect(await ask({ settings: settings({ base_url: `http://127.0.0.1:${(front.address() as AddressInfo).port}` }) })).toBeNull()
  expect(reached).toBe(0)
  for (const s of [other, front]) { s.closeAllConnections(); s.close() }
})

// ---------------------------------------------------------------- generateJson

describe('generateJson', () => {
  it('sends the one request shape and returns validated data', async () => {
    const r = await ask({ settings: settings({ base_url: url + '/' }) })
    expect(r).toEqual({ data: { answer: 'ja' }, engine: 'ollama:llama3.1:latest', ms: expect.any(Number) })
    expect(calls).toEqual([{
      model: 'llama3.1:latest', stream: false, think: false, format: SCHEMA, keep_alive: '30m',
      messages: [{ role: 'system', content: 'SYS' }, { role: 'user', content: 'Is het waar?' }],
      options: { temperature: 0, seed: 42, num_ctx: 8192, num_predict: 64 }, // and no num_gpu
    }])
  })

  it('returns the zod output, not the raw model output', async () => {
    chat = () => ({ body: done({ answer: ' ja ', extra: 1 }) })
    const r = await ask({ parse: z.object({ answer: z.string().trim() }) })
    expect(r?.data).toEqual({ answer: 'ja' })
  })

  it('does nothing when AI is switched off', async () => {
    expect(await ask({ settings: settings({ enabled: false }) })).toBeNull()
    expect(tagCalls + calls.length).toBe(0)
  })

  it('returns null when the daemon is down', async () => {
    server.close()
    await once(server, 'close')
    expect(await ask()).toBeNull()
  })

  it('returns null on a timeout, without waiting for the answer', async () => {
    chat = () => ({ delayMs: 1500, body: done({ answer: 'ja' }) })
    const t = performance.now()
    expect(await ask({ timeoutMs: 100 })).toBeNull()
    expect(performance.now() - t).toBeLessThan(1000)
  })

  it.each<[string, Reply]>([
    ['an HTTP error', { status: 500, body: { error: 'boom' } }],
    ['an error body with status 200', { body: { error: 'model runner has stopped' } }],
    ["done_reason 'length'", { body: done('{"answer": "j', { done_reason: 'length' }) }],
    ['invalid JSON', { body: done('{"answer": "ja"') }],
    ['empty content', { body: done('') }],
    ['output the zod schema rejects', { body: done({ answer: 42 }) }],
  ])('returns null on %s', async (_, reply) => {
    chat = () => reply
    expect(await ask()).toBeNull()
    expect(calls).toHaveLength(1)
  })

  it('returns null when the prompt was truncated (fewer tokens evaluated than chars / 5)', async () => {
    const prompt = 'x'.repeat(4997) // + 'SYS' = 5000 characters
    chat = () => ({ body: done({ answer: 'ja' }, { prompt_eval_count: 999 }) })
    expect(await ask({ prompt })).toBeNull()
    chat = () => ({ body: done({ answer: 'ja' }, { prompt_eval_count: 1000 }) })
    expect(await ask({ prompt })).not.toBeNull()
    chat = () => ({ body: done({ answer: 'ja' }, { prompt_eval_count: undefined }) })
    expect(await ask({ prompt })).toBeNull()
  })

  it('does not mistake column padding for a truncated prompt', async () => {
    chat = () => ({ body: done({ answer: 'ja' }, { prompt_eval_count: 30 }) })
    expect(await ask({ prompt: `Koffiebonen${' '.repeat(3000)}12,50\n${' '.repeat(3000)}Totaal` })).not.toBeNull()
  })

  it('sends images to a vision model, and gives up when none is installed', async () => {
    expect(await ask({ images: ['aGVsZGVy'] })).toBeNull()
    expect(calls).toHaveLength(0)

    tags = { models: [model('llama3.1:latest'), model('llama3.2-vision:11b', 1000, ['completion', 'vision']), model('qwen3-vl:4b', 1000, ['completion', 'vision'])] }
    const r = await ask({ images: ['aGVsZGVy'] })
    expect(r?.engine).toBe('ollama:qwen3-vl:4b')
    expect(calls[0].model).toBe('qwen3-vl:4b')
    expect(calls[0].messages[1]).toEqual({ role: 'user', content: 'Is het waar?', images: ['aGVsZGVy'] })
    expect((await ask())?.engine).toBe('ollama:llama3.1:latest') // text stays on the text model
  })

  it('runs one request at a time, in call order', async () => {
    chat = (body) => ({ delayMs: 40, body: done({ answer: body.messages[1].content }) })
    const results = await Promise.all(['A', 'B', 'C', 'D'].map((prompt) => ask({ prompt })))
    expect(results.map((r) => r?.data.answer)).toEqual(['A', 'B', 'C', 'D'])
    expect(calls.map((c) => c.messages[1].content)).toEqual(['A', 'B', 'C', 'D'])
    expect(maxInFlight).toBe(1)
  })

  it('starts the timeout only when a queued request is sent, and survives a failed request', async () => {
    chat = (body) => (body.messages[1].content === 'slow' ? { delayMs: 400, status: 500, body: { error: 'boom' } } : { body: done({ answer: 'ja' }) })
    const [slow, quick] = await Promise.all([ask({ prompt: 'slow' }), ask({ prompt: 'quick', timeoutMs: 200 })])
    expect(slow).toBeNull()
    expect(quick?.data).toEqual({ answer: 'ja' })
  })
})

// ---------------------------------------------------------------- aiStatus and model selection

describe('aiStatus', () => {
  const HUGE = Number.MAX_SAFE_INTEGER // never fits in 60% of RAM
  const pick = async (models: ReturnType<typeof model>[], configured: string | null = null) => {
    tags = { models }
    return (await aiStatus(settings({ model: configured }))).model
  }

  it('reports the installed generative models', async () => {
    tags = { models: [model('llama3.1:latest', 4_920_753_328, ['completion', 'tools']), model('qwen3-vl:4b', 3_300_000_000, ['completion', 'vision']), model('nomic-embed-text:latest', 274_000_000, ['embedding'])] }
    expect(await aiStatus(settings())).toEqual({
      available: true, engine: 'ollama', model: 'llama3.1:latest',
      models: [{ name: 'llama3.1:latest', size: 4_920_753_328, vision: false }, { name: 'qwen3-vl:4b', size: 3_300_000_000, vision: true }],
    })
  })

  it('falls back to rules when the daemon is down, has no model, or AI is off', async () => {
    const rules = { available: false, engine: 'rules', model: null, models: [] }
    tags = { models: [] }
    expect(await aiStatus(settings())).toEqual(rules)
    expect(await aiStatus(settings({ enabled: false }))).toEqual(rules)
    expect(tagCalls).toBe(1) // switched off: the daemon is not even asked
    server.close()
    await once(server, 'close')
    expect(await aiStatus(settings())).toEqual(rules)
  })

  it('gives up on a daemon that does not answer within 1.5 s', async () => {
    tags = null
    const t = performance.now()
    expect((await aiStatus(settings())).available).toBe(false)
    const ms = performance.now() - t
    expect(ms).toBeGreaterThan(1400)
    expect(ms).toBeLessThan(3000)
  })

  it('picks by the preference list', async () => {
    expect(await pick([model('llama3.2:latest'), model('llama3.1:8b'), model('gemma4:12b-it-qat'), model('qwen3:4b')])).toBe('gemma4:12b-it-qat')
    expect(await pick([model('llama3.2:latest'), model('qwen3.5:4b'), model('llama3.1:latest')])).toBe('llama3.1:latest')
    expect(await pick([model('llama3.2-vision:11b'), model('llama3.2:3b')])).toBe('llama3.2:3b') // a family name is not a prefix match
  })

  it('skips models larger than 60% of RAM', async () => {
    expect(await pick([model('mistral-small3.2:24b', HUGE), model('llama3.1:latest')])).toBe('llama3.1:latest')
    expect(await pick([model('mistral-small3.2:24b', HUGE)])).toBeNull()
  })

  it('takes the largest fitting model when none is on the list', async () => {
    expect(await pick([model('phi9:mini', 10), model('zephyr:7b', 30), model('orca:3b', 20), model('giant:70b', HUGE)])).toBe('zephyr:7b')
  })

  it('honours the configured model when it is installed', async () => {
    const models = [model('gemma4:12b'), model('llama3.2:latest'), model('giant:70b', HUGE)]
    expect(await pick(models, 'llama3.2:latest')).toBe('llama3.2:latest')
    expect(await pick(models, 'llama3.2')).toBe('llama3.2:latest') // Ollama's own shorthand
    expect(await pick(models, 'giant:70b')).toBe('giant:70b') // the user's explicit choice beats the RAM rule
    expect(await pick(models, 'not-installed')).toBe('gemma4:12b')
    await ask({ settings: settings({ model: 'llama3.2' }) })
    expect(calls[0].model).toBe('llama3.2:latest')
  })
})

// ---------------------------------------------------------------- the real daemon (HELDER_OLLAMA_TEST=1)

describe.skipIf(process.env.HELDER_OLLAMA_TEST !== '1')('live Ollama', () => {
  it('finds llama3.1 and returns schema-valid data from column-aligned text', async () => {
    const live: AiSettings = { enabled: true, base_url: 'http://127.0.0.1:11434', model: 'llama3.1', timeout_ms: 0 }
    const status = await aiStatus(live)
    expect(status).toMatchObject({ available: true, engine: 'ollama', model: 'llama3.1:latest' })

    const row = (a: string, b: string, c: string) => a.padEnd(48) + b.padStart(8) + c.padStart(16)
    const prompt = `Invoice text:\n"""\n${[
      'Koffiebranderij De Gouden Boon B.V.'.padEnd(52) + 'FACTUUR',
      ''.padEnd(52) + 'Factuurnummer: F2026-0412',
      row('Omschrijving', 'Aantal', 'Bedrag'),
      row('Arabica bonen 1kg', '40', '1.000,00'),
      row('BTW 21%', '', '210,00'),
      row('Totaal incl. BTW', '', '1.210,00'),
    ].join('\n')}\n"""`
    const r = await generateJson({
      settings: live,
      system: 'You are a data-extraction engine for supplier invoices written in Dutch or English.\nRules:\n- Copy values from the document. Never calculate, correct, guess or invent a value.\n- Money: a decimal number with a dot as decimal separator and no thousands separator. Dutch "€ 1.500,00" is 1500.00.\nReturn only JSON.',
      prompt,
      schema: { type: 'object', properties: { invoice_number: { type: 'string' }, total_incl_vat: { type: 'number' } }, required: ['invoice_number', 'total_incl_vat'] },
      parse: z.object({ invoice_number: z.string(), total_incl_vat: z.number() }),
      numPredict: 64,
      timeoutMs: 240_000, // extraction budget + cold load
    })
    console.log(`[live] generateJson: ${r?.ms} ms via ${r?.engine}`, r?.data)
    expect(r).toEqual({ data: { invoice_number: 'F2026-0412', total_incl_vat: 1210 }, engine: 'ollama:llama3.1:latest', ms: expect.any(Number) })
  }, 300_000)
})
