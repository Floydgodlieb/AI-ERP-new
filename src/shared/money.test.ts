import { describe, expect, test } from 'vitest'
import { allocate, lineNet, mulDiv, parseAmount, parseQty, taxOn, toBase } from './money'

// small deterministic PRNG so fuzz failures are reproducible
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('mulDiv', () => {
  test('rounds half away from zero', () => {
    expect(mulDiv(1, 1, 2)).toBe(1)
    expect(mulDiv(-1, 1, 2)).toBe(-1)
    expect(mulDiv(5, 1, 10)).toBe(1)
    expect(mulDiv(4, 1, 10)).toBe(0)
    expect(mulDiv(-15, 1, 10)).toBe(-2)
  })
  test('is exact beyond 2^53 intermediate products', () => {
    expect(mulDiv(9_007_199_254, 1_000_003, 1_000_003)).toBe(9_007_199_254)
    expect(mulDiv(123_456_789_012, 987_654, 1000)).toBe(Number((123_456_789_012n * 987_654n + 500n) / 1000n))
  })
  test('rejects non-integers, unsafe values and zero divisor', () => {
    expect(() => mulDiv(1.5, 1, 1)).toThrow()
    expect(() => mulDiv(1, 1, 0)).toThrow()
    expect(() => mulDiv(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 1)).toThrow()
    expect(() => mulDiv(NaN, 1, 1)).toThrow()
  })
  test('fuzz: matches BigInt reference and is symmetric in sign', () => {
    const r = rng(42)
    for (let i = 0; i < 5000; i++) {
      const a = Math.floor(r() * 2e9) - 1e9
      const b = Math.floor(r() * 2e6) - 1e6
      const d = Math.floor(r() * 1e6) + 1
      const got = mulDiv(a, b, d)
      expect(mulDiv(-a, b, d)).toBe(got === 0 ? 0 : -got)
      const exact2 = BigInt(a) * BigInt(b) * 2n
      const diff = exact2 - BigInt(got) * BigInt(d) * 2n
      const abs = diff < 0n ? -diff : diff
      expect(abs <= BigInt(d)).toBe(true) // |a*b/d - got| <= 1/2
    }
  })
})

describe('document math', () => {
  test('line net, tax and fx', () => {
    expect(lineNet(12_000, 9500)).toBe(114_000) // 12 h x 95.00
    expect(lineNet(1_500, 3333)).toBe(5000) // 1.5 x 33.33 = 49.995 -> 50.00
    expect(lineNet(-1_500, 3333)).toBe(-5000)
    expect(lineNet(1000, 10_000, 1500)).toBe(8500) // 15% discount
    expect(taxOn(114_000, 2100)).toBe(23_940)
    expect(taxOn(1, 2100)).toBe(0)
    expect(taxOn(5, 900)).toBe(0)
    expect(taxOn(50, 900)).toBe(5) // 4.5 -> 5
    expect(toBase(10_000, 920_000)).toBe(9200)
    expect(() => lineNet(1000, 100, 10_001)).toThrow()
  })
})

describe('allocate', () => {
  test('always sums to the total, also for negatives and zero weights', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33])
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33])
    expect(allocate(5, [0, 0])).toEqual([5, 0])
    expect(allocate(0, [3, 7])).toEqual([0, 0])
    const r = rng(7)
    for (let i = 0; i < 2000; i++) {
      const total = Math.floor(r() * 2e7) - 1e7
      const weights = Array.from({ length: 1 + Math.floor(r() * 8) }, () => Math.floor(r() * 1e6))
      const parts = allocate(total, weights)
      expect(parts.reduce((s, p) => s + p, 0)).toBe(total)
      for (const p of parts) expect(Number.isSafeInteger(p) && (total >= 0 ? p >= 0 : p <= 0)).toBe(true)
    }
  })
})

describe('parsing', () => {
  test('Dutch and English amounts', () => {
    expect(parseAmount('1.234,56')).toBe(123_456)
    expect(parseAmount('1,234.56')).toBe(123_456)
    expect(parseAmount('€ 1.234,5')).toBe(123_450)
    expect(parseAmount('1234')).toBe(123_400)
    expect(parseAmount('1.234')).toBe(123_400)
    expect(parseAmount('12,5')).toBe(1250)
    expect(parseAmount('-12,00')).toBe(-1200)
    expect(parseAmount('12,00-')).toBe(-1200)
    expect(parseAmount('(45.10)')).toBe(-4510)
    expect(parseAmount('EUR 0,99')).toBe(99)
    expect(parseAmount('1.234.567,89')).toBe(123_456_789)
    expect(parseAmount(12.34)).toBe(1234)
  })
  test('rejects ambiguous or non-numeric text', () => {
    for (const bad of ['', 'abc', '12,3456', '1.23.4', '1,2,3', '--5', null, undefined, '12e3']) expect(parseAmount(bad as string)).toBeNull()
  })
  test('quantities', () => {
    expect(parseQty('1,5')).toBe(1500)
    expect(parseQty('12')).toBe(12_000)
    expect(parseQty(0.25)).toBe(250)
    expect(parseQty('x')).toBeNull()
  })
})
