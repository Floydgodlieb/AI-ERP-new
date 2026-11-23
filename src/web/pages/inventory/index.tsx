import { useState } from 'react'
import { Package, Plus } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ItemRow } from '../../../server/routes/items'
import { Badge, Button, Card, EmptyState, ErrorState, PageHeader, Segmented, Skeleton, Table, TextInput, useToast, type Column } from '../../components/ui'
import { Drillable } from '../../features/drill'
import { CHIP_TONE, stockChip, type StockChip } from '../../features/po/logic'
import { useApiQuery } from '../../lib/api'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { ItemDialog } from './ItemDialog'

const KINDS = ['all', 'stock', 'service'] as const
const STATES = ['all', 'low', 'out', 'slow', 'archived'] as const

/** Products and services: /inventory?kind=stock|service&status=low|out|slow|archived&q= */
export default function InventoryPage() {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const [adding, setAdding] = useState(false)
  const set = (key: string, value: string | null) =>
    setParams((p) => {
      const next = new URLSearchParams(p)
      if (value) next.set(key, value)
      else next.delete(key)
      return next
    }, { replace: true })

  // the list is not paged by the API: one request, filtered here, so the counts per filter come for free
  const items = useApiQuery<ItemRow[]>('/items')
  const demand = useApiQuery<ItemDemand[]>('/forecast/demand')
  const kind = KINDS.find((k) => k === params.get('kind')) ?? 'all'
  const state = STATES.find((s) => s === params.get('status')) ?? 'all'
  const text = (params.get('q') ?? '').toLowerCase()

  const demandOf = new Map((demand.data ?? []).map((d) => [d.item.id, d]))
  const chip = (i: ItemRow): StockChip | null => (i.kind === 'stock' && i.active ? stockChip(i.on_hand_milli, demandOf.get(i.id)) : null)
  const name = (i: ItemRow) => (lang === 'nl' ? i.name_nl : i.name_en)
  const unit = (i: ItemRow) => t(`inventory.unit.${i.unit}`)
  const isStock = (i: ItemRow) => i.kind === 'stock'

  const found = (items.data ?? []).filter((i) => (kind === 'all' || i.kind === kind) && (!text || [i.sku, i.name_nl, i.name_en, i.category].some((s) => s.toLowerCase().includes(text))))
  const inState = (s: (typeof STATES)[number]) => found.filter((i) => (s === 'archived' ? !i.active : !!i.active && (s === 'all' || chip(i) === s)))
  const rows = inState(state)
  const active = (items.data ?? []).filter((i) => i.active)

  const columns: Column<ItemRow>[] = [
    { key: 'name', header: t('inventory.col.name'), value: name, cell: (i) => <>{name(i)}<span className="block text-xs font-normal text-ink-3">{i.sku}</span></> },
    { key: 'sku', header: t('inventory.form.sku'), value: (i) => i.sku, className: 'hidden' }, // for the CSV; on screen the code sits under the name
    { key: 'category', header: t('inventory.form.category'), value: (i) => i.category },
    { key: 'on_hand', header: t('inventory.col.onHand'), value: (i) => (isStock(i) ? i.on_hand_milli : null), format: 'qty', cell: (i) => (isStock(i) ? `${fmt.qty(i.on_hand_milli)} ${unit(i)}` : '') },
    { key: 'on_order', header: t('inventory.col.onOrder'), value: (i) => (isStock(i) && i.on_order_milli ? i.on_order_milli : null), format: 'qty' },
    { key: 'avg_cost', header: t('inventory.col.avgCost'), value: (i) => i.avg_cost_cents, format: 'money' },
    {
      key: 'value',
      header: t('inventory.col.value'),
      value: (i) => (isStock(i) ? i.stock_value_cents : null),
      format: 'money',
      cell: (i) =>
        isStock(i) && i.inventory_account_id != null ? (
          <Drillable title={t('inventory.valueOf', { name: name(i) })} query={{ item_id: i.id, account_id: i.inventory_account_id }}>
            {fmt.money(i.stock_value_cents)}
          </Drillable>
        ) : (
          ''
        ),
    },
    { key: 'price', header: t('inventory.form.salesPrice'), value: (i) => i.sales_price_cents, format: 'money' },
    {
      key: 'status',
      header: t('inventory.col.status'),
      value: (i) => (!i.active ? t('inventory.status.archived') : chip(i) ? t(`inventory.status.${chip(i)}`) : t('inventory.kind.service')),
      cell: (i) => {
        const c = chip(i)
        return !i.active ? <Badge>{t('inventory.status.archived')}</Badge> : c ? <Badge tone={CHIP_TONE[c]}>{t(`inventory.status.${c}`)}</Badge> : <span className="text-ink-3">{t('inventory.kind.service')}</span>
      },
    },
  ]

  return (
    <>
      <PageHeader
        title={t('inventory.title')}
        subtitle={
          items.data && (
            <>
              {t('inventory.summary', { n: active.length })}{' '}
              {/* the stock sub-ledger ties to the stock accounts, so the sum of the products drills to those accounts */}
              <Drillable title={t('inventory.col.value')} query={{ grp: 'inventory' }}>
                {fmt.money(active.reduce((sum, i) => sum + i.stock_value_cents, 0))}
              </Drillable>
            </>
          )
        }
        actions={
          <Button variant="primary" icon={Plus} onClick={() => setAdding(true)}>
            {t('inventory.new')}
          </Button>
        }
      />
      <Card flush>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <Segmented label={t('inventory.form.kind')} value={kind} onChange={(k) => set('kind', k === 'all' ? null : k)} options={KINDS.map((k) => ({ value: k, label: k === 'all' ? t('common.all') : t(`inventory.kinds.${k}`) }))} />
          <Segmented
            label={t('inventory.col.status')}
            value={state}
            onChange={(s) => set('status', s === 'all' ? null : s)}
            options={STATES.map((s) => ({ value: s, label: s === 'all' ? t('inventory.status.all') : t(`inventory.status.${s}`), count: s === 'all' ? undefined : inState(s).length }))}
          />
          <TextInput type="search" className="min-w-40 flex-1 md:max-w-xs" placeholder={t('inventory.search')} aria-label={t('common.search')} value={params.get('q') ?? ''} onChange={(e) => set('q', e.target.value)} />
        </div>
        {items.isPending ? (
          <Skeleton className="m-4 h-64" />
        ) : items.isError ? (
          <div className="p-4">
            <ErrorState error={items.error} onRetry={() => items.refetch()} />
          </div>
        ) : items.data.length === 0 ? (
          <EmptyState icon={Package} title={t('inventory.empty')} text={t('inventory.emptyText')} />
        ) : (
          <>
            {/* without the demand figures the list still works; only "low" and "slow" cannot be told */}
            {demand.isError && <div className="p-3"><ErrorState error={demand.error} onRetry={() => demand.refetch()} /></div>}
            <Table columns={columns} rows={rows} rowKey={(i) => i.id} onRowClick={(i) => navigate(`/inventory/${i.id}`)} csvName="producten" />
          </>
        )}
      </Card>
      <ItemDialog
        open={adding}
        onClose={() => setAdding(false)}
        onSaved={(i) => {
          setAdding(false)
          toast(t('inventory.saved', { name: name(i) }))
          navigate(`/inventory/${i.id}`)
        }}
      />
    </>
  )
}
