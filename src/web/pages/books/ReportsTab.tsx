import { useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { localToday } from '../../../shared/dates'
import type { GlQuery } from '../../../shared/types'
import type { AgedReport, BalanceSheetReport, PnlReport, TrialBalanceReport } from '../../../server/routes/ledger'
import { AgingBars } from '../../components/charts'
import { Badge, Card, ErrorState, Segmented, Skeleton, Table, WhyPopover, type Column } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { useApiQuery } from '../../lib/api'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n, type Lang } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { bsRows, monthQuery, pnlRows, presetPeriod, type BsRow, type Period, type PnlRow } from './logic'
import { AsOfPicker, ExportBar, PRINT_CSS, PeriodPicker, StatementTable } from './parts'

const REPORTS = ['pnl', 'balance', 'trial', 'receivables', 'payables'] as const
type ReportId = (typeof REPORTS)[number]

// 'YYYY-MM' as a column header: "mrt 26"
const monthLabel = (month: string, lang: Lang) => new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', year: '2-digit', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`))

type Loaded<T> = { data: T | undefined; isPending: boolean; error: unknown; refetch: () => unknown }
/** Loading and error for a report; the body only renders with data. */
function Report<T>({ q, children }: { q: Loaded<T>; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>
  if (q.isPending) return <Skeleton className="h-72 w-full" />
  return <ErrorState error={q.error} onRetry={() => q.refetch()} />
}

function Heading({ title, sub, children }: { title: string; sub: string; children: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h2 className="text-base font-semibold">{title}</h2>
        <p className="text-ink-2">{sub}</p>
      </div>
      {children}
    </div>
  )
}

function Pnl({ period }: { period: Period }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<PnlReport>('/ledger/reports/profit-loss', period)
  return (
    <Report q={q}>
      {(r) => {
        const rows = pnlRows(r, lang)
        const span = `${fmt.date(r.from)} – ${fmt.date(r.to)}`
        const label = (row: PnlRow) => (row.result ? t(`books.pnl.${row.result}`) : row.label)
        const group = (grp: string) => r.sections.find((s) => s.grp === grp)?.label[lang] ?? grp
        const figure = (row: PnlRow, cents: number, query: GlQuery | undefined, title: string) => {
          const text = query ? <Drillable query={query} title={title}>{fmt.money(cents)}</Drillable> : fmt.money(cents)
          return row.kind === 'account' ? text : <strong>{text}</strong>
        }
        const why = (row: PnlRow) => {
          if (!row.result) return null
          const m = fmt.money
          const terms = {
            gross_margin: [{ label: group('revenue'), value: m(r.revenue_cents) }, { op: '−' as const, label: group('cogs'), value: m(r.cost_of_sales_cents) }],
            operating_result: [{ label: t('books.pnl.gross_margin'), value: m(r.gross_margin_cents) }, { op: '−' as const, label: t('books.pnl.operating_costs'), value: m(r.operating_costs_cents) }],
            net_result: [{ label: t('books.pnl.operating_result'), value: m(r.operating_result_cents) }, { op: '−' as const, label: group('financial'), value: m(r.groups.financial) }, { op: '−' as const, label: group('tax'), value: m(r.groups.tax) }],
          }[row.result]
          return <WhyPopover formula={t(`books.pnl.why.${row.result}`)} terms={[...terms, { op: '=', label: label(row), value: m(row.amount_cents) }]} />
        }
        const months = r.months.length > 1 ? r.months : []
        const columns: Column<PnlRow>[] = [
          {
            key: 'label', header: t('books.col.item'), value: label, className: 'md:min-w-80',
            cell: (row) => (
              <span className={row.kind === 'account' ? 'pl-3 font-normal' : 'font-semibold'}>
                {label(row)} <span className="print:hidden">{why(row)}</span>
              </span>
            ),
          },
          // the totals come before the months: all thirteen columns do not fit and the period is what people come for
          { key: 'amount', header: t('books.col.period'), value: (row) => row.amount_cents, format: 'money', cell: (row) => figure(row, row.amount_cents, row.query, `${label(row)} · ${span}`) },
          { key: 'previous', header: t('books.col.lastYear'), value: (row) => row.previous_cents, format: 'money', className: 'text-ink-2' },
          ...months.map((mo, i): Column<PnlRow> => ({
            key: mo.month, header: monthLabel(mo.month, lang), value: (row) => row.months[i], format: 'money',
            cell: (row) => (row.months[i] == null ? '' : figure(row, row.months[i]!, row.query && monthQuery(row.query, mo.month, r), `${label(row)} · ${monthLabel(mo.month, lang)}`)),
          })),
        ]
        return (
          <>
            <Heading title={t('books.report.pnl')} sub={span}>
              <ExportBar name="winst-en-verlies" columns={columns} rows={rows} />
            </Heading>
            <Card flush>
              <StatementTable columns={columns} rows={rows} rowKey={(row) => row.key} />
            </Card>
            {!r.previous && <p className="mt-2 text-xs text-ink-3">{t('books.pnl.noPrevious')}</p>}
          </>
        )
      }}
    </Report>
  )
}

function Balance({ asOf }: { asOf: string }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<BalanceSheetReport>('/ledger/reports/balance-sheet', { as_of: asOf })
  return (
    <Report q={q}>
      {(r) => {
        const at = fmt.date(r.as_of)
        const label = (row: BsRow) => (row.total ? t(`books.bs.total.${row.total}`) : row.label)
        const equityWhy = (
          <WhyPopover
            formula={t('books.bs.why')}
            terms={[
              { label: t('books.bs.total.assets'), value: fmt.money(r.assets_cents) },
              { op: '−', label: t('books.bs.total.liabilities'), value: fmt.money(r.liabilities_cents) },
              { op: '=', label: t('books.bs.equity'), value: fmt.money(r.equity_cents) },
            ]}
          />
        )
        const columns: Column<BsRow>[] = [
          {
            key: 'label', header: t('books.col.item'), value: label,
            cell: (row) => (
              <span className={row.kind === 'account' ? 'pl-3 font-normal' : 'font-semibold'}>
                {label(row)} {row.key === 'equity' && <span className="print:hidden">{equityWhy}</span>}
              </span>
            ),
          },
          {
            key: 'amount', header: t('books.col.amount'), value: (row) => row.amount_cents, format: 'money',
            cell: (row) => {
              const text = row.query ? <Drillable query={row.query} title={`${label(row)} · ${at}`}>{fmt.money(row.amount_cents)}</Drillable> : fmt.money(row.amount_cents)
              return row.kind === 'account' ? text : <strong>{text}</strong>
            },
          },
        ]
        const [assets, other] = [bsRows(r, 'asset', lang), bsRows(r, 'other', lang)]
        return (
          <>
            <Heading title={t('books.report.balance')} sub={t('books.bs.at', { date: at })}>
              <ExportBar name="balans" columns={columns} rows={[...assets, ...other]} />
            </Heading>
            <div className="grid items-start gap-4 lg:grid-cols-2 print:grid-cols-2">
              <Card flush title={t('books.bs.assets')}>
                <StatementTable columns={columns} rows={assets} rowKey={(row) => row.key} />
              </Card>
              <Card flush title={t('books.bs.other')}>
                <StatementTable columns={columns} rows={other} rowKey={(row) => row.key} />
              </Card>
            </div>
          </>
        )
      }}
    </Report>
  )
}

function Trial({ period }: { period: Period }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<TrialBalanceReport>('/ledger/reports/trial-balance', period)
  return (
    <Report q={q}>
      {(r) => {
        type Row = TrialBalanceReport['rows'][number]
        const span = `${fmt.date(period.from)} – ${fmt.date(r.to)}`
        const name = (row: Row) => (lang === 'nl' ? row.name_nl : row.name_en)
        const columns: Column<Row>[] = [
          { key: 'code', header: t('books.col.code'), value: (row) => row.code, className: 'tabular-nums' },
          { key: 'name', header: t('books.col.account'), value: name, className: 'min-w-40' },
          { key: 'opening', header: t('books.trial.opening'), value: (row) => row.opening_cents, format: 'money', cell: (row) => fmt.sided(row.opening_cents) },
          { key: 'debit', header: t('common.drill.debit'), value: (row) => row.debit_cents, format: 'money' },
          { key: 'credit', header: t('common.drill.credit'), value: (row) => row.credit_cents, format: 'money' },
          {
            key: 'closing', header: t('books.trial.closing'), value: (row) => row.closing_cents, format: 'money',
            cell: (row) => <Drillable query={{ account_id: row.id, to: r.to }} title={`${row.code} ${name(row)} · ${fmt.date(r.to)}`}>{fmt.sided(row.closing_cents)}</Drillable>,
          },
        ]
        const balanced = r.debit_cents === r.credit_cents
        return (
          <>
            <Heading title={t('books.report.trial')} sub={span}>
              <ExportBar name="saldibalans" columns={columns} rows={r.rows} />
            </Heading>
            <Card flush>
              <Table columns={columns} rows={r.rows} rowKey={(row) => row.id} maxHeight="none" />
              <p className="flex flex-wrap items-center justify-end gap-x-6 gap-y-1 border-t px-3 py-2 font-semibold tabular-nums">
                <Badge tone={balanced ? 'ok' : 'danger'}>{t(balanced ? 'common.drill.balanced' : 'common.drill.unbalanced')}</Badge>
                <span>{t('common.drill.debit')} {fmt.money(r.debit_cents)}</span>
                <span>{t('common.drill.credit')} {fmt.money(r.credit_cents)}</span>
              </p>
            </Card>
          </>
        )
      }}
    </Report>
  )
}

const BUCKETS = [
  ['current_cents', 'current', 'neutral'],
  ['days_1_30_cents', 'd1_30', 'warn'],
  ['days_31_60_cents', 'd31_60', 'warn'],
  ['days_61_90_cents', 'd61_90', 'danger'],
  ['days_90_plus_cents', 'd90', 'danger'],
] as const

function Aged({ kind, asOf }: { kind: 'sale' | 'purchase'; asOf: string }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const q = useApiQuery<AgedReport>('/ledger/reports/aged', { kind, as_of: asOf })
  const title = t(kind === 'sale' ? 'common.receivable' : 'common.payable')
  return (
    <Report q={q}>
      {(r) => {
        type Row = AgedReport['contacts'][number]
        const at = fmt.date(r.as_of)
        const columns: Column<Row>[] = [
          {
            key: 'contact', header: t(kind === 'sale' ? 'books.aged.customer' : 'books.aged.supplier'), value: (row) => row.contact_name,
            cell: (row) => <Link to={`/contacts/${row.contact_id}`} className="hover:text-brand hover:underline">{row.contact_name}</Link>,
          },
          ...BUCKETS.map(([field, key]): Column<Row> => ({ key, header: t(`books.aged.${key}`), value: (row) => row[field] || null, format: 'money' })),
          {
            key: 'total', header: t('books.aged.total'), value: (row) => row.total_cents, format: 'money',
            cell: (row) => <Drillable query={row.query} title={`${title} · ${row.contact_name} · ${at}`}>{fmt.money(row.total_cents)}</Drillable>,
          },
        ]
        return (
          <>
            <Heading title={title} sub={t('books.bs.at', { date: at })}>
              <ExportBar name={kind === 'sale' ? 'nog-te-ontvangen' : 'nog-te-betalen'} columns={columns} rows={r.contacts} />
            </Heading>
            <div className="grid grid-cols-1 gap-4">
              <Card title={t('books.aged.byAge')} action={<strong><Drillable query={r.total.query} title={`${title} · ${at}`}>{fmt.money(r.total.total_cents)}</Drillable></strong>}>
                <AgingBars label={`${title} · ${t('books.aged.byAge')}`} buckets={BUCKETS.map(([field, key, tone]) => ({ key, label: t(`books.aged.${key}`), cents: r.total[field], tone }))} />
              </Card>
              <Card flush>
                <Table columns={columns} rows={r.contacts} rowKey={(row) => row.contact_id} maxHeight="none" empty={t('books.aged.none')} />
              </Card>
            </div>
          </>
        )
      }}
    </Report>
  )
}

/** Rapporten: /books?tab=reports&report=pnl|balance|trial|receivables|payables. */
export default function ReportsTab() {
  const { t } = useI18n()
  const today = useMeta().data?.today ?? localToday()
  const [params, setParams] = useSearchParams()
  const report: ReportId = REPORTS.find((id) => id === params.get('report')) ?? 'pnl'
  // null follows today: this year so far, and the position as of today
  const [picked, setPeriod] = useState<Period | null>(null)
  const [pickedDate, setAsOf] = useState<string | null>(null)
  const period = picked ?? presetPeriod('this_year', today)
  const asOf = pickedDate ?? today
  const ranged = report === 'pnl' || report === 'trial'
  return (
    <div className="space-y-4">
      <style>{PRINT_CSS}</style>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Segmented<ReportId>
          label={t('books.tab.reports')}
          value={report}
          onChange={(id) => setParams({ tab: 'reports', report: id }, { replace: true })}
          options={REPORTS.map((id) => ({ value: id, label: id === 'receivables' ? t('common.receivable') : id === 'payables' ? t('common.payable') : t(`books.report.${id}`) }))}
        />
        {ranged ? <PeriodPicker value={period} onChange={setPeriod} today={today} /> : <AsOfPicker value={asOf} onChange={setAsOf} today={today} />}
      </div>
      <div>
        {report === 'pnl' && <Pnl period={period} />}
        {report === 'balance' && <Balance asOf={asOf} />}
        {report === 'trial' && <Trial period={period} />}
        {report === 'receivables' && <Aged kind="sale" asOf={asOf} />}
        {report === 'payables' && <Aged kind="purchase" asOf={asOf} />}
      </div>
    </div>
  )
}
