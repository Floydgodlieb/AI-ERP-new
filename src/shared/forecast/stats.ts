// Small exact statistics helpers for the forecasting and anomaly engine. Pure functions on plain arrays.
// Nothing here returns NaN: an empty list gives 0, a statistic that is undefined gives null.

export const sum = (xs: number[]): number => xs.reduce((s, x) => s + x, 0)
export const mean = (xs: number[]): number => (xs.length ? sum(xs) / xs.length : 0)

/** Quantile with linear interpolation between order statistics (p in 0..1). */
export function quantile(xs: number[], p: number): number {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  const pos = (s.length - 1) * Math.min(1, Math.max(0, p))
  const lo = Math.floor(pos)
  return s[lo] + (pos - lo) * ((s[lo + 1] ?? s[lo]) - s[lo])
}

export const median = (xs: number[]): number => quantile(xs, 0.5)

/** Median absolute deviation from the median (unscaled). */
export function mad(xs: number[]): number {
  const m = median(xs)
  return median(xs.map((x) => Math.abs(x - m)))
}

/** Modified z-score of x against xs (NIST): 0.6745 (x - median) / MAD. Null when MAD is 0. */
export function modifiedZ(x: number, xs: number[]): number | null {
  const d = mad(xs)
  return d > 0 ? (0.6745 * (x - median(xs))) / d : null
}

/**
 * Robust linear trend over x = 0..n-1 (Theil-Sen): slope = median of all pairwise slopes, so one odd
 * point cannot tilt the line. signShare = share of pairwise slopes pointing the same way as the slope.
 */
export function linearTrend(ys: number[]): { slope: number; intercept: number; signShare: number } {
  const slopes: number[] = []
  for (let i = 0; i < ys.length; i++) for (let j = i + 1; j < ys.length; j++) slopes.push((ys[j] - ys[i]) / (j - i))
  const slope = median(slopes)
  const intercept = median(ys.map((y, i) => y - slope * i))
  const signShare = slope === 0 ? 0 : slopes.filter((s) => Math.sign(s) === Math.sign(slope)).length / slopes.length
  return { slope, intercept, signShare }
}

const absErrors = (actual: number[], forecast: number[]) => actual.map((a, i) => Math.abs(a - forecast[i]))
const steps = (xs: number[]) => xs.slice(1).map((x, i) => Math.abs(x - xs[i]))

/** Weighted absolute percentage error: sum|actual - forecast| / sum|actual|. Null when the actuals sum to 0. */
export function wape(actual: number[], forecast: number[]): number | null {
  const total = sum(actual.map(Math.abs))
  return total > 0 ? sum(absErrors(actual, forecast)) / total : null
}

/** Mean absolute scaled error: MAE / in-sample MAE of the naive (previous value) forecast. Below 1 beats naive. */
export function mase(actual: number[], forecast: number[], insample: number[]): number | null {
  const scale = mean(steps(insample))
  return actual.length && scale > 0 ? mean(absErrors(actual, forecast)) / scale : null
}

/** Root mean squared scaled error: like MASE on squared errors, so it rewards forecasting the mean, not the median. */
export function rmsse(actual: number[], forecast: number[], insample: number[]): number | null {
  const scale = mean(steps(insample).map((d) => d * d))
  return actual.length && scale > 0 ? Math.sqrt(mean(absErrors(actual, forecast).map((e) => e * e)) / scale) : null
}

const T90 = [
  3.078, 1.886, 1.638, 1.533, 1.476, 1.44, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.35, 1.345, 1.341,
  1.337, 1.333, 1.33, 1.328, 1.325, 1.323, 1.321, 1.319, 1.318, 1.316, 1.315, 1.314, 1.313, 1.311, 1.31,
]
/** One-sided 0.90 quantile of Student's t: the multiplier of an 80% interval. Above 30 df: 1.282 + 0.84/df. */
export const t90 = (df: number): number => (df <= 30 ? T90[Math.max(1, Math.floor(df)) - 1] : 1.282 + 0.84 / df)
