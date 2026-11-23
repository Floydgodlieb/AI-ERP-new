import { useState } from 'react'
import { Plus, Trash2, Undo2 } from 'lucide-react'
import { addDays, localToday } from '../../../shared/dates'
import type { EntryDetail } from '../../../shared/types'
import type { AccountRow, JournalRow, Page } from '../../../server/routes/ledger'
import { Badge, Button, Card, ConfirmStep, DateInput, Dialog, ErrorState, Field, IconButton, MoneyInput, Select, Skeleton, Table, TextInput, useToast, type Column, type Issue } from '../../components/ui'
import { useDrill } from '../../features/drill'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { translate, useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { checkDraft, emptyLine, toJournalInput, untouched, type Draft, type DraftLine } from './logic'
import { PAGE_SIZE, Pager } from './parts'

// the values the API filters on (ORIGINS and the route's SOURCE_TYPES; importing them would bundle the server's schemas)
const ORIGINS = ['user', 'ai_approved', 'system', 'seed'] as const
const SOURCES = ['manual', 'invoice', 'payment', 'bank', 'stock', 'tax_return', 'opening', 'reversal'] as const
type Origin = (typeof ORIGINS)[number] | 'all'
type Source = (typeof SOURCES)[number] | 'all'

function NewEntry({ onDone }: { onDone: (entry: EntryDetail) => void }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const meta = useMeta().data
  const lock = meta?.lock_date ?? null
  const accounts = useApiQuery<AccountRow[]>('/ledger/accounts')
  const [draft, setDraft] = useState<Draft>({ date: meta?.today ?? localToday(), description: '', lines: [emptyLine(), emptyLine()] })
  const save = useApiMutation((d: Draft) => api.post<EntryDetail>('/ledger/entries', toJournalInput(d)))
  const setLine = (i: number, patch: Partial<DraftLine>) => setDraft((d) => ({ ...d, lines: d.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) }))

  const { debit_cents, credit_cents, problems } = checkDraft(draft, lock)
  // one step at a time: only the first thing still missing is shown
  const first = problems[0]
  const vars = { amount: fmt.money(Math.abs(debit_cents - credit_cents)), date: fmt.date(lock) }
  const issues: Issue[] = first ? [{ severity: 'error', code: first, text: { nl: translate('nl', `books.entry.problem.${first}`, vars), en: translate('en', `books.entry.problem.${first}`, vars) } }] : []
  // accounts kept by invoices, bank, stock and the tax return take no manual line
  const options = (accounts.data ?? []).filter((a) => a.active && !a.control).map((a) => ({ value: a.id, label: `${a.code} ${lang === 'nl' ? a.name_nl : a.name_en}` }))

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-[12rem_1fr]">
        <Field label={t('common.drill.date')} required>
          <DateInput value={draft.date} min={lock ? addDays(lock, 1) : undefined} onChange={(date) => setDraft((d) => ({ ...d, date }))} />
        </Field>
        <Field label={t('common.drill.description')} required>
          <TextInput data-autofocus value={draft.description} maxLength={300} onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))} />
        </Field>
      </div>
      {accounts.isError && <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />}
      <ul className="space-y-3">
        {draft.lines.map((line, i) => (
          <li key={i} className="grid grid-cols-2 gap-2 rounded-md border p-2 md:grid-cols-[minmax(0,2fr)_8rem_8rem_minmax(0,1.5fr)_auto] md:border-0 md:p-0">
            <Select className="col-span-2 md:col-span-1" aria-label={t('common.drill.account')} placeholder={t('books.entry.pickAccount')} options={options} value={line.account_id} onChange={(account_id) => setLine(i, { account_id })} />
            <MoneyInput aria-label={t('common.drill.debit')} placeholder={t('common.drill.debit')} value={line.debit_cents} onChange={(debit_cents) => setLine(i, { debit_cents })} />
            <MoneyInput aria-label={t('common.drill.credit')} placeholder={t('common.drill.credit')} value={line.credit_cents} onChange={(credit_cents) => setLine(i, { credit_cents })} />
            <TextInput className="col-span-2 md:col-span-1" aria-label={t('books.entry.memo')} placeholder={t('books.entry.memo')} maxLength={300} value={line.memo} onChange={(e) => setLine(i, { memo: e.target.value })} />
            <IconButton className="col-span-2 justify-self-end md:col-span-1" icon={Trash2} label={t('books.entry.removeLine')} disabled={draft.lines.length <= 2} onClick={() => setDraft((d) => ({ ...d, lines: d.lines.filter((_, j) => j !== i) }))} />
          </li>
        ))}
      </ul>
      <Button size="sm" icon={Plus} disabled={draft.lines.length >= 200} onClick={() => setDraft((d) => ({ ...d, lines: [...d.lines, emptyLine()] }))}>
        {t('books.entry.addLine')}
      </Button>
      <ConfirmStep
        summary={
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 tabular-nums">
            <span>{t('common.drill.debit')} <strong>{fmt.money(debit_cents)}</strong></span>
            <span>{t('common.drill.credit')} <strong>{fmt.money(credit_cents)}</strong></span>
            <Badge tone={debit_cents === credit_cents ? 'ok' : 'danger'}>{t(debit_cents === credit_cents ? 'common.drill.balanced' : 'common.drill.unbalanced')}</Badge>
          </div>
        }
        issues={issues}
        quiet={untouched(draft)}
        confirmLabel={t('books.entry.post', { amount: fmt.money(debit_cents) })}
        busy={save.isPending}
        error={save.error}
        onConfirm={() => save.mutate(draft, { onSuccess: onDone })}
      />
    </div>
  )
}

function Reverse({ row, onDone, onCancel }: { row: JournalRow; onDone: () => void; onCancel: () => void }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const today = useMeta().data?.today ?? localToday()
  const reverse = useApiMutation(() => api.post<EntryDetail>(`/ledger/entries/${row.id}/reverse`))
  return (
    <ConfirmStep
      summary={
        <div className="space-y-2">
          <p className="font-medium">
            {t('common.drill.entryTitle', { no: row.entry_no ?? '' })} · {fmt.entryText(row.description)} · <span className="tabular-nums">{fmt.money(row.amount_cents)}</span>
          </p>
          <p className="text-ink-2">{t('books.reverse.text', { date: fmt.date(today) })}</p>
        </div>
      }
      confirmLabel={t('books.reverse.confirm', { no: row.entry_no ?? '', amount: fmt.money(row.amount_cents) })}
      busy={reverse.isPending}
      error={reverse.error}
      onConfirm={() => reverse.mutate(undefined, { onSuccess: onDone })}
      onCancel={onCancel}
    />
  )
}

/** Boekingen: the journal newest first, filtered and paged by the API; a row opens the entry in the drill drawer. */
export default function JournalTab() {
  const { t } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const { openEntry } = useDrill()
  const [filter, setFilter] = useState<{ from: string | null; to: string | null; q: string; origin: Origin; source: Source }>({ from: null, to: null, q: '', origin: 'all', source: 'all' })
  const [offset, setOffset] = useState(0)
  const [adding, setAdding] = useState(false)
  const [reversing, setReversing] = useState<JournalRow | null>(null)
  const change = (patch: Partial<typeof filter>) => {
    setFilter((f) => ({ ...f, ...patch }))
    setOffset(0)
  }
  const q = useApiQuery<Page<JournalRow>>('/ledger/entries', {
    from: filter.from, to: filter.to, q: filter.q.trim(), origin: filter.origin === 'all' ? null : filter.origin, source_type: filter.source === 'all' ? null : filter.source, limit: PAGE_SIZE, offset,
  })

  const columns: Column<JournalRow>[] = [
    { key: 'no', header: t('common.drill.entry'), value: (r) => r.entry_no, className: 'tabular-nums' },
    { key: 'date', header: t('common.drill.date'), value: (r) => r.date, format: 'date' },
    {
      key: 'description', header: t('common.drill.description'), value: (r) => fmt.entryText(r.description), className: 'min-w-48',
      cell: (r) => (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {fmt.entryText(r.description)}
          {r.reversed_by_id != null && <Badge tone="warn">{t('books.journal.reversed')}</Badge>}
        </span>
      ),
    },
    { key: 'source', header: t('books.journal.kind'), value: (r) => t(`books.source.${r.source_type}`) },
    { key: 'origin', header: t('books.journal.by'), value: (r) => t(`books.origin.${r.origin}`) },
    // the debit side of the whole entry (for an invoice with stock that includes the cost of sales), so not the invoice total
    { key: 'amount', header: t('books.journal.amount'), value: (r) => r.amount_cents, format: 'money' },
    {
      key: 'action', header: '',
      cell: (r) =>
        r.source_type === 'manual' && r.reversed_by_id == null && (
          <Button size="sm" variant="ghost" icon={Undo2} onClick={(e) => { e.stopPropagation(); setReversing(r) }}>
            {t('books.reverse.button')}
          </Button>
        ),
    },
  ]

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TextInput className="w-full md:w-64" type="search" aria-label={t('common.search')} placeholder={t('books.journal.search')} value={filter.q} maxLength={100} onChange={(e) => change({ q: e.target.value })} />
        <div className="grid w-full grid-cols-2 gap-2 md:flex md:w-auto">
        <DateInput className="md:w-40" aria-label={t('books.from')} title={t('books.from')} value={filter.from} max={filter.to ?? undefined} onChange={(from) => change({ from })} />
        <DateInput className="md:w-40" aria-label={t('books.to')} title={t('books.to')} value={filter.to} min={filter.from ?? undefined} onChange={(to) => change({ to })} />
        <Select<Source> className="md:w-44" aria-label={t('books.journal.kind')} value={filter.source} onChange={(source) => change({ source })} options={[{ value: 'all', label: t('books.journal.allKinds') }, ...SOURCES.map((s) => ({ value: s, label: t(`books.source.${s}`) }))]} />
        <Select<Origin> className="md:w-44" aria-label={t('books.journal.by')} value={filter.origin} onChange={(origin) => change({ origin })} options={[{ value: 'all', label: t('books.journal.allOrigins') }, ...ORIGINS.map((o) => ({ value: o, label: t(`books.origin.${o}`) }))]} />
        </div>
        <Button className="ml-auto" variant="primary" icon={Plus} onClick={() => setAdding(true)}>
          {t('books.entry.new')}
        </Button>
      </div>
      <Card flush>
        {q.isPending ? (
          <Skeleton className="m-3 h-64" />
        ) : q.isError ? (
          <div className="p-3">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : (
          <>
            {/* shortcut: the CSV holds the page on screen (50 entries); export per period needs an unpaged endpoint */}
            <Table columns={columns} rows={q.data.rows} rowKey={(r) => r.id} onRowClick={(r) => openEntry(r.id)} csvName="boekingen" empty={t('books.journal.none')} />
            <Pager offset={offset} shown={q.data.rows.length} next={q.data.next_offset} onChange={setOffset} busy={q.isFetching} />
          </>
        )}
      </Card>

      <Dialog size="lg" open={adding} onClose={() => setAdding(false)} title={t('books.entry.new')}>
        <NewEntry
          onDone={(entry) => {
            setAdding(false)
            setOffset(0)
            toast(t('books.entry.posted', { no: entry.entry.entry_no ?? '' }))
          }}
        />
      </Dialog>
      <Dialog open={reversing != null} onClose={() => setReversing(null)} title={t('books.reverse.title')}>
        {reversing && (
          <Reverse
            row={reversing}
            onCancel={() => setReversing(null)}
            onDone={() => {
              setReversing(null)
              toast(t('books.reverse.done', { no: reversing.entry_no ?? '' }))
            }}
          />
        )}
      </Dialog>
    </>
  )
}
