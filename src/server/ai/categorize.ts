// Which cost account does a bank line or receipt belong on? Deterministic first: what this counterparty was booked
// on before, then keywords. Only what is left goes to the local model, which may pick nothing but a code of the list.
// The answer is a suggestion with a reason; a human approves it.
import { z } from 'zod'
import type { AiSettings, L10n } from '../../shared/types'
import { generateJson } from './engine'
import { byHistory, byKeyword, hintFor } from './rules/categorize'

export interface AccountOption { code: string; name_nl: string; name_en: string; hint?: string } // hint: typical suppliers and keywords, comma-separated
export interface CategorizeInput {
  description: string
  counterparty?: string | null
  amountCents?: number | null
  accounts: AccountOption[] // the accounts to choose from
  history?: { code: string; count: number }[] // how often this counterparty was booked on each account before
  fallbackCode: string // the account for "nothing fits" (role expense_default)
}
export interface Suggestion { code: string; certainty: 'sure' | 'check' | 'unsure'; reason: L10n; engine: string }

async function byModel({ description, counterparty, amountCents, accounts, fallbackCode }: CategorizeInput, settings: AiSettings): Promise<Suggestion | null> {
  const codes = accounts.map((a) => a.code)
  if (!codes.length) return null
  const out = await generateJson({
    settings,
    // the research prompt (19/20 with keyword hints, 16/20 without). The same chart gives the same bytes, so Ollama's prefix cache holds.
    system: `You are a Dutch bookkeeper. Pick the single best expense account for a bank transaction or receipt of a small business.
Accounts (code, name, typical suppliers/keywords):
${accounts.map((a) => `${a.code} ${a.name_nl} / ${a.name_en}${hintFor(a) ? ` (${hintFor(a)})` : ''}`).join('\n')}
Rules: choose only from this list. Use ${fallbackCode} when nothing fits.
Return only JSON.`,
    prompt: `Transaction: ${[counterparty, description, amountCents == null ? null : `amount ${(Math.abs(amountCents) / 100).toFixed(2)}`].filter(Boolean).join(' | ')}`,
    schema: { type: 'object', properties: { account_code: { type: 'string', enum: codes } }, required: ['account_code'] },
    parse: z.object({ account_code: z.enum(codes as [string, ...string[]]) }),
    numPredict: 64,
    timeoutMs: 20_000,
  })
  if (!out) return null
  const code = out.data.account_code
  // shortcut: a model pick is always 'check'. engine.ts returns no token probabilities, and measured on 22 transactions
  // without a keyword they did not tell right from wrong (wrong picks 0.69 and 0.70, right ones 0.08 to 0.98).
  // Revisit with a larger model; self-reported confidence was useless in the research.
  return code === fallbackCode
    ? { code, certainty: 'unsure', reason: { nl: 'Het lokale AI-model vond geen passende rekening', en: 'The local AI model found no fitting account' }, engine: out.engine }
    : { code, certainty: 'check', reason: { nl: 'Voorstel van het lokale AI-model op basis van de omschrijving', en: 'Suggested by the local AI model from the description' }, engine: out.engine }
}

/** Suggest an account. Never throws. engine is 'rules' or 'ollama:<model>'; settings null means no model is asked. */
export async function suggestAccount(input: CategorizeInput, settings: AiSettings | null): Promise<Suggestion> {
  return byHistory(input) ?? byKeyword(input) ?? (settings && (await byModel(input, settings))) ?? {
    code: input.fallbackCode,
    certainty: 'unsure',
    reason: { nl: 'Geen eerdere boekingen en geen herkenbare woorden gevonden', en: 'No earlier bookings and no recognisable words found' },
    engine: 'rules',
  }
}
