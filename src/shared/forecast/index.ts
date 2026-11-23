// Deterministic forecasting and anomaly engine. Pure TypeScript: the same code runs on the server and in the
// browser, so what-if sliders recompute without a round trip.
//
// Conventions
//   Money is integer cents in base currency, quantities are thousandths (_milli), rates and shares are basis
//   points (_bp), dates are 'YYYY-MM-DD', series are oldest first. Nothing is mutated and no function returns
//   NaN or Infinity. The engine never reads the clock: pass `today` (on the server: today() from clock.ts).
//   Every field has its exact definition and unit in the JSDoc of its type.
//
// Functions
//   stats.ts      sum, mean, median, quantile, mad, modifiedZ, linearTrend (Theil-Sen), wape, mase, rmsse, t90
//   series.ts     forecastMonthly(history, horizon, { keepOutliers? }) -> MonthlyForecast
//                   { method, forecast, lower, upper, lowPath, highPath, backtest: { wape, n }, sigma, damped }
//                 cumulativeSpread(h)
//   cash.ts       buildCashForecast(input: CashForecastInput, levers?: Partial<Levers>) -> CashForecast
//                   { weeks[13], months[12], runwayMonths, minBalance, zeroDate, backtest, explain }
//                 input types: CashForecastInput, MonthFigures, OpenItem, RecurringCost, RecurringInterval,
//                   TaxPayment, CashParams
//                 levers: Levers, NEUTRAL_LEVERS, LEVER_RANGES, LEVER_LABELS
//                 result types: CashForecast, CashBucket, Split, InflowCategory, OutflowCategory,
//                   INFLOWS, OUTFLOWS, CATEGORY_LABELS
//   scenarios.ts  SCENARIOS (basis, groei, tegenwind), Scenario, ScenarioResult,
//                 compareScenarios(input, list?) -> ScenarioResult[] (runway, lowest balance, delta against base)
//   explain.ts    Formula, Term, Unit, term(): a figure together with its filled-in formula ("Waarom?")
//   demand.ts     forecastDemand(history: { period, qty_milli }[], { bucket?: 'week' | 'month', keepOutliers? }) -> DemandForecast
//                   { class, method, confidence, per_period_milli, daily_milli, daily_sd_milli, adi, cv2, backtest,
//                     outliers (one-off orders: reported, clamped), series, period_days }
//                 replenishment(input: ReplenishmentInput) -> Replenishment
//                   { safety_stock_milli, reorder_point_milli, suggested_qty_milli, comfortable_qty_milli, days_of_cover,
//                     stockout_date, order_by_date, alert, explain: { safety_stock, reorder_point, suggested, comfortable } }
//                 stockStatus({ today, on_hand_milli, first_receipt_date, last_sale_date, days_of_cover }) -> dead | slow | ok
//                 SERVICE_Z, ServiceLevelBp, COVER_DAYS, COMFORT_COVER_DAYS
//   recurring.ts  detectRecurring(transactions: { date, amount_cents, key }[], today) -> RecurringSeries[]
//                   { key, cadence, n, amount_cents, fixed, regularity, last_date, next_date, active, confidence, amounts_cents }
//                 CADENCES (days, tolerance, months per rhythm)
//   anomaly.ts    detectors, each returning findings with the numbers that explain them (type Finding, keyed by `kind`):
//                   unusualAmounts(bills, materiality_cents)        bill amount vs the supplier's own history
//                   duplicateInvoices(bills)                        block / high / medium candidates
//                   priceIncreases(purchaseLines)                   unit price vs the previous purchases
//                   recurringIncrease(series)                       recurring cost stepped up
//                   marginShift(months)                             last month vs the three before
//                   slowPayerDrift(days_late, open, receivables)    a customer paying later than before
//                   missingRecurring(series, today)                 an expected recurring bill did not come
//                 materiality(avg_monthly_revenue_cents), Bill, PurchaseLine, Id
//
// Filling CashForecastInput (server)
//   opening_cash_cents  cash and bank at the start of `today`
//   history             one MonthFigures (net revenue, cost of sales, operating costs) per complete calendar month,
//                       no gaps, the last one being the month before today's month; may be empty
//   month_to_date       the same figures booked so far in today's month: only the rest of the month is forecast
//   receivables         open posted sales invoices, gross; expected_date = due date + the customer's usual lateness
//   payables            open posted bills, gross (tax liabilities go in `taxes`)
//   recurring           the active outgoing series of detectRecurring:
//                       { contact, amount_cents: Math.abs(s.amount_cents), next_date: s.next_date, interval: s.cadence }
//                       An occurrence dated before today is left out, also when it is only late.
//   taxes               tax to pay (+) or receive (-) on what is already booked: filed returns and assessments are
//                       'known', the running VAT period and profit tax 'estimated'. VAT on forecast sales and costs is
//                       added by the engine and must not be in here.
//   params              dso_days, dpo_days, vat_on_sales_bp, vat_on_costs_bp, vat_period_months, gross_margin_bp,
//                       largest_customer_share_bp (+ optional receivables_late_days / receivables_early_days for the band)
//
// Drawing a CashForecast (web)
//   weeks / months      the same cash events in 13 ISO weeks and in 12 calendar months; bucket 0 starts today.
//                       closing_cents is the line, lower_cents..upper_cents the band (4 out of 5 cases).
//   inflows / outflows  per category { known_cents, projected_cents }. known = open invoices and bills, recurring
//                       costs, known tax ("certain"); projected = forecast sales and costs, estimated tax, lever
//                       effects. Category names in both languages: CATEGORY_LABELS.
//   headline            minBalance { cents, date }, zeroDate, runwayMonths (null = no shortfall within the 12 months),
//                       backtest.wape (how far off the method was on the company's own past months, 0.12 = 12%)
//   explain             runway, minBalance, drivers: Formula objects (expression + filled-in terms + result)
//   what-if             buildCashForecast(sameInput, levers). Slider bounds and steps: LEVER_RANGES, names:
//                       LEVER_LABELS, neutral position: NEUTRAL_LEVERS. Months count from 0 = this month.
//
// Errors: DomainError FORECAST_INPUT (malformed input), FORECAST_LEVER (lever outside LEVER_RANGES), both 422.
// forecastMonthly, forecastDemand, materiality and recurringIncrease never throw.
export * from './stats'
export * from './series'
export * from './explain'
export * from './cash'
export * from './scenarios'
export * from './demand'
export * from './recurring'
export * from './anomaly'
