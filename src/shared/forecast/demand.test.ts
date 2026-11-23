import { describe, expect, it } from 'vitest'
import { addDays, isISODate } from '../dates'
import { DomainError } from '../errors'
import { COMFORT_COVER_DAYS, COVER_DAYS, forecastDemand, replenishment, stockStatus, type ReplenishmentInput } from './demand'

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

const weeks = (qty: number[]) => qty.map((qty_milli, i) => ({ period: `w${i}`, qty_milli }))
const TODAY = '2026-11-16'

/** Every number anywhere in a result is finite. */
function allFinite(v: unknown): boolean {
  if (typeof v === 'number') return Number.isFinite(v)
  if (v && typeof v === 'object') return Object.values(v).every(allFinite)
  return true
}

describe('forecastDemand', () => {
  it('no history and no sales give an empty forecast', () => {
    const none = {
      class: 'none', method: 'none', confidence: 'low', per_period_milli: 0, daily_milli: 0, daily_sd_milli: 0,
      adi: null, cv2: null, backtest: { rmsse: null, n: 0 }, outliers: [], series: [], period_days: 7,
    }
    expect(forecastDemand([])).toEqual(none)
    expect(forecastDemand(weeks([0, 0, 0]))).toEqual(none)
    expect(forecastDemand(weeks([NaN, -5000, Infinity]), { bucket: 'month' })).toEqual({ ...none, period_days: 30.44 })
    // absurd quantities are capped instead of overflowing
    expect(allFinite(forecastDemand(weeks(Array(20).fill(1e308))))).toBe(true)
    expect(forecastDemand(weeks(Array(20).fill(1e308))).per_period_milli).toBe(1e12)
  })

  it('tiny history: mean of all, low confidence', () => {
    expect(forecastDemand(weeks([5000]))).toMatchObject({
      class: 'smooth', method: 'mean', confidence: 'low', per_period_milli: 5000, daily_milli: 714, daily_sd_milli: 0,
      adi: 1, cv2: 0, backtest: { rmsse: null, n: 0 }, series: [5000],
    })
    // 12 weeks is under the 13-week minimum; leading weeks without a sale are not history
    const f = forecastDemand(weeks([0, 0, ...Array(12).fill(7000)]))
    expect(f).toMatchObject({ method: 'mean', confidence: 'low', per_period_milli: 7000, daily_milli: 1000 })
    expect(f.series).toHaveLength(12)
    // 20 weeks but only 3 sales
    expect(forecastDemand(weeks([4000, ...Array(8).fill(0), 4000, ...Array(9).fill(0), 4000])).method).toBe('mean')
  })

  it('steady seller: class default, backtest over the last 13 weeks', () => {
    const f = forecastDemand(weeks(Array(20).fill(7000)))
    expect(f).toMatchObject({
      class: 'smooth', method: 'ses_20', confidence: 'normal', per_period_milli: 7000, daily_milli: 1000, daily_sd_milli: 0,
      adi: 1, cv2: 0, backtest: { rmsse: null, n: 13 }, outliers: [],
    })
  })

  it('a challenger replaces the default only when it predicted the last 13 weeks 5% better', () => {
    // erratic: the 13-week average (RMSE 2442) beats the default SES 0.1 (2462), but not by 5%
    const shift = forecastDemand(weeks([...Array(20).fill(1000), ...Array(13).fill(5000)]))
    expect(shift).toMatchObject({ class: 'erratic', method: 'ses_10', per_period_milli: Math.round(5000 - 4000 * 0.9 ** 13) })
    // a level that lasts is not a row of one-off orders
    expect(shift.outliers).toEqual([])
    // smooth: the 4-week average is back on target after 4 weeks (RMSE 380), the default SES 0.2 lags (RMSE 462)
    const smooth = forecastDemand(weeks([...Array(20).fill(4000), ...Array(13).fill(5000)]))
    expect(smooth).toMatchObject({ class: 'smooth', method: 'ma_4', per_period_milli: 5000, daily_milli: 714 })
    expect(smooth.daily_sd_milli).toBe(Math.round(Math.sqrt((1000 ** 2 + 750 ** 2 + 500 ** 2 + 250 ** 2) / 13 / 7)))
    expect(smooth.backtest.n).toBe(13)
  })

  it('sells now and then: size and frequency are forecast separately', () => {
    const f = forecastDemand(weeks(Array.from({ length: 30 }, (_, i) => (i % 3 ? 0 : 3000))))
    // SBA: 0.95 x size 3000 / gap of 3 weeks
    expect(f).toMatchObject({ class: 'intermittent', method: 'sba', confidence: 'normal', per_period_milli: 950, daily_milli: 136, adi: 3, cv2: 0 })
    // a constant 950 would miss by 2050 on the 4 sales and by 950 on the 9 empty weeks; shorter histories are slightly off that
    const ideal = Math.sqrt((4 * 2050 ** 2 + 9 * 950 ** 2) / 13 / 7)
    expect(f.daily_sd_milli).toBeGreaterThanOrEqual(Math.round(ideal))
    expect(f.daily_sd_milli).toBeLessThan(ideal * 1.02)
    expect(f.backtest.rmsse).toBeGreaterThan(0.5)
    expect(f.backtest.rmsse).toBeLessThan(0.6)
    const lumpy = forecastDemand(weeks(Array.from({ length: 30 }, (_, i) => (i % 3 ? 0 : i % 2 ? 1000 : 9000))))
    expect(lumpy.class).toBe('lumpy')
  })

  it('a one-off order is clamped and reported, not silently dropped', () => {
    const qty: number[] = Array.from({ length: 20 }, (_, i) => (i % 2 ? 11_000 : 9000))
    qty[10] = 100_000
    const f = forecastDemand(weeks(qty))
    // median 11,000 (the one-off itself is one of the 20 sales) + 5.19 x MAD 1,000
    expect(f.outliers).toEqual([{ period: 'w10', qty_milli: 100_000, used_milli: 16_190 }])
    expect(f.series[10]).toBe(16_190)
    expect(f.class).toBe('smooth')
    const kept = forecastDemand(weeks(qty), { keepOutliers: true })
    expect(kept.outliers).toEqual([])
    expect(kept.class).toBe('erratic')
    expect(kept.per_period_milli).toBeGreaterThan(f.per_period_milli)
    // most sales identical (MAD 0): only more than three times the usual size counts
    const same = Array(14).fill(1000)
    same[5] = 3000
    same[9] = 8000
    expect(forecastDemand(weeks(same)).outliers).toEqual([{ period: 'w9', qty_milli: 8000, used_milli: 3000 }])
    // fewer than 8 sales: nothing to compare with
    expect(forecastDemand(weeks([1000, 1000, 1000, 1000, 50_000])).outliers).toEqual([])
  })

  it('monthly buckets: 6 months are enough, demand per day uses the average month length', () => {
    const f = forecastDemand(weeks([30_440, 30_440, 30_440, 30_440, 30_440, 30_440]), { bucket: 'month' })
    expect(f).toMatchObject({ method: 'ses_20', per_period_milli: 30_440, daily_milli: 1000, period_days: 30.44, backtest: { n: 2 } })
  })

  it('property: whole, finite, non-negative numbers for any history', () => {
    const r = rng(11)
    for (let run = 0; run < 300; run++) {
      const n = Math.floor(r() * 70)
      const pZero = r()
      const scale = 10 ** Math.floor(r() * 7)
      const qty = Array.from({ length: n }, () => (r() < pZero ? 0 : Math.round(r() * r() * scale * 50)))
      if (r() < 0.2 && n) qty[Math.floor(r() * n)] = scale * 5000
      const f = forecastDemand(weeks(qty), { bucket: r() < 0.5 ? 'week' : 'month', keepOutliers: r() < 0.3 })
      expect(allFinite(f)).toBe(true)
      for (const v of [f.per_period_milli, f.daily_milli, f.daily_sd_milli]) {
        expect(Number.isInteger(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
      }
      for (const o of f.outliers) expect(o.used_milli).toBeLessThan(o.qty_milli)
      // the forecast never exceeds the largest quantity it was fitted on
      expect(f.per_period_milli).toBeLessThanOrEqual(Math.max(0, ...f.series))
      expect(f.confidence === 'low').toBe(f.method === 'mean' || f.method === 'none')
    }
  })
})

const base: ReplenishmentInput = {
  today: TODAY,
  on_hand_milli: 15_000,
  on_order: [],
  demand: { class: 'smooth', daily_milli: 1000, daily_sd_milli: 400, series: [], period_days: 7 },
  lead_time_days: 14,
  min_order_qty_milli: 5000,
  service_level_bp: 9500,
}

describe('replenishment', () => {
  it('fills in the research formulas', () => {
    const r = replenishment(base)
    // 1.645 x sqrt(14 x 400^2 + 1000^2 x 2.8^2) = 1.645 x 3174.9 = 5222.7
    expect(r.safety_stock_milli).toBe(5223)
    expect(r.reorder_point_milli).toBe(19_223)
    // 19,223 + 28 x 1000 - 15,000 = 32,223 -> next multiple of 5000
    expect(r.suggested_qty_milli).toBe(35_000)
    // 19,223 + 56 x 1000 - 15,000 = 60,223
    expect(r.comfortable_qty_milli).toBe(65_000)
    expect(r.days_of_cover).toBe(15)
    expect(r.stockout_date).toBe('2026-12-01')
    expect(r.order_by_date).toBe('2026-11-17')
    expect(r.alert).toBe(true)

    expect(r.explain.safety_stock.terms.map((t) => [t.key, t.value, t.unit])).toEqual([
      ['z', 1.645, 'factor'], ['lead_time', 14, 'days'], ['daily_sd', 400, 'milli_per_day'], ['daily_demand', 1000, 'milli_per_day'], ['lead_time_sd', 0.2 * 14, 'days'],
    ])
    expect(r.explain.safety_stock.result).toMatchObject({ key: 'safety_stock', value: 5223, unit: 'milli' })
    expect(r.explain.reorder_point).toMatchObject({ expression: 'daily_demand * lead_time + safety_stock', result: { value: 19_223 } })
    expect(r.explain.suggested.expression).toBe('ceil((reorder_point + daily_demand * cover_days - on_hand - on_order) / min_order_qty) * min_order_qty')
    expect(Object.fromEntries(r.explain.suggested.terms.map((t) => [t.key, t.value]))).toEqual({
      reorder_point: 19_223, daily_demand: 1000, cover_days: COVER_DAYS, on_hand: 15_000, on_order: 0, min_order_qty: 5000,
    })
    expect(r.explain.suggested.result).toMatchObject({ key: 'suggested_qty', value: 35_000, unit: 'milli' })
    expect(r.explain.comfortable.terms.find((t) => t.key === 'cover_days')?.value).toBe(COMFORT_COVER_DAYS)
    expect(r.explain.comfortable.result.value).toBe(65_000)
  })

  it('measured lead-time variation and service level change the safety stock', () => {
    // 2.33 x sqrt(14 x 400^2 + 1000^2 x 1^2) = 2.33 x 1800 = 4194
    expect(replenishment({ ...base, lead_time_sd_days: 1, service_level_bp: 9900 }).safety_stock_milli).toBe(4194)
    expect(replenishment({ ...base, lead_time_sd_days: 0, service_level_bp: 9000 }).safety_stock_milli).toBe(Math.round(1.28 * 400 * Math.sqrt(14)))
  })

  it('above the reorder point: no order, and the explanation says why', () => {
    const r = replenishment({ ...base, on_hand_milli: 19_224 })
    expect(r.suggested_qty_milli).toBe(0)
    expect(r.comfortable_qty_milli).toBe(0)
    expect(r.explain.suggested).toMatchObject({ expression: 'on_hand + on_order - reorder_point', result: { key: 'headroom', value: 1 } })
    // exactly on the reorder point: order
    expect(replenishment({ ...base, on_hand_milli: 19_223 }).suggested_qty_milli).toBe(30_000)
    // an exact multiple is not rounded up further
    expect(replenishment({ ...base, on_hand_milli: 12_223 }).suggested_qty_milli).toBe(35_000)
  })

  it('open orders count toward the position and push the stockout back when they arrive in time', () => {
    const inTime = replenishment({ ...base, on_order: [{ date: addDays(TODAY, 10), qty_milli: 30_000 }] })
    expect(inTime.suggested_qty_milli).toBe(0)
    expect(inTime.explain.suggested.terms.find((t) => t.key === 'on_order')?.value).toBe(30_000)
    expect(inTime.days_of_cover).toBe(15)
    expect(inTime.stockout_date).toBe(addDays(TODAY, 45))
    expect(inTime.order_by_date).toBe(addDays(TODAY, 31))
    expect(inTime.alert).toBe(false)

    // arrives five days after the shelf is empty
    const late = replenishment({ ...base, on_order: [{ date: addDays(TODAY, 20), qty_milli: 30_000 }] })
    expect(late.suggested_qty_milli).toBe(0)
    expect(late.stockout_date).toBe(addDays(TODAY, 15))
    expect(late.alert).toBe(true)

    // arrives on the day the stock runs out: in time
    expect(replenishment({ ...base, on_order: [{ date: addDays(TODAY, 15), qty_milli: 5000 }] }).stockout_date).toBe(addDays(TODAY, 20))
    // unknown date = a full lead time away; overdue = today
    expect(replenishment({ ...base, on_order: [{ date: null, qty_milli: 30_000 }] }).stockout_date).toBe(addDays(TODAY, 45))
    expect(replenishment({ ...base, on_hand_milli: 0, on_order: [{ date: '2026-11-01', qty_milli: 3000 }] }).stockout_date).toBe(addDays(TODAY, 3))
  })

  it('empty shelf, no demand, far-away stockout', () => {
    const empty = replenishment({ ...base, on_hand_milli: 0 })
    expect(empty).toMatchObject({ days_of_cover: 0, stockout_date: TODAY, order_by_date: TODAY, alert: true, suggested_qty_milli: 50_000 })

    const idle = replenishment({ ...base, on_hand_milli: 0, demand: { ...base.demand, daily_milli: 0, daily_sd_milli: 0 } })
    expect(idle).toMatchObject({
      safety_stock_milli: 0, reorder_point_milli: 0, suggested_qty_milli: 0, comfortable_qty_milli: 0,
      days_of_cover: null, stockout_date: null, order_by_date: null, alert: false,
    })

    const years = replenishment({ ...base, on_hand_milli: 1_000_000_000, demand: { ...base.demand, daily_milli: 1 } })
    expect(years).toMatchObject({ days_of_cover: 1_000_000_000, stockout_date: null, order_by_date: null, alert: false })
  })

  it('items that sell now and then: never below the busiest lead time of the history', () => {
    const series = [0, 0, 9000, 0, 0, 0, 9000, 9000, 0, 0, 0, 0]
    const demand = { class: 'intermittent' as const, daily_milli: 300, daily_sd_milli: 100, series, period_days: 7 }
    const r = replenishment({ ...base, demand })
    // two-week sums: 0 9000 9000 0 0 9000 18000 9000 0 0 0 -> 95th percentile 13,500
    expect(r.reorder_point_milli).toBe(13_500)
    expect(r.explain.reorder_point.expression).toBe('max(daily_demand * lead_time + safety_stock, peak_demand)')
    expect(r.explain.reorder_point.terms.find((t) => t.key === 'peak_demand')?.value).toBe(13_500)
    // the same numbers for a steady seller use the formula only
    const smooth = replenishment({ ...base, demand: { ...demand, class: 'smooth' } })
    expect(smooth.reorder_point_milli).toBe(300 * 14 + smooth.safety_stock_milli)
    expect(smooth.reorder_point_milli).toBeLessThan(13_500)
  })

  it('rejects malformed input', () => {
    const bad: Partial<ReplenishmentInput>[] = [
      { today: '2026-02-30' },
      { on_hand_milli: -1 },
      { on_hand_milli: 1.5 },
      { on_order: [{ date: 'soon', qty_milli: 1000 }] },
      { on_order: [{ date: null, qty_milli: NaN }] },
      { demand: { ...base.demand, daily_milli: NaN } },
      { demand: { ...base.demand, series: [Infinity] } },
      { demand: { ...base.demand, period_days: 0 } },
      { lead_time_days: 366 },
      { lead_time_sd_days: -1 },
      { min_order_qty_milli: 0 },
      { service_level_bp: 9700 as never },
    ]
    for (const patch of bad) {
      let caught: unknown
      try {
        replenishment({ ...base, ...patch })
      } catch (e) {
        caught = e
      }
      expect(caught, JSON.stringify(patch)).toBeInstanceOf(DomainError)
      expect((caught as DomainError).code).toBe('FORECAST_INPUT')
    }
  })

  it('property: finite, non-negative, multiples of the minimum order quantity; more demand never lowers the reorder point', () => {
    const r = rng(23)
    const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]
    for (let run = 0; run < 500; run++) {
      const scale = 10 ** Math.floor(r() * 8)
      const input: ReplenishmentInput = {
        today: addDays(TODAY, Math.floor(r() * 400)),
        on_hand_milli: Math.floor(r() * r() * scale * 100),
        on_order: Array.from({ length: Math.floor(r() * 3) }, () => ({
          date: r() < 0.2 ? null : addDays(TODAY, Math.floor(r() * 500) - 50),
          qty_milli: Math.floor(r() * scale * 50),
        })),
        demand: {
          class: pick(['none', 'smooth', 'erratic', 'intermittent', 'lumpy'] as const),
          daily_milli: r() < 0.1 ? 0 : Math.floor(r() * scale),
          daily_sd_milli: Math.floor(r() * scale),
          series: Array.from({ length: Math.floor(r() * 30) }, () => (r() < 0.5 ? 0 : Math.floor(r() * scale * 7))),
          period_days: pick([7, 30.44]),
        },
        lead_time_days: Math.floor(r() * 120),
        lead_time_sd_days: r() < 0.5 ? undefined : r() * 20,
        min_order_qty_milli: 1 + Math.floor(r() * scale),
        service_level_bp: pick([9000, 9500, 9800, 9900] as const),
      }
      const out = replenishment(input)
      expect(allFinite(out)).toBe(true)
      for (const v of [out.safety_stock_milli, out.reorder_point_milli, out.suggested_qty_milli, out.comfortable_qty_milli]) {
        expect(Number.isSafeInteger(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
      }
      expect(out.suggested_qty_milli % input.min_order_qty_milli).toBe(0)
      expect(out.comfortable_qty_milli % input.min_order_qty_milli).toBe(0)
      expect(out.comfortable_qty_milli).toBeGreaterThanOrEqual(out.suggested_qty_milli)
      const position = input.on_hand_milli + input.on_order.reduce((s, o) => s + o.qty_milli, 0)
      // an order always brings the position to the reorder point plus the cover, and never more than one pack beyond
      if (out.suggested_qty_milli > 0) {
        const target = out.reorder_point_milli + input.demand.daily_milli * COVER_DAYS
        expect(position + out.suggested_qty_milli).toBeGreaterThanOrEqual(target)
        expect(position + out.suggested_qty_milli).toBeLessThan(target + input.min_order_qty_milli)
      } else expect(position > out.reorder_point_milli || out.reorder_point_milli === 0).toBe(true)
      for (const d of [out.stockout_date, out.order_by_date]) expect(d === null || isISODate(d)).toBe(true)
      if (out.stockout_date && out.order_by_date) {
        expect(out.order_by_date >= input.today).toBe(true)
        expect(out.order_by_date <= out.stockout_date).toBe(true)
      }
      if (out.suggested_qty_milli > 0) expect(out.explain.suggested.result.value).toBe(out.suggested_qty_milli)
      else if (position > out.reorder_point_milli) expect(out.explain.suggested.result).toMatchObject({ key: 'headroom', value: position - out.reorder_point_milli })
      expect(out.explain.reorder_point.result.value).toBe(out.reorder_point_milli)

      const more = replenishment({ ...input, demand: { ...input.demand, daily_milli: input.demand.daily_milli + 1 + Math.floor(r() * scale) } })
      expect(more.reorder_point_milli).toBeGreaterThanOrEqual(out.reorder_point_milli)
      expect(more.safety_stock_milli).toBeGreaterThanOrEqual(out.safety_stock_milli)
      if (out.stockout_date) expect(more.stockout_date! <= out.stockout_date).toBe(true)
    }
  })
})

describe('stockStatus', () => {
  const item = { today: TODAY, on_hand_milli: 5000, first_receipt_date: '2025-06-01', last_sale_date: null as string | null, days_of_cover: null as number | null }

  it('dead: in stock, older than 180 days, no sale in 180 days', () => {
    expect(stockStatus(item)).toEqual({ status: 'dead', days_since_sale: null, days_since_receipt: 533 })
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -181) })).toMatchObject({ status: 'dead', days_since_sale: 181 })
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -180) }).status).toBe('slow')
    expect(stockStatus({ ...item, on_hand_milli: 0 }).status).toBe('ok')
  })

  it('slow: no sale in 90 days, or more than 180 days of cover', () => {
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -91) }).status).toBe('slow')
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -90) }).status).toBe('ok')
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -3), days_of_cover: 181 }).status).toBe('slow')
    expect(stockStatus({ ...item, last_sale_date: addDays(TODAY, -3), days_of_cover: 180 }).status).toBe('ok')
  })

  it('a new item is not slow or dead for lack of sales', () => {
    expect(stockStatus({ ...item, first_receipt_date: addDays(TODAY, -30) })).toEqual({ status: 'ok', days_since_sale: null, days_since_receipt: 30 })
    expect(stockStatus({ ...item, first_receipt_date: addDays(TODAY, -100) }).status).toBe('slow')
  })

  it('rejects invalid dates', () => {
    expect(() => stockStatus({ ...item, today: 'x' })).toThrow(DomainError)
    expect(() => stockStatus({ ...item, first_receipt_date: '2026-13-01' })).toThrow(DomainError)
    expect(() => stockStatus({ ...item, last_sale_date: '' })).toThrow(DomainError)
  })
})
