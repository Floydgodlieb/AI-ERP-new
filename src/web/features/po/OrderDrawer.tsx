import { useState } from 'react'
import { FileText, Plus, Trash } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import type { ContactRow } from '../../../server/routes/contacts'
import type { ItemRow } from '../../../server/routes/items'
import type { PurchaseOrderView } from '../../../server/routes/purchasing'
import type { PurchaseOrderInput } from '../../../shared/types'
import {
  Badge, Button, ConfirmStep, DateInput, Drawer, ErrorState, Field, IconButton, MoneyInput, QtyInput, Select, Skeleton, Table, inputClass, type Column, type Issue,
} from '../../components/ui'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { PO_TONE, canBill, emptyLine, poFormOf, poInput, poSteps, type PoForm, type PoStep } from './logic'

export interface OrderDrawerProps {
  /** An order id, 'new' for an empty draft, null = closed. */
  order: number | 'new' | null
  onClose: () => void
  /** A new draft was saved: the parent puts its id in the URL. */
  onCreated: (id: number) => void
}

/** One purchase order: a draft is a form, a placed order is read-only with its next steps. */
export function OrderDrawer({ order, onClose, onCreated }: OrderDrawerProps) {
  const { t } = useI18n()
  const id = typeof order === 'number' ? order : null
  const q = useApiQuery<PurchaseOrderView>(`/purchase-orders/${id}`, undefined, { enabled: id != null })
  const po = id != null ? q.data : undefined
  return (
    <Drawer wide open={order != null} onClose={onClose} title={po ? (po.order.number ?? t(po.order.status === 'draft' ? 'purchases.po.draftTitle' : 'purchases.po.cancelledTitle')) : t('purchases.po.new')}>
      {id != null && q.isPending ? (
        <Skeleton className="h-64 w-full" />
      ) : id != null && q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        // a saved or changed order starts the form again from what the server holds
        <OrderBody key={po ? `${po.order.status}:${JSON.stringify(poFormOf(po))}` : 'new'} po={po} onCreated={onCreated} />
      )}
    </Drawer>
  )
}

function OrderBody({ po, onCreated }: { po: PurchaseOrderView | undefined; onCreated: (id: number) => void }) {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const navigate = useNavigate()
  const meta = useMeta().data
  const suppliers = useApiQuery<ContactRow[]>('/contacts', { kind: 'supplier', active: 'true' })
  const items = useApiQuery<ItemRow[]>('/items', { active: 'true' })

  const initial: PoForm = po ? poFormOf(po) : { supplier_id: null, order_date: meta?.today ?? null, expected_date: null, notes: '', lines: [emptyLine(0)] }
  const [form, setForm] = useState(initial)
  const [confirm, setConfirm] = useState<PoStep | null>(null)
  const editable = !po || po.order.status === 'draft'
  const dirty = JSON.stringify(form) !== JSON.stringify(initial)
  const input = poInput(form)
  const itemOf = (itemId: number | null) => items.data?.find((i) => i.id === itemId)
  const itemName = (i: ItemRow) => (lang === 'nl' ? i.name_nl : i.name_en)
  const supplier = suppliers.data?.find((s) => s.id === form.supplier_id) ?? po?.supplier
  const currency = supplier?.currency ?? po?.order.currency
  const setLine = (key: number, patch: Partial<PoForm['lines'][number]>) => setForm((f) => ({ ...f, lines: f.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) }))

  const save = useApiMutation((body: PurchaseOrderInput) => (po ? api.put<PurchaseOrderView>(`/purchase-orders/${po.order.id}`, body) : api.post<PurchaseOrderView>('/purchase-orders', body)))
  // unsaved changes of a draft go along with the step, so what is ordered is what is on screen
  const step = useApiMutation(async (to: PoStep) => {
    if (dirty && input) await api.put(`/purchase-orders/${po!.order.id}`, input)
    return api.post<PurchaseOrderView>(`/purchase-orders/${po!.order.id}/status`, { status: to })
  })
  const bill = useApiMutation(() => api.post<{ invoice_id: number }>(`/purchase-orders/${po!.order.id}/bill`))

  const total = po && !dirty ? fmt.money(po.total_fc, po.order.currency) : null
  const steps = po ? poSteps(po.order.status) : []
  const noBillAfter: Issue[] = confirm === 'received' && po && !po.bill ? [{ severity: 'warning', code: 'no_bill', text: { nl: t('purchases.po.warn.noBill'), en: t('purchases.po.warn.noBill') } }] : []

  type Line = PurchaseOrderView['lines'][number]
  const columns: Column<Line>[] = [
    { key: 'description', header: t('purchases.po.product'), value: (l) => l.description, cell: (l) => <>{l.description}<span className="block text-xs font-normal text-ink-3">{l.sku}</span></> },
    { key: 'qty', header: t('purchases.po.qty'), value: (l) => l.qty_milli, format: 'qty', cell: (l) => `${fmt.qty(l.qty_milli)} ${t(`inventory.unit.${l.unit}`)}` },
    { key: 'price', header: t('purchases.po.price'), value: (l) => l.unit_price_fc, format: 'money', cell: (l) => fmt.money(l.unit_price_fc, po?.order.currency) },
  ]

  return (
    <div className="space-y-4">
      {po && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Badge tone={PO_TONE[po.order.status]}>{t(`purchases.po.status.${po.order.status}`)}</Badge>
          {!editable && <span className="font-medium">{po.supplier.name}</span>}
          {po.bill && (
            <Link to={`/purchases/${po.bill.id}`} className="inline-flex min-h-10 items-center gap-1 text-brand underline md:min-h-0">
              <FileText className="size-4" aria-hidden />
              {t('purchases.po.billLink', { number: po.bill.number ?? t('common.status.draft') })}
            </Link>
          )}
        </div>
      )}

      {editable ? (
        <>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t('purchases.po.supplier')} required className="sm:col-span-3">
              <Select options={(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))} value={form.supplier_id} onChange={(supplier_id) => setForm({ ...form, supplier_id })} />
            </Field>
            <Field label={t('purchases.po.orderDate')} required>
              <DateInput value={form.order_date} onChange={(order_date) => setForm({ ...form, order_date })} />
            </Field>
            <Field label={t('purchases.po.expected')} hint={t('purchases.po.expectedHint')} className="sm:col-span-2">
              <DateInput value={form.expected_date} min={form.order_date ?? undefined} onChange={(expected_date) => setForm({ ...form, expected_date })} />
            </Field>
          </div>
          {(suppliers.isError || items.isError) && <ErrorState error={suppliers.error ?? items.error} />}

          <div>
            <h3 className="mb-2 text-xs font-semibold text-ink-2">{t('purchases.po.lines')}</h3>
            <ul className="space-y-3">
              {form.lines.map((l) => {
                const item = itemOf(l.item_id)
                const below = item != null && l.qty_milli != null && l.qty_milli < item.min_order_qty_milli
                return (
                  <li key={l.key} className="grid grid-cols-[1fr_1fr_2.5rem] items-start gap-2 md:grid-cols-[minmax(0,1fr)_9.5rem_9rem_2.5rem]">
                    <div className="col-span-3 md:col-span-1">
                      <Select
                        aria-label={t('purchases.po.product')}
                        placeholder={t('purchases.po.pickProduct')}
                        options={(items.data ?? []).map((i) => ({ value: i.id, label: `${itemName(i)} · ${i.sku}` }))}
                        value={l.item_id}
                        // the product brings its purchase price and its minimum order quantity
                        onChange={(item_id) => {
                          const picked = itemOf(item_id)
                          setLine(l.key, { item_id, description: null, unit_price_fc: picked?.purchase_price_cents ?? null, qty_milli: l.qty_milli ?? picked?.min_order_qty_milli ?? null })
                        }}
                      />
                      {item && (
                        <p className={cx('mt-1 text-xs', below ? 'font-medium text-warn' : 'text-ink-3')}>
                          {t('purchases.po.minQty', { qty: `${fmt.qty(item.min_order_qty_milli)} ${t(`inventory.unit.${item.unit}`)}` })}
                        </p>
                      )}
                    </div>
                    <QtyInput aria-label={t('purchases.po.qty')} placeholder={t('purchases.po.qty')} value={l.qty_milli} unit={item && t(`inventory.unit.${item.unit}`)} onChange={(qty_milli) => setLine(l.key, { qty_milli })} />
                    <MoneyInput aria-label={t('purchases.po.price')} currency={currency} value={l.unit_price_fc} onChange={(unit_price_fc) => setLine(l.key, { unit_price_fc })} />
                    <IconButton icon={Trash} label={t('common.delete')} disabled={form.lines.length === 1} onClick={() => setForm({ ...form, lines: form.lines.filter((x) => x.key !== l.key) })} />
                  </li>
                )
              })}
            </ul>
            <Button size="sm" icon={Plus} className="mt-3" onClick={() => setForm({ ...form, lines: [...form.lines, emptyLine(Math.max(...form.lines.map((l) => l.key)) + 1)] })}>
              {t('purchases.po.addLine')}
            </Button>
          </div>

          <Field label={t('purchases.po.notes')}>
            <textarea className={cx(inputClass, 'h-20 py-2 md:h-20')} maxLength={2000} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          </Field>
        </>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <div>
              <dt className="text-xs text-ink-2">{t('purchases.po.orderDate')}</dt>
              <dd>{fmt.date(po.order.order_date)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">{t('purchases.po.expected')}</dt>
              <dd>{fmt.date(po.order.expected_date)}</dd>
            </div>
          </dl>
          <Table columns={columns} rows={po.lines} rowKey={(l) => l.id} csvName={`bestelling-${po.order.number ?? po.order.id}`} maxHeight="none" />
          {po.order.notes && <p className="whitespace-pre-wrap text-ink-2">{po.order.notes}</p>}
        </>
      )}

      {po && (
        <p className="flex justify-between gap-3 border-t pt-3 font-semibold tabular-nums">
          <span>{t('purchases.po.total')}</span>
          {/* the total comes from the server: after an edit it is only known again once saved */}
          <span>{total ?? <span className="text-xs font-normal text-ink-3">{t('purchases.po.totalAfterSave')}</span>}</span>
        </p>
      )}

      {(save.isError || bill.isError) && <ErrorState error={save.error ?? bill.error} />}

      {confirm ? (
        // on a phone the step opens below the fold: bring it into view
        <div ref={(el) => el?.scrollIntoView({ block: 'nearest' })}>
        <ConfirmStep
          summary={t(`purchases.po.confirm.${confirm}.summary`, { supplier: supplier?.name ?? '' })}
          issues={noBillAfter}
          confirmLabel={t(`purchases.po.confirm.${confirm}.label`, { supplier: supplier?.name ?? '' })}
          busy={step.isPending}
          error={step.error}
          onCancel={() => { setConfirm(null); step.reset() }}
          onConfirm={() => step.mutate(confirm, { onSuccess: () => setConfirm(null) })}
        />
        </div>
      ) : (
        <div className="flex flex-wrap justify-end gap-2">
          {steps.includes('cancelled') && (
            <Button variant="ghost" onClick={() => setConfirm('cancelled')}>
              {t('purchases.po.cancelOrder')}
            </Button>
          )}
          {editable && (
            <Button
              variant={po ? 'secondary' : 'primary'}
              disabled={!input || (!!po && !dirty)}
              loading={save.isPending}
              onClick={() => input && save.mutate(input, { onSuccess: (saved) => !po && onCreated(saved.order.id) })}
            >
              {t('purchases.po.saveDraft')}
            </Button>
          )}
          {steps.includes('ordered') && (
            <Button variant="primary" disabled={!input} onClick={() => setConfirm('ordered')}>
              {t('purchases.po.place')}
            </Button>
          )}
          {steps.includes('received') && <Button onClick={() => setConfirm('received')}>{t('purchases.po.markReceived')}</Button>}
          {po && canBill(po) && (
            <Button variant="primary" icon={FileText} loading={bill.isPending} onClick={() => bill.mutate(undefined, { onSuccess: (r) => navigate(`/purchases/${r.invoice_id}`) })}>
              {t('purchases.po.makeBill')}
            </Button>
          )}
        </div>
      )}
      {editable && !input && <p className="text-right text-xs text-ink-3">{t('purchases.po.incomplete')}</p>}
    </div>
  )
}
