// Exact money math. Every amount in Helder is an integer number of minor units (cents);
// floats never touch a ledger value. Rounding is commercial: half away from zero.
// shortcut: every currency is assumed to have 2 minor digits; add an exponent table before supporting JPY/KWD.

export const QTY_SCALE = 1000 // qty_milli per unit
export const BP_SCALE = 10_000 // basis points per 100%
export const FX_SCALE = 1_000_000 // rate_micro per 1.0

export function assertInt(n: number, what = 'amount'): number {
  if (!Number.isSafeInteger(n)) throw new RangeError(`${what} must be a whole number within safe range, got ${n}`)
  return n
}

/** round(a * b / d), half away from zero, computed exactly with BigInt. */
export function mulDiv(a: number, b: number, d: number): number {
  assertInt(a, 'factor')
  assertInt(b, 'factor')
  assertInt(d, 'divisor')
  if (d === 0) throw new RangeError('division by zero')
  const n = BigInt(a) * BigInt(b)
  const den = BigInt(d)
  const negative = n < 0n !== den < 0n
  const an = n < 0n ? -n : n
  const ad = den < 0n ? -den : den
  const q = (an * 2n + ad) / (ad * 2n)
  return assertInt(Number(negative ? -q : q), 'result')
}

/** Net amount of a document line: qty x unit price less discount, rounded once. */
export function lineNet(qtyMilli: number, unitPrice: number, discountBp = 0): number {
  if (discountBp < 0 || discountBp > BP_SCALE) throw new RangeError('discount must be between 0% and 100%')
  return mulDiv(assertInt(qtyMilli, 'quantity') * (BP_SCALE - discountBp), unitPrice, QTY_SCALE * BP_SCALE)
}

/** Tax on a base amount at a rate in basis points. */
export function taxOn(base: number, rateBp: number): number {
  return mulDiv(base, rateBp, BP_SCALE)
}

/** Convert a document-currency amount to base currency. */
export function toBase(amountFc: number, rateMicro: number): number {
  return mulDiv(amountFc, rateMicro, FX_SCALE)
}

/**
 * Split `total` proportionally to `weights` so the parts add up to `total` exactly
 * (largest-remainder method). Used wherever a rounded total must be spread over lines.
 */
export function allocate(total: number, weights: number[]): number[] {
  assertInt(total, 'total')
  if (weights.length === 0) return []
  const abs = weights.map((w) => Math.abs(assertInt(w, 'weight')))
  const sum = abs.reduce((s, w) => s + w, 0)
  if (sum === 0) {
    const out = weights.map(() => 0)
    out[0] = total
    return out
  }
  const sign = total < 0 ? -1 : 1
  const t = BigInt(Math.abs(total))
  const parts = abs.map((w) => (t * BigInt(w)) / BigInt(sum))
  const rems = abs.map((w, i) => ({ i, r: (t * BigInt(w)) % BigInt(sum) }))
  let left = Number(t - parts.reduce((s, p) => s + p, 0n))
  rems.sort((x, y) => (y.r > x.r ? 1 : y.r < x.r ? -1 : x.i - y.i))
  const out = parts.map((p) => Number(p))
  for (const { i } of rems) {
    if (left <= 0) break
    out[i] += 1
    left -= 1
  }
  return out.map((p) => p * sign)
}

/**
 * Parse a human-typed or document-extracted amount into cents.
 * Accepts Dutch (1.234,56) and English (1,234.56) notation, currency signs and spaces.
 * Returns null when the text is not unambiguously a number.
 */
export function parseAmount(text: string | number | null | undefined): number | null {
  if (text == null) return null
  if (typeof text === 'number') return Number.isFinite(text) ? Math.round(text * 100) : null
  let s = text.replace(/[\s '€$£]|EUR|USD|GBP/gi, '')
  if (!s) return null
  let negative = false
  if (/^\(.*\)$/.test(s)) {
    negative = true
    s = s.slice(1, -1)
  }
  if (s.endsWith('-')) {
    negative = !negative
    s = s.slice(0, -1)
  }
  if (s.startsWith('-')) {
    negative = !negative
    s = s.slice(1)
  } else if (s.startsWith('+')) s = s.slice(1)
  if (!/^\d[\d.,]*$/.test(s)) return null
  const lastSep = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'))
  let whole = s
  let frac = ''
  if (lastSep >= 0) {
    const tail = s.slice(lastSep + 1)
    const sepChar = s[lastSep]
    const sepCount = s.split(sepChar).length - 1
    // a single separator followed by 1-2 digits is a decimal mark; "1.234" / "1,234" are thousands
    if (tail.length <= 2 && sepCount === 1) {
      whole = s.slice(0, lastSep)
      frac = tail
    } else if (tail.length !== 3) return null
  }
  whole = whole.replace(/[.,]/g, '')
  if (!/^\d+$/.test(whole || '0')) return null
  const cents = Number(whole || '0') * 100 + Number((frac + '00').slice(0, 2))
  if (!Number.isSafeInteger(cents)) return null
  return negative ? -cents : cents
}

/** Parse a quantity ("12", "1,5", "0.25") into thousandths. */
export function parseQty(text: string | number | null | undefined): number | null {
  if (text == null) return null
  const n = typeof text === 'number' ? text : Number(String(text).trim().replace(/\s/g, '').replace(',', '.'))
  if (!Number.isFinite(n)) return null
  const milli = Math.round(n * QTY_SCALE)
  return Number.isSafeInteger(milli) ? milli : null
}

export function formatMoney(cents: number, currency = 'EUR', locale = 'nl-NL', opts: { compact?: boolean; noCents?: boolean } = {}): string {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    notation: opts.compact ? 'compact' : 'standard',
    minimumFractionDigits: opts.noCents || opts.compact ? 0 : 2,
    maximumFractionDigits: opts.compact ? 1 : opts.noCents ? 0 : 2,
  }).format(cents / 100)
}

export function formatQty(qtyMilli: number, locale = 'nl-NL'): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(qtyMilli / QTY_SCALE)
}

export function formatPercentBp(bp: number, locale = 'nl-NL', digits = 0): string {
  return new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 1) }).format(bp / BP_SCALE)
}
