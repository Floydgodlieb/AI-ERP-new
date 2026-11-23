# Forecasting and anomaly engine spec

# Helder forecasting + anomaly engine (deterministic, pure TS, no RNG)

**Core rule:** one generator emits dated `CashEvent{date, cents, kind, certainty:'known'|'recurring'|'projected'}`. The 13-week view (ISO weeks) and 12-month view are two bucketings of the same list, so they always reconcile. Run the engine 3x (base/low/high) plus once per scenario overlay. Use complete months only for fitting.

## 1. Cash forecast

**Known layer**
- AR: `expected = due + delay_c`, `delay_c = (n*med_c + 3*med_all)/(n+3)` (median days-late, customer's last <=12 paid invoices, shrunk to company median). If expected < today -> today+7. Overdue >90 d -> 50% weight.
- AP: `due + ownDelay` (own median lateness, >=0).
- VAT (NL): per period `outVAT - inVAT` (booked + projected); event on last day of the month after the period; negative -> refund +30 d.
- Recurring (section 7): next occurrences; skip if an open AP invoice matches (counterparty, amount, date within tolerance).

**Projected layer (deduplicated against known)**
```
newSales(m) = max(0, yhat(m) - alreadyInvoicedNet(m))
newPurch(m) = max(0, yhat(m)*c - alreadyBookedVariablePurch(m))  // c = median_6m(nonRecurringPurch/revenue)
receipts(t) = SUM_k p[k] * newSales(t-k) * (1+vOut)   // p = amount-weighted invoice->paid lag histogram, weekly buckets 0..12+
payments(t) = SUM_k q[k] * newPurch(t-k) * (1+vIn)
```
`vOut/vIn` = trailing-12m effective VAT rates (absorbs 21/9/0/reverse-charge mix). Spread months to days by working days.

**Revenue yhat**
```
yw  = winsorise(y)          // clamp to median +/- 5.19*MAD (|M|>3.5); show "one-off month" + user override
b   = theilSen(ln yw)       // median of pairwise slopes; trend_t = fitted line
g   = (T>=9 && signShare>=0.65) ? clamp(b,-0.03,0.03) : 0
s_m = T>=12 ? 1 + w*(yw_m/trend_m - 1) : 1 ; normalise mean(s)=1   // w=0.5 if T<24, else 1 averaged over years
L   = SES(yw/s, alpha=0.3, l0=mean(first 3))
yhat(T+h) = L * exp(g * SUM_{i=1..h} phi^i) * s[month(T+h)]        // phi=0.85
```
Seasonal ratios are taken against the trend line, otherwise one year of growth is misread as seasonality (sawtooth each January).

| History | Defensible method |
|---|---|
| <6 mo | mean; sigma prior 30%; label "rough" |
| 6-11 | SES (+ damped growth from 9) |
| 12-23 | SES x damped growth x half-shrunk seasonal shape |
| >=24 | seasonal-naive x damped growth (w=1) |

Never raw drift (endpoint-sensitive, undamped). Guard: rolling-origin 1-step backtest from origin 6; if MAE > naive MAE, fall back to plain SES (g=0, s=1).

## 2. Uncertainty
- `sigma` = RMSE of relative 1-step backtest errors (origins 6..T-1), clamped [0.08, 0.60]. Multiplier = Student-t 0.90 quantile with n-1 df (n=6: 1.476; 8: 1.415; 12: 1.363; inf: 1.282). Show an 80% band, not 95%.
- Trap: with T=12 seasonal-naive has zero in-sample residuals (T-m=0); use backtest errors of the actual method.
- Widening (exact for cumulative sums under SES): `S(h)=sqrt(SUM_{j=0}^{h-1}(1+alpha*j)^2)`, `m_i=S(i)-S(i-1)`; low/high revenue path = `yhat_i*(1 -/+ t*sigma*m_i)`. Feed both paths through the engine: lags, VAT and variable purchases propagate, and the cash-balance band is correct cumulatively (S(12)=9.86 at alpha=0.3).
- Low also shifts open AR by +(P80-P50) company days-late; high by -(P50-P20).
- Display: solid line where known+recurring share of flows >=70%, dashed after; shaded band; badge High/Medium/Low from history length and known share.
- Wording EN: "Expected balance. In about 4 out of 5 cases you end up inside the shaded area. Based on 12 months of history, so treat it as a guide." NL: "Verwacht saldo. In ongeveer 4 van de 5 gevallen komt u binnen het gekleurde gebied uit. Gebaseerd op 12 maanden historie: zie het als richtlijn."

## 3. Runway and minimum cash
- **Lowest balance** = min base balance in horizon + date ("Laagste saldo: EUR X op 14 feb"); also low-case value.
- **Buffer** = 1 month of recurring outflows (editable). **Available** = cash + undrawn credit line.
- **Cash-zero date** = first day available < 0, for base and low.
- **Runway**: if base never < 0 in 12 months -> "No shortfall expected (12+ months)". Else months to cash-zero date: "Money lasts until mid-March; in a bad case, end of January". Fallback when history <6 months: `cash / avg net burn (3 mo)`, only if burning.
- Status: red = low-case < 0 within 13 weeks; amber = base < buffer within 13 weeks or low-case < 0 within 6 months.

## 4. Scenario levers (overlay, never mutates base; show delta lowest balance and delta zero date)

| Lever | Range (default) | Effect |
|---|---|---|
| Sales volume | -50..+50% (0), from month | `yhat*(1+x)`; purchases follow via c |
| Price | -10..+20% (0) | `yhat*(1+x)`, purchases unchanged; state "no volume effect assumed" |
| Purchase cost | -10..+25% (0) | `c*(1+x)` |
| Customers pay later | -15..+60 d (0) | shift open AR dates and profile p |
| Supplier terms | -15..+30 d (0) | shift not-yet-due AP and profile q |
| Hire / reduce | -3..+5 FTE; cost = median payroll per FTE (fallback EUR 4,500/mo); start month | recurring outflow |
| Investment +/- loan | amount, month; loan 7%, 60 mo | one-off out, input VAT reclaimed in that period; annuity `P*r/(1-(1+r)^-n)` |
| Lose largest customer | toggle + month | `yhat*(1-share12m)`; open AR stays |

## 5. SKU demand and replenishment
Weekly buckets (52 points). `ADI = N/nNonZero`; `CV2 = (sd/mean of non-zero sizes)^2`.

| Class | Candidates (default first) |
|---|---|
| smooth (ADI<1.32, CV2<0.49) | SES a in {0.2,0.1,0.3}, MA(4), MA(13) |
| erratic (ADI<1.32, CV2>=0.49) | SES a=0.1, MA(13) |
| intermittent/lumpy (ADI>=1.32) | SBA a=0.1, TSB a=0.2 b=0.1, MA(13) |
| <13 weeks or <4 non-zero | mean of all, "low confidence" |

Seasonal-naive only with >=104 weeks.
```
SBA: on y>0: z=a*y+(1-a)*z; p=a*q+(1-a)*p; f=(1-a/2)*z/p      // q = periods since last sale
TSB: every period: pi=b*(y>0)+(1-b)*pi; on y>0: z=a*y+(1-a)*z; f=pi*z   // decays when sales stop
```
Select by rolling-origin 1-step over the last 13 weeks, minimising `RMSSE = sqrt(mean(e^2)/mean((y_t-y_{t-1})^2 in-sample))`; a challenger must beat the class default by >=5%. MAPE is undefined with zeros; MAE/MASE reward all-zero forecasts on intermittent items. Show WAPE = `SUM|e|/SUM y` at portfolio level only.
```
d=f/7; sd=RMSE_week/sqrt(7); L,sL from PO order->receipt (if <3 receipts: sL=0.2*L)
SS  = z*sqrt(L*sd^2 + d^2*sL^2);  ROP = d*L + SS
intermittent/lumpy: ROP = max(ROP, percentile_SL(rolling L-day demand sums))
position = onHand + onOrder - reserved
if position <= ROP: Q = max(MOQ, ceilToPack(ROP + d*cover - position))
daysOfCover = onHand/d;  stockoutDate = first day simulated stock (-d/day, +PO at ETA) <= 0
orderBy = stockoutDate - L;  alert if orderBy <= today+7 and no PO covers
```
z (one-sided): 90% 1.28, 95% 1.645, 98% 2.05, 99% 2.33. ABC by trailing-12m margin: A (first 80%) 98%, B (next 15%) 95%, C 90%. Dead: onHand>0, no sale in 180 d, first receipt >180 d ago. Slow: no sale in 90 d or cover >180 d. Value at cost.

## 6. Anomalies
Base test: `M = 0.6745*(x - median)/MAD`, flag |M| > 3.5, n >= 8; if MAD=0 flag only when |x-median|/median > 20%. Always AND a materiality floor: `max(EUR 250, 0.5% of avg monthly revenue)`.

| Detector | Rule |
|---|---|
| Unusual amount | M-test on ln(amount) per supplier/account |
| Duplicate invoice | T1 same supplier + normalised number (uppercase, strip non-alphanumerics and leading zeros) -> block. T2 same supplier + same gross + date within 7 d + number edit distance <=2 -> high. T3 same supplier + same gross within 30 d -> medium, suppressed for recurring series. Also same IBAN across supplier records |
| Supplier price rise | unit price vs median of previous <=5 purchases: >= max(5%, 3*1.4826*MAD/median) AND annualised impact >= EUR 250; without item lines: recurring amount step >5% for 2 periods or >15% once |
| Margin shift | closed month GM% vs trailing-3-month weighted GM%: >=3 pp AND month revenue >= 50% of trailing average AND impact >= 1% of monthly revenue; per product/customer: >=5 pp, >= EUR 2k, >=5 lines |
| Slow-payer drift | median days-late of last 3 paid vs previous 3-9: +>=10 d AND +>=50% AND open exposure >= max(EUR 1,000, 2% of AR) |
| Missing recurring bill | today > expected + max(5 d, 25% of period) and no match; after 2 misses mark series ended and drop from forecast |

Fatigue control: dedupe key with 30-day cooldown (price rise 90), rank by EUR impact, max 5 on the dashboard, "this is expected" raises that key's threshold x1.5.

## 7. Recurring-cost detection
```
group by (counterparty | IBAN, ledger account, sign), last 13 months, n >= 3
G = median(gaps in days); P = nearest of {7,14,28,30.44,91.3,182.6,365.25}
accept if |G-P| <= tol: weekly 1, biweekly 2, 4-weekly 2, monthly 4, quarterly 10, half-year 15, annual 20
regularity = share of gaps within tol of P or 2P (one miss) >= 0.75
spread = MAD(amount)/median: <=0.05 fixed; <=0.30 variable (forecast = median of last 3); else not recurring
active if last occurrence within 1.5*P of today
next = last + k*P (monthly: median day-of-month, clamp to month end, roll weekend forward)
confidence high if n>=6 (quarterly >=4), regularity >=0.9, fixed
```
Payroll: group by wage ledger accounts, not counterparty. Annual items seen once (insurance, holiday allowance in May/June, yearly licences) cannot be detected from 12 months: propose as "probably yearly" and require one-tap confirmation.

## Not verified / risks
- Thresholds in sections 6-7 and lever ranges are practitioner heuristics, not standards; tune on the seed data. TSB, SBC cutoffs and safety-stock formulas were confirmed via secondary sources only.
- The cumulative band formula S(h) is my own derivation from the SES model; it ignores AR-timing correlation and gives one test worth writing: S(12)=9.86 at alpha=0.3.

## Key facts
- [high] FPP3 Table 5.2 gives h-step forecast standard deviations under uncorrelated residuals: naive sigma*sqrt(h); seasonal naive sigma*sqrt(k+1) with k=floor((h-1)/m); drift sigma*sqrt(h(1+h/(T-1))); interval multipliers 1.28 (80%) and 1.96 (95%). (https://otexts.com/fpp3/prediction-intervals.html)
- [high] FPP3 residual standard deviation divides by T-K-M (K parameters, M missing residuals). For seasonal naive with exactly 12 monthly points, M=12, so there are no in-sample residuals; the band must come from backtest errors of another method (derived consequence). (https://otexts.com/fpp3/prediction-intervals.html)
- [high] FPP3 on very short series: no fixed minimum sample size, but models with more than one or two parameters tend to forecast poorly because of estimation error; simple models win. (https://otexts.com/fpp3/long-short-ts.html)
- [high] Undamped linear trend methods tend to over-forecast at longer horizons; the damped trend parameter phi is usually restricted to 0.8-0.98 (FPP3). Spec uses phi=0.85 per month on the conservative side. (https://otexts.com/fpp3/holt.html)
- [high] SES gives a flat forecast equal to the last level and is suitable only for data with no clear trend or seasonal pattern; alpha and l0 are normally estimated by minimising SSE (spec fixes alpha=0.3 because 12 points cannot support estimation). (https://otexts.com/fpp3/ses.html)
- [high] Percentage errors (MAPE) are infinite or undefined when any actual is zero; MASE scales errors by the in-sample MAE of the naive (or seasonal naive) forecast and is always defined; rolling-origin evaluation is the recommended backtest. (https://otexts.com/fpp3/accuracy.html)
- [medium] On intermittent demand, MAE/MASE favour all-zero forecasts (zero is the conditional median), whereas squared-error RMSSE targets the mean; RMSSE scaled by the naive benchmark was the M5 competition metric. Attribution to the exact paper not individually verified. (https://arxiv.org/pdf/2204.08283)
- [high] Croston's method smooths non-zero demand sizes and inter-arrival times separately and forecasts size/interval; original alpha was 0.1; it is known to be biased (Syntetos & Boylan 2001) and has no algebraic prediction intervals. (https://otexts.com/fpp3/counts.html)
- [medium] TSB (Teunter, Syntetos, Babai 2011) updates demand probability every period (including zero periods) and demand size only on non-zero periods; forecast = probability x size, so it decays under obsolescence, unlike Croston/SBA. SBA is approximately unbiased and sometimes outperforms TSB empirically. (https://orca.cardiff.ac.uk/id/eprint/73482/)
- [medium] Syntetos-Boylan-Croston (2005) classification uses cutoffs ADI=1.32 and CV2=0.49 (CV over non-zero demands) to split smooth / erratic / intermittent / lumpy; confirmed via secondary sources only. (https://eprints.lancs.ac.uk/id/eprint/73095)
- [high] NIST: modified z-score M_i = 0.6745(x_i - median)/MAD; values with |M| > 3.5 are labelled potential outliers; ordinary z-scores are misleading for small samples because the maximum z is (n-1)/sqrt(n). (https://itl.nist.gov/div898/handbook/eda/section3/eda35h.htm)
- [medium] Combined safety stock for independent demand and lead-time variability: z*sqrt(L*sigma_d^2 + d^2*sigma_L^2); one-sided cycle-service z values are about 1.28 (90%), 1.645 (95%), 2.33 (99%) - not 1.96. Lead-time variance is scaled by mean demand squared and often dominates. Vendor/secondary sources citing King 2011. (https://eightx.co/blog/safety-stock-calculation-working-capital-ecommerce)
- [medium] A 13-week cash forecast is a rolling, weekly, direct-method model: receipts from AR ageing adjusted for actual payment behaviour, disbursements from scheduled AP, payroll calendars, debt schedules and recurring expenses; each week's closing balance is the next week's opening balance. (https://www.centime.com/articles/13-week-cash-flow-forecast)
- [high] Float (SMB cash-flow tool) states that payment dates reflect when clients actually pay rather than invoice terms, identifies recurring costs automatically, surfaces the lowest projected cash balance in the forecast window, and answers what-ifs by toggling lines without touching the base forecast. (https://floatapp.com/features)
- [medium] Agicap models what-ifs as a separate scenario compared against the main scenario, including adding or reducing payment delays / changing due dates on items; third-party descriptions of Float list new hire, late payment and slower collections as typical scenarios. (https://documentation.agicap.com/en/articles/5534535-p-l-and-scenarios-test-a-hypothesis-on-my-cashflow)
- [high] Dutch BTW: return and payment are both due by the last day of the month following the period (quarterly is the common period; monthly also possible); the payment must be credited to the tax authority by that date. (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/btw-aangifte-waar-moet-u-aan-denken)
- [medium] Netherlands: statutory maximum payment term from large companies to SMEs/freelancers is 30 days since 1 July 2022; an Exact barometer (June 2025) reported an average payment term to SMEs of 27.7 days (up to 34 in industry). Useful as the fallback DSO prior when a customer has no history. (https://www.accountancyvanmorgen.nl/2025/06/09/exact-wanbetaling-brengt-nederlandse-mkbers-in-financiele-problemen/)
- [medium] Published recurring-transaction heuristics: compare gaps against a set of predetermined periods (bi-weekly, semi-monthly, monthly, quarterly, semi-annual, annual) within a tolerance; later patents cite amount tolerance of about 5% and timing tolerance of about 3 days; practitioners require 2-3 occurrences and use the dominant/median gap. Spec tolerances are tuned from these, not a standard. (https://patents.google.com/patent/US5918216)
- [medium] Duplicate-invoice practice is layered: exact (vendor + invoice number + amount), relaxed (same vendor + amount within a date window, ignoring number formatting), then fuzzy vendor matching; normalise numbers by stripping spaces, hyphens, leading zeros and case. The 30-day window is illustrative, no audited industry rate found. (https://www.stampli.com/resources/duplicate-invoice-detection/)
- [medium] Seasonal factors estimated from little data benefit from shrinkage toward 1 (Miller & Williams 2003, IJF 19(4)); a later replication (Boylan et al. 2015) could not fully reproduce the conditions, so the spec's fixed w=0.5 for 12-23 months is a judgment call, as are dead-stock cut-offs (vendor rules of thumb range 90-180 days slow, 180-365 dead). (https://econpapers.repec.org/RePEc:eee:intfor:v:19:y:2003:i:4:p:669-684)