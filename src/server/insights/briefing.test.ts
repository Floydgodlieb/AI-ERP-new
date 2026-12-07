// The briefing on the planted year of overview.fixture.ts. No test reaches a real model: a small server plays Ollama.
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { AiSettings } from '../../shared/types'
import { createApp } from '../app'
import { createProposal } from '../core/proposals'
import { getSetting, setSetting } from '../db'
import { briefing, briefingFacts, clearBriefingCache, type Briefing } from './briefing'
import { counts } from './counts'
import { insights, taxDue } from './detectors'
import { shopYear } from './overview.fixture'

afterAll(() => void delete process.env.HELDER_TODAY)

const json = <T>(v: T): T => JSON.parse(JSON.stringify(v))
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

describe('briefing', () => {
  const { db } = shopYear(true)
  let ai = getSetting<AiSettings | null>(db, 'ai', null)!
  let asked: string[] = []
  let answer = { text: '', ms: 0 }
  const ollama = createServer(async (req, res) => {
    asked.push(req.url!)
    if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'qwen3:8b', size: 1 }] }))
    const { text, ms } = answer
    await sleep(ms)
    res.end(JSON.stringify({ message: { content: JSON.stringify({ text }) }, prompt_eval_count: 100_000 }))
  })
  beforeAll(async () => {
    await once(ollama.listen(0, '127.0.0.1'), 'listening')
    ai = { ...ai, base_url: `http://127.0.0.1:${(ollama.address() as AddressInfo).port}` }
  })
  afterAll(() => {
    ollama.closeAllConnections()
    ollama.close()
  })

  beforeEach(() => {
    clearBriefingCache()
    asked = []
    setSetting(db, 'ai', { ...ai, enabled: false })
  })

  /** A daemon that answers /api/chat with `text` after `ms`. */
  const daemon = (text: string, ms: number) => {
    setSetting(db, 'ai', { ...ai, enabled: true })
    answer = { text, ms }
  }

  it('the facts are those of the insights modules, and the template says the same numbers in both languages', async () => {
    const c = counts(db)
    expect(c.proposals * c.bank_open * c.drafts * c.overdue_receivables * c.reorder).toBeGreaterThan(0) // every number below is in play
    const top = insights(db, 3)
    for (const lang of ['nl', 'en'] as const) {
      const b = await briefing(db, lang)
      expect(b.engine).toBe('rules')
      expect(json(b.facts)).toEqual(json({ counts: c, tax: taxDue(db), insights: top, highlights: b.facts.highlights }))
      expect(b.text).toContain(top[0].title[lang])
      expect(b.text).toContain(top[1].title[lang])
      const words = lang === 'nl'
        ? [`${c.proposals} voorstel`, `${c.bank_open} bankregel`, `${c.drafts} concept`, `${c.overdue_receivables} factu`, `${c.reorder} product`]
        : [`${c.proposals} proposal`, `${c.bank_open} bank line`, `${c.drafts} draft`, `${c.overdue_receivables} invoice`, `${c.reorder} product`]
      for (const w of words) expect(b.text).toContain(w)
      for (const h of b.facts.highlights) expect(b.text).toContain(h[lang])
      // the return over Q3 is not filed in the planted year: it is in the text with its days
      expect(b.facts.tax!.status).not.toBe('current')
      expect(b.text).toContain(`${Math.abs(b.facts.tax!.days_left)} ${lang === 'nl' ? 'dag' : 'day'}`)
      expect(b.text.split(/(?<=[.!?])\s+/).length).toBeLessThanOrEqual(4)
    }
    expect(asked).toEqual([])
  })

  it('is cached per day and language, and refreshes when the work changes', async () => {
    const first = await briefing(db, 'nl')
    await sleep(5)
    expect((await briefing(db, 'nl')).generated_at).toBe(first.generated_at)
    const p = createProposal(db, { kind: 'contact', engine: 'rules', title: { nl: 'Nieuwe klant', en: 'New customer' }, payload: { kind: 'customer', name: 'Lunchroom De Kade' } })
    const next = await briefing(db, 'nl')
    expect(next.generated_at).not.toBe(first.generated_at)
    expect(next.text).toContain(`${first.facts.counts.proposals + 1} voorstellen`)
    db.prepare('DELETE FROM proposals WHERE id = ?').run(p.id)
  })

  it('does not wait for a slow model: template now, the model\'s words on a later call', async () => {
    const facts = briefingFacts(db)
    const words = `Let op: ${facts.highlights[0].nl}.`
    daemon(words, 150)
    const start = performance.now()
    const now = await briefing(db, 'nl', 20)
    expect(performance.now() - start).toBeLessThan(140)
    expect(now.engine).toBe('rules')
    await sleep(300)
    const later = await briefing(db, 'nl', 20)
    expect(later).toMatchObject({ engine: 'ollama:qwen3:8b', text: words })
    expect(later.generated_at >= now.generated_at).toBe(true)
    expect(asked.filter((url) => url === '/api/chat')).toHaveLength(1) // asked once, not per call
  })

  it('a quick model is used at once; one that invents a number is not', async () => {
    daemon('Alles loopt goed.', 0)
    expect(await briefing(db, 'nl')).toMatchObject({ engine: 'ollama:qwen3:8b', text: 'Alles loopt goed.' })
    clearBriefingCache()
    daemon('Je hebt 987 voorstellen.', 0)
    const b = await briefing(db, 'nl')
    expect(b.engine).toBe('rules')
    expect(b.text).not.toContain('987')
  })

  it('GET /api/insights/briefing', async () => {
    const app = createApp({ db })
    const call = (q: string) => app.request(`/api/insights/briefing${q}`, { headers: { host: 'localhost' } })
    const nl = (await (await call('')).json()) as Briefing
    const en = (await (await call('?lang=en')).json()) as Briefing
    expect(nl).toEqual(json(await briefing(db, 'nl')))
    expect(en.text).toContain('Waiting for you: ')
    expect(nl.text).toContain('Er wacht op je: ')
    expect((await call('?lang=de')).status).toBe(400)
    expect(asked).toEqual([])
  })
})
