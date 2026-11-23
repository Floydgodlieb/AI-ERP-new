import { useState } from 'react'
import { CircleCheck, CircleX, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react'
import type { AuditRow, IntegrityReport, Page } from '../../../server/routes/ledger'
import { Button, Card, ErrorState, Skeleton, Table, type Column } from '../../components/ui'
import { useDrill } from '../../features/drill'
import { useApiQuery } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { engineName } from '../../lib/engine'
import { auditDetail, localStamp } from './logic'
import { PAGE_SIZE, Pager } from './parts'

function AuditLog() {
  const { t } = useI18n()
  const fmt = useFmt()
  const { openEntry } = useDrill()
  const [offset, setOffset] = useState(0)
  const q = useApiQuery<Page<AuditRow>>('/ledger/audit', { limit: PAGE_SIZE, offset })
  // a known action or actor in words; one the dictionary does not know yet as the server names it
  const words = (key: string, raw: string) => {
    const s = t(key)
    return s === key ? raw : s
  }
  // 'ai:rules', 'ai:ollama:<model>': Helder with the engine in owner words
  const actor = (raw: string) => (raw.startsWith('ai:') ? `Helder (${engineName(raw.slice(3), t)})` : words(`books.actor.${raw}`, raw))
  const detail = (r: AuditRow) => auditDetail(r.detail, fmt, (k) => words(`books.auditKey.${k}`, '') || null)
  const when = (r: AuditRow) => {
    const { date, time } = localStamp(r.at)
    return `${fmt.date(date)} ${time}`
  }
  const columns: Column<AuditRow>[] = [
    { key: 'at', header: t('books.audit.at'), value: when, className: 'whitespace-nowrap tabular-nums' },
    { key: 'actor', header: t('books.audit.actor'), value: (r) => actor(r.actor) },
    { key: 'action', header: t('books.audit.action'), value: (r) => words(`books.audit.${r.action}`, r.action), className: 'min-w-40' },
    { key: 'entity', header: t('books.audit.number'), value: (r) => r.entity_id, align: 'right', className: 'tabular-nums' },
    { key: 'detail', header: t('books.audit.detail'), value: detail, cell: (r) => <span className="text-xs break-words text-ink-2">{detail(r)}</span>, className: 'min-w-56' },
  ]
  return (
    <Card flush title={t('books.audit.title')}>
      {q.isPending ? (
        <Skeleton className="m-3 h-48" />
      ) : q.isError ? (
        <div className="p-3">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : (
        <>
          <Table columns={columns} rows={q.data.rows} rowKey={(r) => r.id} csvName="logboek" onRowClick={(r) => r.entity === 'journal_entry' && r.entity_id != null && openEntry(r.entity_id)} />
          <Pager offset={offset} shown={q.data.rows.length} next={q.data.next_offset} onChange={setOffset} busy={q.isFetching} />
        </>
      )}
    </Card>
  )
}

/** Controle: every check on the books in plain words, the seal on the entries, and the log of who did what. */
export default function IntegrityTab() {
  const { t, tl } = useI18n()
  const { openEntry } = useDrill()
  const q = useApiQuery<IntegrityReport>('/ledger/integrity')
  const r = q.data
  return (
    <div className="space-y-4">
      {q.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        r && (
          <>
            <div className={cx('flex flex-wrap items-center gap-3 rounded-lg border p-4', r.ok ? 'border-ok/30 bg-ok-soft' : 'border-danger/30 bg-danger-soft')}>
              {r.ok ? <ShieldCheck className="size-6 shrink-0 text-ok" aria-hidden /> : <ShieldAlert className="size-6 shrink-0 text-danger" aria-hidden />}
              <p className="min-w-0 flex-1 text-base font-semibold">{tl(r.label)}</p>
              <Button size="sm" icon={RefreshCw} loading={q.isFetching} onClick={() => q.refetch()}>
                {t('books.integrity.again')}
              </Button>
            </div>
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <Card title={t('books.integrity.checks')} flush>
                <ul>
                  {r.checks.map((c) => (
                    <li key={c.key} className="flex items-start gap-2.5 border-b px-4 py-2 last:border-b-0">
                      {c.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <CircleX className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />}
                      <span className="min-w-0 flex-1">
                        {tl(c.label)}
                        {!c.ok && c.detail && <span className="block text-xs break-words text-danger">{c.detail}</span>}
                      </span>
                      <span className={cx('shrink-0 text-xs font-medium', c.ok ? 'text-ok' : 'text-danger')}>{t(c.ok ? 'books.integrity.ok' : 'books.integrity.failed')}</span>
                    </li>
                  ))}
                </ul>
              </Card>
              <Card title={t('books.chain.title')}>
                <p className="flex items-start gap-2 font-medium">
                  {r.chain.ok ? <CircleCheck className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <CircleX className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />}
                  {t(r.chain.ok ? 'books.chain.ok' : 'books.chain.broken', { n: r.chain.entries, broken: r.chain.broken.length })}
                </p>
                <p className="mt-2 text-xs text-ink-2">{t('common.drill.hashHint')}</p>
                {r.chain.broken.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {/* shortcut: the first 20 broken entries; a damaged chain is a restore-from-backup case, not a list to work through */}
                    {r.chain.broken.slice(0, 20).map((id) => (
                      <Button key={id} size="sm" onClick={() => openEntry(id)}>
                        {t('books.chain.open', { id })}
                      </Button>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </>
        )
      )}
      <AuditLog />
    </div>
  )
}
