import { useState, type ReactNode } from 'react'
import { useMutation } from '@tanstack/react-query'
import { BookOpen, Download, FileText, Pencil, Printer, Sparkles, Trash, Undo2 } from 'lucide-react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import type { InvoiceView } from '../../../server/routes/invoices'
import { addDays, localToday } from '../../../shared/dates'
import type { ApiError, CompanyProfile, Contact, L10n } from '../../../shared/types'
import { Badge, Button, Card, ConfirmStep, DateInput, Dialog, EmptyState, ErrorState, Field, MoneyInput, PageHeader, Select, Skeleton, WhyPopover, useToast, type Issue } from '../../components/ui'
import { ApiFailure, api, useApiMutation, useApiQuery } from '../../lib/api'
import { engineName } from '../../lib/engine'
import { LOCALE, useFmt } from '../../lib/format'
import { translate, useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { Drillable, useDrill } from '../drill'
import { InvoiceEditor } from './InvoiceEditor'
import { baseRoute, listRoute, statusOf, type Kind } from './model'
import { IssueList, StatusBadge } from './parts'

// Print only the invoice: the shell (sidebar, bars) and everything marked print:hidden go, and the scrolling
// frame around the page is released so a long invoice runs over several sheets.
const PRINT_CSS = `@media print {
  aside, nav, header { display: none !important; }
  div:has(> main), div:has(> div > main), main, main > div { display: block !important; height: auto !important; overflow: visible !important; padding: 0 !important; }
  body { background: #fff !important; }
  #invoice-paper { border: 0 !important; box-shadow: none !important; }
}`

type Party = Pick<CompanyProfile, 'name' | 'street' | 'postal_code' | 'city' | 'country' | 'company_no' | 'vat_id' | 'email'> | Contact

async function downloadUbl(id: number, number: string): Promise<void> {
  const res = await fetch(`/api/invoices/${id}/ubl`).catch(() => null)
  if (!res?.ok) {
    const body = (await res?.json().catch(() => null)) as ApiError | null
    throw new ApiFailure(res?.status ?? 0, body?.error?.message ? body : { error: { code: 'NETWORK', message: { nl: 'Helder is niet bereikbaar. Draait het programma nog?', en: 'Helder cannot be reached. Is the program still running?' } } })
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(await res.blob())
  a.download = `${number}.xml`
  a.click()
  URL.revokeObjectURL(a.href)
}

/** /sales/:id and /purchases/:id. A draft opens in the editor with ?edit=1; ?post=1 opens the booking step. */
export function InvoiceDetail({ kind }: { kind: Kind }) {
  const { t } = useI18n()
  const { id } = useParams()
  const [params] = useSearchParams()
  const q = useApiQuery<InvoiceView>(`/invoices/${id}`)
  if (!q.data)
    return (
      <>
        <PageHeader title={`${t(kind === 'sale' ? 'sales.one' : 'purchases.one')} ${id}`} back={listRoute(kind)} />
        {q.isPending ? <Skeleton className="h-96 w-full" /> : q.error.status === 404 ? <EmptyState icon={FileText} title={t('sales.notFound')} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </>
    )
  const view = q.data
  // a link with the wrong side in it still lands on the right screen
  if (view.invoice.kind !== kind) return <Navigate to={`${baseRoute(view.invoice.kind)}/${view.invoice.id}`} replace />
  if (view.invoice.status === 'draft' && params.get('edit')) return <InvoiceEditor kind={kind} view={view} />
  return <Body key={view.invoice.id} view={view} />
}

function Body({ view }: { view: InvoiceView }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const navigate = useNavigate()
  const { openEntry } = useDrill()
  const [params] = useSearchParams()
  const meta = useMeta().data
  const today = meta?.today ?? localToday()

  const { invoice: inv, contact } = view
  const kind = inv.kind
  const here = `${baseRoute(kind)}/${inv.id}`
  const draft = inv.status === 'draft'
  const status = statusOf({ status: inv.status, open_fc: view.open_fc, overdue: !draft && view.open_fc > 0 && inv.due_date < today })
  const docName = t(view.credit_of ? 'sales.creditNote' : kind === 'sale' ? 'sales.one' : 'purchases.one')
  const money = (fc: number) => fmt.money(fc, inv.currency)
  // a negative open amount (a credit note not fully set off) is money that goes back: worded as a refund, shown positive
  const side = view.open_fc < 0 ? `refund.${kind}` : kind
  const title = (key: string) => t(key).replace('…', '')
  const [dialog, setDialog] = useState<'post' | 'pay' | 'credit' | 'delete' | null>(draft && params.get('post') ? 'post' : null)
  const close = () => setDialog(null)

  const post = useApiMutation(() => api.post<InvoiceView>(`/invoices/${inv.id}/post`))
  const credit = useApiMutation(() => api.post<InvoiceView>(`/invoices/${inv.id}/credit`))
  const remove = useApiMutation(() => api.del(`/invoices/${inv.id}`))
  const ubl = useMutation<void, ApiFailure>({ mutationFn: () => downloadUbl(inv.id, inv.number ?? String(inv.id)), onSuccess: () => toast(t('sales.ubl.done', { number: inv.number ?? '' })) })

  const row = (label: string, value: ReactNode) => (
    <div className="flex justify-between gap-4 py-0.5">
      <dt className="text-ink-2">{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </div>
  )

  return (
    <>
      <style>{PRINT_CSS}</style>
      <PageHeader
        title={`${docName} ${inv.number ?? ''}`.trim()}
        subtitle={contact.name}
        back={listRoute(kind)}
        actions={
          <>
            {draft && (
              <>
                <Button icon={Trash} onClick={() => setDialog('delete')}>
                  {t('common.delete')}
                </Button>
                <Button icon={Pencil} onClick={() => navigate(`${here}?edit=1`)}>
                  {t('common.edit')}
                </Button>
                <Button variant="primary" onClick={() => setDialog('post')}>
                  {t('sales.post.open')}
                </Button>
              </>
            )}
            {!draft && (
              <>
                <Button icon={Printer} onClick={() => window.print()}>
                  {t('sales.print')}
                </Button>
                {kind === 'sale' && (
                  <Button icon={Download} loading={ubl.isPending} onClick={() => ubl.mutate()}>
                    {t('sales.ubl')}
                  </Button>
                )}
                {!view.credit_of && view.credit_notes.length === 0 && (
                  <Button icon={Undo2} onClick={() => setDialog('credit')}>
                    {t('sales.credit.open')}
                  </Button>
                )}
                {view.open_fc !== 0 && (
                  <Button variant="primary" onClick={() => setDialog('pay')}>
                    {t(`sales.pay.open.${side}`)}
                  </Button>
                )}
              </>
            )}
          </>
        }
      />

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-3">
          {draft && (
            <div className="rounded-lg border border-line-strong bg-surface p-3 print:hidden">
              <p className="font-medium">{t(`sales.draft.banner.${kind}`)}</p>
              <IssueList issues={view.issues} />
            </div>
          )}
          {ubl.isError && (
            <div className="space-y-2 print:hidden">
              <ErrorState error={ubl.error} />
              <Link className="text-brand underline" to={`/contacts/${contact.id}`}>
                {t('sales.ubl.fix', { name: contact.name })}
              </Link>
            </div>
          )}
          <Paper view={view} docName={docName} company={meta?.company ?? null} />
        </div>

        <div className="space-y-4 print:hidden">
          <Card title={t('sales.col.status')} action={<StatusBadge status={status} kind={kind} refund={view.open_fc < 0} />}>
            <dl>
              {row(t('sales.col.gross'), view.journal_entry_id != null ? <Drillable title={`${docName} ${inv.number ?? ''}`} query={{ entry_id: view.journal_entry_id }}>{money(inv.gross_fc)}</Drillable> : money(inv.gross_fc))}
              {!draft && row(t('sales.paid'), money(inv.paid_fc))}
              {!draft && row(t(`sales.open.${side}`), <strong>{money(Math.abs(view.open_fc))}</strong>)}
              {row(t(`sales.date.${kind}`), fmt.date(inv.issue_date))}
              {row(t('sales.col.due'), <>{fmt.date(inv.due_date)}{!draft && view.open_fc !== 0 && <span className="block text-xs text-ink-3">{fmt.relDays(inv.due_date)}</span>}</>)}
              {row(t(`sales.contact.${kind}`), <Link className="text-brand underline" to={`/contacts/${contact.id}`}>{contact.name}</Link>)}
            </dl>
            {!draft && (
              <div className="mt-2">
                <WhyPopover
                  formula={t(`sales.why.open.${kind}`)}
                  terms={[
                    { label: t('sales.col.gross'), value: money(inv.gross_fc) },
                    { op: '−', label: t('sales.paid'), value: money(inv.paid_fc) },
                    { op: '=', label: t(`sales.open.${kind}`), value: money(view.open_fc) },
                  ]}
                />
              </div>
            )}
          </Card>

          {view.payments.length > 0 && (
            <Card title={t('sales.payments')} flush>
              <ul className="divide-y">
                {view.payments.map((pay) => (
                  <li key={pay.id}>
                    <button type="button" disabled={pay.journal_entry_id == null} onClick={() => openEntry(pay.journal_entry_id!)} className="flex min-h-10 w-full items-center justify-between gap-3 px-4 py-1.5 text-left hover:bg-sunken">
                      <span>
                        {fmt.date(pay.date)}
                        <span className="block text-xs text-ink-3">{t(`sales.payment.${pay.method}`)}</span>
                      </span>
                      <span className="tabular-nums">{money(pay.amount_fc)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title={t('sales.related')}>
            <ul className="space-y-2">
              {view.credit_of && (
                <li>
                  {t('sales.creditOf')}{' '}
                  <Link className="text-brand underline" to={`${baseRoute(kind)}/${view.credit_of.id}`}>
                    {view.credit_of.number}
                  </Link>
                </li>
              )}
              {view.credit_notes.map((c) => (
                <li key={c.id}>
                  {t('sales.creditedBy')}{' '}
                  <Link className="text-brand underline" to={`${baseRoute(kind)}/${c.id}`}>
                    {c.number}
                  </Link>{' '}
                  <span className="text-ink-3">({fmt.date(c.issue_date)})</span>
                </li>
              ))}
              {view.purchase_order && (
                <li>
                  {t('sales.fromOrder')}{' '}
                  <Link className="text-brand underline" to={`/purchases?tab=orders&order=${view.purchase_order.id}`}>
                    {view.purchase_order.number ?? t('common.status.draft')}
                  </Link>
                </li>
              )}
              {view.source_document && (
                <li>
                  {t('sales.source')}{' '}
                  <a className="text-brand underline" href={`/api/ai/documents/${view.source_document.id}/file`} target="_blank" rel="noreferrer">
                    {view.source_document.filename}
                  </a>
                </li>
              )}
              {view.prepared_by && (
                <li className="flex items-start gap-2">
                  <Sparkles className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden />
                  <span>
                    {t('common.drill.prepared', { engine: engineName(view.prepared_by.engine, t) })}
                    {view.prepared_by.decided_at && `, ${t('common.drill.approvedOn', { date: fmt.date(view.prepared_by.decided_at) })}`}.{' '}
                    <Link className="text-brand underline" to={`/inbox?proposal=${view.prepared_by.proposal_id}`}>
                      {t('sales.proposal')}
                    </Link>
                  </span>
                </li>
              )}
              <li>
                {view.journal_entry_id != null ? (
                  <Button size="sm" icon={BookOpen} onClick={() => openEntry(view.journal_entry_id!)}>
                    {t('sales.entry')}
                  </Button>
                ) : (
                  <span className="text-ink-3">{t('sales.entry.none')}</span>
                )}
              </li>
            </ul>
          </Card>
        </div>
      </div>

      <Dialog open={dialog === 'post'} onClose={close} title={t(`sales.post.title.${kind}`)}>
        <ConfirmStep
          issues={view.issues}
          busy={post.isPending}
          error={post.error}
          onCancel={close}
          confirmLabel={t(`sales.post.confirm.${kind}`, { amount: money(inv.gross_fc) })}
          onConfirm={() =>
            post.mutate(undefined, {
              onSuccess: (v) => {
                close()
                navigate(here, { replace: true })
                toast(t('sales.post.done', { number: v.invoice.number ?? '' }))
              },
            })
          }
          summary={
            <ul className="list-disc space-y-1 pl-5">
              <li>{t(`sales.post.number.${kind}`, { date: fmt.date(inv.issue_date) })}</li>
              <li>{t('sales.post.final')}</li>
              <li>{t(`sales.post.books.${kind}`, { gross: money(inv.gross_fc), net: money(inv.net_fc), tax: money(inv.tax_fc), name: contact.name })}</li>
              {view.lines.some((l) => l.item_id != null) && <li>{t(`sales.post.stock.${kind}`)}</li>}
              {view.purchase_order?.number && <li>{t('sales.post.order', { number: view.purchase_order.number })}</li>}
            </ul>
          }
        />
      </Dialog>

      <Dialog open={dialog === 'credit'} onClose={close} title={title('sales.credit.open')}>
        <ConfirmStep
          busy={credit.isPending}
          error={credit.error}
          onCancel={close}
          confirmLabel={t('sales.credit.confirm', { number: inv.number ?? '', amount: money(inv.gross_fc) })}
          onConfirm={() =>
            credit.mutate(undefined, {
              onSuccess: (v) => {
                close()
                navigate(`${baseRoute(kind)}/${v.invoice.id}`)
                toast(t('sales.credit.done', { number: v.invoice.number ?? '' }))
              },
            })
          }
          summary={
            <ul className="list-disc space-y-1 pl-5">
              <li>{t('sales.credit.what', { amount: money(inv.gross_fc), date: fmt.date(today) })}</li>
              <li>{t(`sales.credit.open.${kind}`, { open: money(view.open_fc) })}</li>
              <li>{t('sales.credit.final')}</li>
            </ul>
          }
        />
      </Dialog>

      <Dialog open={dialog === 'delete'} onClose={close} title={t('sales.delete.title')} size="sm">
        <ConfirmStep
          busy={remove.isPending}
          error={remove.error}
          onCancel={close}
          confirmLabel={t('sales.delete.confirm')}
          onConfirm={() =>
            remove.mutate(undefined, {
              onSuccess: () => {
                navigate(listRoute(kind), { replace: true })
                toast(t('sales.delete.done'))
              },
            })
          }
          summary={t('sales.delete.what', { name: contact.name, amount: money(inv.gross_fc) })}
        />
      </Dialog>

      <Dialog open={dialog === 'pay'} onClose={close} title={title(`sales.pay.open.${side}`)}>
        <PayStep view={view} today={today} onDone={close} />
      </Dialog>
    </>
  )
}

/** "Mark as paid": records a payment that did not come in through a bank file. Nothing is sent or paid by Helder. */
function PayStep({ view, today, onDone }: { view: InvoiceView; today: string; onDone: () => void }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const meta = useMeta().data
  const banks = meta?.bank_accounts ?? []
  const { invoice: inv } = view
  const [date, setDate] = useState<string | null>(today)
  const sign = view.open_fc < 0 ? -1 : 1 // a refund is typed as a positive amount
  const side = sign < 0 ? `refund.${inv.kind}` : inv.kind
  const [amount, setAmount] = useState<number | null>(Math.abs(view.open_fc))
  const [bank, setBank] = useState<number | null>(banks[0]?.id ?? null)
  const pay = useApiMutation(() => api.post<InvoiceView>(`/invoices/${inv.id}/payments`, { date, amount_fc: sign * (amount ?? 0), bank_account_id: bank }))

  const issues: Issue[] = []
  const missing = (key: string) => issues.push({ severity: 'error', text: { nl: translate('nl', key), en: translate('en', key) } })
  if (!amount) missing('sales.pay.noAmount')
  if (!date) missing('sales.pay.noDate')
  if (bank == null) missing('sales.pay.noBank')

  return (
    <ConfirmStep
      issues={issues}
      busy={pay.isPending}
      error={pay.error}
      onCancel={onDone}
      confirmLabel={t(`sales.pay.confirm.${side}`, { amount: fmt.money(amount ?? 0, inv.currency) })}
      onConfirm={() =>
        pay.mutate(undefined, {
          onSuccess: () => {
            onDone()
            toast(t('sales.pay.done'))
          },
        })
      }
      summary={
        <div className="space-y-3">
          <p>{t(`sales.pay.what.${side}`, { name: view.contact.name })}</p>
          <div className="grid gap-3 md:grid-cols-2">
            <Field label={t('sales.pay.date')}>
              <DateInput value={date} min={meta?.lock_date ? addDays(meta.lock_date, 1) : undefined} max={today} onChange={setDate} />
            </Field>
            <Field label={t('sales.pay.amount')} hint={t(`sales.pay.amountHint`, { open: fmt.money(Math.abs(view.open_fc), inv.currency) })}>
              <MoneyInput value={amount} currency={inv.currency} onChange={setAmount} />
            </Field>
            {banks.length > 1 && (
              <Field label={t('sales.pay.bank')} className="md:col-span-2">
                <Select options={banks.map((b) => ({ value: b.id, label: b.name }))} value={bank} onChange={setBank} />
              </Field>
            )}
          </div>
          <p className="text-xs text-ink-3">{t('sales.pay.bankHint')}</p>
        </div>
      }
    />
  )
}

/** The document as it goes out (or came in): sender, receiver, lines, totals and the wording the btw situation requires. */
function Paper({ view, docName, company }: { view: InvoiceView; docName: string; company: CompanyProfile | null }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const meta = useMeta().data
  const { invoice: inv, contact, lines, taxLines } = view
  const money = (fc: number) => fmt.money(fc, inv.currency)
  const name = (x: { name_nl: string; name_en: string }) => (lang === 'nl' ? x.name_nl : x.name_en)
  const codeOf = (id: number) => meta?.tax_codes.find((c) => c.id === id)
  const regions = new Intl.DisplayNames(LOCALE[lang], { type: 'region' })
  const sale = inv.kind === 'sale'
  const [from, to]: (Party | null)[] = sale ? [company, contact] : [contact, company]
  const discounts = lines.some((l) => l.discount_bp > 0)
  const notes = [...new Set(taxLines.map((x) => codeOf(x.tax_code_id)).map((c) => (lang === 'nl' ? c?.note_nl : c?.note_en)).filter(Boolean))]

  const party = (p: Party | null, title: string) => (
    <div className="min-w-0">
      <p className="text-xs font-medium text-ink-3">{title}</p>
      {p && (
        <>
          <p className="font-semibold">{p.name}</p>
          {p.street && <p>{p.street}</p>}
          {(p.postal_code || p.city) && <p>{[p.postal_code, p.city].filter(Boolean).join(' ')}</p>}
          {p.country && p.country !== company?.country && <p>{regions.of(p.country) ?? p.country}</p>}
          <p className="mt-1 text-xs text-ink-2">
            {[p.company_no && `${t('sales.paper.companyNo')} ${p.company_no}`, p.vat_id && `${t('sales.paper.vatId')} ${p.vat_id}`, p.email].filter(Boolean).join(' · ')}
          </p>
        </>
      )}
    </div>
  )
  const th = 'border-b border-line-strong px-2 py-1.5 text-xs font-semibold text-ink-2'
  const td = 'border-b px-2 py-1.5 align-top'

  return (
    <section id="invoice-paper" className="rounded-lg border bg-surface p-4 shadow-xs md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-4">
        {party(from, t('sales.paper.from'))}
        <div className="md:text-right">
          <p className="text-xl font-semibold tracking-tight">{docName}</p>
          {inv.status === 'draft' ? <Badge>{t('common.status.draft')}</Badge> : <p className="tabular-nums">{inv.number}</p>}
        </div>
      </div>
      <div className="mt-6 flex flex-wrap items-start justify-between gap-4">
        {party(to, t('sales.paper.to'))}
        <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 tabular-nums">
          <dt className="text-ink-2">{t(`sales.date.${inv.kind}`)}</dt>
          <dd className="text-right">{fmt.date(inv.issue_date)}</dd>
          <dt className="text-ink-2">{t('sales.col.due')}</dt>
          <dd className="text-right">{fmt.date(inv.due_date)}</dd>
          {inv.external_ref && (
            <>
              <dt className="text-ink-2">{t(`sales.ref.${inv.kind}`)}</dt>
              <dd className="text-right">{inv.external_ref}</dd>
            </>
          )}
          {view.credit_of && (
            <>
              <dt className="text-ink-2">{t('sales.creditOf')}</dt>
              <dd className="text-right">{view.credit_of.number}</dd>
            </>
          )}
        </dl>
      </div>

      <div className="mt-6 overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th scope="col" className={`${th} text-left`}>{t('sales.line.description')}</th>
              <th scope="col" className={`${th} text-right`}>{t('sales.line.qty')}</th>
              <th scope="col" className={`${th} text-right`}>{t('sales.line.price')}</th>
              {discounts && <th scope="col" className={`${th} text-right`}>{t('sales.line.discount')}</th>}
              <th scope="col" className={`${th} text-left`}>{t('sales.line.tax')}</th>
              <th scope="col" className={`${th} text-right`}>{t('sales.line.net')}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const code = codeOf(l.tax_code_id)
              return (
                <tr key={l.id}>
                  <td className={`${td} min-w-40`}>
                    {l.description}
                    {l.sku && <span className="block text-xs text-ink-3">{l.sku}</span>}
                  </td>
                  <td className={`${td} text-right whitespace-nowrap tabular-nums`}>
                    {fmt.qty(l.qty_milli)}
                    {l.unit && ` ${t(`sales.unit.${l.unit}`)}`}
                  </td>
                  <td className={`${td} text-right whitespace-nowrap tabular-nums`}>{money(l.unit_price_fc)}</td>
                  {discounts && <td className={`${td} text-right whitespace-nowrap tabular-nums`}>{l.discount_bp ? fmt.percent(l.discount_bp, 1) : ''}</td>}
                  <td className={td}>{code ? name(code) : ''}</td>
                  <td className={`${td} text-right whitespace-nowrap tabular-nums`}>{money(l.net_fc)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <dl className="mt-4 ml-auto w-full max-w-sm space-y-1 tabular-nums">
        <div className="flex justify-between gap-4">
          <dt>{t('sales.total.net')}</dt>
          <dd>{money(inv.net_fc)}</dd>
        </div>
        {taxLines.map((x) => {
          const code = codeOf(x.tax_code_id)
          return (
            <div key={x.tax_code_id} className="flex justify-between gap-4 text-ink-2">
              <dt>{t('sales.total.taxOn', { name: code ? name(code) : fmt.percent(x.rate_bp), base: money(x.base_fc) })}</dt>
              <dd>{money(x.tax_fc)}</dd>
            </div>
          )
        })}
        <div className="flex justify-between gap-4 border-t border-line-strong pt-1.5 text-base font-semibold">
          <dt>{t('sales.total.toPay')}</dt>
          <dd>{money(inv.gross_fc)}</dd>
        </div>
      </dl>

      <div className="mt-6 space-y-2">
        {notes.map((n) => (
          <p key={n} className="font-medium">
            {n}
          </p>
        ))}
        {inv.notes && <p className="whitespace-pre-line">{inv.notes}</p>}
        {sale && inv.status === 'posted' && view.open_fc > 0 && company?.iban && (
          <p className="text-ink-2">{t('sales.paper.pay', { amount: money(view.open_fc), due: fmt.date(inv.due_date), iban: company.iban, name: company.name, number: inv.number ?? '' })}</p>
        )}
      </div>
    </section>
  )
}
