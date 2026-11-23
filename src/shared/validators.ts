// Country-neutral identifier checks. Country-specific ones (BTW-id, KVK) live in the jurisdiction pack.

export const normalizeIban = (s: string): string => s.replace(/\s+/g, '').toUpperCase()

/** ISO 13616 mod-97 check. Length per country is not verified beyond the 15-34 range. */
export function isValidIban(input: string | null | undefined): boolean {
  if (!input) return false
  const iban = normalizeIban(input)
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false
  const rearranged = iban.slice(4) + iban.slice(0, 4)
  let rem = 0
  for (const ch of rearranged) {
    const v = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch
    for (const d of v) rem = (rem * 10 + Number(d)) % 97
  }
  return rem === 1
}

export const EU_COUNTRIES = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'] as const
export const isEuCountry = (c: string): boolean => (EU_COUNTRIES as readonly string[]).includes(c.toUpperCase())
