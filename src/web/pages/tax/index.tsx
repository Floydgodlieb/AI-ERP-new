import { useState } from 'react'
import { CircleCheck, Download, FileCheck, TriangleExclamationPoint } from 'lucide-react'
import { Link } from 'react-router-dom'
import { localToday } from '../../../shared/dates'
import type { L10n } from '../../../shared/types'
import type { EcSalesRow, FiledTaxReturn } from '../../../server/core/taxreturn'
import type { CurrentTaxReturn, TaxPeriodRow, TaxReturnView } from '../../../server/routes/tax'
import { Badge, Button, Card, ConfirmStep, Dialog, EmptyState, ErrorState, PageHeader, Select, Skeleton, Table, downloadCsv, toCsv, useToast, type Column, type Issue, type Tone } from '../../components/ui'
import { Drillable, useDrill } from '../../features/drill'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { LOCALE, useFmt } from '../../lib/format'
import { translate, useI18n, type Vars } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { boxSections, filedBoxes, filedLabel, nextToFile, outcomeOf, periodKey, type ShownBox } from './logic'

/** What the screen shows of a return, whether computed now or as filed. */
interface Shown { from: string; to: string; due_date: string; label: L10n; boxes: ShownBox[]; payable_cents: number; unmapped_lines: number }

const both = (key: string, vars?: Vars): L10n => ({ nl: translate('nl', key, vars), en: translate('en', key, vars) })
const STATUS_TONE: Record<TaxPeriodRow['status'], Tone> = { open: 'warn', current: 'info', filed: 'ok' }

/** The boxes laid out like the form: a heading per section, then box, turnover and VAT. */
function ReturnForm({ r }: { r: Shown }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const figure = (b: ShownBox, cents: number) => (b.query ? <Drillable query={b.query} title={`${b.code} ${tl(b.label)} · ${tl(r.label)}`}>{fmt.money(cents)}</Drillable> : fmt.money(cents))
  const csv = () =>
    downloadCsv(`btw-aangifte-${r.from}-${r.to}`, toCsv<ShownBox>([
      { key: 'code', header: t('tax.box'), value: (b) => b.code },
      { key: 'label', header: t('tax.boxLabel'), value: (b) => tl(b.label) },
      { key: 'base', header: t('tax.base'), value: (b) => (b.hasBase ? b.base_cents : null), format: 'money' },
      { key: 'tax', header: t('tax.vat'), value: (b) => (b.hasTax ? b.tax_cents : null), format: 'money' },
    ], r.boxes, lang))
  return (
    <Card flush title={t('tax.form', { label: tl(r.label) })} action={<Button size="sm" variant="ghost" icon={Download} onClick={csv}>{t('common.exportCsv')}</Button>}>
      <table className="w-full text-left">
        <thead className="bg-sunken text-xs text-ink-2">
          <tr>
            <th scope="col" className="px-3 py-2 font-semibold md:px-4">{t('tax.box')}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold">{t('tax.base')}</th>
            <th scope="col" className="px-3 py-2 text-right font-semibold md:px-4">{t('tax.vat')}</th>
          </tr>
        </thead>
        {boxSections(r.boxes).map((s) => (
          <tbody key={s.section.nl}>
            <tr className="border-t">
              <th scope="colgroup" colSpan={3} className="px-3 pt-3 pb-1 text-xs font-semibold tracking-wide text-ink-2 uppercase md:px-4">{tl(s.section)}</th>
            </tr>
            {s.boxes.map((b) => (
              <tr key={b.code} className="border-t align-top">
                <td className="px-3 py-2 wrap-anywhere md:px-4">
                  <span className="mr-2 inline-block min-w-7 font-semibold tabular-nums">{/^\d/.test(b.code) && b.code}</span>
                  {tl(b.label)}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{b.hasBase && figure(b, b.base_cents)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums md:px-4">{b.hasTax && figure(b, b.tax_cents)}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </Card>
  )
}

function FileStep({ r, checklist, onDone, onCancel }: { r: Shown; checklist: CurrentTaxReturn['checklist']; onDone: () => void; onCancel: () => void }) {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const today = useMeta().data?.today ?? localToday()
  const file = useApiMutation(() => api.post<FiledTaxReturn>('/tax/file', { from: r.from, to: r.to }))
  const outcome = outcomeOf(r.payable_cents)
  const amount = fmt.money(Math.abs(r.payable_cents))
  const issues: Issue[] = [
    ...(r.unmapped_lines ? [{ severity: 'error' as const, code: 'unmapped', text: both('tax.file.unmapped', { n: r.unmapped_lines }) }] : []),
    ...(r.to >= today ? [{ severity: 'warning' as const, code: 'running', text: both('tax.file.running', { date: fmt.date(r.to) }) }] : []),
    ...checklist.filter((c) => !c.ok).map((c) => ({ severity: 'warning' as const, code: `${c.key}:${c.count}`, text: { nl: `${c.label.nl}: ${c.count}`, en: `${c.label.en}: ${c.count}` } })),
  ]
  return (
    <ConfirmStep
      summary={
        <div className="space-y-3">
          <p className="text-base font-semibold">
            {tl(r.label)} · {t(`tax.outcome.${outcome}`)} {outcome !== 'nil' && <span className="tabular-nums">{amount}</span>}
          </p>
          <ul className="list-disc space-y-1.5 pl-5 text-ink-2">
            <li>{t('tax.file.locks', { date: fmt.date(r.to) })}</li>
            <li>{t(outcome === 'nil' ? 'tax.file.booksNil' : 'tax.file.books', { amount, outcome: t(`tax.outcome.${outcome}`).toLowerCase() })}</li>
            <li>{t('tax.file.yourself')}</li>
            <li>{t('tax.file.correction')}</li>
          </ul>
        </div>
      }
      issues={issues}
      confirmLabel={t('tax.file.confirm', { label: tl(r.label), date: fmt.date(r.to) })}
      busy={file.isPending}
      error={file.error}
      onConfirm={() => file.mutate(undefined, { onSuccess: onDone })}
      onCancel={onCancel}
    />
  )
}

/** Sales to businesses in other EU countries (ICP), shown only when the period has any. */
function EcSales({ r }: { r: Shown }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const regions = new Intl.DisplayNames(LOCALE[lang], { type: 'region' })
  // the endpoint answers with the rows and both totals
  const q = useApiQuery<{ rows: EcSalesRow[]; goods_cents: number; services_cents: number }>('/tax/ec-sales', { from: r.from, to: r.to })
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  if (!q.data?.rows.length) return null
  const columns: Column<EcSalesRow>[] = [
    { key: 'name', header: t('tax.icp.customer'), value: (x) => x.name },
    { key: 'vat_id', header: t('tax.icp.vatId'), value: (x) => x.vat_id, cell: (x) => x.vat_id ?? <Badge tone="warn">{t('tax.icp.missing')}</Badge> },
    { key: 'country', header: t('tax.icp.country'), value: (x) => regions.of(x.country) ?? x.country },
    { key: 'goods', header: t('tax.icp.goods'), value: (x) => x.goods_cents, format: 'money' },
    { key: 'services', header: t('tax.icp.services'), value: (x) => x.services_cents, format: 'money' },
  ]
  return (
    <Card flush title={t('tax.icp.title')}>
      <p className="px-4 pt-3 text-ink-2">{t('tax.icp.text')}</p>
      <Table columns={columns} rows={q.data.rows} rowKey={(x) => `${x.vat_id}|${x.name}`} csvName={`icp-${r.from}-${r.to}`} maxHeight="none" />
      <p className="flex flex-wrap justify-end gap-x-6 border-t px-3 py-2 font-semibold tabular-nums">
        <span>{t('tax.icp.goods')} {fmt.money(q.data.goods_cents)}</span>
        <span>{t('tax.icp.services')} {fmt.money(q.data.services_cents)}</span>
      </p>
    </Card>
  )
}

/** Btw-aangifte: the running period by default, any other period by choice; filing is the one explicit step that locks it. */
export default function TaxPage() {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const { openEntry } = useDrill()
  const current = useApiQuery<CurrentTaxReturn>('/tax/current')
  const periods = useApiQuery<TaxPeriodRow[]>('/tax/periods')
  const returns = useApiQuery<FiledTaxReturn[]>('/tax/returns')
  const [picked, setPicked] = useState<string | null>(null)
  const [filing, setFiling] = useState(false)

  const key = picked ?? (current.data ? periodKey(current.data) : null)
  const row = periods.data?.find((p) => periodKey(p) === key)
  const isCurrent = !!current.data && periodKey(current.data) === key
  const filed = row?.status === 'filed' ? returns.data?.find((x) => x.id === row.return_id) : undefined
  // an open period other than the running one is computed on request
  const live = useApiQuery<TaxReturnView>('/tax/return', row && { from: row.from, to: row.to }, { enabled: !!row && !isCurrent && row.status !== 'filed' })

  const shown: Shown | undefined =
    filed && row ? { ...filed, label: row.label, boxes: filedBoxes(filed), unmapped_lines: 0 } : isCurrent ? current.data : live.data
  const next = nextToFile(periods.data ?? [])
  const error = current.error ?? periods.error ?? returns.error ?? live.error
  const outcome = shown && outcomeOf(shown.payable_cents)
  const status = row?.status ?? (isCurrent ? 'current' : undefined)
  const late = !!row && row.days_left < 0

  const filedColumns: Column<FiledTaxReturn>[] = [
    { key: 'period', header: t('tax.period'), value: (x) => tl(filedLabel(x, periods.data ?? [])) },
    { key: 'filed', header: t('tax.filedOn'), value: (x) => x.filed_at, format: 'date' },
    { key: 'outcome', header: t('tax.result'), value: (x) => t(`tax.outcome.${outcomeOf(x.payable_cents)}`) },
    { key: 'amount', header: t('tax.amount'), value: (x) => Math.abs(x.payable_cents), format: 'money' },
    {
      key: 'entry', header: t('tax.entry'),
      cell: (x) =>
        x.journal_entry_id != null && (
          <button type="button" className={cx(TOUCH, 'text-brand underline underline-offset-2')} onClick={(e) => { e.stopPropagation(); openEntry(x.journal_entry_id!) }}>
            {t('tax.entryShow')}
          </button>
        ),
    },
    { key: 'seal', header: t('common.drill.hash'), value: (x) => x.sha256, cell: (x) => <code title={x.sha256} className="font-mono text-xs text-ink-2">{x.sha256.slice(0, 12)}…</code> },
  ]

  return (
    <>
      <PageHeader
        title={t('tax.title')}
        subtitle={shown && `${tl(shown.label)} · ${fmt.date(shown.from)} – ${fmt.date(shown.to)}`}
        actions={
          periods.data &&
          key && (
            <Select
              aria-label={t('tax.period')}
              className="md:w-64"
              value={key}
              onChange={setPicked}
              options={periods.data.map((p) => ({ value: periodKey(p), label: `${tl(p.label)} · ${t(`tax.status.${p.status}`)}` }))}
            />
          )
        }
      />
      {error ? (
        <ErrorState error={error} onRetry={() => [current, periods, returns, live].forEach((q) => q.isError && q.refetch())} />
      ) : !shown || !outcome ? (
        <Skeleton className="h-96 w-full" />
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <div className="space-y-4">
              {shown.unmapped_lines > 0 && (
                <p role="alert" className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft p-3">
                  <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                  {t('tax.file.unmapped', { n: shown.unmapped_lines })}
                </p>
              )}
              <ReturnForm r={shown} />
            </div>
            <div className="space-y-4">
              <Card title={t(`tax.outcome.${outcome}`)} action={status && <Badge tone={STATUS_TONE[status]}>{t(`tax.status.${status}`)}</Badge>}>
                <p className="text-2xl font-semibold tracking-tight tabular-nums">{fmt.money(Math.abs(shown.payable_cents))}</p>
                {status !== 'filed' && <p className="text-xs text-ink-3">{t('tax.estimate')}</p>}
                <dl className="mt-3 space-y-1.5">
                  <div className="flex flex-wrap justify-between gap-x-3">
                    <dt className="text-ink-2">{t(outcome === 'refund' ? 'tax.fileBy' : 'tax.payBy')}</dt>
                    <dd className="font-medium">
                      {fmt.date(shown.due_date)}{' '}
                      {(status !== 'filed' || !!row?.outstanding_cents) && <Badge tone={late ? 'danger' : row && row.days_left <= 14 ? 'warn' : 'neutral'}>{fmt.relDays(shown.due_date)}</Badge>}
                    </dd>
                  </div>
                  {filed && row && (
                    <>
                      <div className="flex flex-wrap justify-between gap-x-3">
                        <dt className="text-ink-2">{t('tax.filedOn')}</dt>
                        <dd className="font-medium">{fmt.date(filed.filed_at)}</dd>
                      </div>
                      <div className="flex flex-wrap justify-between gap-x-3">
                        <dt className="text-ink-2">{t(row.outstanding_cents < 0 ? 'tax.stillToReceive' : 'tax.stillToPay')}</dt>
                        <dd className="font-medium tabular-nums">{fmt.money(Math.abs(row.outstanding_cents))}</dd>
                      </div>
                    </>
                  )}
                </dl>
                <p className="mt-3 text-xs text-ink-2">{t('tax.prepares')}</p>
                {status !== 'filed' && row && (
                  <div className="mt-3">
                    {next && periodKey(next) === key ? (
                      <Button variant="primary" icon={FileCheck} className="w-full" onClick={() => setFiling(true)}>
                        {t('tax.file.button')}
                      </Button>
                    ) : (
                      next && (
                        <p className="text-ink-2">
                          {t('tax.file.first', { label: tl(next.label) })}{' '}
                          <button type="button" className={cx(TOUCH, 'font-medium text-brand underline underline-offset-2')} onClick={() => setPicked(periodKey(next))}>
                            {t('tax.file.goThere')}
                          </button>
                        </p>
                      )
                    )}
                  </div>
                )}
              </Card>
              {isCurrent && current.data && (
                <Card title={t('tax.checklist')} flush>
                  <ul>
                    {/* all done: the conclusion below says it; six ticked problem sentences would read as six problems */}
                    {!current.data.ready && current.data.checklist.map((c) => (
                      <li key={c.key} className="flex items-start gap-2.5 border-b px-4 py-2 last:border-b-0">
                        {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />}
                        {/* a line that is done says so in words: the label alone names the problem, and the icon is not read out */}
                        <span className="min-w-0 flex-1">{tl(c.label)}{c.ok && `: ${t('tax.none')}`}</span>
                        {!c.ok && (
                          <Link to={c.href} className={cx(TOUCH, 'shrink-0 font-medium text-brand underline underline-offset-2 tabular-nums')}>
                            {t('tax.solve', { n: c.count })}
                          </Link>
                        )}
                      </li>
                    ))}
                  </ul>
                  {current.data.ready && <p className="border-t px-4 py-2 font-medium text-ok">{t('tax.ready')}</p>}
                </Card>
              )}
            </div>
          </div>
          <EcSales r={shown} />
          <Card flush title={t('tax.filed')}>
            {returns.data?.length ? (
              <Table
                columns={filedColumns}
                rows={returns.data}
                rowKey={(x) => x.id}
                csvName="btw-aangiftes"
                maxHeight="none"
                onRowClick={(x) => {
                  setPicked(periodKey(x))
                  document.querySelector('main')?.scrollTo({ top: 0 })
                }}
              />
            ) : (
              <EmptyState title={t('tax.noneFiled')} text={t('tax.noneFiledText')} />
            )}
          </Card>
        </div>
      )}

      <Dialog open={filing && !!shown} onClose={() => setFiling(false)} title={t('tax.file.button')}>
        {shown && (
          <FileStep
            r={shown}
            checklist={isCurrent && current.data ? current.data.checklist : []}
            onCancel={() => setFiling(false)}
            onDone={() => {
              setFiling(false)
              setPicked(periodKey(shown))
              toast(t('tax.file.done', { label: tl(shown.label) }))
            }}
          />
        )}
      </Dialog>
    </>
  )
}
