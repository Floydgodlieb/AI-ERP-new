// Demand per stock item and what to reorder (research/forecast.md section 5).
// The method follows the demand pattern: steady sellers get a smoothed level, items that sell now and
// then get a method that forecasts size and frequency separately. A challenger only replaces the default
// when it predicted this item's own recent periods at least 5% better.
import { addDays, daysBetween, isISODate, type ISODate } from '../dates'
import { DomainError } from '../errors'
import { term, type Formula } from './explain'
import { mad, mean, median, quantile, rmsse, sum } from './stats'

export type DemandClass = 'none' | 'smooth' | 'erratic' | 'intermittent' | 'lumpy'
export type DemandMethod = 'none' | 'mean' | 'ses_10' | 'ses_20' | 'ses_30' | 'ma_4' | 'ma_13' | 'sba' | 'tsb'

export interface DemandForecast {
  /** none = never sold. smooth/erratic sell most periods (steady or wildly varying sizes); intermittent/lumpy sell now and then. */
  class: DemandClass
  /** mean = too little history for a choice (confidence low). ses_NN = exponential smoothing with alpha 0.NN; ma_N = average of the last N periods; sba / tsb = size x frequency methods. */
  method: DemandMethod
  confidence: 'low' | 'normal'
  /** Expected demand per period (the forecast is flat), thousandths, whole and >= 0. */
  per_period_milli: number
  daily_milli: number
  /** One-step forecast error of the chosen method on this item's own history, per day. */
  daily_sd_milli: number
  /** adi = periods per period with a sale (1 = sells every period); cv2 = squared variation of the sizes sold. Null when never sold. */
  adi: number | null
  cv2: number | null
  /** Rolling one-step backtest over the last 13 periods. rmsse below 1 beats "same as last period"; null when undefined. */
  backtest: { rmsse: number | null; n: number }
  /** Periods treated as a one-off order: counted as `used_milli` instead of `qty_milli`. */
  outliers: { period: string; qty_milli: number; used_milli: number }[]
  /** The quantities the forecast was fitted on: from the first sale, one-off orders clamped. */
  series: number[]
  period_days: number
}

const BUCKETS = { week: { days: 7, min: 13 }, month: { days: 30.44, min: 6 } }
const MAX_QTY = 1e12 // keeps every sum and product far inside the safe integer range
const FENCE = 5.19 // modified z-score 3.5 expressed in MADs
const WINDOW = 13 // backtest origins
const MIN_TRAIN = 4

type Fit = (y: number[]) => number
type Fitted = Exclude<DemandMethod, 'none' | 'mean'>
const ses = (a: number): Fit => (y) => y.reduce((level, v) => a * v + (1 - a) * level, mean(y.slice(0, 3)))
const ma = (k: number): Fit => (y) => mean(y.slice(-k))
/** Croston with the Syntetos-Boylan correction: sale size and the gap between sales are smoothed separately. */
const sba: Fit = (y) => {
  const sizes = y.filter((v) => v > 0)
  if (!sizes.length) return 0
  let size = mean(sizes)
  let gap = y.length / sizes.length
  let since = 1
  for (const v of y.slice(1)) {
    if (v > 0) {
      size = 0.1 * v + 0.9 * size
      gap = 0.1 * since + 0.9 * gap
      since = 1
    } else since++
  }
  return (0.95 * size) / gap
}
/** Teunter-Syntetos-Babai: the chance of a sale is updated every period, so the forecast decays when sales stop. */
const tsb: Fit = (y) => {
  const sizes = y.filter((v) => v > 0)
  if (!sizes.length) return 0
  let chance = sizes.length / y.length
  let size = mean(sizes)
  for (const v of y) {
    chance = 0.1 * (v > 0 ? 1 : 0) + 0.9 * chance
    if (v > 0) size = 0.2 * v + 0.8 * size
  }
  return chance * size
}
const FITS: Record<Fitted, Fit> = { ses_10: ses(0.1), ses_20: ses(0.2), ses_30: ses(0.3), ma_4: ma(4), ma_13: ma(13), sba, tsb }
/** Per class: the default first, then its challengers. */
const CANDIDATES: Record<Exclude<DemandClass, 'none'>, Fitted[]> = {
  smooth: ['ses_20', 'ses_10', 'ses_30', 'ma_4', 'ma_13'],
  erratic: ['ses_10', 'ma_13'],
  intermittent: ['sba', 'tsb', 'ma_13'],
  lumpy: ['sba', 'tsb', 'ma_13'],
}

/**
 * Forecast the demand of one item from consecutive periods, oldest first, with a row for every period
 * (quantity 0 when nothing was sold). Never throws: a missing, negative or non-finite quantity counts as 0
 * and anything above 1e12 as 1e12.
 * Periods before the first sale are ignored. A period far above the item's usual sale size is counted as
 * the fence value and listed in `outliers`, unless `keepOutliers` is set.
 */
export function forecastDemand(
  history: { period: string; qty_milli: number }[],
  opts: { bucket?: 'week' | 'month'; keepOutliers?: boolean } = {},
): DemandForecast {
  const { days, min } = BUCKETS[opts.bucket ?? 'week']
  const qty = history.map((h) => (Number.isFinite(h.qty_milli) && h.qty_milli > 0 ? Math.min(h.qty_milli, MAX_QTY) : 0))
  const start = qty.findIndex((v) => v > 0)
  if (start < 0) {
    return {
      class: 'none', method: 'none', confidence: 'low', per_period_milli: 0, daily_milli: 0, daily_sd_milli: 0,
      adi: null, cv2: null, backtest: { rmsse: null, n: 0 }, outliers: [], series: [], period_days: days,
    }
  }
  let series = qty.slice(start)
  const outliers: DemandForecast['outliers'] = []
  const sold = series.filter((v) => v > 0)
  if (!opts.keepOutliers && sold.length >= 8) {
    const med = median(sold)
    const spread = mad(sold)
    // when most sales have the same size the MAD is 0 and any difference would count; then only 3x the usual size does
    const fence = Math.round(spread > 0 ? med + FENCE * spread : 3 * med)
    // one-off orders are rare by definition: when more than a tenth of the sales is above the fence it is a new level, not an exception
    if (sold.filter((v) => v > fence).length <= Math.max(1, Math.floor(sold.length / 10))) {
      series = series.map((v, i) => {
        if (v <= fence) return v
        outliers.push({ period: history[start + i].period, qty_milli: v, used_milli: fence })
        return fence
      })
    }
  }

  const sizes = series.filter((v) => v > 0)
  const n = series.length
  const adi = n / sizes.length
  const size = mean(sizes)
  const cv2 = sizes.length > 1 ? sum(sizes.map((v) => (v - size) ** 2)) / (sizes.length - 1) / size ** 2 : 0
  const cls = adi < 1.32 ? (cv2 < 0.49 ? 'smooth' : 'erratic') : cv2 < 0.49 ? 'intermittent' : 'lumpy'

  let method: DemandMethod = 'mean'
  let perPeriod = mean(series)
  let rmse = Math.sqrt(mean(series.map((v) => (v - perPeriod) ** 2)))
  let backtest: DemandForecast['backtest'] = { rmsse: null, n: 0 }
  if (n >= min && sizes.length >= 4) {
    const origins: number[] = []
    for (let o = Math.max(MIN_TRAIN, n - WINDOW); o < n; o++) origins.push(o)
    const actual = origins.map((o) => series[o])
    const run = (m: Fitted) => {
      const preds = origins.map((o) => FITS[m](series.slice(0, o)))
      return { m, preds, rmse: Math.sqrt(mean(preds.map((p, i) => (actual[i] - p) ** 2))) }
    }
    // every candidate is scored on the same periods, so the lowest RMSE is also the lowest RMSSE
    const [standard, ...challengers] = CANDIDATES[cls].map(run)
    const best = challengers.reduce((b, c) => (c.rmse < 0.95 * standard.rmse && c.rmse < b.rmse ? c : b), standard)
    method = best.m
    perPeriod = FITS[best.m](series)
    rmse = best.rmse
    backtest = { rmsse: rmsse(actual, best.preds, series.slice(0, origins[0])), n: origins.length }
  }
  return {
    class: cls, method, confidence: method === 'mean' ? 'low' : 'normal',
    per_period_milli: Math.round(perPeriod), daily_milli: Math.round(perPeriod / days), daily_sd_milli: Math.round(rmse / Math.sqrt(days)),
    adi, cv2, backtest, outliers, series, period_days: days,
  }
}

/** One-sided safety factors per service level in basis points (9500 = in stock in 95% of the order cycles). */
export const SERVICE_Z = { 9000: 1.28, 9500: 1.645, 9800: 2.05, 9900: 2.33 } as const
export type ServiceLevelBp = keyof typeof SERVICE_Z
/** Days of demand an order covers on top of the reorder point: the suggested and the roomier quantity. */
export const COVER_DAYS = 28
export const COMFORT_COVER_DAYS = 56

const HORIZON_DAYS = 730 // a stockout further away than this is not a date to plan by

export interface ReplenishmentInput {
  today: ISODate
  on_hand_milli: number
  /** Open purchase orders. date = expected arrival; null = unknown, taken as a full lead time from today; a past date = today. */
  on_order: { date: ISODate | null; qty_milli: number }[]
  /** Output of forecastDemand (or the same fields filled in by hand for a what-if). */
  demand: Pick<DemandForecast, 'class' | 'daily_milli' | 'daily_sd_milli' | 'series' | 'period_days'>
  lead_time_days: number
  /** Measured variation in lead time (3 or more receipts); otherwise 20% of the lead time is assumed. */
  lead_time_sd_days?: number
  min_order_qty_milli: number
  service_level_bp: ServiceLevelBp
}

export interface Replenishment {
  safety_stock_milli: number
  reorder_point_milli: number
  /** 0 while stock plus open orders is above the reorder point; otherwise a multiple of the minimum order quantity. */
  suggested_qty_milli: number
  /** The same order with COMFORT_COVER_DAYS of demand on top instead of COVER_DAYS. */
  comfortable_qty_milli: number
  /** Whole days the stock on hand lasts at the expected demand. Null without demand. */
  days_of_cover: number | null
  /** First day the stock reaches zero, open orders arriving on their dates. Null without demand or beyond two years. */
  stockout_date: ISODate | null
  /** Last day an order still arrives before the stockout (never before today). */
  order_by_date: ISODate | null
  /** order_by_date is within 7 days. */
  alert: boolean
  explain: { safety_stock: Formula; reorder_point: Formula; suggested: Formula; comfortable: Formula }
}

function invalid(field: string): never {
  throw new DomainError('FORECAST_INPUT', { nl: `Ongeldige waarde voor het besteladvies: ${field}`, en: `Invalid value for the reorder advice: ${field}` })
}
const whole = (v: unknown, min: number, max: number, field: string): void => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) invalid(field)
}
const amount = (v: unknown, max: number, field: string): void => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > max) invalid(field)
}

/**
 * Reorder advice for one item: reorder point = demand during the lead time + safety stock; when stock plus
 * open orders is at or below it, order up to the reorder point plus COVER_DAYS of demand, rounded up to the
 * minimum order quantity. Throws DomainError FORECAST_INPUT on malformed input.
 */
export function replenishment(i: ReplenishmentInput): Replenishment {
  if (!isISODate(i.today)) invalid('today')
  whole(i.on_hand_milli, 0, MAX_QTY, 'on_hand_milli')
  for (const o of i.on_order) {
    whole(o.qty_milli, 0, MAX_QTY, 'on_order.qty_milli')
    if (o.date !== null && !isISODate(o.date)) invalid('on_order.date')
  }
  whole(i.demand.daily_milli, 0, MAX_QTY, 'demand.daily_milli')
  whole(i.demand.daily_sd_milli, 0, MAX_QTY, 'demand.daily_sd_milli')
  for (const v of i.demand.series) amount(v, MAX_QTY, 'demand.series')
  if (!(i.demand.period_days > 0)) invalid('demand.period_days')
  whole(i.lead_time_days, 0, 365, 'lead_time_days')
  if (i.lead_time_sd_days !== undefined) amount(i.lead_time_sd_days, 365, 'lead_time_sd_days')
  whole(i.min_order_qty_milli, 1, MAX_QTY, 'min_order_qty_milli')
  if (!Object.hasOwn(SERVICE_Z, i.service_level_bp)) invalid('service_level_bp')

  const d = i.demand.daily_milli
  const sd = i.demand.daily_sd_milli
  const lead = i.lead_time_days
  const leadSd = i.lead_time_sd_days ?? 0.2 * lead
  const z = SERVICE_Z[i.service_level_bp]
  const onOrder = sum(i.on_order.map((o) => o.qty_milli))
  whole(onOrder, 0, MAX_QTY, 'on_order')
  const position = i.on_hand_milli + onOrder

  const safety = Math.round(z * Math.sqrt(lead * sd ** 2 + d ** 2 * leadSd ** 2))
  // items that sell now and then: never below what the busiest lead-time-long stretches of the history took
  let peak: number | null = null
  if ((i.demand.class === 'intermittent' || i.demand.class === 'lumpy') && lead > 0) {
    const width = Math.ceil(lead / i.demand.period_days)
    const sums: number[] = []
    for (let s = 0; s + width <= i.demand.series.length; s++) sums.push(sum(i.demand.series.slice(s, s + width)))
    if (sums.length) peak = Math.round(quantile(sums, i.service_level_bp / 10_000))
  }
  const reorderPoint = Math.max(d * lead + safety, peak ?? 0)

  const tDemand = term('daily_demand', 'Verwachte vraag per dag', 'Expected demand per day', d, 'milli_per_day')
  const tLead = term('lead_time', 'Levertijd', 'Lead time', lead, 'days')
  const tSafety = term('safety_stock', 'Veiligheidsvoorraad', 'Safety stock', safety, 'milli')
  const tReorder = term('reorder_point', 'Bestelpunt', 'Reorder point', reorderPoint, 'milli')
  const tOnHand = term('on_hand', 'Voorraad nu', 'In stock now', i.on_hand_milli, 'milli')
  const tOnOrder = term('on_order', 'Al besteld, nog niet binnen', 'Ordered, not yet received', onOrder, 'milli')

  const order = (key: string, nl: string, en: string, cover: number): { qty: number; formula: Formula } => {
    if (position > reorderPoint) {
      return {
        qty: 0,
        formula: {
          key,
          title: { nl: 'Nog niet bestellen: voorraad plus bestellingen ligt boven het bestelpunt', en: 'No order yet: stock plus open orders is above the reorder point' },
          expression: 'on_hand + on_order - reorder_point',
          terms: [tOnHand, tOnOrder, tReorder],
          result: term('headroom', 'Ruimte boven het bestelpunt', 'Room above the reorder point', position - reorderPoint, 'milli'),
        },
      }
    }
    const need = reorderPoint + d * cover - position
    const rest = need % i.min_order_qty_milli
    const qty = rest ? need - rest + i.min_order_qty_milli : need
    return {
      qty,
      formula: {
        key,
        title: { nl, en },
        expression: 'ceil((reorder_point + daily_demand * cover_days - on_hand - on_order) / min_order_qty) * min_order_qty',
        terms: [
          tReorder, tDemand, term('cover_days', 'Dagen vooruit bestellen', 'Days to order ahead', cover, 'days'), tOnHand, tOnOrder,
          term('min_order_qty', 'Minimale bestelhoeveelheid', 'Minimum order quantity', i.min_order_qty_milli, 'milli'),
        ],
        result: term(key, nl, en, qty, 'milli'),
      },
    }
  }
  const suggested = order('suggested_qty', 'Besteladvies', 'Suggested order', COVER_DAYS)
  const comfortable = order('comfortable_qty', 'Ruimer besteladvies', 'Roomier order', COMFORT_COVER_DAYS)

  // walk the stock down at the expected demand; an order that arrives on the day the stock runs out is in time
  let stockout: number | null = null
  if (d > 0) {
    const arrivals = i.on_order
      .map((o) => ({ day: o.date === null ? lead : Math.max(0, daysBetween(i.today, o.date)), qty: o.qty_milli }))
      .sort((a, b) => a.day - b.day)
    let stock = i.on_hand_milli
    let day = 0
    const emptyOn = () => day + Math.max(0, Math.ceil(stock / d))
    for (const a of arrivals) {
      if (emptyOn() < a.day) break
      stock += a.qty - d * (a.day - day)
      day = a.day
    }
    if (emptyOn() <= HORIZON_DAYS) stockout = emptyOn()
  }
  const orderBy = stockout === null ? null : Math.max(0, stockout - lead)

  return {
    safety_stock_milli: safety,
    reorder_point_milli: reorderPoint,
    suggested_qty_milli: suggested.qty,
    comfortable_qty_milli: comfortable.qty,
    days_of_cover: d > 0 ? Math.floor(i.on_hand_milli / d) : null,
    stockout_date: stockout === null ? null : addDays(i.today, stockout),
    order_by_date: orderBy === null ? null : addDays(i.today, orderBy),
    alert: orderBy !== null && orderBy <= 7,
    explain: {
      safety_stock: {
        key: 'safety_stock',
        title: { nl: 'Veiligheidsvoorraad', en: 'Safety stock' },
        expression: 'z * sqrt(lead_time * daily_sd^2 + daily_demand^2 * lead_time_sd^2)',
        terms: [
          term('z', 'Zekerheidsfactor bij het gekozen serviceniveau', 'Safety factor for the chosen service level', z, 'factor'),
          tLead,
          term('daily_sd', 'Spreiding in de vraag per dag', 'Variation in demand per day', sd, 'milli_per_day'),
          tDemand,
          term('lead_time_sd', 'Spreiding in de levertijd', 'Variation in lead time', leadSd, 'days'),
        ],
        result: tSafety,
      },
      reorder_point: {
        key: 'reorder_point',
        title: { nl: 'Bestelpunt', en: 'Reorder point' },
        expression: peak === null ? 'daily_demand * lead_time + safety_stock' : 'max(daily_demand * lead_time + safety_stock, peak_demand)',
        terms: [
          tDemand, tLead, tSafety,
          ...(peak === null ? [] : [term('peak_demand', 'Drukste periode zo lang als de levertijd', 'Busiest stretch as long as the lead time', peak, 'milli')]),
        ],
        result: tReorder,
      },
      suggested: suggested.formula,
      comfortable: comfortable.formula,
    },
  }
}

export interface StockStatus {
  /** dead = in stock, older than 180 days and no sale in 180 days. slow = no sale in 90 days (and older than that), or more than 180 days of cover. */
  status: 'dead' | 'slow' | 'ok'
  /** Null = never sold. */
  days_since_sale: number | null
  days_since_receipt: number
}

/** The dead-stock rule. Throws DomainError FORECAST_INPUT on an invalid date. */
export function stockStatus(i: {
  today: ISODate
  on_hand_milli: number
  first_receipt_date: ISODate
  last_sale_date: ISODate | null
  days_of_cover: number | null
}): StockStatus {
  if (!isISODate(i.today)) invalid('today')
  if (!isISODate(i.first_receipt_date)) invalid('first_receipt_date')
  if (i.last_sale_date !== null && !isISODate(i.last_sale_date)) invalid('last_sale_date')
  const age = daysBetween(i.first_receipt_date, i.today)
  const sinceSale = i.last_sale_date === null ? null : daysBetween(i.last_sale_date, i.today)
  const quiet = Math.min(age, sinceSale ?? age) // a new item cannot have been quiet for longer than it exists
  const status =
    !(i.on_hand_milli > 0) ? 'ok'
    : quiet > 180 ? 'dead'
    : quiet > 90 || (i.days_of_cover !== null && i.days_of_cover > 180) ? 'slow'
    : 'ok'
  return { status, days_since_sale: sinceSale, days_since_receipt: age }
}
