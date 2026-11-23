// The parts of the inbox around the proposal itself: the queue, the documents, the history and "approve all certain".
import { useState } from 'react'
import { Download, LoaderCircle } from 'lucide-react'
import { Link } from 'react-router-dom'
import type { ApproveAllResult, DocumentView, ProposalView } from '../../../server/routes/ai'
import type { ProposalKind } from '../../../shared/types'
import { Badge, Button, Card, CertaintyBadge, ConfirmStep, Dialog, Drawer, ErrorState, Skeleton, Table, downloadCsv, toCsv, useToast, type Column, type Issue, type Tone } from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { engineName } from '../../lib/engine'
import { useFmt } from '../../lib/format'
import { translate, useI18n } from '../../lib/i18n'
import { Checks, Draft } from './Draft'
import { LEVEL, POSTS_AT_ONCE, canApprove, reasonChips, type Group } from './logic'

const LINK = cx(TOUCH, 'font-medium text-brand underline underline-offset-2')
const STATUS_TONE: Record<ProposalView['status'], Tone> = { pending: 'info', approved: 'ok', rejected: 'neutral', superseded: 'neutral' }

function useColumns(): Column<ProposalView>[] {
  const { t, tl } = useI18n()
  return [
    { key: 'title', header: t('inbox.col.title'), value: (p) => tl(p.title), className: 'min-w-48' },
    { key: 'kind', header: t('inbox.col.kind'), value: (p) => t(`inbox.kind.${p.kind}`) },
    { key: 'certainty', header: t('inbox.col.certainty'), value: (p) => t(`common.certainty.${LEVEL[p.certainty]}`), cell: (p) => <CertaintyBadge level={LEVEL[p.certainty]} /> },
    { key: 'status', header: t('inbox.col.status'), value: (p) => t(`inbox.status.${p.status}`), cell: (p) => <Badge tone={STATUS_TONE[p.status]}>{t(`inbox.status.${p.status}`)}</Badge> },
    { key: 'created', header: t('inbox.col.created'), value: (p) => p.created_at, format: 'date' },
    { key: 'decided', header: t('inbox.col.decided'), value: (p) => p.decided_at, format: 'date' },
    { key: 'engine', header: t('inbox.col.engine'), value: (p) => engineName(p.engine, t) },
    {
      key: 'result',
      header: t('inbox.col.result'),
      value: (p) => (p.result ? tl(p.result.label) : null),
      cell: (p) =>
        p.result?.href ? (
          <Link to={p.result.href} onClick={(e) => e.stopPropagation()} className={LINK}>{tl(p.result.label)}</Link>
        ) : (
          p.result && tl(p.result.label)
        ),
    },
  ]
}

/** The waiting proposals, grouped by kind. Rows are buttons: a tap selects, J/K walks them. */
export function Queue({ groups, selected, onSelect }: { groups: Group[]; selected: number | null; onSelect: (id: number) => void }) {
  const { t, tl, lang } = useI18n()
  const columns = useColumns()
  const all = groups.flatMap((g) => g.rows)
  return (
    <Card
      flush
      title={t('inbox.queue.title', { n: all.length })}
      action={
        <Button size="sm" variant="ghost" icon={Download} onClick={() => downloadCsv('inbox', toCsv(columns, all, lang))}>
          {t('common.exportCsv')}
        </Button>
      }
      className="md:sticky md:top-0 md:flex md:max-h-[calc(100dvh-6rem)] md:flex-col md:[&>div]:min-h-0 md:[&>div]:overflow-y-auto"
    >
      {groups.map((g) => (
        <section key={g.kind}>
          <h3 className="flex justify-between bg-sunken px-3 py-1.5 text-xs font-semibold text-ink-2">
            {t(`inbox.kind.${g.kind}`)}
            <span className="tabular-nums">{g.rows.length}</span>
          </h3>
          <ul>
            {g.rows.map((p) => {
              const chips = reasonChips(p.evidence)
              const passed = p.evidence.filter((e) => e.kind === 'check_ok').length
              return (
                <li key={p.id} className="border-b last:border-b-0">
                  <button
                    type="button"
                    data-queue=""
                    aria-current={p.id === selected}
                    ref={p.id === selected ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                    onClick={() => onSelect(p.id)}
                    className={cx('block min-h-11 w-full px-3 py-2 text-left hover:bg-sunken', p.id === selected && 'bg-brand-soft hover:bg-brand-soft')}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="min-w-0 font-medium break-words">{tl(p.title)}</span>
                      <CertaintyBadge level={LEVEL[p.certainty]} />
                    </span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      {chips.slice(0, 2).map((e, i) => (
                        <Badge key={i} tone={e.kind === 'check_failed' ? 'danger' : 'warn'}>
                          <span className="text-left whitespace-normal">{tl(e.text)}</span>
                        </Badge>
                      ))}
                      {chips.length > 2 && <Badge>+{chips.length - 2}</Badge>}
                      {chips.length === 0 && passed > 0 && <span className="text-xs text-ink-3">{t(passed === 1 ? 'inbox.queue.passed1' : 'inbox.queue.passed', { n: passed })}</span>}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </Card>
  )
}

/** Documents on their way to a proposal, and the ones from this visit that ended without one, with the reason. */
export function Reading({ docs }: { docs: DocumentView[] }) {
  const { tl } = useI18n()
  if (docs.length === 0) return null
  return (
    <ul className="mb-4 space-y-1 rounded-lg border bg-surface p-3" aria-live="polite">
      {docs.map((d) => (
        <li key={d.id} className="flex items-start gap-2">
          {d.status === 'new' && <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-brand motion-reduce:animate-none" aria-hidden />}
          <span className="min-w-0 break-words">
            <span className="font-medium">{d.filename}</span>
            <span className={d.status === 'failed' ? 'text-danger' : 'text-ink-2'}> — {tl(d.status === 'new' ? d.progress.text : d.note ?? d.progress.text)}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Every file that was dropped in: where it is, why it gave no proposal, and the proposal it did give. */
export function Documents({ docs, onOpen }: { docs: DocumentView[]; onOpen: (proposalId: number) => void }) {
  const { t, tl } = useI18n()
  const columns: Column<DocumentView>[] = [
    {
      key: 'file',
      header: t('inbox.col.file'),
      value: (d) => d.filename,
      cell: (d) => (
        <a href={`/api/ai/documents/${d.id}/file`} target="_blank" rel="noreferrer" className={LINK}>{d.filename}</a>
      ),
    },
    { key: 'received', header: t('inbox.col.received'), value: (d) => d.received_at, format: 'date' },
    {
      key: 'status',
      header: t('inbox.col.status'),
      value: (d) => tl(d.progress.text),
      cell: (d) => <Badge tone={d.status === 'failed' ? 'danger' : d.status === 'new' ? 'info' : d.proposal_id ? 'ok' : 'neutral'} icon={d.status === 'new' ? LoaderCircle : undefined}>{tl(d.progress.text)}</Badge>,
    },
    { key: 'note', header: t('inbox.col.note'), value: (d) => tl(d.note), className: 'min-w-56' },
    {
      key: 'proposal',
      header: t('inbox.col.proposal'),
      value: (d) => d.proposal_id,
      cell: (d) =>
        d.proposal_id != null && (
          <button type="button" className={LINK} onClick={() => onOpen(d.proposal_id!)}>{t('inbox.doc.toProposal')}</button>
        ),
    },
  ]
  return (
    <Card flush>
      <Table columns={columns} rows={docs} rowKey={(d) => d.id} csvName="inbox-documenten" empty={t('inbox.doc.empty')} />
    </Card>
  )
}

/** Decided proposals, newest first; a row opens what was proposed and what was checked. */
export function History() {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const columns = useColumns()
  // shortcut: the server returns the newest 500 of every status in one list; page it when the API does
  const q = useApiQuery<ProposalView[]>('/ai/proposals')
  const [open, setOpen] = useState<ProposalView | null>(null)
  if (q.isPending) return <Skeleton className="h-64 w-full" />
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <>
      <Card flush>
        <Table columns={columns} rows={q.data.filter((p) => p.status !== 'pending')} rowKey={(p) => p.id} onRowClick={setOpen} csvName="inbox-geschiedenis" empty={t('inbox.history.empty')} />
      </Card>
      <Drawer wide open={open != null} onClose={() => setOpen(null)} title={open ? tl(open.title) : ''}>
        {open && (
          <div className="space-y-4">
            <p className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[open.status]}>{t(`inbox.status.${open.status}`)}</Badge>
              <CertaintyBadge level={LEVEL[open.certainty]} />
              <span className="text-ink-2">{fmt.date(open.decided_at)}</span>
              {open.result?.href && (
                <Link to={open.result.href} className={LINK}>{t('inbox.done.open', { what: tl(open.result.label) })}</Link>
              )}
            </p>
            <Draft p={open} />
            <Checks evidence={open.evidence} />
          </div>
        )}
      </Drawer>
    </>
  )
}

/** "Alles wat zeker is goedkeuren": says per kind what will happen, asks for a tick when something is booked at once. */
export function ApproveAll({ open, onClose, pending }: { open: boolean; onClose: () => void; pending: ProposalView[] }) {
  const { t, tl } = useI18n()
  const toast = useToast()
  const sure = pending.filter((p) => p.certainty === 'sure' && canApprove(p))
  const kinds = [...new Set(sure.map((p) => p.kind))]
  const count = (kind: ProposalKind) => sure.filter((p) => p.kind === kind).length
  const [failed, setFailed] = useState<ApproveAllResult['skipped']>([])
  // one call per kind, as the API asks: a kind that appears while the dialog is open is not approved unseen
  const run = useApiMutation(async (todo: ProposalKind[]) => {
    const out: ApproveAllResult = { approved: [], skipped: [] }
    for (const kind of todo) {
      const r = await api.post<ApproveAllResult>('/ai/proposals/approve-all', { kind })
      out.approved.push(...r.approved)
      out.skipped.push(...r.skipped)
    }
    return out
  })
  const close = () => {
    setFailed([])
    run.reset()
    onClose()
  }
  const issues: Issue[] = kinds
    .filter((k) => POSTS_AT_ONCE.includes(k))
    .map((k) => ({ severity: 'warning', code: k, text: { nl: translate('nl', `inbox.all.posts.${k}`, { n: count(k) }), en: translate('en', `inbox.all.posts.${k}`, { n: count(k) }) } }))
  return (
    <Dialog open={open} onClose={close} title={t('inbox.all.title')}>
      {failed.length > 0 ? (
        <div className="space-y-3">
          <p>{t('inbox.all.failed')}</p>
          <ul className="space-y-1.5">
            {failed.map((f) => (
              <li key={f.id} className="rounded-md bg-warn-soft px-2.5 py-1.5">
                <span className="font-medium">{tl(f.title)}</span>: {tl(f.reason)}
              </li>
            ))}
          </ul>
          <div className="flex justify-end">
            <Button onClick={close}>{t('common.close')}</Button>
          </div>
        </div>
      ) : sure.length === 0 ? (
        <p className="text-ink-2">{t('inbox.all.none')}</p>
      ) : (
        <ConfirmStep
          summary={
            <ul className="space-y-1">
              {kinds.map((k) => (
                <li key={k} className="flex justify-between gap-4">
                  <span>{t(`inbox.kind.${k}`)}</span>
                  <span className="text-ink-2 tabular-nums">{t(`inbox.all.effect.${POSTS_AT_ONCE.includes(k) ? 'post' : 'draft'}`, { n: count(k) })}</span>
                </li>
              ))}
            </ul>
          }
          issues={issues}
          confirmLabel={t(sure.length === 1 ? 'inbox.all.confirm1' : 'inbox.all.confirm', { n: sure.length })}
          busy={run.isPending}
          error={run.error ?? undefined}
          onCancel={close}
          onConfirm={() =>
            run.mutate(kinds, {
              onSuccess: (out) => {
                const ids = new Set(sure.map((p) => p.id))
                const mine = out.skipped.filter((s) => ids.has(s.id)) // the rest was never certain: no news
                if (mine.length) setFailed(mine)
                else close()
                toast(t(out.approved.length === 1 ? 'inbox.all.done1' : 'inbox.all.done', { n: out.approved.length }), { tone: out.approved.length ? 'ok' : 'info' })
              },
            })
          }
        />
      )}
    </Dialog>
  )
}
