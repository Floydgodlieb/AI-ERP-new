import { useState } from 'react'
import { FileText, Plus } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { ContactRow } from '../../../server/routes/contacts'
import type { InvoiceList as InvoiceListData, InvoiceRow } from '../../../server/routes/invoices'
import { localToday } from '../../../shared/dates'
import { Badge, Button, DateInput, EmptyState, ErrorState, Field, Segmented, Skeleton, Table, TextInput, type Column } from '../../components/ui'
import { useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { FILTERS, baseRoute, filterOf, listQuery, statusOf, type Filter, type Kind } from './model'
import { PickList, StatusBadge, useDebounced } from './parts'

/** Sales invoices or purchase bills: filter chips, search, period, contact, totals of what is shown, and the table. */
export function InvoiceList({ kind }: { kind: Kind }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const today = useMeta().data?.today ?? localToday()
  const [text, setText] = useState('')
  const search = useDebounced(text)

  const filter = filterOf(params)
  const contact_id = Number(params.get('contact')) || null
  // other parameters stay (the purchases page keeps its tab there)
  const set = (key: string, value: string | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (value) next.set(key, value)
      else next.delete(key)
      if (key === 'filter') next.delete('status')
      return next
    }, { replace: true })

  const query = listQuery(kind, { filter, text: search, from: params.get('from'), to: params.get('to'), contact_id }, today)
  const q = useApiQuery<InvoiceListData>('/invoices', query)
  const contacts = useApiQuery<ContactRow[]>('/contacts', { kind: kind === 'sale' ? 'customer' : 'supplier' })

  // shortcut: the API has no "paid" filter, so paid = posted with nothing open, filtered here and its totals added up
  // from the rows' own figures; move it to the server when lists get long enough to need paging.
  const paid = filter === 'paid'
  const rows = paid ? (q.data?.rows ?? []).filter((r) => r.open_fc === 0) : (q.data?.rows ?? [])
  const totals = paid ? { count: rows.length, gross_cents: rows.reduce((s, r) => s + r.gross_cents, 0), open_cents: 0, overdue_cents: 0 } : q.data?.totals

  const columns: Column<InvoiceRow>[] = [
    {
      key: 'number',
      header: t('sales.col.number'),
      value: (r) => r.number ?? r.external_ref,
      cell: (r) => (
        <>
          {r.number ?? <span className="text-ink-3">{t('common.status.draft')}</span>}
          {kind === 'purchase' && r.external_ref && <span className="block text-xs font-normal text-ink-3">{r.external_ref}</span>}
        </>
      ),
    },
    { key: 'contact', header: t(`sales.contact.${kind}`), value: (r) => r.contact_name, className: 'min-w-40' },
    { key: 'date', header: t('sales.col.date'), value: (r) => r.issue_date, format: 'date' },
    { key: 'due', header: t('sales.col.due'), value: (r) => r.due_date, format: 'date' },
    {
      key: 'status',
      header: t('sales.col.status'),
      value: (r) => t(`sales.csv.status.${statusOf(r)}`),
      cell: (r) => (
        <span className="inline-flex gap-1">
          <StatusBadge status={statusOf(r)} kind={kind} refund={r.open_fc < 0} />
          {r.credit_of_id != null && <Badge>{t('sales.creditNote')}</Badge>}
        </span>
      ),
    },
    { key: 'gross', header: t('sales.col.gross'), value: (r) => r.gross_fc, format: 'money', cell: (r) => fmt.money(r.gross_fc, r.currency) },
    { key: 'open', header: t(`sales.open.${kind}`), value: (r) => r.open_cents, format: 'money', cell: (r) => (r.open_cents ? fmt.money(r.open_cents) : '') },
  ]

  const figure = (label: string, value: string, danger?: boolean) => (
    <div>
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className={danger ? 'font-semibold text-danger tabular-nums' : 'font-semibold tabular-nums'}>{value}</dd>
    </div>
  )

  return (
    <div>
      <div className="space-y-3 border-b p-3 md:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Segmented label={t('sales.filter.label')} value={filter} onChange={(f: Filter) => set('filter', f)} options={FILTERS.map((f) => ({ value: f, label: t(`sales.filter.${f}`) }))} />
          <Button variant="primary" icon={Plus} onClick={() => navigate(`${baseRoute(kind)}/new`)}>
            {t(kind === 'sale' ? 'sales.new' : 'purchases.new')}
          </Button>
        </div>
        <div className="grid grid-cols-2 gap-2 md:grid-cols-[minmax(12rem,2fr)_minmax(12rem,2fr)_minmax(9rem,1fr)_minmax(9rem,1fr)]">
          <Field label={t('common.search')} className="col-span-2 md:col-span-1">
            <TextInput type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder={t(`sales.search.${kind}`)} />
          </Field>
          <div className="col-span-2 md:col-span-1">
            <span className="mb-1 block text-xs font-medium text-ink-2">{t(`sales.contact.${kind}`)}</span>
            <PickList
              label={t(`sales.contact.${kind}`)}
              placeholder={t('sales.filter.anyContact')}
              clearable
              value={contact_id}
              onChange={(id) => set('contact', id == null ? null : String(id))}
              options={(contacts.data ?? []).map((c) => ({ id: c.id, label: c.name, hint: c.city ?? undefined }))}
            />
          </div>
          <Field label={t('sales.filter.from')}>
            <DateInput value={query.from} max={query.to ?? undefined} onChange={(v) => set('from', v)} />
          </Field>
          <Field label={t('sales.filter.to')}>
            <DateInput value={query.to} min={query.from ?? undefined} onChange={(v) => set('to', v)} />
          </Field>
        </div>
        {totals && (
          <dl className="flex flex-wrap gap-x-8 gap-y-2">
            {figure(t('sales.total.count'), String(totals.count))}
            {figure(t('sales.total.gross'), fmt.money(totals.gross_cents))}
            {!paid && figure(t(`sales.open.${kind}`), fmt.money(totals.open_cents))}
            {!paid && figure(t('sales.total.overdue'), fmt.money(totals.overdue_cents), totals.overdue_cents > 0)}
          </dl>
        )}
      </div>
      {q.isPending ? (
        <div className="p-4">
          <Skeleton className="h-64 w-full" />
        </div>
      ) : q.isError ? (
        <div className="p-4">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : (
        <Table
          columns={columns}
          rows={rows}
          rowKey={(r) => r.id}
          onRowClick={(r) => navigate(`${baseRoute(kind)}/${r.id}`)}
          csvName={t(`sales.csv.name.${kind}`)}
          empty={<EmptyState icon={FileText} title={t(`sales.empty.${kind}`)} text={t('sales.empty.hint')} />}
        />
      )}
    </div>
  )
}
