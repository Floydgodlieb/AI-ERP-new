import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, CircleCheck, Download, Info, Landmark, Search, TriangleExclamationPoint, X } from 'lucide-react'
import { Link, useSearchParams } from 'react-router-dom'
import type { BankMatchResult } from '../../../server/ai/bankmatch'
import type { ProposalView } from '../../../server/routes/ai'
import type { BankAccountRow, BankImportResult, BankTxList, BankTxRow } from '../../../server/routes/bank'
import type { L10n } from '../../../shared/types'
import {
  AutoBadge, Badge, Button, Card, CertaintyBadge, DateInput, DropZone, EmptyState, ErrorState, IconButton, KpiTile, PageHeader, RejectDialog, Segmented, Skeleton,
  TextInput, WhyPopover, downloadCsv, toCsv, useToast, type Certainty,
} from '../../components/ui'
import type { DataColumn } from '../../components/ui/tableData'
import { Drillable, useDrill } from '../../features/drill'
import { api, errorMessage, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { LineDialog } from './LineDialog'
import { keyAction, type KeyAction } from './logic'

const STATUSES = ['open', 'reconciled', 'all'] as const
type Status = (typeof STATUSES)[number]
const PAGE = 50
const CERTAINTY: Record<ProposalView['certainty'], Certainty> = { sure: 'zeker', check: 'controleer', unsure: 'onzeker' }
const EVIDENCE = {
  check_ok: { icon: CircleCheck, color: 'text-ok' },
  check_failed: { icon: TriangleExclamationPoint, color: 'text-warn' },
  warning: { icon: TriangleExclamationPoint, color: 'text-warn' },
  info: { icon: Info, color: 'text-ink-3' },
}

export default function BankPage() {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const { openEntry } = useDrill()
  const [params, setParams] = useSearchParams()
  const status: Status = STATUSES.find((s) => s === params.get('status')) ?? 'open'
  const txId = Number(params.get('tx')) || null
  const setParam = (key: string, value: string | null) =>
    setParams((old) => {
      const next = new URLSearchParams(old)
      if (value == null) next.delete(key)
      else next.set(key, value)
      return next
    }, { replace: true })

  const [accountId, setAccountId] = useState<number | null>(null)
  const [filter, setFilter] = useState<{ text: string; from: string | null; to: string | null }>({ text: '', from: null, to: null })
  const [offset, setOffset] = useState(0)
  const [selected, setSelected] = useState(0)
  const [warnings, setWarnings] = useState<L10n[]>([])
  // rejecting is final and the matcher never proposes the line again: the X key and the button ask first
  const [rejecting, setRejecting] = useState<BankTxRow | null>(null)
  const restart = () => {
    setOffset(0)
    setSelected(0)
  }

  const accounts = useApiQuery<BankAccountRow[]>('/bank/accounts')
  const account = accounts.data?.find((a) => a.id === accountId) ?? accounts.data?.[0]
  const scope = { bank_account_id: account?.id }
  // the tiles count the whole account, whatever is searched for below
  const totals = useApiQuery<BankTxList>('/bank/transactions', { ...scope, limit: 1 }, { enabled: !!account }).data?.header
  const query = { ...scope, status, ...filter }
  const list = useApiQuery<BankTxList>('/bank/transactions', { ...query, limit: PAGE, offset }, { enabled: !!account })
  // keep showing the last page while the next filter loads, so typing in the search box does not blank the list
  const last = useRef<BankTxList>(undefined)
  if (list.data) last.current = list.data
  const data = list.data ?? last.current
  const rows = data?.rows ?? []
  const pending = useApiQuery<ProposalView[]>('/ai/proposals', { status: 'pending', kind: 'bank_match' })
  const approved = useApiQuery<ProposalView[]>('/ai/proposals', { status: 'approved', kind: 'bank_match' }, { enabled: status !== 'open' })
  const proposalOf = (row: BankTxRow) => pending.data?.find((p) => p.id === row.proposal_id)
  // the matcher marks what it booked on its own with an evidence line on the field 'auto'
  const autoBooked = new Set(approved.data?.filter((p) => p.evidence.some((e) => e.field === 'auto')).map((p) => p.bank_tx_id))

  const fail = (e: unknown) => toast(tl(errorMessage(e)), { tone: 'danger' })
  const matchText = (m: BankMatchResult) => t('bank.match.done', { proposals: m.proposals, auto: m.auto_booked, unmatched: m.unmatched })
  const importFile = useApiMutation((file: File) => {
    const form = new FormData()
    form.append('file', file)
    if (account) form.append('bank_account_id', String(account.id)) // only used when the file does not name its own account
    return api.upload<BankImportResult>('/bank/import', form)
  })
  const match = useApiMutation(() => api.post<BankMatchResult>('/bank/match'))
  const approve = useApiMutation((row: BankTxRow) => api.post<ProposalView>(`/ai/proposals/${row.proposal_id}/approve`))
  const reject = useApiMutation((row: BankTxRow) => api.post<ProposalView>(`/ai/proposals/${row.proposal_id}/reject`))
  const busy = approve.isPending || reject.isPending

  const current = Math.min(selected, rows.length - 1)
  const act = (action: KeyAction, row: BankTxRow | undefined) => {
    if (action === 'next' || action === 'prev') {
      const n = action === 'next' ? Math.min(current + 1, rows.length - 1) : Math.max(current - 1, 0)
      setSelected(n)
      // J/K is choosing a line: the focus goes with it, so Enter then acts on the line the owner moved to
      if (rows[n]) document.getElementById(`bank-line-${rows[n].id}`)?.focus()
      return
    }
    if (!row || busy) return
    if (action === 'explain') return setParam('tx', String(row.id))
    if (action === 'approve')
      // undoing writes a reversal entry: the toast opens the line, where "Ongedaan maken" asks before it does
      return approve.mutate(row, { onSuccess: () => toast(t('bank.approved'), { undo: () => setParam('tx', String(row.id)) }), onError: fail })
    setRejecting(row)
  }

  // re-subscribed on every render so the handler always sees the current rows and selection
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('dialog[open]')) return
      const el = e.target as HTMLElement
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || el.isContentEditable
      const action = keyAction(e, rows[current], { typing, onButton: ['BUTTON', 'A', 'LABEL'].includes(el.tagName), elsewhere: el.closest('[id^="bank-line-"]')?.id !== `bank-line-${rows[current]?.id}` })
      if (!action) return
      e.preventDefault()
      act(action, rows[current])
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const currentId = rows[current]?.id
  useEffect(() => {
    if (currentId != null) document.getElementById(`bank-line-${currentId}`)?.scrollIntoView({ block: 'nearest' })
  }, [currentId])

  const csvColumns: DataColumn<BankTxRow>[] = [
    { key: 'date', header: t('bank.col.date'), value: (r) => r.date, format: 'date' },
    { key: 'name', header: t('bank.col.counterparty'), value: (r) => r.counterparty_name },
    { key: 'iban', header: t('bank.col.iban'), value: (r) => r.counterparty_iban },
    { key: 'description', header: t('bank.col.description'), value: (r) => r.description },
    { key: 'amount', header: t('bank.col.amount'), value: (r) => r.amount_cents, format: 'money' },
    { key: 'status', header: t('bank.col.status'), value: (r) => t(`bank.filter.${r.status}`) },
    { key: 'invoices', header: t('bank.col.invoices'), value: (r) => r.invoice_numbers.join(' ') },
  ]
  // shortcut: exports the first 500 lines of the current filter (the API's largest page); loop over next_offset when accounts outgrow that
  const exportCsv = () =>
    api.get<BankTxList>('/bank/transactions', { ...query, limit: 500 }).then((all) => downloadCsv(t('bank.csvName'), toCsv(csvColumns, all.rows, lang)), fail)

  if (!account)
    return (
      <>
        <PageHeader title={t('bank.title')} />
        {accounts.isPending ? <Skeleton className="h-64 w-full" /> : accounts.isError ? <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} /> : (
        <Card>
          <EmptyState icon={Landmark} title={t('bank.noAccount.title')} text={t('bank.noAccount.text')} action={<Link to="/settings" className={cx(TOUCH, 'font-medium text-brand underline underline-offset-2')}>{t('bank.noAccount.action')}</Link>} />
        </Card>
        )}
      </>
    )

  const header = data?.header
  const openSum = totals ? totals.open_in_cents - totals.open_out_cents : 0
  const shownTotal = header ? (status === 'open' ? header.open : status === 'reconciled' ? header.matched : header.total) : 0
  const filtered = !!(filter.text || filter.from || filter.to)

  return (
    <>
      <PageHeader
        title={t('bank.title')}
        subtitle={<span className="tabular-nums">{account.name} · {account.iban}</span>}
        actions={
          <Button icon={Search} title={t('bank.match.hint')} loading={match.isPending} onClick={() => match.mutate(undefined, { onSuccess: (m) => toast(matchText(m)), onError: fail })}>
            {t('bank.match.run')}
          </Button>
        }
      >
        {accounts.data && accounts.data.length > 1 && (
          <Segmented
            label={t('bank.account')}
            options={accounts.data.map((a) => ({ value: String(a.id), label: a.name, count: a.open_count }))}
            value={String(account.id)}
            onChange={(id) => {
              setAccountId(Number(id))
              restart()
            }}
          />
        )}
      </PageHeader>

      <div className="mb-4 grid grid-cols-2 gap-3 xl:grid-cols-5">
        <KpiTile label={t('bank.balance')} value={<Drillable query={{ account_id: account.account_id }} title={t('bank.balanceDrill', { name: account.name })}>{fmt.money(account.balance_cents)}</Drillable>}>
          <p className="text-xs text-ink-3">{account.last_line_date ? t('bank.lastLine', { date: fmt.date(account.last_line_date) }) : t('bank.noLines')}</p>
          {/* only processed lines are in the books: this is what the bank's own balance is ahead or behind by */}
          {!!totals?.open && <p className="text-xs text-ink-2 tabular-nums">{t('bank.toProcess', { n: totals.open, amount: openSum > 0 ? `+${fmt.money(openSum)}` : fmt.money(openSum) })}</p>}
        </KpiTile>
        <KpiTile label={t('bank.matched')} value={totals ? t('bank.matchedValue', { matched: totals.matched, total: totals.total }) : '—'}>
          {totals && (
            <WhyPopover
              formula={t('bank.matched.formula')}
              terms={[
                { label: t('bank.matched.total'), value: String(totals.total) },
                { label: t('bank.matched.open'), value: String(totals.open), op: '−' },
                { label: t('bank.matched'), value: String(totals.matched), op: '=' },
              ]}
            />
          )}
        </KpiTile>
        <KpiTile label={t('bank.openIn')} value={totals ? fmt.money(totals.open_in_cents) : '—'} />
        <KpiTile label={t('bank.openOut')} value={totals ? fmt.money(totals.open_out_cents) : '—'} />
        <div className="col-span-2 grid xl:col-span-1">
          <DropZone
            multiple={false}
            accept=".xml,.csv,.txt"
            busy={importFile.isPending}
            title={t('bank.import.title')}
            hint={t('bank.import.hint')}
            onFiles={([file]) =>
              importFile.mutate(file, {
                onSuccess: (r) => {
                  toast(`${t('bank.import.done', { inserted: r.inserted, duplicates: r.duplicates })}${r.match ? ` ${matchText(r.match)}` : ''}`)
                  setWarnings(r.warnings)
                },
                onError: fail,
              })
            }
          />
        </div>
      </div>

      {warnings.length > 0 && (
        <div role="status" className="mb-4 flex items-start gap-3 rounded-lg border border-warn/30 bg-warn-soft p-3">
          <TriangleExclamationPoint className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="font-medium text-warn">{t('bank.import.warnings')}</p>
            <ul>
              {warnings.map((w, i) => (
                <li key={i}>{tl(w)}</li>
              ))}
            </ul>
          </div>
          <IconButton size="sm" icon={X} label={t('common.close')} onClick={() => setWarnings([])} />
        </div>
      )}

      <Card flush>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <Segmented
            label={t('bank.filter.label')}
            options={STATUSES.map((s) => ({ value: s, label: t(`bank.filter.${s}`), count: header && (s === 'open' ? header.open : s === 'reconciled' ? header.matched : header.total) }))}
            value={status}
            onChange={(s) => {
              setParam('status', s)
              restart()
            }}
          />
          <TextInput
            type="search"
            className="md:w-80"
            value={filter.text}
            placeholder={t('bank.search')}
            aria-label={t('bank.search')}
            onChange={(e) => {
              setFilter({ ...filter, text: e.target.value })
              restart()
            }}
          />
          <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto">
            <DateInput className="md:w-40" aria-label={t('bank.from')} title={t('bank.from')} value={filter.from} onChange={(from) => (setFilter({ ...filter, from }), restart())} />
            <DateInput className="md:w-40" aria-label={t('bank.to')} title={t('bank.to')} value={filter.to} onChange={(to) => (setFilter({ ...filter, to }), restart())} />
          </div>
          <Button size="sm" variant="ghost" icon={Download} className="ml-auto" disabled={rows.length === 0} onClick={exportCsv}>
            {t('common.exportCsv')}
          </Button>
        </div>

        {list.isError ? (
          <div className="p-3">
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          </div>
        ) : !data ? (
          <div className="space-y-2 p-3">
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
            <Skeleton className="h-14 w-full" />
          </div>
        ) : rows.length === 0 ? (
          filtered ? (
            <EmptyState icon={Search} title={t('bank.empty.filtered')} />
          ) : data.header.total === 0 ? (
            <EmptyState icon={Landmark} title={t('bank.empty.none.title')} text={t('bank.empty.none.text')} />
          ) : status === 'open' ? (
            <EmptyState icon={CircleCheck} title={t('bank.empty.open.title')} text={t('bank.empty.open.text')} action={<Button onClick={() => setParam('status', 'all')}>{t('bank.empty.open.action')}</Button>} />
          ) : (
            <EmptyState title={t('common.empty')} />
          )
        ) : (
          <ul>
            {rows.map((row, i) => {
              const p = proposalOf(row)
              const suggested = row.status === 'open' && row.proposal_id != null
              return (
                <li
                  key={row.id}
                  id={`bank-line-${row.id}`}
                  aria-current={i === current || undefined}
                  tabIndex={0}
                  onFocus={() => setSelected(i)}
                  onClick={() => setSelected(i)}
                  className={cx(
                    'grid gap-x-4 gap-y-1.5 border-b border-l-2 px-3 py-2.5 last:border-b-0 xl:grid-cols-[6.5rem_minmax(0,1fr)_minmax(0,1.6fr)_7.5rem_16rem] xl:items-start',
                    i === current ? 'border-l-brand bg-brand-soft/40' : 'border-l-transparent',
                  )}
                >
                  {/* one line on a phone, the first and fourth column on desktop */}
                  <div className="flex items-baseline justify-between gap-3 xl:contents">
                    <span className="whitespace-nowrap text-ink-2 tabular-nums xl:order-1">{fmt.date(row.date)}</span>
                    <span className={cx('text-right font-semibold whitespace-nowrap tabular-nums xl:order-4', row.amount_cents > 0 && 'text-ok')}>
                      {row.journal_entry_id != null ? (
                        <button
                          type="button"
                          title={t('common.drill.entry')}
                          className={cx(TOUCH, 'underline decoration-line-strong decoration-dotted underline-offset-4 hover:decoration-brand')}
                          onClick={() => openEntry(row.journal_entry_id!)}
                        >
                          {fmt.money(row.amount_cents)}
                        </button>
                      ) : (
                        fmt.money(row.amount_cents)
                      )}
                    </span>
                  </div>
                  <div className="min-w-0 xl:order-2">
                    <p className="truncate font-medium">{row.counterparty_name ?? row.description}</p>
                    {row.counterparty_name && <p className="line-clamp-2 text-xs break-words text-ink-2">{row.description}</p>}
                  </div>
                  <div className="min-w-0 space-y-1 xl:order-3">
                    {row.status === 'reconciled' ? (
                      <p className="flex flex-wrap items-center gap-2 text-ink-2">
                        {row.invoice_numbers.length ? t('bank.booked.invoices', { numbers: row.invoice_numbers.join(', ') }) : t('bank.booked.account')}
                        {autoBooked.has(row.id) && <AutoBadge />}
                        {!!row.manual && <Badge title={t('bank.manualHint')}>{t('bank.manual')}</Badge>}
                      </p>
                    ) : !suggested ? (
                      <p className="text-ink-2">{t('bank.none')}</p>
                    ) : !p ? (
                      pending.isPending && <Skeleton className="h-10 w-full" />
                    ) : (
                      <>
                        <p className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{tl(p.title)}</span>
                          <CertaintyBadge level={CERTAINTY[p.certainty]} />
                        </p>
                        <ul className="text-xs text-ink-2">
                          {p.evidence.map((e, n) => {
                            const { icon: Icon, color } = EVIDENCE[e.kind]
                            return (
                              <li key={n} className="flex items-start gap-1">
                                <Icon className={cx('mt-0.5 size-3.5 shrink-0', color)} aria-hidden />
                                {tl(e.text)}
                              </li>
                            )
                          })}
                        </ul>
                      </>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2 xl:order-5 xl:justify-end">
                    {row.status === 'reconciled' ? (
                      <Button size="sm" variant="ghost" onClick={() => act('explain', row)}>
                        {t('bank.view')}
                      </Button>
                    ) : suggested ? (
                      <>
                        <Button size="sm" variant="primary" icon={Check} title={tl(p?.consequence)} loading={approve.isPending && approve.variables?.id === row.id} disabled={busy} onClick={() => act('approve', row)}>
                          {t('common.approve')}
                        </Button>
                        <Button size="sm" variant="ghost" loading={reject.isPending && reject.variables?.id === row.id} disabled={busy} onClick={() => act('reject', row)}>
                          {t('bank.reject')}
                        </Button>
                        <Button size="sm" onClick={() => act('explain', row)}>
                          {t('bank.other')}
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" onClick={() => act('explain', row)}>
                        {t('bank.explain')}
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}

        {rows.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2">
            <p className="hidden flex-wrap gap-x-4 text-xs text-ink-3 md:flex" aria-label={t('bank.keys.label')}>
              {([['J / K', 'move'], ['Enter', 'approve'], ['E', 'explain'], ['X', 'reject']] as const).map(([key, what]) => (
                <span key={what}>
                  <kbd className="rounded-sm border bg-sunken px-1 font-sans">{key}</kbd> {t(`bank.keys.${what}`)}
                </span>
              ))}
            </p>
            <div className="ml-auto flex items-center gap-1">
              <span className="mr-2 text-xs text-ink-2 tabular-nums">{t('bank.page', { from: offset + 1, to: offset + rows.length, total: shownTotal })}</span>
              <IconButton size="sm" icon={ChevronLeft} label={t('bank.prev')} disabled={offset === 0} onClick={() => (setOffset(Math.max(0, offset - PAGE)), setSelected(0))} />
              <IconButton size="sm" icon={ChevronRight} label={t('bank.next')} disabled={data?.next_offset == null} onClick={() => (setOffset(data!.next_offset!), setSelected(0))} />
            </div>
          </div>
        )}
      </Card>

      <RejectDialog
        what={rejecting && (tl(proposalOf(rejecting)?.title) || rejecting.counterparty_name || rejecting.description)}
        busy={reject.isPending}
        error={reject.error}
        onClose={() => {
          setRejecting(null)
          reject.reset()
        }}
        onConfirm={() =>
          rejecting &&
          reject.mutate(rejecting, {
            onSuccess: () => {
              setRejecting(null)
              toast(t('bank.rejected'), { tone: 'info' })
            },
          })
        }
      />
      <LineDialog id={txId} onClose={() => setParam('tx', null)} />
    </>
  )
}
