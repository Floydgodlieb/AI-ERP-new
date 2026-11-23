import { useMemo, useState, type ReactNode } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowLeft, CircleCheck, CircleExclamationPoint, Sparkles } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { EntryDetail, GlQuery, GlResult, GlRow } from '../../../shared/types'
import { Badge, Button, Drawer, EmptyState, ErrorState, Skeleton, Table, type Column } from '../../components/ui'
import { ApiFailure, api } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { engineName } from '../../lib/engine'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { DrillContext, useDrill, type Drill } from './drill'

const PAGE = 50
// The endpoint may not exist yet, or the entry may be gone: that is an empty state, not a failure to retry.
const isMissing = (e: unknown) => e instanceof ApiFailure && e.status === 404

/** The journal lines matching a query: newest page first as the server returns them, 50 at a time. */
export function LinesView({ query }: { query: GlQuery }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const { openEntry } = useDrill()
  const q = useInfiniteQuery({
    queryKey: ['ledger', 'lines', query],
    queryFn: ({ pageParam }) => api.get<GlResult>('/ledger/lines', { ...query, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.rows.length, 0)
      return last.rows.length > 0 && loaded < last.count ? loaded : undefined
    },
  })
  if (q.isPending) return <Skeleton className="h-64 w-full" />
  if (q.isError) return isMissing(q.error) ? <EmptyState title={t('common.drill.unavailable')} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />

  const rows = q.data.pages.flatMap((p) => p.rows)
  const { count, total_cents } = q.data.pages[q.data.pages.length - 1]
  const columns: Column<GlRow>[] = [
    { key: 'date', header: t('common.drill.date'), value: (r) => r.date, format: 'date' },
    { key: 'entry', header: t('common.drill.entry'), value: (r) => r.entry_no, className: 'tabular-nums' },
    {
      key: 'description',
      header: t('common.drill.description'),
      value: (r) => fmt.entryText(r.description),
      cell: (r) => (
        <>
          {fmt.entryText(r.description)}
          {(r.contact_name || r.memo) && <span className="block text-xs text-ink-3">{[r.contact_name, r.memo].filter(Boolean).join(' · ')}</span>}
        </>
      ),
      className: 'min-w-40',
    },
    { key: 'account', header: t('common.drill.account'), value: (r) => `${r.account_code} ${lang === 'nl' ? r.account_name_nl : r.account_name_en}`, className: 'min-w-32' },
    { key: 'debit', header: t('common.drill.debit'), value: (r) => r.debit_cents || null, format: 'money' },
    { key: 'credit', header: t('common.drill.credit'), value: (r) => r.credit_cents || null, format: 'money' },
  ]
  return (
    // the table scrolls inside the drawer, so its header sticks and the totals below stay in view;
    // --chrome is everything in the drawer around the table (the footer takes two lines on a phone)
    <div className="[--chrome:14.5rem] md:[--chrome:12rem]">
      <Table columns={columns} rows={rows} rowKey={(r) => r.line_id} onRowClick={(r) => openEntry(r.entry_id)} csvName="boekingsregels" maxHeight="calc(100dvh - var(--chrome))" />
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="text-ink-2">{t('common.drill.count', { shown: rows.length, count })}</span>
        {q.hasNextPage && (
          <Button size="sm" loading={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>
            {t('common.drill.more')}
          </Button>
        )}
        <span className="ml-auto">
          {t('common.drill.sum')} <strong className="ml-2 tabular-nums">{fmt.sided(total_cents)}</strong>
        </span>
      </div>
    </div>
  )
}

/** One entry: header, lines with balanced totals, who prepared it, its source document and its seal. */
export function EntryView({ id, onNavigate }: { id: number; /** Called when the link to the source document is followed. */ onNavigate?: () => void }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const q = useQuery({ queryKey: ['ledger', 'entry', id], queryFn: () => api.get<EntryDetail>(`/ledger/entries/${id}`) })
  if (q.isPending) return <Skeleton className="h-64 w-full" />
  if (q.isError) return isMissing(q.error) ? <EmptyState title={t('common.drill.entryMissing')} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />

  const { entry, lines, source, prepared_by } = q.data
  const debit = lines.reduce((sum, l) => sum + l.debit_cents, 0)
  const credit = lines.reduce((sum, l) => sum + l.credit_cents, 0)
  const balanced = debit === credit
  const amount = (cents: number) => (cents ? fmt.money(cents) : '')
  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-base font-semibold">
          {entry.entry_no != null && <span className="tabular-nums">{t('common.drill.entryTitle', { no: entry.entry_no })} · </span>}
          {fmt.entryText(entry.description)}
        </h3>
        <p className="text-ink-2">{fmt.date(entry.date, 'long')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {prepared_by ? (
          <>
            <Badge tone="brand" icon={Sparkles}>
              {t('common.drill.prepared', { engine: engineName(prepared_by.engine, t) })}
            </Badge>
            {prepared_by.decided_at && <span className="text-xs text-ink-2">{t('common.drill.approvedOn', { date: fmt.date(prepared_by.decided_at) })}</span>}
          </>
        ) : (
          <Badge>{t(`common.drill.origin.${entry.origin}`)}</Badge>
        )}
        <Badge tone={balanced ? 'ok' : 'danger'} icon={balanced ? CircleCheck : CircleExclamationPoint}>
          {t(balanced ? 'common.drill.balanced' : 'common.drill.unbalanced')}
        </Badge>
      </div>
      <div className="rounded-md border">
        <table className="w-full text-left">
          <thead className="bg-sunken text-xs text-ink-2">
            <tr>
              <th scope="col" className="px-3 py-2 font-semibold">{t('common.drill.account')}</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">{t('common.drill.debit')}</th>
              <th scope="col" className="px-3 py-2 text-right font-semibold">{t('common.drill.credit')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id} className="border-t align-top">
                <td className="px-3 py-2">
                  <span className="tabular-nums">{l.account_code}</span> {lang === 'nl' ? l.account_name_nl : l.account_name_en}
                  {/* under the account, not in a column of its own: three columns fit a phone */}
                  {(l.contact_name || l.memo) && <span className="block text-xs text-ink-3">{[l.contact_name, l.memo].filter(Boolean).join(' · ')}</span>}
                </td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{amount(l.debit_cents)}</td>
                <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{amount(l.credit_cents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong font-semibold">
              <td className="px-3 py-2">{t('common.drill.sum')}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{fmt.money(debit)}</td>
              <td className="px-3 py-2 text-right whitespace-nowrap tabular-nums">{fmt.money(credit)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      {source && (
        <p>
          <span className="text-ink-2">{t('common.drill.source')}: </span>
          {source.href ? (
            <Link to={source.href} onClick={onNavigate} className={cx(TOUCH, 'font-medium text-brand underline underline-offset-2')}>
              {tl(source.label)}
            </Link>
          ) : (
            tl(source.label)
          )}
        </p>
      )}
      {entry.hash && (
        <div className="text-xs text-ink-3">
          <p>
            {t('common.drill.hash')} <code className="font-mono break-all text-ink-2">{entry.hash}</code>
          </p>
          <p className="mt-1">{t('common.drill.hashHint')}</p>
        </div>
      )}
    </div>
  )
}

/** Mount once around the app: provides useDrill() and renders the drill-down drawer. */
export function DrillProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n()
  const [lines, setLines] = useState<{ title: string; query: GlQuery } | null>(null)
  const [entryId, setEntryId] = useState<number | null>(null)
  const value = useMemo<Drill>(
    () => ({
      openLines: (title, query) => {
        setEntryId(null)
        setLines({ title, query })
      },
      openEntry: setEntryId,
    }),
    [],
  )
  const close = () => {
    setLines(null)
    setEntryId(null)
  }
  return (
    <DrillContext value={value}>
      {children}
      <Drawer wide open={lines != null || entryId != null} onClose={close} title={entryId != null ? t('common.drill.entry') : lines?.title}>
        {entryId != null ? (
          <>
            {lines && (
              <Button variant="ghost" size="sm" icon={ArrowLeft} className="mb-3 -ml-2" onClick={() => setEntryId(null)}>
                {lines.title}
              </Button>
            )}
            <EntryView id={entryId} onNavigate={close} />
          </>
        ) : (
          lines && <LinesView query={lines.query} />
        )}
      </Drawer>
    </DrillContext>
  )
}
