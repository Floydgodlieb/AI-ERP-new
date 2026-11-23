// The daily briefing: what matters today, in a few sentences. The facts come from the insights modules; the model
// may only word them (ai/narrate.ts checks its numbers), and the template speaks until the model has answered.
import type { AiSettings, Counts, L10n } from '../../shared/types'
import { writeBrief, type BriefInput } from '../ai/narrate'
import { today } from '../clock'
import { getSetting, type DB } from '../db'
import { counts } from './counts'
import { insights, stockAdvice, taxDue, type Insight, type TaxCard } from './detectors'

export type Lang = 'nl' | 'en'
export interface BriefingFacts {
  counts: Counts
  tax: TaxCard | null
  insights: Insight[] // the top 3
  highlights: L10n[] // the sentences the text is made of, most important first
}
export interface Briefing { text: string; facts: BriefingFacts; engine: string; generated_at: string } // engine: 'rules' | 'ollama:<model>'

const TAX_SOON_DAYS = 30
const l = (nl: string, en: string): L10n => ({ nl, en })
const day = (d: string): L10n => {
  const f = (loc: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))
  return l(f('nl-NL'), f('en-GB'))
}

/** What the briefing is about. Reads only. */
export function briefingFacts(db: DB): BriefingFacts {
  const advice = stockAdvice(db)
  const c = counts(db, advice)
  const top = insights(db, 3, advice)
  const tax = taxDue(db)

  const waiting = ([
    [c.proposals, 'voorstel', 'voorstellen', 'proposal', 'proposals'],
    [c.bank_open, 'bankregel', 'bankregels', 'bank line', 'bank lines'],
    [c.drafts, 'concept', 'concepten', 'draft', 'drafts'],
    [c.overdue_receivables, 'factuur te laat', 'facturen te laat', 'invoice overdue', 'invoices overdue'],
    [c.reorder, 'product om te bestellen', 'producten om te bestellen', 'product to reorder', 'products to reorder'],
  ] as const).filter(([n]) => n > 0)
  const highlights = top.slice(0, 2).map((i) => i.title)
  highlights.push(waiting.length
    ? l(`Er wacht op je: ${waiting.map(([n, one, many]) => `${n} ${n === 1 ? one : many}`).join(', ')}`, `Waiting for you: ${waiting.map(([n, , , one, many]) => `${n} ${n === 1 ? one : many}`).join(', ')}`)
    : l('Er wacht niets op je: alles is bijgewerkt', 'Nothing is waiting for you: everything is up to date'))
  if (tax && tax.status !== 'current' && tax.days_left <= TAX_SOON_DAYS) {
    const [due, n] = [day(tax.due_date), Math.abs(tax.days_left)]
    highlights.push(tax.days_left < 0
      ? l(`De belastingaangifte over ${tax.label.nl} is ${n} ${n === 1 ? 'dag' : 'dagen'} te laat (uiterste datum ${due.nl})`, `The tax return for ${tax.label.en} is ${n} ${n === 1 ? 'day' : 'days'} late (due ${due.en})`)
      : l(`De belastingaangifte over ${tax.label.nl} moet uiterlijk ${due.nl} geregeld zijn, over ${n} ${n === 1 ? 'dag' : 'dagen'}`, `The tax return for ${tax.label.en} must be settled by ${due.en}, in ${n} ${n === 1 ? 'day' : 'days'}`))
  }
  return { counts: c, tax, insights: top, highlights }
}

interface Entry { text: string; engine: string; generated_at: string; upgrade?: Promise<void> }
const cache = new Map<string, Entry>() // per day, language and facts: it refreshes when the work changes

/**
 * The briefing for the home screen. The template text is there at once; the model gets `waitMs` to do better, and
 * when it is slower its text is served on a later call. Never throws because of the model. Throws NO_COMPANY.
 */
export async function briefing(db: DB, lang: Lang, waitMs = 1500): Promise<Briefing> {
  const facts = briefingFacts(db)
  const input: BriefInput = { facts: [], highlights: facts.highlights, lang }
  const key = `${today()}|${lang}|${JSON.stringify(facts.highlights)}`
  let e = cache.get(key)
  if (!e) {
    if (cache.size >= 50) cache.clear() // old days and old states of the work
    const entry: Entry = { ...(await writeBrief(input, null)), generated_at: new Date().toISOString() }
    cache.set(key, (e = entry))
    const settings = getSetting<AiSettings | null>(db, 'ai', null)
    if (settings?.enabled) {
      entry.upgrade = writeBrief(input, settings)
        .then((r) => void (r.engine !== 'rules' && Object.assign(entry, r, { generated_at: new Date().toISOString() })), () => {})
        .finally(() => void delete entry.upgrade)
    }
  }
  if (e.upgrade) {
    let timer: NodeJS.Timeout | undefined
    await Promise.race([e.upgrade, new Promise((done) => (timer = setTimeout(done, waitMs)))])
    clearTimeout(timer)
  }
  return { text: e.text, facts, engine: e.engine, generated_at: e.generated_at }
}

/** For tests. */
export const clearBriefingCache = (): void => cache.clear()
