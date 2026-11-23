import { useEffect, useMemo, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Check, Inbox, ListChecks, Pencil, Sparkles, Upload, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import type { DocumentView, ProposalView } from '../../../server/routes/ai'
import type { InvoiceProposalPayload } from '../../../shared/types'
import { Badge, Button, Card, CertaintyBadge, DropZone, EmptyState, ErrorState, IconButton, PageHeader, RejectDialog, Skeleton, Tabs, useToast } from '../../components/ui'
import { useUpload } from '../../features/dropzone'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { engineName } from '../../lib/engine'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { Checks, Draft, Source } from './Draft'
import { Editor } from './Editor'
import { ApproveAll, Documents, History, Queue, Reading } from './Lists'
import { LEVEL, afterDecision, canApprove, groupByKind, keyAction, neighbour, type KeyAction } from './logic'

const LINK = cx(TOUCH, 'font-medium text-brand underline underline-offset-2')
const LEGEND: [string, string][] = [['J / K', 'move'], ['Enter', 'approve'], ['E', 'edit'], ['X', 'reject'], ['Shift+A', 'all']]

interface DetailProps {
  p: ProposalView
  editing: boolean
  setEditing: (on: boolean) => void
  onApprove: (payload?: InvoiceProposalPayload) => void
  onReject: () => void
  approving: boolean
  rejecting: boolean
  error: unknown
}

/** One proposal: the source file next to the draft, every check in words, and the decision. */
function Detail({ p, editing, setEditing, onApprove, onReject, approving, rejecting, error }: DetailProps) {
  const { t, tl } = useI18n()
  const fmt = useFmt()
  const pending = p.status === 'pending'
  const ok = canApprove(p)
  const editable = pending && p.display?.type === 'invoice'
  return (
    <div className={cx('grid gap-4', p.document && 'xl:grid-cols-2')}>
      <div className="min-w-0 space-y-4">
        <Card title={<span className="break-words">{tl(p.title)}</span>} action={<CertaintyBadge level={LEVEL[p.certainty]} />}>
          {editing && p.display?.type === 'invoice' ? (
            <Editor p={p} display={p.display} busy={approving} error={error} onApprove={onApprove} onCancel={() => setEditing(false)} />
          ) : (
            <div className="space-y-4">
              <Draft p={p} />
              {pending ? (
                <>
                  {!ok && p.display && <p className="rounded-md bg-danger-soft px-3 py-2 text-danger">{tl(p.consequence)}</p>}
                  {error != null && <ErrorState error={error} />}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button icon={X} loading={rejecting} onClick={onReject}>
                      {t('inbox.reject')}
                    </Button>
                    {editable && (
                      <Button icon={Pencil} variant={ok ? 'secondary' : 'primary'} onClick={() => setEditing(true)}>
                        {t('common.edit')}
                      </Button>
                    )}
                    {/* the button is the consequence: what approving does, in the server's own sentence */}
                    {ok && (
                      <Button variant="primary" icon={Check} wrap loading={approving} onClick={() => onApprove()}>
                        {tl(p.consequence)}
                      </Button>
                    )}
                  </div>
                </>
              ) : (
                <p className="flex flex-wrap items-center gap-2 border-t pt-3">
                  <Badge tone={p.status === 'approved' ? 'ok' : 'neutral'}>{t(`inbox.status.${p.status}`)}</Badge>
                  <span className="text-ink-2">{fmt.date(p.decided_at)}</span>
                  {p.result?.href && (
                    <Link to={p.result.href} className={LINK}>{t('inbox.done.open', { what: tl(p.result.label) })}</Link>
                  )}
                </p>
              )}
            </div>
          )}
        </Card>
        <Card title={t('inbox.checks.title')} action={<Badge tone="brand" icon={Sparkles}>{t('common.drill.prepared', { engine: engineName(p.engine, t) })}</Badge>}>
          <Checks evidence={p.evidence} />
        </Card>
      </div>
      {/* after the draft in the page, so a phone shows the decision first; left of it on a wide screen */}
      {p.document && (
        <div className="min-w-0 xl:order-first">
          <Source doc={p.document} />
        </div>
      )}
    </div>
  )
}

export default function InboxPage() {
  const { t, tl } = useI18n()
  const toast = useToast()
  const client = useQueryClient()
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab')
  const tab = tabParam === 'documents' || tabParam === 'history' ? tabParam : 'todo'
  const param = Number(params.get('proposal')) || null
  const { upload, busy } = useUpload()
  const picker = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [allOpen, setAllOpen] = useState(false)
  const [done, setDone] = useState<ProposalView | null>(null)
  // rejecting is final and the proposal never comes back: the X key and the button ask first
  const [rejecting, setRejecting] = useState<ProposalView | null>(null)

  const pendingQ = useApiQuery<ProposalView[]>('/ai/proposals', { status: 'pending' })
  const pending = pendingQ.data ?? []
  const groups = useMemo(() => groupByKind(pendingQ.data ?? []), [pendingQ.data])
  const ids = groups.flatMap((g) => g.rows.map((p) => p.id))
  const inQueue = pending.find((p) => p.id === (param ?? ids[0]))
  // a link to a proposal that no longer waits (from the command bar, a document, a bank line)
  const other = useApiQuery<ProposalView>(`/ai/proposals/${param}`, undefined, { enabled: tab === 'todo' && param != null && pendingQ.isSuccess && !inQueue })
  const shown = inQueue ?? (param != null ? other.data : undefined)
  const sure = pending.filter((p) => p.certainty === 'sure' && canApprove(p)).length

  // documents: poll while one is being read; when the set being read changes, a proposal may have appeared
  const [poll, setPoll] = useState(false)
  const [watched, setWatched] = useState<number[]>([])
  const docs = useApiQuery<DocumentView[]>('/ai/documents', undefined, { refetchInterval: poll ? 2000 : undefined })
  const reading = (docs.data ?? []).filter((d) => d.status === 'new')
  const readingKey = reading.map((d) => d.id).join(',')
  const mounted = useRef(false)
  useEffect(() => {
    setPoll(readingKey !== '')
    if (readingKey) setWatched((w) => [...new Set([...w, ...readingKey.split(',').map(Number)])])
    if (mounted.current) {
      void client.invalidateQueries({ queryKey: ['/ai/proposals'] })
      void client.invalidateQueries({ queryKey: ['counts'] })
    }
    mounted.current = true
  }, [readingKey, client])
  const strip = (docs.data ?? []).filter((d) => d.status === 'new' || (watched.includes(d.id) && d.proposal_id == null))

  const approve = useApiMutation(({ id, payload }: { id: number; payload?: unknown }) => api.post<ProposalView>(`/ai/proposals/${id}/approve`, payload === undefined ? {} : { payload }))
  const reject = useApiMutation((id: number) => api.post<ProposalView>(`/ai/proposals/${id}/reject`))
  // a refusal often means the queue on screen is stale (already decided, bank line changed)
  const stale = () => void client.invalidateQueries({ queryKey: ['/ai/proposals'] })

  const go = (next: Record<string, string | number | null>) => {
    setEditing(false)
    approve.reset()
    reject.reset()
    setParams((prev) => {
      const out = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(next)) v == null ? out.delete(k) : out.set(k, String(v))
      return out
    }, { replace: true })
  }
  const select = (id: number | null) => go({ proposal: id, tab: null })

  const doApprove = (p: ProposalView, payload?: InvoiceProposalPayload) =>
    approve.mutate({ id: p.id, payload }, {
      onSuccess: (view) => {
        select(afterDecision(ids, p.id))
        setDone(view)
        toast(t('inbox.toast.approved'))
      },
      onError: stale,
    })
  const doReject = (p: ProposalView) =>
    reject.mutate(p.id, {
      onSuccess: () => {
        setRejecting(null)
        select(afterDecision(ids, p.id))
        setDone(null)
        toast(t('inbox.toast.rejected'), { tone: 'info' })
      },
      onError: stale,
    })

  const act = (a: KeyAction) => {
    if (a === 'approveAll') return setAllOpen(true)
    if (a === 'next' || a === 'prev') return select(neighbour(ids, inQueue?.id ?? null, a === 'next' ? 1 : -1))
    if (!inQueue || approve.isPending || reject.isPending) return
    if (a === 'approve' && canApprove(inQueue)) doApprove(inQueue)
    if (a === 'edit' && inQueue.display?.type === 'invoice') setEditing(true)
    if (a === 'reject') setRejecting(inQueue)
  }
  // the listener is attached once; it reads what the latest render knows
  const keys = useRef({ active: false, chosen: false, act })
  keys.current = { active: tab === 'todo' && !editing, chosen: param != null, act }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // an open dialog (command bar, drill-down, "approve all") owns the keyboard
      if (!keys.current.active || document.querySelector('dialog[open]')) return
      const el = e.target as HTMLElement | null
      // Enter on a queue row that is not the one on screen selects it (the button's own click) instead of approving another
      if (e.key === 'Enter' && el?.dataset?.queue !== undefined && el.getAttribute('aria-current') !== 'true') return
      const a = keyAction(e, el, keys.current.chosen)
      if (!a) return
      e.preventDefault()
      keys.current.act(a)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <>
      <PageHeader
        title={t('inbox.title')}
        subtitle={pendingQ.isSuccess ? t(pending.length === 1 ? 'inbox.subtitle1' : 'inbox.subtitle', { n: pending.length }) : undefined}
        actions={
          <>
            <input
              ref={picker}
              type="file"
              multiple
              className="sr-only"
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                upload([...(e.target.files ?? [])])
                e.target.value = '' // so picking the same file again fires a change
              }}
            />
            <Button icon={Upload} loading={busy} onClick={() => picker.current?.click()}>
              {t('inbox.upload')}
            </Button>
            {sure > 0 && (
              <Button variant="primary" icon={ListChecks} onClick={() => setAllOpen(true)}>
                {t('inbox.all.button', { n: sure })}
              </Button>
            )}
          </>
        }
      >
        <Tabs
          tabs={[
            { id: 'todo', label: t('inbox.tab.todo'), count: pending.length },
            { id: 'documents', label: t('inbox.tab.documents'), count: reading.length },
            { id: 'history', label: t('inbox.tab.history') },
          ]}
          active={tab}
          onChange={(id) => go({ tab: id === 'todo' ? null : id, proposal: null })}
        />
      </PageHeader>

      {done && tab === 'todo' && (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-ok/30 bg-ok-soft py-1 pr-1 pl-3">
          <p className="min-w-0 flex-1 py-1.5">
            <span className="font-medium">{t('inbox.done.title', { title: tl(done.title).replace(/\.$/, '') /* "… B.V." already ends the sentence */ })}</span>{' '}
            {(done.kind === 'bill' || done.kind === 'invoice') && t('inbox.done.draft')}{' '}
            {done.result?.href && (
              <Link to={done.result.href} className={LINK}>{t('inbox.done.open', { what: tl(done.result.label) })}</Link>
            )}
          </p>
          <IconButton size="sm" icon={X} label={t('common.close')} onClick={() => setDone(null)} />
        </div>
      )}

      {tab === 'todo' && (
        <>
          <Reading docs={strip} />
          {pendingQ.isPending ? (
            <Skeleton className="h-64 w-full" />
          ) : pendingQ.isError ? (
            <ErrorState error={pendingQ.error} onRetry={() => pendingQ.refetch()} />
          ) : !shown && pending.length === 0 && !(param != null && (other.isPending || other.isError)) ? (
            <Card>
              <EmptyState icon={Inbox} title={t('inbox.empty.title')} text={t('inbox.empty.text')} />
              <DropZone onFiles={upload} busy={busy} />
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[21rem_minmax(0,1fr)]">
              {/* a phone shows the queue or one proposal; a wide screen shows both */}
              <div className={cx('min-w-0', param != null && 'hidden md:block')}>
                {pending.length > 0 ? <Queue groups={groups} selected={shown?.id ?? null} onSelect={select} /> : <Card><EmptyState icon={Inbox} title={t('inbox.empty.title')} /></Card>}
                <dl className="mt-3 hidden flex-wrap gap-x-4 gap-y-1 text-xs text-ink-3 md:flex" aria-label={t('inbox.keys.title')}>
                  {LEGEND.map(([key, what]) => (
                    <div key={what} className="flex items-center gap-1.5">
                      <dt><kbd className="rounded-sm border bg-surface px-1.5 font-sans">{key}</kbd></dt>
                      <dd>{t(`inbox.keys.${what}`)}</dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className={cx('min-w-0', param == null && 'hidden md:block')}>
                <Button variant="ghost" size="sm" icon={ArrowLeft} className="mb-2 -ml-2 md:hidden" onClick={() => select(null)}>
                  {t('inbox.backToQueue')}
                </Button>
                {shown ? (
                  // keyed: another proposal starts with a fresh editor
                  <Detail
                    key={shown.id}
                    p={shown}
                    editing={editing}
                    setEditing={setEditing}
                    onApprove={(payload) => doApprove(shown, payload)}
                    onReject={() => setRejecting(shown)}
                    approving={approve.isPending}
                    rejecting={reject.isPending}
                    error={approve.error}
                  />
                ) : other.isError ? (
                  <ErrorState error={other.error} onRetry={() => other.refetch()} />
                ) : (
                  <Skeleton className="h-64 w-full" />
                )}
              </div>
            </div>
          )}
        </>
      )}

      {tab === 'documents' && (
        <div className="space-y-4">
          <DropZone onFiles={upload} busy={busy} title={t('inbox.doc.dropTitle')} hint={t('inbox.doc.dropHint')} />
          {docs.isPending ? <Skeleton className="h-64 w-full" /> : docs.isError ? <ErrorState error={docs.error} onRetry={() => docs.refetch()} /> : <Documents docs={docs.data} onOpen={select} />}
        </div>
      )}

      {tab === 'history' && <History />}

      <RejectDialog
        what={rejecting && tl(rejecting.title)}
        busy={reject.isPending}
        error={reject.error}
        onClose={() => {
          setRejecting(null)
          reject.reset()
        }}
        onConfirm={() => rejecting && doReject(rejecting)}
      />
      <ApproveAll open={allOpen} onClose={() => setAllOpen(false)} pending={pending} />
    </>
  )
}
