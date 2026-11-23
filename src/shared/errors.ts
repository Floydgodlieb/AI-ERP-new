// One error type for everything a user can cause. `code` is stable (tests and the UI key on it),
// `message` is shown to people and therefore bilingual.

export type L10n = { nl: string; en: string }

export class DomainError extends Error {
  constructor(
    public code: string,
    public text: L10n,
    public status: 400 | 404 | 409 | 422 = 422,
    public details?: unknown,
  ) {
    super(`${code}: ${text.en}`)
    this.name = 'DomainError'
  }
}

export const notFound = (what: string) => new DomainError('NOT_FOUND', { nl: `${what} niet gevonden`, en: `${what} not found` }, 404)

// Database triggers raise "CODE: english message". Translate the ones a user can realistically hit.
const TRIGGER_TEXT: Record<string, string> = {
  LEDGER_UNBALANCED: 'Debet en credit zijn niet in evenwicht',
  LEDGER_EMPTY: 'Een boeking heeft minimaal twee regels nodig',
  PERIOD_LOCKED: 'Deze datum valt in een afgesloten periode',
  LEDGER_IMMUTABLE: 'Geboekte posten kunnen niet worden gewijzigd; maak een tegenboeking',
  DOCUMENT_IMMUTABLE: 'Geboekte facturen kunnen niet worden gewijzigd; maak een creditfactuur',
  DOCUMENT_EMPTY: 'Een factuur heeft minimaal één regel nodig',
  PAYMENT_GUARD: 'Alleen geboekte facturen kunnen worden betaald',
  PAYMENT_IMMUTABLE: 'Betalingen kunnen niet worden gewijzigd; maak ze ongedaan en voer opnieuw in',
  STOCK_IMMUTABLE: 'Voorraadmutaties kunnen niet worden gewijzigd',
  TAX_RETURN_IMMUTABLE: 'Een ingediende aangifte kan niet worden gewijzigd',
  AUDIT_IMMUTABLE: 'Het logboek kan niet worden gewijzigd',
}

/** Turn a SQLite trigger/constraint failure into a DomainError; pass anything else through. */
export function toDomainError(e: unknown): unknown {
  if (e instanceof DomainError || !(e instanceof Error)) return e
  const m = /\b([A-Z][A-Z_]{3,}): (.+)$/.exec(e.message)
  if (m) return new DomainError(m[1], { nl: TRIGGER_TEXT[m[1]] ?? m[2], en: m[2] }, 409)
  if (/CHECK constraint failed|UNIQUE constraint failed|FOREIGN KEY constraint failed|NOT NULL constraint failed/.test(e.message))
    return new DomainError('CONSTRAINT', { nl: 'Deze wijziging is niet toegestaan', en: 'This change is not allowed' }, 409, e.message)
  return e
}
