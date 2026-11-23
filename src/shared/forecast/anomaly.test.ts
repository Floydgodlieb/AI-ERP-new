import { describe, expect, it } from 'vitest'
import { addDays, addMonths } from '../dates'
import { DomainError } from '../errors'
import {
  duplicateInvoices, marginShift, materiality, missingRecurring, priceIncreases, recurringIncrease, slowPayerDrift, unusualAmounts,
  type Bill, type PurchaseLine,
} from './anomaly'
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

const TODAY = '2026-11-16'
function allFinite(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v)
  if (v && typeof v === 'object') return Object.values(v).every(allFinite)
  return true
}
const code = (run: () => unknown): string | undefined => {
  try {
    run()
  } catch (e) {
    return e instanceof DomainError ? e.code : String(e)
  }
}

let nextId = 1
const bill = (supplier: string, date: string, gross_cents: number, number = `N${nextId * 7919}`, recurring?: boolean): Bill => ({ id: nextId++, supplier, date, number, gross_cents, recurring })
/** Monthly bills of one supplier, oldest first, starting January 2026. */
const history = (supplier: string, amounts: number[]) => amounts.map((a, i) => bill(supplier, addMonths('2026-01-10', i), a))
const monthlySeries = (amounts: number[], last = '2026-10-05') =>
  detectRecurring(amounts.map((amount_cents, i) => ({ key: 'sub', date: addMonths(last, i - amounts.length + 1), amount_cents })), TODAY)[0]

describe('materiality', () => {
  it('EUR 250, or 0.5% of an average month when that is more', () => {
    expect(materiality(0)).toBe(25_000)
    expect(materiality(4_000_000)).toBe(25_000)
    expect(materiality(10_000_000)).toBe(50_000)
    expect(materiality(10_000_001 / 3)).toBe(25_000)
    expect(materiality(NaN)).toBe(25_000)
  })
})

describe('unusualAmounts', () => {
  const usual = [100_000, 102_000, 98_000, 101_000, 99_000, 100_500, 99_500, 100_000]

  it('flags an amount far outside the supplier\'s own history, with the numbers behind it', () => {
    const bills = [...history('kpn', usual), bill('kpn', '2026-09-10', 150_000)]
    const found = unusualAmounts(bills, 25_000)
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ kind: 'unusual_amount', id: bills[8].id, supplier: 'kpn', date: '2026-09-10', amount_cents: 150_000, usual_cents: 100_000, difference_cents: 50_000, n: 8 })
    // 0.6745 x ln(1.5) / MAD of the logs (0.0074814)
    expect(found[0].z).toBeCloseTo(36.56, 1)
    // unusually low counts too
    expect(unusualAmounts([...history('kpn', usual), bill('kpn', '2026-09-10', 20_000)], 25_000)[0]).toMatchObject({ difference_cents: -80_000 })
  })

  it('stays silent below the materiality floor, inside the usual spread, and with fewer than 8 earlier bills', () => {
    // statistically odd (z = 3.54) but only EUR 40 more
    expect(unusualAmounts([...history('kpn', usual), bill('kpn', '2026-09-10', 104_000)], 25_000)).toEqual([])
    expect(unusualAmounts([...history('kpn', usual), bill('kpn', '2026-09-10', 150_000)], 50_001)).toEqual([])
    expect(unusualAmounts([...history('kpn', usual.slice(1)), bill('kpn', '2026-09-10', 900_000)], 25_000)).toEqual([])
    expect(unusualAmounts([], 25_000)).toEqual([])
    // a supplier whose bills always vary this much
    const wide = [50_000, 400_000, 120_000, 900_000, 60_000, 300_000, 200_000, 700_000]
    expect(unusualAmounts([...history('garage', wide), bill('garage', '2026-09-10', 1_500_000)], 25_000)).toEqual([])
    // other suppliers' history does not count
    expect(unusualAmounts([...history('kpn', usual), bill('eneco', '2026-09-10', 900_000)], 25_000)).toEqual([])
  })

  it('identical earlier amounts: only a difference of more than 20% counts', () => {
    const same = Array(8).fill(100_000)
    expect(unusualAmounts([...history('rent', same), bill('rent', '2026-09-10', 119_000)], 10_000)).toEqual([])
    expect(unusualAmounts([...history('rent', same), bill('rent', '2026-09-10', 130_000)], 25_000)[0]).toMatchObject({ z: null, difference_cents: 30_000, usual_cents: 100_000 })
  })

  it('credit notes are neither tested nor part of the history; input order does not matter', () => {
    const bills = [...history('kpn', usual), bill('kpn', '2026-09-05', -100_000), bill('kpn', '2026-09-10', 150_000)]
    expect(unusualAmounts([...bills].reverse(), 25_000).map((f) => f.amount_cents)).toEqual([150_000])
  })
})

describe('duplicateInvoices', () => {
  it('same number after clean-up blocks, whatever the amount or date', () => {
    const first = bill('s', '2026-10-01', 12_100, 'INV-00123')
    const second = bill('s', '2026-11-10', 9900, ' inv 123 ')
    expect(duplicateInvoices([second, first])).toEqual([
      { kind: 'duplicate_invoice', tier: 'block', id: second.id, duplicate_of: first.id, supplier: 's', gross_cents: 9900, days_apart: 40, number_distance: 0 },
    ])
    // the same number at another supplier is fine
    expect(duplicateInvoices([first, bill('t', '2026-10-02', 12_100, 'INV-00123')])).toEqual([])
    // zeros inside the number do matter
    expect(duplicateInvoices([first, bill('s', '2026-11-10', 9900, 'INV-1023')])).toEqual([])
    expect(duplicateInvoices([bill('s', '2026-10-01', 100, '2026-0012'), bill('s', '2026-11-10', 200, '2026-012')])).toEqual([])
    expect(duplicateInvoices([bill('s', '2026-10-01', 100, '0012'), bill('s', '2026-11-10', 200, '12')])[0]).toMatchObject({ tier: 'block' })
  })

  it('same amount within 7 days and a nearly identical number: high', () => {
    const first = bill('s', '2026-10-05', 50_000, 'F-2001')
    expect(duplicateInvoices([first, bill('s', '2026-10-12', 50_000, 'F-2007')])[0]).toMatchObject({ tier: 'high', duplicate_of: first.id, days_apart: 7, number_distance: 1 })
    expect(duplicateInvoices([first, bill('s', '2026-10-12', 50_000, 'F-2017')])[0]).toMatchObject({ tier: 'high', number_distance: 2 })
    // three characters off, or 8 days: only the weaker tier
    expect(duplicateInvoices([first, bill('s', '2026-10-12', 50_000, 'F-2117')])[0]).toMatchObject({ tier: 'medium', number_distance: 3 })
    expect(duplicateInvoices([first, bill('s', '2026-10-13', 50_000, 'F-2007')])[0]).toMatchObject({ tier: 'medium', days_apart: 8 })
    // no numbers at all
    expect(duplicateInvoices([bill('s', '2026-10-05', 50_000, ''), bill('s', '2026-10-06', 50_000, '')])[0]).toMatchObject({ tier: 'high' })
    expect(duplicateInvoices([bill('s', '2026-10-05', 50_000, ''), bill('s', '2026-10-06', 60_000, '')])).toEqual([])
  })

  it('same amount within 30 days: medium, unless the bills are recurring', () => {
    const pair = (days: number, recurring?: boolean) => [bill('s', '2026-09-01', 7777, 'A1', recurring), bill('s', addDays('2026-09-01', days), 7777, 'ZZ99', recurring)]
    expect(duplicateInvoices(pair(30))[0]).toMatchObject({ tier: 'medium', days_apart: 30, number_distance: 4 })
    expect(duplicateInvoices(pair(31))).toEqual([])
    expect(duplicateInvoices(pair(30, true))).toEqual([])
    // recurring does not excuse a near-identical copy a few days later
    expect(duplicateInvoices([bill('s', '2026-09-01', 7777, 'A100', true), bill('s', '2026-09-03', 7777, 'A101', true)])[0]).toMatchObject({ tier: 'high' })
  })

  it('one finding per suspect bill, pointing at its strongest match', () => {
    const weak = bill('s', '2026-10-01', 5000, 'X1')
    const strong = bill('s', '2026-10-02', 6000, 'K-77')
    const suspect = bill('s', '2026-10-20', 5000, 'k77')
    const found = duplicateInvoices([weak, strong, suspect])
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ tier: 'block', id: suspect.id, duplicate_of: strong.id })
  })
})

describe('priceIncreases', () => {
  const line = (date: string, unit_price_cents: number, qty_milli = 100_000, item = 'A'): PurchaseLine => ({ supplier: 1, item, date, unit_price_cents, qty_milli })
  const steady = (prices: number[], qty?: number) => prices.map((p, i) => line(addMonths('2026-05-03', i), p, qty))

  it('latest price against the median of the previous purchases, with the yearly impact', () => {
    expect(priceIncreases(steady([1000, 1000, 1000, 1000, 1000, 1100]))).toEqual([
      {
        kind: 'price_increase', supplier: 1, item: 'A', date: '2026-10-03', unit_price_cents: 1100, usual_price_cents: 1000,
        increase_bp: 1000, threshold_bp: 500, yearly_qty_milli: 600_000, impact_cents: 60_000, n: 5,
      },
    ])
    // exactly 5% counts, just under does not
    expect(priceIncreases(steady([1000, 1000, 1050], 500_000))).toHaveLength(1)
    expect(priceIncreases(steady([1000, 1000, 1049], 500_000))).toEqual([])
    // one earlier purchase is enough
    expect(priceIncreases(steady([1000, 1200]))[0]).toMatchObject({ n: 1, increase_bp: 2000 })
    expect(priceIncreases(steady([1200]))).toEqual([])
    expect(priceIncreases([])).toEqual([])
  })

  it('needs at least EUR 250 a year at the volume of the last 12 months', () => {
    // 10 cents more on 6 x 400 pieces = EUR 240
    expect(priceIncreases(steady([100, 100, 100, 100, 100, 110], 400_000))).toEqual([])
    expect(priceIncreases(steady([100, 100, 100, 100, 100, 110], 420_000))[0]).toMatchObject({ impact_cents: 25_200 })
    // purchases longer than a year ago do not count toward the volume
    const old = [line('2025-01-10', 100, 5_000_000), ...steady([100, 100, 110], 400_000)]
    expect(priceIncreases(old)).toEqual([])
  })

  it('a price that always moves needs a bigger jump; only the last 5 purchases set the bar', () => {
    // median 1000, MAD 100 -> threshold 3 x 1.4826 x 100 / 1000 = 44.5%
    expect(priceIncreases(steady([1000, 1200, 900, 1100, 1000, 1300]))).toEqual([])
    expect(priceIncreases(steady([1000, 1200, 900, 1100, 1000, 1500]))[0]).toMatchObject({ increase_bp: 5000, threshold_bp: 4448 })
    expect(priceIncreases(steady([5000, 5000, 1000, 1000, 1000, 1000, 1000, 1100]))[0]).toMatchObject({ usual_price_cents: 1000, n: 5 })
  })

  it('per supplier and item; price drops and returns are ignored', () => {
    expect(priceIncreases(steady([1000, 1000, 1000, 800]))).toEqual([])
    const mixed = [...steady([1000, 1000, 1000]), line('2026-08-03', 2000, 100_000, 'B')]
    expect(priceIncreases(mixed)).toEqual([])
    const withReturn = [...steady([1000, 1000, 1000, 1100]), line('2026-09-03', 5000, -1000)]
    expect(priceIncreases(withReturn)[0]).toMatchObject({ unit_price_cents: 1100, date: '2026-08-03' })
  })
})

describe('recurringIncrease', () => {
  it('over 5% twice in a row, or over 15% at once', () => {
    expect(recurringIncrease(monthlySeries([-100_000, -100_000, -100_000, -100_000, -106_000, -106_000]))).toEqual({
      kind: 'recurring_increase', key: 'sub', usual_cents: 100_000, amount_cents: 106_000, increase_bp: 600, periods: 2,
    })
    expect(recurringIncrease(monthlySeries([-100_000, -100_000, -100_000, -100_000, -100_000, -120_000]))).toMatchObject({ increase_bp: 2000, periods: 1 })
    expect(recurringIncrease(monthlySeries([-100_000, -116_000, -116_000]))).toMatchObject({ usual_cents: 100_000, periods: 2 })
  })

  it('silent on a steady series, a single 10% blip, a decrease, or too little history', () => {
    expect(recurringIncrease(monthlySeries(Array(8).fill(-100_000)))).toBeNull()
    expect(recurringIncrease(monthlySeries([-100_000, -100_000, -100_000, -100_000, -100_000, -110_000]))).toBeNull()
    expect(recurringIncrease(monthlySeries([-100_000, -100_000, -100_000, -100_000, -105_000, -105_000]))).toBeNull()
    expect(recurringIncrease(monthlySeries([-100_000, -100_000, -100_000, -100_000, -80_000, -80_000]))).toBeNull()
    expect(recurringIncrease({ ...monthlySeries(Array(8).fill(-100_000)), amounts_cents: [-100_000, -200_000] })).toBeNull()
  })
})

describe('marginShift', () => {
  const m = (revenue_cents: number, cost_cents: number) => ({ revenue_cents, cost_cents })
  const usual = [m(10_000_000, 6_000_000), m(10_000_000, 6_000_000), m(10_000_000, 6_000_000)]

  it('last month against the three before it', () => {
    expect(marginShift([...usual, m(8_000_000, 5_200_000)])).toEqual({
      kind: 'margin_shift', margin_bp: 3500, usual_margin_bp: 4000, shift_bp: -500, revenue_cents: 8_000_000, impact_cents: -400_000,
    })
    expect(marginShift([...usual, m(10_000_000, 5_000_000)])).toMatchObject({ shift_bp: 1000, impact_cents: 1_000_000 })
    // only the last four months are looked at
    expect(marginShift([m(1, 1), m(1, 1), ...usual, m(8_000_000, 5_200_000)])).toMatchObject({ usual_margin_bp: 4000 })
  })

  it('the usual margin is weighted by revenue', () => {
    // (600 - 310) / 600 = 48.33%
    expect(marginShift([m(10_000, 6000), m(30_000, 15_000), m(20_000, 10_000), m(20_000, 14_000)])).toMatchObject({ usual_margin_bp: 4833, margin_bp: 3000, shift_bp: -1833 })
  })

  it('needs 3 percentage points, half the usual revenue, and four months', () => {
    expect(marginShift([...usual, m(10_000_000, 6_299_000)])).toBeNull()
    expect(marginShift([...usual, m(10_000_000, 6_300_000)])).toMatchObject({ shift_bp: -300 })
    expect(marginShift([...usual, m(4_999_999, 4_000_000)])).toBeNull()
    expect(marginShift([...usual, m(5_000_000, 4_000_000)])).toMatchObject({ shift_bp: -2000 })
    expect(marginShift(usual)).toBeNull()
    expect(marginShift([])).toBeNull()
    expect(marginShift([...usual, m(0, 0)])).toBeNull()
    expect(marginShift([m(0, 0), m(0, 0), m(0, 0), m(10_000_000, 2_000_000)])).toBeNull()
  })
})

describe('slowPayerDrift', () => {
  it('last 3 paid invoices against the ones before', () => {
    expect(slowPayerDrift([2, 0, 3, 1, 2, 4, 15, 18, 14], 150_000, 5_000_000)).toEqual({
      kind: 'slow_payer', recent_days: 15, before_days: 2, drift_days: 13, open_cents: 150_000, n: 9,
    })
    // at most 9 earlier invoices set the baseline
    expect(slowPayerDrift([90, 90, 90, 0, 0, 0, 0, 0, 0, 0, 0, 0, 12, 12, 12], 150_000, 0)).toMatchObject({ before_days: 0, drift_days: 12 })
    // a customer who used to pay early
    expect(slowPayerDrift([-5, -5, -5, 6, 6, 6], 150_000, 0)).toMatchObject({ before_days: -5, drift_days: 11 })
  })

  it('needs 10 days, 50% and real money outstanding', () => {
    expect(slowPayerDrift([2, 0, 3, 1, 2, 4, 11, 11, 11], 150_000, 0)).toBeNull() // 9 days
    expect(slowPayerDrift([30, 30, 30, 42, 42, 42], 150_000, 0)).toBeNull() // 12 days but only 40%
    expect(slowPayerDrift([30, 30, 30, 45, 45, 45], 150_000, 0)).toMatchObject({ drift_days: 15 })
    expect(slowPayerDrift([2, 0, 3, 15, 18, 14], 99_999, 0)).toBeNull()
    expect(slowPayerDrift([2, 0, 3, 15, 18, 14], 100_000, 0)).not.toBeNull()
    // 2% of all receivables is more than EUR 1,000 here
    expect(slowPayerDrift([2, 0, 3, 15, 18, 14], 150_000, 10_000_000)).toBeNull()
    expect(slowPayerDrift([2, 0, 15, 18, 14], 150_000, 0)).toBeNull() // 5 invoices
    expect(slowPayerDrift([], 150_000, 0)).toBeNull()
  })
})

describe('missingRecurring', () => {
  const monthly = monthlySeries(Array(6).fill(-4500)) // last 5 October, next 5 November
  const weekly = detectRecurring(Array.from({ length: 6 }, (_, i) => ({ key: 'w', date: addDays('2026-11-02', -7 * (5 - i)), amount_cents: -900 })), TODAY)[0]

  it('overdue by more than 5 days or a quarter of the period', () => {
    expect(monthly.next_date).toBe('2026-11-05')
    expect(missingRecurring([monthly], '2026-11-12')).toEqual([])
    expect(missingRecurring([monthly], '2026-11-13')).toEqual([
      { kind: 'missing_recurring', key: 'sub', cadence: 'monthly', expected_date: '2026-11-05', days_late: 8, amount_cents: -4500 },
    ])
    expect(weekly.next_date).toBe('2026-11-09')
    expect(missingRecurring([weekly], '2026-11-14')).toEqual([])
    expect(missingRecurring([weekly, monthly], '2026-11-15').map((f) => [f.key, f.days_late])).toEqual([['w', 6], ['sub', 10]])
  })

  it('after a second miss the series has ended and is no longer reported', () => {
    expect(missingRecurring([monthly], '2026-12-13')).toHaveLength(1) // 38 days
    expect(missingRecurring([monthly], '2026-12-14')).toEqual([])
    expect(missingRecurring([weekly], '2026-11-21')).toHaveLength(1) // 12 days
    expect(missingRecurring([weekly], '2026-11-22')).toEqual([])
    expect(missingRecurring([], TODAY)).toEqual([])
  })
})

describe('malformed input', () => {
  it('is refused with FORECAST_INPUT instead of producing NaN', () => {
    const ok = bill('s', '2026-10-01', 1000)
    expect(code(() => unusualAmounts([{ ...ok, date: '2026-10-32' }], 0))).toBe('FORECAST_INPUT')
    expect(code(() => unusualAmounts([{ ...ok, gross_cents: 10.5 }], 0))).toBe('FORECAST_INPUT')
    expect(code(() => duplicateInvoices([{ ...ok, date: 'x' }]))).toBe('FORECAST_INPUT')
    expect(code(() => duplicateInvoices([{ ...ok, gross_cents: NaN }]))).toBe('FORECAST_INPUT')
    expect(code(() => priceIncreases([{ supplier: 1, item: 1, date: '2026-10-01', unit_price_cents: Infinity, qty_milli: 1000 }]))).toBe('FORECAST_INPUT')
    expect(code(() => priceIncreases([{ supplier: 1, item: 1, date: '', unit_price_cents: 100, qty_milli: 1000 }]))).toBe('FORECAST_INPUT')
    expect(code(() => marginShift([{ revenue_cents: 0.5, cost_cents: 0 }]))).toBe('FORECAST_INPUT')
    expect(code(() => slowPayerDrift([1, NaN], 0, 0))).toBe('FORECAST_INPUT')
    expect(code(() => slowPayerDrift([1], 0.5, 0))).toBe('FORECAST_INPUT')
    expect(code(() => missingRecurring([], 'now'))).toBe('FORECAST_INPUT')
    expect(code(() => missingRecurring([{ ...monthlySeries(Array(6).fill(-4500)), next_date: 'soon' }], TODAY))).toBe('FORECAST_INPUT')
  })
})

describe('properties (seeded)', () => {
  /** A year of tidy books: every supplier bills monthly, amounts within 5%, unique numbers. */
  function cleanBills(r: () => number): Bill[] {
    return Array.from({ length: 1 + Math.floor(r() * 5) }, (_, s) => {
      const base = 20_000 + Math.floor(r() * 180_000)
      const n = 3 + Math.floor(r() * 12)
      // each bill a little higher than the one before, inside a 5% range: no two bills of a supplier are equal
      const step = Math.floor((base * 0.05) / n)
      return Array.from({ length: n }, (_, i) => bill(`sup${s}`, addDays(addMonths('2025-11-01', i), Math.floor(r() * 5)), base + i * step + Math.floor(r() * (step - 1)), `${s}-${i * 137 + 1000}`))
    }).flat()
  }

  it('bills: silent on clean data, the planted duplicate and outlier are found', () => {
    const r = rng(5)
    for (let run = 0; run < 150; run++) {
      const clean = cleanBills(r)
      expect(unusualAmounts(clean, 25_000)).toEqual([])
      expect(duplicateInvoices(clean)).toEqual([])

      const victim = clean[Math.floor(r() * clean.length)]
      const copy: Bill = { ...victim, id: 'copy', date: addDays(victim.date, Math.floor(r() * 7)), number: r() < 0.5 ? ` 000${victim.number.toLowerCase()}.` : `${victim.number}1` }
      const dup = duplicateInvoices([...clean, copy])
      expect(dup).toHaveLength(1)
      expect(dup[0]).toMatchObject({ id: 'copy', duplicate_of: victim.id })
      expect(['block', 'high']).toContain(dup[0].tier)
      expect(allFinite(dup)).toBe(true)

      const supplier = clean[0].supplier
      const own = clean.filter((b) => b.supplier === supplier)
      const spike: Bill = { ...own[0], id: 'spike', number: 'SPIKE-1', date: addDays(own[own.length - 1].date, 40), gross_cents: own[0].gross_cents * 5 }
      const odd = unusualAmounts([...clean, spike], 25_000)
      if (own.length >= 8) {
        expect(odd.map((f) => f.id)).toEqual(['spike'])
        expect(allFinite(odd)).toBe(true)
      } else expect(odd).toEqual([])
    }
  })

  it('prices: silent while within 2% and on cheap changes, a planted 20% rise on real volume is found', () => {
    const r = rng(6)
    for (let run = 0; run < 150; run++) {
      const lines: PurchaseLine[] = []
      const items = 1 + Math.floor(r() * 4)
      for (let item = 0; item < items; item++) {
        const price = 500 + Math.floor(r() * 50_000)
        for (let i = 0; i < 2 + Math.floor(r() * 10); i++) {
          lines.push({ supplier: 'sup', item, date: addDays('2026-01-05', i * 25 + Math.floor(r() * 10)), unit_price_cents: Math.round(price * (0.99 + r() * 0.02)), qty_milli: 1000 + Math.floor(r() * 50_000) })
        }
      }
      expect(priceIncreases(lines)).toEqual([])
      const last = lines.filter((l) => l.item === 0).pop()!
      // 20% on at least 100 pieces of at least EUR 5 is far above EUR 250 a year
      const rise: PurchaseLine = { ...last, date: '2026-11-10', unit_price_cents: Math.round(last.unit_price_cents * 1.2), qty_milli: 3_000_000 }
      const found = priceIncreases([...lines, rise])
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ item: 0, unit_price_cents: rise.unit_price_cents })
      expect(found[0].increase_bp).toBeGreaterThanOrEqual(found[0].threshold_bp)
      expect(found[0].impact_cents).toBeGreaterThanOrEqual(25_000)
      expect(allFinite(found)).toBe(true)
    }
  })

  it('margin, payers, recurring: silent on steady figures, planted shifts are found', () => {
    const r = rng(8)
    for (let run = 0; run < 200; run++) {
      const revenue = 1_000_000 + Math.floor(r() * 50_000_000)
      const share = 0.3 + r() * 0.5
      // cost share moves by at most +/- 1 percentage point
      const months = Array.from({ length: 4 + Math.floor(r() * 9) }, () => {
        const rev = Math.round(revenue * (0.8 + r() * 0.4))
        return { revenue_cents: rev, cost_cents: Math.round(rev * (share + (r() * 2 - 1) * 0.01)) }
      })
      expect(marginShift(months)).toBeNull()
      const bad = { revenue_cents: revenue, cost_cents: Math.round(revenue * (share + 0.08)) }
      const shift = marginShift([...months, bad])
      expect(shift).not.toBeNull()
      expect(shift!.shift_bp).toBeLessThanOrEqual(-600)
      expect(shift!.impact_cents).toBeLessThan(0)
      expect(allFinite(shift)).toBe(true)

      const level = Math.floor(r() * 30) - 5
      const paid = Array.from({ length: 6 + Math.floor(r() * 10) }, () => level + Math.floor(r() * 9) - 4)
      expect(slowPayerDrift(paid, 10_000_000, 0)).toBeNull()
      const drifted = slowPayerDrift([...paid, ...[0, 1, 2].map((d) => Math.max(level, 0) * 2 + 25 + d)], 10_000_000, 0)
      expect(drifted).not.toBeNull()
      expect(drifted!.drift_days).toBeGreaterThanOrEqual(10)
      expect(allFinite(drifted)).toBe(true)

      const amount = -(1000 + Math.floor(r() * 400_000))
      const n = 4 + Math.floor(r() * 9)
      const lastPaid = addDays(TODAY, -Math.floor(r() * 30))
      const series = detectRecurring(Array.from({ length: n }, (_, i) => ({ key: 'k', date: addMonths(lastPaid, i - n + 1), amount_cents: amount })), TODAY)
      expect(series).toHaveLength(1)
      // paid within the last 30 days: nothing is overdue yet, and the amount never moved
      expect(missingRecurring(series, TODAY)).toEqual([])
      expect(recurringIncrease(series[0])).toBeNull()
      const stale = missingRecurring(series, addDays(series[0].next_date, 10 + Math.floor(r() * 25)))
      expect(stale).toHaveLength(1)
      expect(allFinite(stale)).toBe(true)
      const raised = detectRecurring(Array.from({ length: n }, (_, i) => ({ key: 'k', date: addMonths(lastPaid, i - n + 1), amount_cents: i === n - 1 ? Math.round(amount * 1.2) : amount })), TODAY)
      expect(recurringIncrease(raised[0])).toMatchObject({ periods: 1, usual_cents: -amount })
    }
  })
})
