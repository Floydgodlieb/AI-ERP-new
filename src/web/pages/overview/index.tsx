import { useQuery } from '@tanstack/react-query'
import { Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { AutopilotResult } from '../../../server/insights/autopilot'
import type { Briefing } from '../../../server/insights/briefing'
import type { Kpi, Kpis } from '../../../server/insights/kpis'
import type { Overview } from '../../../server/routes/insights'
import type { Counts } from '../../../shared/types'
import { Sparkline } from '../../components/charts'
import { Button, Card, ErrorState, KpiTile, PageHeader, Skeleton, WhyPopover, useToast } from '../../components/ui'
import { Drillable, useDrill } from '../../features/drill'
import { api, errorMessage, useApiMutation, useApiQuery, type ApiFailure } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { Charts } from './Charts'
import { Insights, TaxCardView } from './Insights'
import { changeBp, todayQueues, whyProps } from './model'

function Today({ counts, className }: { counts: Counts; className?: string }) {
  const { t } = useI18n()
  const { waiting, queues } = todayQueues(counts)
  return (
    <Card title={t('overview.today')} className={className}>
      <p className="text-base font-medium">
        {t('overview.coverage', { n: counts.checked })} — {waiting ? t(waiting === 1 ? 'overview.waitingOne' : 'overview.waiting', { n: waiting }) : t('overview.nothingWaiting')}
      </p>
      {queues.length > 0 && (
        <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {queues.map((q) => (
            <li key={q.key}>
              <Link to={q.href} className="block h-full rounded-md border px-3 py-2 hover:border-line-strong hover:bg-sunken">
                <span className="block text-xl font-semibold tabular-nums">{q.count}</span>
                <span className="block text-xs text-ink-2">{t(`overview.queue.${q.key}`)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

function BriefingCard({ className }: { className?: string }) {
  const { t, lang } = useI18n()
  const ai = useMeta().data?.ai.available
  // the template answers at once; while a model is on, ask again until its wording has arrived (at most 5 times)
  const briefing = useQuery<Briefing, ApiFailure>({
    queryKey: ['/insights/briefing', { lang }],
    queryFn: () => api.get<Briefing>('/insights/briefing', { lang }),
    refetchInterval: (q) => (ai && q.state.data?.engine === 'rules' && q.state.dataUpdateCount < 6 ? 4000 : false),
  })
  const b = briefing.data
  return (
    <Card title={t('overview.briefing.title')} className={className}>
      {briefing.isError ? (
        <ErrorState error={briefing.error} onRetry={() => void briefing.refetch()} />
      ) : !b ? (
        <div className="space-y-2">
          <Skeleton />
          <Skeleton />
          <Skeleton className="h-4 w-2/3" />
        </div>
      ) : (
        <>
          <p className="max-w-[80ch] whitespace-pre-line">{b.text}</p>
          <p className="mt-2 text-xs text-ink-3">{b.engine === 'rules' ? t('overview.briefing.rules') : t('overview.briefing.model', { model: b.engine.replace(/^ollama:/, '') })}</p>
        </>
      )}
    </Card>
  )
}

// lower is better for what goes out and what is still owed
const GOOD_DOWN = new Set(['operating_costs', 'receivables', 'payables'])

function Tile({ kpi, extra }: { kpi: Kpi; extra?: string }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const drill = useDrill()
  const label = tl(kpi.label)
  const [month, year] = [changeBp(kpi.value_cents, kpi.prev_month_cents), changeBp(kpi.value_cents, kpi.prev_year_cents)]
  const value = <span title={fmt.money(kpi.value_cents)}>{fmt.moneyCompact(kpi.value_cents)}</span>
  return (
    <KpiTile
      label={extra ? `${label} · ${extra}` : label}
      value={kpi.drill ? <Drillable title={label} query={kpi.drill}>{value}</Drillable> : value}
      delta={month == null ? undefined : { bp: month, goodWhen: GOOD_DOWN.has(kpi.key) ? 'down' : 'up', label: t('overview.vsLastMonth') }}
      sparkline={<Sparkline values={kpi.series.map((s) => s.value_cents)} label={t('overview.sparkline', { label, n: kpi.series.length })} />}
    >
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-3">
        {year != null && (
          <span className="tabular-nums">
            {year > 0 ? '+' : year < 0 ? '−' : ''}
            {fmt.percent(Math.abs(year), 1)} {t('overview.vsLastYear')}
          </span>
        )}
        <WhyPopover {...whyProps(kpi.why, lang)}>
          {kpi.why.terms.filter((term) => term.drill).map((term) => (
            <button key={term.key} type="button" className="block min-h-8 text-left text-xs text-brand underline" onClick={() => drill.openLines(tl(term.label), term.drill!)}>
              {t('overview.entriesOf', { label: tl(term.label) })}
            </button>
          ))}
        </WhyPopover>
      </span>
    </KpiTile>
  )
}

function KpiGrid({ kpis }: { kpis: Kpis }) {
  const fmt = useFmt()
  const margin = kpis.gross_margin.margin_bp
  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      <Tile kpi={kpis.revenue} />
      <Tile kpi={kpis.gross_margin} extra={margin == null ? undefined : fmt.percent(margin, 1)} />
      <Tile kpi={kpis.operating_costs} />
      <Tile kpi={kpis.result} />
      <Tile kpi={kpis.cash} />
      <Tile kpi={kpis.receivables} />
      <Tile kpi={kpis.payables} />
      <Tile kpi={kpis.stock} />
    </div>
  )
}

export default function OverviewPage() {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const meta = useMeta().data
  const overview = useApiQuery<Overview>('/insights/overview')
  const autopilot = useApiMutation(() => api.post<AutopilotResult>('/insights/autopilot/run'))
  const o = overview.data
  return (
    <>
      <PageHeader
        title={t('overview.title')}
        subtitle={meta && fmt.date(meta.today, 'long')}
        actions={
          <Button
            icon={Sparkles}
            title={t('overview.prepareHint')}
            loading={autopilot.isPending}
            onClick={() =>
              autopilot.mutate(undefined, {
                onSuccess: (r) => toast(r.created ? t('overview.prepared', { n: r.created }) : t('overview.preparedNone'), { tone: r.created ? 'ok' : 'info' }),
                onError: (e) => toast(tl(errorMessage(e)), { tone: 'danger' }),
              })
            }
          >
            {t('overview.prepare')}
          </Button>
        }
      />
      {overview.isError ? (
        <ErrorState error={overview.error} onRetry={() => void overview.refetch()} />
      ) : !o ? (
        <div className="space-y-4">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-52 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
            <Today counts={o.counts} className="xl:col-span-5" />
            <BriefingCard className="xl:col-span-7" />
          </div>
          <KpiGrid kpis={o.kpis} />
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-3">
            <Insights insights={o.insights} today={o.kpis.as_of} className="xl:col-span-2" />
            <TaxCardView tax={o.tax} />
          </div>
          <Charts kpis={o.kpis} />
        </div>
      )}
    </>
  )
}
