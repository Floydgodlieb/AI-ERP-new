// The owner's briefing: two to four sentences. The facts are computed elsewhere; the model may only word them.
// Its text is used only when every number in it also stands in what it was given; otherwise the template speaks.
import { z } from 'zod'
import type { AiSettings, L10n } from '../../shared/types'
import { generateJson } from './engine'

export interface BriefInput {
  facts: { label: string; value: string }[] // already formatted for the reader, in `lang`
  highlights: L10n[] // what needs attention, most important first
  lang: 'nl' | 'en'
}

// Keep byte-identical: Ollama caches the evaluated prefix.
const SYSTEM = `You write the daily briefing for the owner of a small business, in the language asked for.
Rules:
- Two to four short sentences of plain running text, addressed to the owner. No greeting, no heading, no list.
- Use only the highlights and facts given. Do not add facts, causes, advice or opinions.
- Copy every number, amount, percentage and date exactly as written, digit for digit. Never calculate, round or convert.
- Start with the highlights; add other facts only if there is room.
Return only JSON.`

const numbers = (s: string): string[] => s.match(/\d[\d.,]*\d|\d/g) ?? []

/** Word the given facts as a short briefing. Never throws. engine is 'ollama:<model>' or 'rules' (the template). */
export async function writeBrief({ facts, highlights, lang }: BriefInput, settings: AiSettings | null): Promise<{ text: string; engine: string }> {
  const points = [...highlights.map((h) => h[lang]), ...facts.map((f) => `${f.label}: ${f.value}`)].map((p) => p.trim()).filter(Boolean)
  // highlights first, then facts, four sentences at most
  const template = { text: points.slice(0, 4).map((p) => (/[.!?]$/.test(p) ? p : `${p}.`)).join(' '), engine: 'rules' }
  // one point leaves the model nothing to word but room to invent (seen live on an empty company): the template says it
  if (!settings || points.length < 2) return template

  const prompt = `Language: ${lang === 'nl' ? 'Dutch' : 'English'}\nHighlights:\n${highlights.map((h) => `- ${h[lang]}`).join('\n')}\nFacts:\n${facts.map((f) => `- ${f.label}: ${f.value}`).join('\n')}`
  const out = await generateJson({ settings, system: SYSTEM, prompt, schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, parse: z.object({ text: z.string() }), numPredict: 400, timeoutMs: 45_000 })
  // shortcut: a sentence ends at . ! ? before a space, so an abbreviation ("B.V. Jansen") counts as an end and the cut can come one sentence early.
  const text = out?.data.text.trim().split(/(?<=[.!?])\s+/).slice(0, 4).join(' ') // the model has been seen to write six sentences
  // shortcut: only digits are checked, so a figure written out in words ("drie facturen") passes unverified; a wrong word or a wrong language is not caught either.
  const given = new Set(numbers(prompt))
  return out && text && numbers(text).every((n) => given.has(n)) ? { text, engine: out.engine } : template
}
