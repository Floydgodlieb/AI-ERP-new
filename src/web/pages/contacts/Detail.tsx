import { useState, type ReactNode } from 'react'
import { FileText, Pencil, Plus, Sparkles, Users } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import type { ContactDetail as ContactDetailData } from '../../../server/routes/contacts'
import type { InvoiceListRow } from '../../../server/core/documents'
import type { Knowledge, KnowledgeSide } from '../../../server/insights/knowledge'
import { localToday } from '../../../shared/dates'
import type { L10n } from '../../../shared/types'
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, KpiTile, PageHeader, Skeleton, Table, useToast, type Column } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { baseRoute, statusOf } from '../../features/invoice/model'
import { StatusBadge } from '../../features/invoice/parts'
import { useApiQuery } from '../../lib/api'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { ContactForm } from './ContactForm'

const factsOf = (s: KnowledgeSide): L10n[] => [s.account, s.tax_code, s.amount, s.rhythm, s.payment].flatMap((f) => (f ? [f.text] : []))

/** /contacts/:id: what is open, their documents, their details, and what Helder has learned about them. */
export default function ContactDetail() {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const navigate = useNavigate()
  const { id } = useParams()
  const meta = useMeta().data
  const today = meta?.today ?? localToday()
  const [editing, setEditing] = useState(false)
  const q = useApiQuery<ContactDetailData>(`/contacts/${id}`)
  const knows = useApiQuery<Knowledge>(`/contacts/${id}/knowledge`)

  if (!q.data)
    return (
      <>
        <PageHeader title={`${t('contacts.one')} ${id}`} back="/contacts" />
        {q.isPending ? <Skeleton className="h-96 w-full" /> : q.error.status === 404 ? <EmptyState icon={Users} title={t('contacts.notFound')} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </>
    )

  const { contact: c, open, documents } = q.data
  const sells = c.kind !== 'supplier' || open.receivable_cents !== 0
  const buys = c.kind !== 'customer' || open.payable_cents !== 0
  const statusFor = (r: InvoiceListRow) => statusOf({ ...r, overdue: r.status === 'posted' && r.open_fc > 0 && r.due_date < today })

  const tile = (role: 'ar' | 'ap', cents: number, overdue: number, list: string) => {
    const account = meta?.accounts.find((a) => a.role === role)
    const label = t(role === 'ar' ? 'common.receivable' : 'common.payable')
    return (
      <KpiTile label={label} value={account ? <Drillable title={`${label} · ${c.name}`} query={{ account_id: account.id, contact_id: c.id }}>{fmt.money(cents)}</Drillable> : fmt.money(cents)}>
        {overdue ? (
          <Link className="text-xs font-medium text-danger underline" to={`${list}filter=overdue&contact=${c.id}`}>
            {t('contacts.overdue', { amount: fmt.money(overdue) })}
          </Link>
        ) : (
          <span className="text-xs text-ink-3">{t('contacts.noneOverdue')}</span>
        )}
      </KpiTile>
    )
  }

  const columns: Column<InvoiceListRow>[] = [
    { key: 'number', header: t('sales.col.number'), value: (r) => r.number ?? r.external_ref, cell: (r) => r.number ?? r.external_ref ?? <span className="text-ink-3">{t('common.status.draft')}</span> },
    { key: 'kind', header: t('contacts.doc.kind'), value: (r) => t(r.credit_of_id != null ? 'sales.creditNote' : `contacts.doc.${r.kind}`) },
    { key: 'date', header: t('sales.col.date'), value: (r) => r.issue_date, format: 'date' },
    { key: 'due', header: t('sales.col.due'), value: (r) => r.due_date, format: 'date' },
    { key: 'status', header: t('sales.col.status'), value: (r) => t(`sales.csv.status.${statusFor(r)}`), cell: (r) => <StatusBadge status={statusFor(r)} kind={r.kind} refund={r.open_fc < 0} /> },
    { key: 'gross', header: t('sales.col.gross'), value: (r) => r.gross_fc, format: 'money', cell: (r) => fmt.money(r.gross_fc, r.currency) },
    { key: 'open', header: t('contacts.doc.open'), value: (r) => r.open_fc, format: 'money', cell: (r) => (r.status === 'posted' && r.open_fc ? fmt.money(r.open_fc, r.currency) : '') },
  ]

  const regions = new Intl.DisplayNames(LOCALE[lang], { type: 'region' })
  const fact = (label: string, value: ReactNode) =>
    value ? (
      <div className="flex justify-between gap-4 py-0.5">
        <dt className="shrink-0 text-ink-2">{label}</dt>
        <dd className="min-w-0 text-right break-words">{value}</dd>
      </div>
    ) : null

  const k = knows.data
  const sides = k ? ([['sale', factsOf(k.sale)], ['purchase', factsOf(k.purchase)]] as const).filter(([, facts]) => facts.length > 0) : []
  const sentences = (title: string, texts: L10n[]) => (
    <div key={title}>
      <h3 className="text-xs font-semibold text-ink-2">{title}</h3>
      <ul className="mt-1 list-disc space-y-1 pl-5">
        {texts.map((x, i) => (
          <li key={i}>{tl(x)}</li>
        ))}
      </ul>
    </div>
  )

  return (
    <>
      <PageHeader
        title={c.name}
        subtitle={
          <span className="inline-flex flex-wrap items-center gap-2">
            {[t(`contacts.kind.${c.kind}`), c.city].filter(Boolean).join(' · ')}
            {!c.active && <Badge tone="warn">{t('contacts.archived')}</Badge>}
          </span>
        }
        back="/contacts"
        actions={
          <>
            <Button icon={Pencil} onClick={() => setEditing(true)}>
              {t('common.edit')}
            </Button>
            {c.kind !== 'customer' && !!c.active && (
              <Button icon={Plus} onClick={() => navigate(`/purchases/new?contact=${c.id}`)}>
                {t('contacts.newBill')}
              </Button>
            )}
            {c.kind !== 'supplier' && !!c.active && (
              <Button variant="primary" icon={Plus} onClick={() => navigate(`/sales/new?contact=${c.id}`)}>
                {t('contacts.newInvoice')}
              </Button>
            )}
          </>
        }
      />

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {sells && tile('ar', open.receivable_cents, open.overdue_receivable_cents, '/sales?')}
          {buys && tile('ap', open.payable_cents, open.overdue_payable_cents, '/purchases?tab=bills&')}
        </div>

        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <Card title={t('contacts.documents')} flush className="min-w-0 self-start">
            <Table
              columns={columns}
              rows={documents}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`${baseRoute(r.kind)}/${r.id}`)}
              csvName={t('contacts.documents.csv')}
              maxHeight="none"
              empty={<EmptyState icon={FileText} title={t('contacts.documents.empty')} />}
            />
            <p className="flex flex-wrap gap-x-6 gap-y-2 border-t px-4 py-3">
              {sells && (
                <Link className="text-brand underline" to={`/sales?contact=${c.id}`}>
                  {t('contacts.documents.sales')}
                </Link>
              )}
              {buys && (
                <Link className="text-brand underline" to={`/purchases?tab=bills&contact=${c.id}`}>
                  {t('contacts.documents.bills')}
                </Link>
              )}
            </p>
          </Card>

          <div className="space-y-4">
            <Card title={<span className="inline-flex items-center gap-2"><Sparkles className="size-4 text-brand" aria-hidden />{t('contacts.knows.title')}</span>}>
              {knows.isPending ? (
                <Skeleton className="h-24 w-full" />
              ) : knows.isError ? (
                <ErrorState error={knows.error} onRetry={() => knows.refetch()} />
              ) : (
                <div className="space-y-3">
                  {sides.map(([side, facts]) => sentences(t(`contacts.knows.${side}`), facts))}
                  {k!.ibans.length > 0 && (
                    <div>
                      <h3 className="text-xs font-semibold text-ink-2">{t('contacts.knows.ibans')}</h3>
                      <ul className="mt-1 list-disc space-y-1 pl-5">
                        {k!.ibans.map((x) => (
                          <li key={x.iban}>
                            <span className="tabular-nums">{x.iban}</span>: {tl(x.text)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {sides.length === 0 && k!.ibans.length === 0 ? <p className="text-ink-3">{t('contacts.knows.empty')}</p> : <p className="text-xs text-ink-3">{t('contacts.knows.hint')}</p>}
                </div>
              )}
            </Card>

            <Card title={t('contacts.details')}>
              <dl>
                {fact(t('contacts.field.street'), c.street)}
                {fact(t('contacts.field.city'), [c.postal_code, c.city].filter(Boolean).join(' '))}
                {fact(t('contacts.field.country'), regions.of(c.country) ?? c.country)}
                {fact(t('contacts.field.email'), c.email)}
                {fact(t('contacts.field.phone'), c.phone)}
                {fact(t('contacts.field.company_no'), c.company_no)}
                {fact(t('contacts.field.vat_id'), c.vat_id)}
                {fact(t('contacts.field.iban'), c.iban)}
                {fact(t('contacts.field.payment_terms_days'), t('contacts.field.days', { n: c.payment_terms_days }))}
                {c.currency !== (meta?.company?.base_currency ?? 'EUR') && fact(t('contacts.field.currency'), c.currency)}
                {fact(t('contacts.field.einvoice_id'), c.einvoice_id)}
                {fact(t('contacts.field.notes'), c.notes && <span className="whitespace-pre-line">{c.notes}</span>)}
              </dl>
            </Card>
          </div>
        </div>
      </div>

      <Dialog open={editing} onClose={() => setEditing(false)} title={c.name} size="lg">
        <ContactForm
          contact={c}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false)
            toast(t('contacts.saved'))
          }}
        />
      </Dialog>
    </>
  )
}
