import { describe, expect, it } from 'vitest'
import { cumulativeSpread, forecastMonthly } from './series'

// mulberry32: small seeded generator so the property tests are reproducible
function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const noisy = (n: number, level = 1000) => Array.from({ length: n }, (_, i) => level + (i % 2 ? 40 : 0))

describe('forecastMonthly', () => {
  it('cumulative spread matches the research check value', () => {
    expect(cumulativeSpread(0)).toBe(0)
    expect(cumulativeSpread(1)).toBe(1)
    expect(cumulativeSpread(12)).toBeCloseTo(9.86, 2)
  })

  it('no history: zeros, no backtest', () => {
    expect(forecastMonthly([], 3)).toEqual({
      method: 'none', forecast: [0, 0, 0], lower: [0, 0, 0], upper: [0, 0, 0], lowPath: [0, 0, 0], highPath: [0, 0, 0],
      backtest: { wape: null, n: 0 }, sigma: 0.3, damped: [],
    })
    expect(forecastMonthly([100, 200], 0).forecast).toEqual([])
    expect(forecastMonthly([100, 200], -2).forecast).toEqual([])
    expect(forecastMonthly([100, 200], Number.NaN).forecast).toEqual([])
  })

  it('under 6 months: the mean with the 30% prior band', () => {
    const f = forecastMonthly([100, 200, 300], 2)
    expect(f.method).toBe('mean')
    expect(f.forecast).toEqual([200, 200])
    expect(f.backtest).toEqual({ wape: null, n: 0 })
    // 1.282 x 0.30 = 0.3846 for the first month
    expect(f.lower[0]).toBe(123)
    expect(f.upper[0]).toBe(277)
    for (const n of [1, 2, 3, 4, 5]) expect(forecastMonthly(Array(n).fill(500), 1)).toMatchObject({ method: 'mean', forecast: [500] })
  })

  it('6-8 months: level only, backtested on the months after the sixth', () => {
    const f = forecastMonthly(Array(8).fill(1000), 12)
    expect(f.method).toBe('ses')
    expect(f.forecast).toEqual(Array(12).fill(1000))
    expect(f.backtest).toEqual({ wape: 0, n: 2 })
    expect(f.sigma).toBe(0.08)
    // t(0.90, 1 df) x 0.08 = 0.24624
    expect(f.lower[0]).toBe(754)
    expect(f.upper[0]).toBe(1246)
  })

  it('growth is used only when the history clearly shows it, and never undamped', () => {
    const growing = Array.from({ length: 10 }, (_, t) => Math.round(100_000 * 1.02 ** t))
    const f = forecastMonthly(growing, 12)
    expect(f.method).toBe('ses_trend')
    for (let i = 1; i < 12; i++) expect(f.forecast[i]).toBeGreaterThan(f.forecast[i - 1])
    // damped: the last step is far smaller than the first
    expect(f.forecast[11] - f.forecast[10]).toBeLessThan((f.forecast[1] - f.forecast[0]) / 3)
    // 50% a month is capped at 3%: total damped growth can never exceed exp(0.03 x 0.85 / 0.15)
    const wild = forecastMonthly(Array.from({ length: 10 }, (_, t) => Math.round(1000 * 1.5 ** t)), 12, { keepOutliers: true })
    expect(wild.forecast[11] / wild.forecast[0]).toBeLessThan(Math.exp(0.03 * 0.85 / 0.15))

    expect(forecastMonthly(noisy(10), 3).method).toBe('ses')
  })

  it('from 12 months the seasonal shape is used, half-shrunk until 24', () => {
    const year = [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000, 2000]
    const one = forecastMonthly(year, 12)
    const two = forecastMonthly([...year, ...year], 12)
    expect(one.method).toBe('seasonal')
    expect(two.method).toBe('seasonal')
    // month 12 of the forecast is the peak month again
    expect(one.forecast[11]).toBeGreaterThan(1.3 * one.forecast[5])
    expect(two.forecast[11]).toBeGreaterThan(1.8 * two.forecast[5])
    expect(two.forecast[11] / two.forecast[5]).toBeGreaterThan(one.forecast[11] / one.forecast[5])
  })

  it('a one-off month is damped and reported; a peak that repeats a year later is kept as season', () => {
    const calm = noisy(12)
    const spiked = calm.map((v, i) => (i === 6 ? 10_000 : v))
    const f = forecastMonthly(spiked, 3)
    expect(f.damped).toEqual([6])
    expect(f.forecast[0]).toBeLessThan(1200)
    const raw = forecastMonthly(spiked, 3, { keepOutliers: true })
    expect(raw.damped).toEqual([])
    expect(raw.forecast[0]).toBeGreaterThan(f.forecast[0])

    const twoYears = noisy(24).map((v, i) => (i % 12 === 11 ? 3000 : v))
    const s = forecastMonthly(twoYears, 12)
    expect(s.damped).toEqual([])
    expect(s.forecast[11]).toBeGreaterThan(2 * s.forecast[5])
    expect(forecastMonthly(twoYears.map((v, i) => (i === 3 ? 9000 : v)), 12).damped).toEqual([3])
  })

  it('falls back to the plain level when growth and season predicted the past worse', () => {
    // a strong first month that did not come back a year later: the seasonal candidate predicted it again and lost
    const noRepeat = [1500, ...Array(14).fill(1000)]
    const f = forecastMonthly(noRepeat, 12)
    expect(f.method).toBe('ses')
    expect(new Set(f.forecast).size).toBe(1)
    // the same first year alone has no evidence against the seasonal shape yet
    expect(forecastMonthly(noRepeat.slice(0, 12), 12).method).toBe('seasonal')
  })

  it('the band widens with the horizon and always contains the forecast', () => {
    const f = forecastMonthly(noisy(14), 12)
    for (let i = 0; i < 12; i++) {
      expect(f.lower[i]).toBeLessThanOrEqual(f.forecast[i])
      expect(f.upper[i]).toBeGreaterThanOrEqual(f.forecast[i])
      expect(f.lowPath[i]).toBeLessThanOrEqual(f.forecast[i])
      expect(f.highPath[i]).toBeGreaterThanOrEqual(f.forecast[i])
    }
    expect((f.upper[11] - f.lower[11]) / f.forecast[11]).toBeGreaterThan((f.upper[0] - f.lower[0]) / f.forecast[0])
  })

  it('zeros, negatives and non-numbers stay sane', () => {
    expect(forecastMonthly(Array(14).fill(0), 2)).toMatchObject({ forecast: [0, 0], lower: [0, 0], upper: [0, 0], backtest: { wape: null, n: 8 } })
    expect(forecastMonthly([-500, -500, -500], 1).forecast).toEqual([0])
    expect(forecastMonthly([Number.NaN, Infinity, 300], 1).forecast).toEqual([100])
  })

  it('property: whole, finite, never negative, ordered bands for any history of 0-30 months', () => {
    const r = rng(20261116)
    for (let run = 0; run < 400; run++) {
      const n = Math.floor(r() * 31)
      const scale = 10 ** Math.floor(r() * 9)
      const history = Array.from({ length: n }, () => {
        const u = r()
        if (u < 0.1) return 0
        if (u < 0.15) return -Math.round(r() * scale)
        if (u < 0.2) return Math.round(r() * scale * 50)
        return Math.round(scale * (0.5 + r()))
      })
      const horizon = Math.floor(r() * 14)
      const f = forecastMonthly(history, horizon, { keepOutliers: r() < 0.3 })
      for (const series of [f.forecast, f.lower, f.upper, f.lowPath, f.highPath]) {
        expect(series).toHaveLength(horizon)
        for (const v of series) expect(Number.isSafeInteger(v) && v >= 0).toBe(true)
      }
      for (let i = 0; i < horizon; i++) {
        expect(f.lower[i]).toBeLessThanOrEqual(f.forecast[i])
        expect(f.upper[i]).toBeGreaterThanOrEqual(f.forecast[i])
        expect(f.lowPath[i]).toBeLessThanOrEqual(f.forecast[i])
        expect(f.highPath[i]).toBeGreaterThanOrEqual(f.forecast[i])
      }
      expect(f.sigma).toBeGreaterThanOrEqual(0.08)
      expect(f.sigma).toBeLessThanOrEqual(0.6)
      expect(f.backtest.n).toBe(Math.max(0, n - 6))
      expect(f.backtest.wape === null || (Number.isFinite(f.backtest.wape) && f.backtest.wape >= 0)).toBe(true)
      for (const i of f.damped) expect(i >= 0 && i < n).toBe(true)
    }
  })
})
