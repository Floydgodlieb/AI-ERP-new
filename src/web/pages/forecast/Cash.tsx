import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import type { Bucket, CashView } from '../../../server/routes/forecast'
import { addMonths } from '../../../shared/dates'
import { LEVER_LABELS, LEVER_RANGES, NEUTRAL_LEVERS, type Levers } from '../../../shared/forecast/cash'
import { ForecastBand } from '../../components/charts'
import { Badge, Button, Card, EmptyState, ErrorState, Field, MoneyInput, Segmented, Select, Skeleton, Table, Toggle, WhyPopover, type Column } from '../../components/ui'
import { api, type ApiFailure } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { runwayText } from '../overview/Charts'
import { cashPoints, periodLabel, unitText, whyProps } from '../overview/model'
import { leversFromQuery, leversToQuery, sameLevers } from './model'

/** The value once it has stopped changing for `ms`: a slider being dragged asks the server once, not per step. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  const key = JSON.stringify(value)
  useEffect(() => {
    const id = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(id)
  }, [key, ms]) // by content: the same levers parsed again are not a change
  return settled
}

type SliderKey = 'revenue_growth_bp' | 'price_change_bp' | 'customer_delay_days' | 'supplier_delay_days'
const clamp = (key: keyof typeof LEVER_RANGES, n: number) => Math.min(LEVER_RANGES[key].max, Math.max(LEVER_RANGES[key].min, n))

export function CashTab() {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const [params, setParams] = useSearchParams()
  const levers = useMemo(() => leversFromQuery(params), [params])
  const setLevers = (next: Levers) => setParams(leversToQuery(next, params), { replace: true })
  const set = <K extends keyof Levers>(key: K, value: Levers[K]) => setLevers({ ...levers, [key]: value })

  const settled = useDebounced(levers, 350)
  const neutral = sameLevers(settled, NEUTRAL_LEVERS)
  // nothing changed = the plain forecast, the same cache entry as Overzicht; anything else is a what-if that stores nothing
  const cash = useQuery<CashView, ApiFailure>({
    queryKey: ['/forecast/cash', neutral ? null : settled],
    queryFn: () => (neutral ? api.get<CashView>('/forecast/cash') : api.post<CashView>('/forecast/cash', { levers: settled })),
    placeholderData: keepPreviousData,
  })
  const [unit, setUnit] = useState<'weeks' | 'months'>('weeks')
  const [picked, setPicked] = useState<string | null>(null)

  const f = cash.data
  if (cash.isError && !f) return <ErrorState error={cash.error} onRetry={() => void cash.refetch()} />
  if (!f)
    return (
      <div className="space-y-4">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    )

  const buckets = f[unit]
  const bucket = buckets.find((b) => b.label === picked) ?? buckets[0]
  const own = !f.scenarios.some((s) => sameLevers(levers, s.levers))
  const signed = (n: number, text: string) => (n > 0 ? `+${text}` : text)
  const show = (key: SliderKey, v: number) => (key.endsWith('_bp') ? signed(v, fmt.percent(v)) : signed(v, unitText(v, 'day', lang)))
  const monthOptions = Array.from({ length: 12 }, (_, i) => ({ value: i, label: i ? periodLabel(addMonths(f.as_of, i).slice(0, 7), lang, true) : t('forecast.thisMonth') }))

  const slider = (key: SliderKey) => (
    <Field key={key} label={tl(LEVER_LABELS[key])}>
      <span className="flex items-center gap-3">
        <input
          type="range"
          {...LEVER_RANGES[key]}
          value={levers[key]}
          onChange={(e) => set(key, Number(e.target.value))}
          className="h-10 min-w-0 flex-1 accent-brand md:h-7"
        />
        <span className="w-24 shrink-0 text-right font-medium tabular-nums">{show(key, levers[key])}</span>
      </span>
    </Field>
  )
  const amount = (key: 'hire_monthly_cents' | 'investment_cents', month: 'hire_start_month' | 'investment_month') => (
    <div key={key} className="grid grid-cols-2 gap-3">
      <Field label={tl(LEVER_LABELS[key])} hint={t('forecast.upTo', { amount: fmt.money(LEVER_RANGES[key].max) })}>
        {/* an emptied field keeps the last amount until something is typed */}
        <MoneyInput value={levers[key]} onChange={(v) => v != null && set(key, clamp(key, v))} />
      </Field>
      <Field label={t('forecast.from')}>
        <Select<number> value={levers[month]} onChange={(v) => set(month, v)} options={monthOptions} disabled={levers[key] === 0} />
      </Field>
    </div>
  )

  const columns: Column<Bucket>[] = [
    { key: 'period', header: t('forecast.col.period'), value: (b) => b.label, cell: (b) => periodLabel(b.label, lang, true) },
    { key: 'to', header: t('forecast.col.to'), value: (b) => b.to, format: 'date' },
    { key: 'in', header: t('forecast.col.in'), value: (b) => b.inflow_cents, format: 'money' },
    { key: 'out', header: t('forecast.col.out'), value: (b) => b.outflow_cents, format: 'money' },
    { key: 'closing', header: t('forecast.col.closing'), value: (b) => b.closing_cents, format: 'money', cell: (b) => <span className={cx('font-medium', b.closing_cents < 0 && 'text-danger')}>{fmt.money(b.closing_cents)}</span> },
    { key: 'low', header: t('forecast.col.low'), value: (b) => b.lower_cents, format: 'money' },
    { key: 'high', header: t('forecast.col.high'), value: (b) => b.upper_cents, format: 'money' },
  ]

  // the balance after 12 months against Basis: the lowest balance alone is often the same day in every scenario
  const baseEnd = f.scenarios.find((s) => s.key === 'basis')?.endBalance_cents
  const scenario = (key: string, label: string, r: { runway_months: number | null; zero_date: string | null; min: { cents: number; date: string }; end: number }, active: boolean, pick?: () => void, delta?: number) => (
    <button
      key={key}
      type="button"
      role="radio"
      aria-checked={active}
      disabled={!pick}
      onClick={pick}
      className={cx('rounded-lg border bg-surface p-3 text-left shadow-xs', active ? 'border-brand ring-1 ring-brand' : 'hover:border-line-strong hover:bg-sunken')}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="font-semibold">{label}</span>
        {active && <Badge tone="brand">{t('forecast.shown')}</Badge>}
      </span>
      <span className={cx('mt-1 block', r.runway_months != null && 'font-medium text-danger')}>{runwayText(r, t, lang, fmt.date)}</span>
      <span className="mt-1 block text-ink-2">
        {t('forecast.lowest')}: <span className={cx('font-medium tabular-nums', r.min.cents < 0 ? 'text-danger' : 'text-ink')}>{fmt.money(r.min.cents)}</span> · {fmt.date(r.min.date)}
      </span>
      {!!delta && <span className="block text-xs text-ink-3 tabular-nums">{t('forecast.vsBase', { amount: signed(delta, fmt.money(delta)) })}</span>}
      <span className="mt-1 block text-ink-2">
        {t('forecast.end')}: <span className={cx('font-medium tabular-nums', r.end < 0 ? 'text-danger' : 'text-ink')}>{fmt.money(r.end)}</span>
        {baseEnd != null && r.end !== baseEnd && <span className="text-xs text-ink-3 tabular-nums"> ({t('forecast.vsBase', { amount: signed(r.end - baseEnd, fmt.money(r.end - baseEnd)) })})</span>}
      </span>
    </button>
  )

  return (
    <div className={cx('space-y-4', cash.isPlaceholderData && 'opacity-70')}>
      {cash.isError && <ErrorState error={cash.error} onRetry={() => void cash.refetch()} />}

      <div role="radiogroup" aria-label={t('forecast.scenarios')} className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {/* no history yet: a preset would only show its own fixed costs (the hire) against no revenue at all */}
        {f.quality.history_months > 0 && f.scenarios.map((s) =>
          scenario(s.key, tl(s.label), { runway_months: s.runwayMonths, zero_date: s.zeroDate, min: s.minBalance, end: s.endBalance_cents }, sameLevers(levers, s.levers), () => setLevers(s.levers), s.delta.minBalance_cents),
        )}
        {own && f.quality.history_months > 0 && scenario('own', t('forecast.own'), { runway_months: f.runway_months, zero_date: f.zero_date, min: f.min_balance, end: f.months[f.months.length - 1].closing_cents }, true)}
      </div>

      {/* stretched: the chart card ends level with the levers next to it */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <Card
          className="min-w-0 xl:col-span-2"
          title={t('forecast.chart')}
          action={
            <Segmented
              label={t('forecast.col.period')}
              value={unit}
              onChange={setUnit}
              options={[{ value: 'weeks', label: t('forecast.weeks', { n: f.weeks.length }) }, { value: 'months', label: t('forecast.months', { n: f.months.length }) }]}
            />
          }
        >
          <ForecastBand
            label={t('forecast.chart')}
            today={f.as_of}
            height={360}
            data={cashPoints({ date: f.as_of, cents: f.opening_cash_cents }, buckets)}
            scenarios={[{ key: 'known', label: t('forecast.knownLine'), slot: 3 }]}
          />
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <span>{runwayText(f, t, lang, fmt.date)}</span>
            <WhyPopover {...whyProps(f.explain.runway, lang)} />
            <span>
              {t('forecast.lowest')}: {fmt.money(f.min_balance.cents)} · {fmt.date(f.min_balance.date)}
            </span>
            <WhyPopover {...whyProps(f.explain.minBalance, lang)} />
            <WhyPopover {...whyProps(f.explain.drivers, lang)} label={t('forecast.whyYear')} />
          </p>
          <p className="mt-2 text-xs text-ink-3">
            {tl(f.quality.note)} {tl(f.backtest.sentence)}
          </p>
        </Card>

        <Card
          title={t('forecast.levers')}
          action={
            <Button size="sm" variant="ghost" disabled={sameLevers(levers, NEUTRAL_LEVERS)} onClick={() => setLevers(NEUTRAL_LEVERS)}>
              {t('forecast.reset')}
            </Button>
          }
        >
          <p className="mb-3 text-xs text-ink-3">{t('forecast.leversHint')}</p>
          <div className="space-y-3">
            {(['revenue_growth_bp', 'price_change_bp', 'customer_delay_days', 'supplier_delay_days'] as const).map(slider)}
            {amount('hire_monthly_cents', 'hire_start_month')}
            {amount('investment_cents', 'investment_month')}
            <Toggle checked={levers.lose_largest_customer} onChange={(v) => set('lose_largest_customer', v)} label={tl(LEVER_LABELS.lose_largest_customer)} />
          </div>
        </Card>
      </div>

      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
        <Card flush className="min-w-0 xl:col-span-2" title={t('forecast.perPeriod')} action={<span className="text-xs text-ink-3">{t('forecast.clickRow')}</span>}>
          <Table columns={columns} rows={buckets} rowKey={(b) => b.label} csvName={`prognose-${unit}`} maxHeight="none" onRowClick={(b) => setPicked(b.label)} selected={(b) => b === bucket} />
        </Card>

        <Card title={t('forecast.drivers', { period: periodLabel(bucket.label, lang, true) })}>
          <p className="mb-2 text-xs text-ink-3">
            {fmt.date(bucket.from)} – {fmt.date(bucket.to)}
          </p>
          {bucket.drivers.length === 0 ? (
            <EmptyState title={t('forecast.driversNone')} />
          ) : (
            <ul className="space-y-3">
              {bucket.drivers.map((d) => (
                <li key={d.category}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {tl(d.label)}
                      <Badge tone={d.direction === 'in' ? 'ok' : 'neutral'}>{t(`forecast.dir.${d.direction}`)}</Badge>
                    </span>
                    <span className="font-semibold whitespace-nowrap tabular-nums">{fmt.money(d.cents)}</span>
                  </div>
                  <p className="text-xs text-ink-3 tabular-nums">{t('forecast.split', { known: fmt.money(d.known_cents), projected: fmt.money(d.projected_cents) })}</p>
                  {d.items.length > 0 && (
                    <ul className="mt-1 border-l-2 pl-3">
                      {d.items.map((item, i) => {
                        const label = typeof item.label === 'string' ? item.label : tl(item.label)
                        return (
                          <li key={i} className="flex min-h-10 items-center justify-between gap-3 md:min-h-7">
                            <span className="min-w-0 truncate">
                              {item.href ? (
                                <Link to={item.href} className="underline decoration-dotted underline-offset-4 hover:text-brand">
                                  {label}
                                </Link>
                              ) : (
                                label
                              )}
                              <span className="text-ink-3"> · {fmt.date(item.date)}</span>
                            </span>
                            <span className="whitespace-nowrap tabular-nums">{fmt.money(item.amount_cents)}</span>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  )
}
