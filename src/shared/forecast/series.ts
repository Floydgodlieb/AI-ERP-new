// Monthly series forecast for a business with little history (research/forecast.md sections 1-2).
// Level by simple exponential smoothing, growth only when the history clearly shows it (and damped),
// seasonality only from 12 months (and half-shrunk until 24). The band comes from how well the same
// recipe would have predicted this company's own past months.
import { linearTrend, mad, mean, median, t90, wape } from './stats'

export type SeriesMethod = 'none' | 'mean' | 'ses' | 'ses_trend' | 'seasonal'

export interface MonthlyForecast {
  /** none = no history; mean = under 6 months ("rough"); ses = level only; ses_trend = level x damped growth; seasonal = level x damped growth x seasonal shape. */
  method: SeriesMethod
  /** Point forecast per future month, whole numbers, never negative. */
  forecast: number[]
  /** 80% interval for each single month; widens with the horizon. */
  lower: number[]
  upper: number[]
  /** Pessimistic / optimistic paths whose running totals are the 80% bounds of cumulative revenue: what a cash-balance band must be fed with. */
  lowPath: number[]
  highPath: number[]
  /** Rolling-origin one-step backtest of the chosen method on this history. wape is a fraction (0.12 = 12%); null when n = 0. */
  backtest: { wape: number | null; n: number }
  /** Relative one-step error behind the band (0.08..0.60; 0.30 prior when there are fewer than 2 backtest points). */
  sigma: number
  /** Indices of history months treated as one-off and clamped before fitting. */
  damped: number[]
}

const ALPHA = 0.3 // fixed: 12 points cannot support estimating it
const PHI = 0.85 // growth damping per month
const MAX_GROWTH = 0.03 // per month on the log scale
const FENCE = 5.19 // modified z-score 3.5 expressed in MADs (3.5 / 0.6745)
const FIRST_ORIGIN = 6

/** Standard deviation multiplier of the cumulative sum of h months under SES. cumulativeSpread(12) = 9.86. */
export function cumulativeSpread(h: number): number {
  let s = 0
  for (let j = 0; j < h; j++) s += (1 + ALPHA * j) ** 2
  return Math.sqrt(s)
}

function winsorise(y: number[]): { values: number[]; damped: number[] } {
  const med = median(y)
  const d = mad(y)
  // under 6 points or MAD 0 (most months identical) the fence is meaningless: leave the data alone
  if (y.length < 6 || d === 0) return { values: y, damped: [] }
  const side = (v: number | undefined) => (v === undefined ? 0 : v > med + FENCE * d ? 1 : v < med - FENCE * d ? -1 : 0)
  const damped: number[] = []
  const values = y.map((v, i) => {
    const s = side(v)
    // a peak that comes back in the same month a year apart is the season, not a one-off
    if (s === 0 || side(y[i - 12]) === s || side(y[i + 12]) === s) return v
    damped.push(i)
    return med + s * FENCE * d
  })
  return { values, damped }
}

/** Unrounded point forecasts. `plain` switches growth and seasonality off (the fallback candidate). */
function project(y: number[], horizon: number, plain: boolean): { method: SeriesMethod; f: number[] } {
  const T = y.length
  if (T < 6) return { method: T ? 'mean' : 'none', f: Array(horizon).fill(mean(y)) }
  let method: SeriesMethod = 'ses'
  let g = 0
  let season: number[] = Array(12).fill(1)
  if (!plain && T >= 9) {
    // a log trend needs strictly positive months; otherwise the trend is the flat mean and there is no growth
    const fit = y.every((v) => v > 0) ? linearTrend(y.map(Math.log)) : null
    if (fit && fit.signShare >= 0.65) g = Math.min(MAX_GROWTH, Math.max(-MAX_GROWTH, fit.slope))
    if (g !== 0) method = 'ses_trend'
    if (T >= 12) {
      const flat = mean(y)
      const w = T < 24 ? 0.5 : 1
      // ratios against the trend line, otherwise a year of growth is misread as seasonality
      const raw = season.map((_, m) => {
        const ratios: number[] = []
        for (let t = m; t < T; t += 12) {
          const trend = fit ? Math.exp(fit.intercept + fit.slope * t) : flat
          ratios.push(trend > 0 ? y[t] / trend : 1)
        }
        return Math.min(10, Math.max(0.1, 1 + w * (mean(ratios) - 1)))
      })
      season = raw.map((s) => s / mean(raw))
      method = 'seasonal'
    }
  }
  const flatSeries = y.map((v, t) => v / season[t % 12])
  let level = mean(flatSeries.slice(0, 3))
  for (const v of flatSeries) level = ALPHA * v + (1 - ALPHA) * level
  const f: number[] = []
  let damping = 0
  for (let h = 1; h <= horizon; h++) {
    damping += PHI ** h
    f.push(level * Math.exp(g * damping) * season[(T + h - 1) % 12])
  }
  return { method, f }
}

/**
 * Forecast the next `horizon` months of a monthly series (oldest first, complete months only).
 * The default method for the history length and plain SES are both backtested on the history itself;
 * the default is kept unless plain SES predicted the past better.
 */
export function forecastMonthly(history: number[], horizon: number, opts: { keepOutliers?: boolean } = {}): MonthlyForecast {
  const y = history.map((v) => (Number.isFinite(v) ? v : 0))
  const clean = (ys: number[]) => (opts.keepOutliers ? { values: ys, damped: [] } : winsorise(ys))
  const origins: number[] = []
  for (let o = FIRST_ORIGIN; o < y.length; o++) origins.push(o)
  const actual = origins.map((o) => y[o])
  const backtest = (plain: boolean) => origins.map((o) => project(clean(y.slice(0, o)).values, 1, plain).f[0])
  const mae = (preds: number[]) => mean(preds.map((p, i) => Math.abs(actual[i] - p)))

  let preds = backtest(false)
  const plainPreds = backtest(true)
  const plain = mae(plainPreds) < mae(preds)
  if (plain) preds = plainPreds

  const { values, damped } = clean(y)
  const { method, f } = project(values, Math.max(0, Math.floor(horizon) || 0), plain)

  const rel = preds.flatMap((p, i) => (p > 0 ? [(actual[i] - p) / p] : []))
  const measured = rel.length >= 2
  const sigma = measured ? Math.min(0.6, Math.max(0.08, Math.sqrt(mean(rel.map((r) => r * r))))) : 0.3
  const spread = (measured ? t90(rel.length - 1) : 1.282) * sigma

  const out: MonthlyForecast = { method, forecast: [], lower: [], upper: [], lowPath: [], highPath: [], backtest: { wape: wape(actual, preds), n: origins.length }, sigma, damped }
  f.forEach((raw, i) => {
    const point = Math.max(0, raw)
    const single = spread * Math.sqrt(1 + i * ALPHA ** 2) // h-step SES standard deviation
    const cumulative = spread * (cumulativeSpread(i + 1) - cumulativeSpread(i))
    out.forecast.push(Math.round(point))
    out.lower.push(Math.round(point * Math.max(0, 1 - single)))
    out.upper.push(Math.round(point * (1 + single)))
    out.lowPath.push(Math.round(point * Math.max(0, 1 - cumulative)))
    out.highPath.push(Math.round(point * (1 + cumulative)))
  })
  return out
}
