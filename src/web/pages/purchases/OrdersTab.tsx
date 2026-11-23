import { Plus, ShoppingCart } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import type { PurchaseOrderRow } from '../../../server/routes/purchasing'
import { Badge, Button, EmptyState, ErrorState, Segmented, Skeleton, Table, TextInput, type Column } from '../../components/ui'
import { OrderDrawer } from '../../features/po/OrderDrawer'
import { PO_TONE, type PoStatus } from '../../features/po/logic'
import { useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'

const STATUSES: PoStatus[] = ['draft', 'ordered', 'received', 'cancelled']

/** Purchase orders: /purchases?tab=orders&status=&order=<id|new>. The order itself opens in a drawer. */
export default function OrdersTab() {
  const { t } = useI18n()
  const fmt = useFmt()
  const [params, setParams] = useSearchParams()
  const set = (key: string, value: string | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    }, { replace: true })

  // the list is not paged by the API and small: one request, filtered here, so the counts per status come for free
  const q = useApiQuery<PurchaseOrderRow[]>('/purchase-orders')
  const status = STATUSES.find((s) => s === params.get('status')) ?? 'all'
  const text = (params.get('q') ?? '').toLowerCase()
  const open = params.get('order')
  const order = open === 'new' ? 'new' : Number(open) || null

  if (q.isPending) return <Skeleton className="m-4 h-64" />
  if (q.isError) return <div className="p-4"><ErrorState error={q.error} onRetry={() => q.refetch()} /></div>

  const found = q.data.filter((o) => !text || [o.number, o.supplier_name, o.notes].some((s) => s?.toLowerCase().includes(text)))
  const rows = found.filter((o) => status === 'all' || o.status === status)
  const columns: Column<PurchaseOrderRow>[] = [
    { key: 'number', header: t('purchases.po.number'), value: (o) => o.number, cell: (o) => o.number ?? <span className="text-ink-3">{t('purchases.po.noNumber')}</span> },
    { key: 'supplier', header: t('purchases.po.supplier'), value: (o) => o.supplier_name },
    { key: 'order_date', header: t('purchases.po.orderDate'), value: (o) => o.order_date, format: 'date' },
    { key: 'expected', header: t('purchases.po.expected'), value: (o) => o.expected_date, format: 'date' },
    { key: 'total', header: t('purchases.po.total'), value: (o) => o.total_fc, format: 'money', cell: (o) => fmt.money(o.total_fc, o.currency) },
    { key: 'status', header: t('purchases.po.statusHeader'), value: (o) => t(`purchases.po.status.${o.status}`), cell: (o) => <Badge tone={PO_TONE[o.status]}>{t(`purchases.po.status.${o.status}`)}</Badge> },
  ]

  return (
    <>
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
        <Segmented
          label={t('purchases.po.statusHeader')}
          value={status}
          onChange={(s) => set('status', s === 'all' ? null : s)}
          options={[{ value: 'all' as const, label: t('common.all'), count: found.length }, ...STATUSES.map((s) => ({ value: s, label: t(`purchases.po.status.${s}`), count: found.filter((o) => o.status === s).length }))]}
        />
        <TextInput type="search" className="min-w-40 flex-1 md:max-w-xs" placeholder={t('purchases.po.search')} aria-label={t('common.search')} value={params.get('q') ?? ''} onChange={(e) => set('q', e.target.value)} />
        <Button variant="primary" icon={Plus} className="ml-auto" onClick={() => set('order', 'new')}>
          {t('purchases.po.new')}
        </Button>
      </div>
      {q.data.length === 0 ? (
        <EmptyState icon={ShoppingCart} title={t('purchases.po.empty')} text={t('purchases.po.emptyText')} />
      ) : (
        <Table columns={columns} rows={rows} rowKey={(o) => o.id} onRowClick={(o) => set('order', String(o.id))} csvName="bestellingen" />
      )}
      <OrderDrawer order={order} onClose={() => set('order', null)} onCreated={(id) => set('order', String(id))} />
    </>
  )
}
