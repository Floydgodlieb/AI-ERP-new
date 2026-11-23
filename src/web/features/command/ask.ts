// "Ask or do" outside JSX: what was typed this session, how picks add up, how an intent reads back.
import type { CommandPicks } from '../../../server/ai/command'
import type { Intent } from '../../../server/ai/intent'

const MAX_RECENT = 8
// in memory only: gone on reload, never written to storage (a command can name customers and amounts)
const recent: string[] = []

/** Put a command at the top of the recent list; the same text (case aside) is not listed twice. */
export function remember(text: string): void {
  const s = text.trim()
  if (!s) return
  const i = recent.findIndex((r) => r.toLowerCase() === s.toLowerCase())
  if (i >= 0) recent.splice(i, 1)
  recent.unshift(s)
  recent.length = Math.min(recent.length, MAX_RECENT)
}
export const recentCommands = (): string[] => [...recent]
export const forgetRecent = (): void => void (recent.length = 0)

/** The answers given so far plus one more: a later question (which product?) must not lose the earlier one (which customer?). */
export function mergePicks(before: CommandPicks | undefined, chosen: CommandPicks): CommandPicks {
  const items = before?.items || chosen.items ? { items: { ...before?.items, ...chosen.items } } : {}
  return { ...before, ...chosen, ...items }
}

/** 'rules' → the built-in patterns; 'ollama:llama3' → the local model's name. */
export const engineModel = (engine: string): string | null => (engine === 'rules' ? null : engine.replace(/^ollama:/, ''))

/** The names and numbers that were read from the sentence, to show next to the intent ("Factuur maken · Jansen · 2 × advies à € 80,00"). */
export function understoodParts(i: Intent, fmt: { money: (cents: number) => string; qty: (milli: number) => string }): string[] {
  return [
    i.contact_name,
    i.invoice_number,
    i.lines.length ? null : i.sku, // with lines the product is named on its line
    ...i.lines.map((l) => `${fmt.qty(l.qty_milli)} × ${l.description}${l.unit_price_cents != null ? ` à ${fmt.money(l.unit_price_cents)}` : ''}`),
    i.amount_cents ? fmt.money(i.amount_cents) : null, // the model writes 0 for "no amount"
  ].filter((s): s is string => !!s)
}
