import { useEffect } from 'react'
import { PackageCheck } from 'lucide-react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ProposalView } from '../../../server/routes/ai'
import type { PurchaseOrderRow, PurchaseOrderView } from '../../../server/routes/purchasing'
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, Table, useToast, type Column } from '../../components/ui'
import { FormulaWhy } from '../../features/po/FormulaWhy'
import { draftFromAdvice, reorderGroups, type ReorderGroup } from '../../features/po/logic'
import { api, useApiMutation, useApiQuery } from '../../lib/api'
import { TOUCH, cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'

const orderHref = (id: number | null | undefined) => `/purchases?tab=orders${id ? `&order=${id}` : ''}`

/** Reorder advice per supplier, worst first: /purchases?tab=reorder&item=<id> highlights one product. */
export default function ReorderTab() {
  const { t } = useI18n()
  const [params] = useSearchParams()
  const item = Number(params.get('item')) || undefined
  const demand = useApiQuery<ItemDemand[]>('/forecast/demand')
  const proposals = useApiQuery<ProposalView[]>('/ai/proposals', { status: 'pending', kind: 'purchase_order' })
  const orders = useApiQuery<PurchaseOrderRow[]>('/purchase-orders')
  const ready = demand.isSuccess && !proposals.isPending && !orders.isPending

  useEffect(() => {
    if (ready && item) document.getElementById(`reorder-item-${item}`)?.scrollIntoView({ block: 'center' })
  }, [ready, item])

  if (demand.isError) return <ErrorState error={demand.error} onRetry={() => demand.refetch()} />
  if (!ready) return <Skeleton className="h-64 w-full" />
  // without the proposals or the orders the advice still stands: the button then makes a new draft
  const groups = reorderGroups(demand.data, proposals.data ?? [], orders.data ?? [], item)
  if (groups.length === 0)
    return (
      <Card>
        <EmptyState icon={PackageCheck} title={t('purchases.reorder.empty')} text={t('purchases.reorder.emptyText')} />
      </Card>
    )
  return (
    <div className="space-y-4">
      {(proposals.isError || orders.isError) && <ErrorState error={proposals.error ?? orders.error} />}
      {groups.map((g) => (
        <SupplierCard key={g.supplier?.id ?? 0} group={g} highlight={item} />
      ))}
    </div>
  )
}

function SupplierCard({ group: g, highlight }: { group: ReorderGroup; highlight: number | undefined }) {
  const { t, tl, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const navigate = useNavigate()
  const today = useMeta().data?.today
  const unit = (d: ItemDemand) => t(`inventory.unit.${d.item.unit}`)
  const days = (n: number | null) => (n == null ? '—' : t('purchases.days', { n }))

  const done = (orderId: number | null | undefined) => {
    toast(t('purchases.reorder.drafted'))
    navigate(orderHref(orderId))
  }
  const approve = useApiMutation((id: number) => api.post<ProposalView>(`/ai/proposals/${id}/approve`))
  const draft = g.proposal ? null : today ? draftFromAdvice(g, today) : null
  const create = useApiMutation(() => api.post<PurchaseOrderView>('/purchase-orders', draft))

  const columns: Column<ItemDemand>[] = [
    {
      key: 'product',
      header: t('purchases.po.product'),
      value: (d) => (lang === 'nl' ? d.item.name_nl : d.item.name_en),
      cell: (d) => (
        <span id={`reorder-item-${d.item.id}`} className={cx('block', d.item.id === highlight && '-mx-1 rounded-sm bg-warn-soft px-1')}>
          <Link to={`/inventory/${d.item.id}`} className={cx(TOUCH, 'hover:underline')}>
            {lang === 'nl' ? d.item.name_nl : d.item.name_en}
          </Link>
          <span className="block text-xs font-normal text-ink-3">{d.item.sku}</span>
        </span>
      ),
    },
    {
      key: 'order_by',
      header: t('purchases.reorder.orderBy'),
      value: (d) => d.advice.order_by_date,
      format: 'date',
      cell: (d) =>
        d.advice.order_by_date ? (
          <>
            <span className={cx('font-medium', d.advice.alert && 'text-danger')}>{fmt.date(d.advice.order_by_date)}</span>
            <span className="block text-xs text-ink-3">{fmt.relDays(d.advice.order_by_date)}</span>
          </>
        ) : (
          '—'
        ),
    },
    {
      key: 'suggested',
      header: t('purchases.reorder.suggested'),
      value: (d) => d.advice.suggested_qty_milli,
      format: 'qty',
      cell: (d) => (
        <>
          <span className="font-medium">{fmt.qty(d.advice.suggested_qty_milli)} {unit(d)}</span>
          {g.prepared.has(d.item.id) && <span className="ml-1.5"><Badge tone="brand">{t('purchases.reorder.prepared')}</Badge></span>}
          <span className="block"><FormulaWhy formula={d.advice.explain.suggested} /></span>
        </>
      ),
    },
    { key: 'on_hand', header: t('purchases.reorder.onHand'), value: (d) => d.on_hand_milli, format: 'qty' },
    { key: 'on_order', header: t('purchases.reorder.onOrder'), value: (d) => d.on_order_milli, format: 'qty' },
    { key: 'cover', header: t('purchases.reorder.cover'), value: (d) => d.advice.days_of_cover, align: 'right', cell: (d) => days(d.advice.days_of_cover) },
    { key: 'stockout', header: t('purchases.reorder.stockout'), value: (d) => d.advice.stockout_date, format: 'date' },
  ]

  const display = g.proposal?.display?.type === 'purchase_order' ? g.proposal.display : null
  return (
    <Card flush title={g.supplier ? <Link to={`/contacts/${g.supplier.id}`} className="hover:underline">{g.supplier.name}</Link> : t('purchases.reorder.noSupplier')}>
      <Table columns={columns} rows={g.rows} rowKey={(d) => d.item.id} csvName={`besteladvies-${g.supplier?.name ?? 'zonder-leverancier'}`} maxHeight="none" />
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t p-3">
        {(approve.isError || create.isError) && <div className="w-full"><ErrorState error={approve.error ?? create.error} /></div>}
        {!g.supplier ? (
          <p className="text-ink-2">{t('purchases.reorder.noSupplierText')}</p>
        ) : g.draft ? (
          <>
            <p className="text-ink-2">{t('purchases.reorder.hasDraft')}</p>
            <Button onClick={() => navigate(orderHref(g.draft!.id))}>{t('purchases.reorder.openDraft')}</Button>
          </>
        ) : g.proposal && display ? (
          <>
            <p className="min-w-0 flex-1 text-ink-2">{tl(g.proposal.consequence)}</p>
            <Button variant="primary" wrap loading={approve.isPending} onClick={() => approve.mutate(g.proposal!.id, { onSuccess: (p) => done(p.result?.id) })}>
              {t('purchases.reorder.approve', { n: display.lines.length, total: fmt.money(display.total_fc, display.currency) })}
            </Button>
          </>
        ) : (
          <>
            <p className="min-w-0 flex-1 text-ink-2">{t('purchases.reorder.createText')}</p>
            <Button variant="primary" wrap disabled={!draft} loading={create.isPending} onClick={() => create.mutate(undefined, { onSuccess: (po) => done(po.order.id) })}>
              {t('purchases.reorder.create', { n: draft?.lines.length ?? 0 })}
            </Button>
          </>
        )}
      </div>
    </Card>
  )
}
