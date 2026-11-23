import { useState } from 'react'
import { Plus, Users } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { ContactRow } from '../../../server/routes/contacts'
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, PageHeader, Segmented, Skeleton, Table, TextInput, type Column } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { useDebounced } from '../../features/invoice/parts'
import { useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { ContactForm } from './ContactForm'

const FILTERS = ['all', 'customer', 'supplier', 'archived'] as const
type Filter = (typeof FILTERS)[number]

/** /contacts: customers and suppliers with what is still to be received from and paid to each. */
export default function ContactsPage() {
  const { t } = useI18n()
  const fmt = useFmt()
  const navigate = useNavigate()
  const accounts = useMeta().data?.accounts ?? []
  const [params, setParams] = useSearchParams()
  const [text, setText] = useState('')
  const [adding, setAdding] = useState(false)
  const filter: Filter = FILTERS.find((f) => f === params.get('show')) ?? 'all'
  const q = useApiQuery<ContactRow[]>('/contacts', {
    kind: filter === 'customer' || filter === 'supplier' ? filter : null,
    active: filter !== 'archived',
    text: useDebounced(text).trim(),
  })

  // the figure is the balance of this contact on the receivables (or payables) account: that is what the drill-down shows
  const open = (c: ContactRow, role: 'ar' | 'ap', cents: number) => {
    const account = accounts.find((a) => a.role === role)
    if (!cents) return ''
    return account ? <Drillable title={`${t(role === 'ar' ? 'common.receivable' : 'common.payable')} · ${c.name}`} query={{ account_id: account.id, contact_id: c.id }}>{fmt.money(cents)}</Drillable> : fmt.money(cents)
  }
  const columns: Column<ContactRow>[] = [
    { key: 'name', header: t('contacts.col.name'), value: (c) => c.name },
    { key: 'kind', header: t('contacts.col.kind'), value: (c) => t(`contacts.kind.${c.kind}`), cell: (c) => <Badge>{t(`contacts.kind.${c.kind}`)}</Badge> },
    { key: 'city', header: t('contacts.col.city'), value: (c) => c.city },
    { key: 'email', header: t('contacts.field.email'), value: (c) => c.email },
    { key: 'receivable', header: t('common.receivable'), value: (c) => c.receivable_cents, format: 'money', cell: (c) => open(c, 'ar', c.receivable_cents) },
    {
      key: 'overdue',
      header: t('contacts.col.overdue'),
      value: (c) => c.overdue_receivable_cents,
      format: 'money',
      cell: (c) => (c.overdue_receivable_cents ? <span className="text-danger">{fmt.money(c.overdue_receivable_cents)}</span> : ''),
    },
    { key: 'payable', header: t('common.payable'), value: (c) => c.payable_cents, format: 'money', cell: (c) => open(c, 'ap', c.payable_cents) },
  ]

  return (
    <>
      <PageHeader
        title={t('contacts.title')}
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>
            {t('contacts.new')}
          </Button>
        }
      />
      <Card flush>
        <div className="flex flex-wrap items-center gap-2 border-b p-3 md:px-4">
          <Segmented
            label={t('contacts.filter.label')}
            value={filter}
            onChange={(f: Filter) => setParams(f === 'all' ? {} : { show: f }, { replace: true })}
            options={FILTERS.map((f) => ({ value: f, label: t(`contacts.filter.${f}`) }))}
          />
          <TextInput type="search" className="min-w-40 flex-1 md:max-w-md" aria-label={t('common.search')} placeholder={t('contacts.search')} value={text} onChange={(e) => setText(e.target.value)} />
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
            rows={q.data}
            rowKey={(c) => c.id}
            onRowClick={(c) => navigate(`/contacts/${c.id}`)}
            csvName={t('contacts.csv')}
            empty={<EmptyState icon={Users} title={t('contacts.empty')} text={t('contacts.empty.hint')} />}
          />
        )}
      </Card>

      <Dialog open={adding} onClose={() => setAdding(false)} title={t('contacts.new')} size="lg">
        <ContactForm kind={filter === 'supplier' ? 'supplier' : 'customer'} onCancel={() => setAdding(false)} onSaved={(c) => navigate(`/contacts/${c.id}`)} />
      </Dialog>
    </>
  )
}
