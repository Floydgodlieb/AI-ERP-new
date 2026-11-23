import { describe, expect, it } from 'vitest'
import { addDays, addMonths, isISODate } from '../dates'
import { DomainError } from '../errors'
import { detectRecurring } from './recurring'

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

const TODAY = '2026-11-16' // a Monday
/** n occurrences ending at `last`, stepping back by calendar months. */
const monthly = (key: string, last: string, n: number, amount: (i: number) => number, step = 1) =>
  Array.from({ length: n }, (_, i) => ({ key, date: addMonths(last, -step * (n - 1 - i)), amount_cents: amount(i) }))
const every = (key: string, last: string, n: number, days: number, amount_cents: number) =>
  Array.from({ length: n }, (_, i) => ({ key, date: addDays(last, -days * (n - 1 - i)), amount_cents }))

describe('detectRecurring', () => {
  it('monthly fixed cost: rhythm, amount, next date, high confidence', () => {
    expect(detectRecurring(monthly('rent', '2026-11-15', 12, () => -125_000), TODAY)).toEqual([
      {
        key: 'rent', cadence: 'monthly', n: 12, amount_cents: -125_000, fixed: true, regularity: 1,
        last_date: '2026-11-15', next_date: '2026-12-15', active: true, confidence: 'high',
        amounts_cents: Array(12).fill(-125_000),
      },
    ])
  })

  it('next monthly date: usual day of the month, clamped to the month end, weekend rolls to Monday', () => {
    // 13 December 2026 is a Sunday
    expect(detectRecurring(monthly('a', '2026-11-13', 6, () => -5000), TODAY)[0].next_date).toBe('2026-12-14')
    // paid on the last day of the month: usual day 31, November has 30
    const monthEnds = ['2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31'].map((date) => ({ key: 'b', date, amount_cents: -5000 }))
    expect(detectRecurring(monthEnds, TODAY)[0]).toMatchObject({ cadence: 'monthly', next_date: '2026-11-30', last_date: '2026-10-31' })
    // one payment came two days late: the next one is still expected on the usual 28th (a Saturday, so Monday the 30th)
    const slipped = [...monthly('c', '2026-09-28', 5, () => -5000), { key: 'c', date: '2026-10-30', amount_cents: -5000 }]
    expect(detectRecurring(slipped, TODAY)[0]).toMatchObject({ regularity: 1, next_date: '2026-11-30' })
  })

  it('a payment that slipped across a month end does not move the next one a whole month', () => {
    const on = (key: string, dates: string[]) => dates.map((date) => ({ key, date, amount_cents: -5000 }))
    // 31 October 2026 is a Saturday: paid on Monday 2 November, and November's own payment still comes on the 30th
    const late = on('late', ['2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-11-02'])
    expect(detectRecurring(late, TODAY)[0]).toMatchObject({ cadence: 'monthly', regularity: 1, last_date: '2026-11-02', next_date: '2026-11-30' })
    // due on the 1st, a Sunday, and paid on the Friday before: that was November's payment, the next one is December's
    const early = on('early', ['2026-06-01', '2026-07-01', '2026-08-01', '2026-09-01', '2026-10-01', '2026-10-30'])
    expect(detectRecurring(early, TODAY)[0]).toMatchObject({ cadence: 'monthly', regularity: 1, last_date: '2026-10-30', next_date: '2026-12-01' })
  })

  it('rhythms in days keep their weekday', () => {
    expect(detectRecurring(every('w', '2026-11-14', 8, 7, -2000), TODAY)[0]).toMatchObject({ cadence: 'weekly', next_date: '2026-11-21', confidence: 'high' })
    expect(detectRecurring(every('b', '2026-11-10', 5, 14, -2000), TODAY)[0]).toMatchObject({ cadence: 'biweekly', next_date: '2026-11-24', confidence: 'medium' })
    expect(detectRecurring(every('f', '2026-11-10', 6, 28, -2000), TODAY)[0]).toMatchObject({ cadence: 'fourweekly', next_date: '2026-12-08' })
  })

  it('quarterly needs 4 occurrences for high confidence; yearly is found in a longer window', () => {
    expect(detectRecurring(monthly('q', '2026-10-20', 4, () => -90_000, 3), TODAY)[0]).toMatchObject({ cadence: 'quarterly', n: 4, confidence: 'high', next_date: '2027-01-20' })
    expect(detectRecurring(monthly('q', '2026-10-20', 3, () => -90_000, 3), TODAY)[0]).toMatchObject({ cadence: 'quarterly', confidence: 'medium' })
    expect(detectRecurring(monthly('h', '2026-09-01', 3, () => -90_000, 6), TODAY)[0]).toMatchObject({ cadence: 'halfyearly', next_date: '2027-03-01' })
    expect(detectRecurring(monthly('y', '2026-03-10', 3, () => -90_000, 12), TODAY)[0]).toMatchObject({ cadence: 'yearly', next_date: '2027-03-10', active: true })
  })

  it('varying amount: expected amount is the median of the last three, never high confidence', () => {
    const amounts = [-10_000, -12_000, -9000, -11_000, -13_000, -10_500, -12_500, -11_500]
    const [s] = detectRecurring(monthly('energy', '2026-11-05', 8, (i) => amounts[i]), TODAY)
    expect(s).toMatchObject({ cadence: 'monthly', fixed: false, amount_cents: -11_500, confidence: 'medium', amounts_cents: amounts })
    // a step up inside a fixed series is followed at once
    const stepped = detectRecurring(monthly('rent', '2026-11-05', 8, (i) => (i < 5 ? -100_000 : -104_000)), TODAY)[0]
    expect(stepped).toMatchObject({ fixed: true, amount_cents: -104_000 })
  })

  it('not recurring: too few, irregular dates, or amounts all over the place', () => {
    expect(detectRecurring([], TODAY)).toEqual([])
    expect(detectRecurring(monthly('two', '2026-11-05', 2, () => -5000), TODAY)).toEqual([])
    const irregular = ['2026-01-05', '2026-01-19', '2026-03-30', '2026-04-02', '2026-07-21', '2026-10-01'].map((date) => ({ key: 'x', date, amount_cents: -5000 }))
    expect(detectRecurring(irregular, TODAY)).toEqual([])
    // gap of 45 days fits no rhythm
    expect(detectRecurring(every('odd', '2026-11-01', 6, 45, -5000), TODAY)).toEqual([])
    const wild = [-1000, -9000, -2500, -40_000, -600, -15_000]
    expect(detectRecurring(monthly('wild', '2026-11-05', 6, (i) => wild[i]), TODAY)).toEqual([])
    // zero amounts are not occurrences
    expect(detectRecurring(monthly('zero', '2026-11-05', 6, () => 0), TODAY)).toEqual([])
  })

  it('one missed month does not break the rhythm; several do', () => {
    const year = monthly('sub', '2026-11-05', 12, () => -1999)
    const oneMissing = detectRecurring(year.filter((_, i) => i !== 5), TODAY)
    expect(oneMissing[0]).toMatchObject({ cadence: 'monthly', n: 11, regularity: 1, confidence: 'high' })
    // gaps of 1,3,1,3,1 months: only 3 of 5 fit
    expect(detectRecurring(year.filter((_, i) => ![1, 2, 5, 6, 9, 10].includes(i)), TODAY)).toEqual([])
  })

  it('money in and out under one key are separate series; amounts on one day are one occurrence', () => {
    const payroll = [25_000, 31_000, 28_000].flatMap((pay) => monthly('wages', '2026-10-25', 6, () => -pay))
    const refunds = monthly('wages', '2026-10-27', 3, () => 4000)
    const found = detectRecurring([...payroll, ...refunds], TODAY)
    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({ key: 'wages', n: 6, amount_cents: -84_000, confidence: 'high' })
    expect(found[1]).toMatchObject({ key: 'wages', n: 3, amount_cents: 4000, confidence: 'medium' })
  })

  it('a series that stopped is still reported, as not active and with its next date in the past', () => {
    const [s] = detectRecurring(monthly('gym', '2026-06-15', 8, () => -3500), TODAY)
    expect(s).toMatchObject({ last_date: '2026-06-15', next_date: '2026-07-15', active: false })
    // one and a half periods is the limit: 45 days ago is active, 46 is not
    expect(detectRecurring(monthly('k', addDays(TODAY, -45), 6, () => -3500), TODAY)[0].active).toBe(true)
    expect(detectRecurring(monthly('k', addDays(TODAY, -46), 6, () => -3500), TODAY)[0].active).toBe(false)
  })

  it('rejects malformed input', () => {
    const ok = monthly('a', '2026-11-05', 3, () => -5000)
    for (const run of [
      () => detectRecurring(ok, 'today'),
      () => detectRecurring([...ok, { key: 'a', date: '2026-02-30', amount_cents: -5000 }], TODAY),
      () => detectRecurring([...ok, { key: 'a', date: '2026-02-03', amount_cents: 12.5 }], TODAY),
      () => detectRecurring([...ok, { key: 'a', date: '2026-02-03', amount_cents: NaN }], TODAY),
    ]) {
      let caught: unknown
      try {
        run()
      } catch (e) {
        caught = e
      }
      expect(caught).toBeInstanceOf(DomainError)
      expect((caught as DomainError).code).toBe('FORECAST_INPUT')
    }
  })

  it('property: planted rhythms are found through date jitter and noise; every result is well-formed', () => {
    const r = rng(7)
    const start = '2025-10-01'
    for (let run = 0; run < 200; run++) {
      // jitter per date that keeps every gap inside the rhythm's tolerance (monthly: all but the February gap)
      const rhythm = ([['weekly', 7, 0, 0], ['biweekly', 14, 0, 1], ['monthly', 0, 1, 1], ['quarterly', 0, 3, 3]] as const)[Math.floor(r() * 4)]
      const [cadence, days, months, jitter] = rhythm
      const n = 5 + Math.floor(r() * 6)
      const base = 1000 + Math.floor(r() * 500_000)
      const first = addDays(start, Math.floor(r() * 28))
      const planted = Array.from({ length: n }, (_, i) => ({
        key: 'planted',
        date: addDays(days ? addDays(first, days * i) : addMonths(first, months * i), Math.round((r() * 2 - 1) * jitter)),
        amount_cents: -Math.round(base * (1 + (r() * 2 - 1) * 0.02)),
      }))
      // one-off payments under other keys must not disturb it, nor form a series themselves
      const noise = Array.from({ length: Math.floor(r() * 30) }, (_, i) => ({
        key: `once-${i}`,
        date: addDays(start, Math.floor(r() * 400)),
        amount_cents: Math.round((r() * 2 - 1) * 1_000_000),
      }))
      const found = detectRecurring([...noise, ...planted], TODAY)
      expect(found.map((s) => s.key)).toEqual(['planted'])
      const [s] = found
      expect(s.cadence).toBe(cadence)
      expect(s.n).toBe(n)
      expect(s.fixed).toBe(true)
      expect(Number.isSafeInteger(s.amount_cents)).toBe(true)
      expect(Math.abs(s.amount_cents + base)).toBeLessThanOrEqual(base * 0.02 + 1)
      expect(s.regularity).toBeGreaterThanOrEqual(0.75)
      expect(s.regularity).toBeLessThanOrEqual(1)
      expect(isISODate(s.next_date)).toBe(true)
      expect(s.next_date > s.last_date).toBe(true)
      expect(s.amounts_cents).toHaveLength(n)
    }
  })

  it('property: random dates and amounts never give NaN or a malformed series', () => {
    const r = rng(99)
    for (let run = 0; run < 200; run++) {
      const tx = Array.from({ length: Math.floor(r() * 60) }, () => ({
        key: `k${Math.floor(r() * 4)}`,
        date: addDays('2025-01-01', Math.floor(r() * 700)),
        amount_cents: Math.round((r() * 2 - 1) * 10 ** Math.floor(r() * 9)),
      }))
      for (const s of detectRecurring(tx, TODAY)) {
        expect(Number.isSafeInteger(s.amount_cents)).toBe(true)
        expect(s.amount_cents).not.toBe(0)
        expect(Number.isFinite(s.regularity)).toBe(true)
        expect(s.n).toBeGreaterThanOrEqual(3)
        expect(isISODate(s.next_date) && s.next_date > s.last_date).toBe(true)
        expect(s.amounts_cents.every((a) => Number.isSafeInteger(a) && Math.sign(a) === Math.sign(s.amount_cents))).toBe(true)
      }
    }
  })
})
