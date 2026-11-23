import { describe, expect, it } from 'vitest'
import { linearTrend, mad, mase, mean, median, modifiedZ, quantile, rmsse, sum, t90, wape } from './stats'

describe('stats', () => {
  it('median, quantiles and MAD', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 3, 2])).toBe(2.5)
    expect(quantile([50, 10, 40, 20, 30], 0.25)).toBe(20)
    expect(quantile([10, 20], 0.8)).toBe(18)
    expect(quantile([1, 2, 3], -1)).toBe(1)
    expect(quantile([1, 2, 3], 2)).toBe(3)
    // median 3, absolute deviations [2, 1, 0, 1, 97]
    expect(mad([1, 2, 3, 4, 100])).toBe(1)
  })

  it('modified z-score (NIST): 0.6745 (x - median) / MAD', () => {
    expect(modifiedZ(100, [1, 2, 3, 4, 100])).toBeCloseTo(65.4265, 10)
    expect(modifiedZ(3, [1, 2, 3, 4, 100])).toBe(0)
    expect(modifiedZ(9, [5, 5, 5])).toBeNull()
  })

  it('never returns NaN: empty lists give 0, undefined statistics give null', () => {
    expect([sum([]), mean([]), median([]), mad([]), quantile([], 0.9)]).toEqual([0, 0, 0, 0, 0])
    expect(modifiedZ(1, [])).toBeNull()
    expect(linearTrend([])).toEqual({ slope: 0, intercept: 0, signShare: 0 })
    expect(linearTrend([7])).toEqual({ slope: 0, intercept: 7, signShare: 0 })
    expect(wape([], [])).toBeNull()
    expect(wape([0, 0], [1, 1])).toBeNull()
    expect(mase([], [], [1, 2])).toBeNull()
    expect(mase([1], [1], [5, 5, 5])).toBeNull()
    expect(rmsse([1], [1], [5])).toBeNull()
  })

  it('linear trend is exact on a line and ignores one outlier', () => {
    expect(linearTrend([1, 3, 5, 7, 9])).toEqual({ slope: 2, intercept: 1, signShare: 1 })
    const t = linearTrend([1, 2, 3, 400, 5, 6, 7])
    expect(t.slope).toBe(1)
    expect(t.intercept).toBe(1)
    expect(t.signShare).toBe(18 / 21)
    expect(linearTrend([5, 5, 5, 5]).signShare).toBe(0)
  })

  it('WAPE, MASE and RMSSE', () => {
    expect(wape([100, 200], [110, 180])).toBeCloseTo(0.1, 12)
    // naive in-sample steps of [1, 3, 2, 4] are [2, 1, 2]
    expect(mase([10], [12], [1, 3, 2, 4])).toBeCloseTo(1.2, 12)
    expect(rmsse([10], [12], [1, 3, 2, 4])).toBeCloseTo(Math.sqrt(4 / 3), 12)
  })

  it('t90 gives the 80% interval multiplier', () => {
    expect([t90(5), t90(7), t90(11)]).toEqual([1.476, 1.415, 1.363])
    expect(t90(0)).toBe(3.078)
    expect(t90(1000)).toBeCloseTo(1.282, 2)
  })
})
