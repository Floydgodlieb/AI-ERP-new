import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import type { Kpis } from '../../../server/insights/kpis'
import type { CashView } from '../../../server/routes/forecast'
import { endOfMonth } from '../../../shared/dates'
import { AgingBars, BarSeries, ForecastBand } from '../../components/charts'
import { Card, EmptyState, ErrorState, Segmented, WhyPopover } from '../../components/ui'
import { Drillable, useDrill } from '../../features/drill'
import { useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n, type Lang } from '../../lib/i18n'
import { cashPoints, periodLabel, unitText, whyProps } from './model'

/** "Het geld is op rond 3 mrt 2027 (over 3,5 maanden)" or that there is no shortfall; shared with Prognose. */
export function runwayText(f: { runway_months: number | null; zero_date: string | null }, t: (key: string, vars?: Record<string, string | number>) => string, lang: Lang, date: (iso: string) => string): string {
  return f.runway_months == null || !f.zero_date ? t('overview.runway.none') : t('overview.runway.until', { date: date(f.zero_date), months: unitText(f.runway_months, 'month', lang) })
}

export function Charts({ kpis }: { kpis: Kpis }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const drill = useDrill()
  const navigate = useNavigate()
  const cash = useApiQuery<CashView>('/forecast/cash')
  const [split, setSplit] = useState<'group' | 'customer'>('group')
  const { charts } = kpis
  const aged = charts.aged_receivables
  const slices = split === 'group' ? charts.revenue_by_group : charts.top_customers
  const series = { revenue: t('overview.chart.revenue'), costs: t('overview.chart.costs') }
  const f = cash.data

  return (
    <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
      <Card title={t('overview.chart.months')} action={<span className="text-xs text-ink-3">{t('overview.chart.clickBar')}</span>}>
        <BarSeries
          label={t('overview.chart.months')}
          data={charts.months.map((m) => ({ x: periodLabel(m.month, lang), month: m.month, revenue: m.revenue_cents, costs: m.costs_cents }))}
          series={[{ key: 'revenue', label: series.revenue }, { key: 'costs', label: series.costs, slot: 2 }]}
          onBarClick={(row, key) =>
            // costs = everything booked as an expense: what the bar adds up, bar a revenue account filed under a cost group
            drill.openLines(`${series[key as 'revenue' | 'costs']} ${periodLabel(row.month, lang, true)}`, {
              ...(key === 'revenue' ? { grp: 'revenue' as const } : { type: 'expense' as const }),
              from: `${row.month}-01`,
              to: row.month === kpis.as_of.slice(0, 7) ? kpis.as_of : endOfMonth(`${row.month}-01`),
            })
          }
        />
      </Card>

      <Card
        title={t('overview.chart.cash')}
        action={
          <Link to="/forecast" className={cx(TOUCH, 'text-xs font-medium text-brand hover:underline')}>
            {t('overview.chart.toForecast')}
          </Link>
        }
      >
        <ForecastBand
          label={t('overview.chart.cash')}
          today={kpis.as_of}
          height={240}
          data={cashPoints({ date: kpis.as_of, cents: f?.opening_cash_cents ?? kpis.cash.value_cents }, f?.weeks ?? [], charts.cash_weeks)}
        />
        {cash.isError && <ErrorState error={cash.error} onRetry={() => void cash.refetch()} />}
        {f && (
          <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-2">
            <span>{runwayText(f, t, lang, fmt.date)}</span>
            <WhyPopover {...whyProps(f.explain.runway, lang)} />
            <span>{t('overview.chart.lowest', { amount: fmt.money(f.min_balance.cents), date: fmt.date(f.min_balance.date) })}</span>
            <WhyPopover {...whyProps(f.explain.minBalance, lang)} />
          </p>
        )}
      </Card>

      <Card
        title={
          <>
            {tl(kpis.receivables.label)} ·{' '}
            {kpis.receivables.drill ? <Drillable title={tl(kpis.receivables.label)} query={kpis.receivables.drill}>{fmt.money(aged.total_cents)}</Drillable> : fmt.money(aged.total_cents)}
          </>
        }
      >
        {aged.total_cents === 0 ? (
          <EmptyState title={t('overview.chart.agedNone')} />
        ) : (
          <AgingBars
            label={t('overview.chart.aged')}
            onBucketClick={(b) => navigate(b.key === 'current' ? '/sales' : '/sales?filter=overdue')}
            buckets={[
              { key: 'current', label: t('overview.aged.current'), cents: aged.current_cents },
              { key: 'd30', label: t('overview.aged.d30'), cents: aged.days_1_30_cents, tone: 'warn' },
              { key: 'd60', label: t('overview.aged.d60'), cents: aged.days_31_60_cents, tone: 'warn' },
              { key: 'd90', label: t('overview.aged.d90'), cents: aged.days_61_90_cents, tone: 'danger' },
              { key: 'older', label: t('overview.aged.older'), cents: aged.days_90_plus_cents, tone: 'danger' },
            ]}
          />
        )}
        {kpis.receivables.avg_days_to_pay != null && <p className="mt-2 text-xs text-ink-3">{t('overview.chart.daysToPay', { days: unitText(kpis.receivables.avg_days_to_pay, 'day', lang) })}</p>}
      </Card>

      <Card
        title={t('overview.chart.split', { n: charts.months.length })}
        action={
          <Segmented
            label={t('overview.chart.splitBy')}
            value={split}
            onChange={setSplit}
            options={[{ value: 'group', label: t('overview.chart.byGroup') }, { value: 'customer', label: t('overview.chart.byCustomer') }]}
          />
        }
      >
        {slices.length === 0 ? (
          <EmptyState title={t('overview.chart.splitNone')} />
        ) : (
          <AgingBars
            label={t('overview.chart.split', { n: charts.months.length })}
            // only a customer's slice comes with its journal lines; a row without them does nothing
            onBucketClick={slices.some((s) => s.drill) ? (b) => { const s = slices.find((x) => x.key === b.key); if (s?.drill) drill.openLines(tl(s.label), s.drill) } : undefined}
            buckets={slices.map((s) => ({ key: s.key, label: tl(s.label) || t('overview.chart.noGroup'), cents: s.value_cents }))}
          />
        )}
      </Card>
    </div>
  )
}
