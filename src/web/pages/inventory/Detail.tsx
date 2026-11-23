import { useMemo, useState, type ReactNode } from 'react'
import { ClipboardCheck, Package, Pencil } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { ItemDetail, ItemMove, ItemRow } from '../../../server/routes/items'
import { BarSeries } from '../../components/charts'
import {
  Badge, Button, Card, ConfirmStep, Dialog, EmptyState, ErrorState, Field, KpiTile, PageHeader, QtyInput, Skeleton, Table, TextInput, useToast, type Column,
} from '../../components/ui'
import { Drillable, useDrill } from '../../features/drill'
import { FormulaWhy } from '../../features/po/FormulaWhy'
import { CHIP_TONE, stockChip } from '../../features/po/logic'
import { ApiFailure, api, useApiMutation, useApiQuery } from '../../lib/api'
import { LOCALE, useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { ItemDialog } from './ItemDialog'

export default function InventoryDetail() {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const toast = useToast()
  const drill = useDrill()
  const { id } = useParams()
  const q = useApiQuery<ItemDetail>(`/items/${id}`)
  const item = q.data?.item
  const stock = item?.kind === 'stock'
  const demand = useApiQuery<ItemDemand>(`/forecast/demand/${id}`, undefined, { enabled: stock })
  const [editing, setEditing] = useState(false)
  const [counting, setCounting] = useState(false)
  const archive = useApiMutation((active: boolean) => api.put<ItemRow>(`/items/${id}`, { active }))
  const month = useMemo(() => new Intl.DateTimeFormat(LOCALE[lang], { month: 'short', year: '2-digit', timeZone: 'UTC' }), [lang])

  if (q.isPending) return <Skeleton className="h-64 w-full" />
  if (q.isError || !item)
    return (
      <>
        <PageHeader title={t('inventory.one')} back="/inventory" />
        {q.error instanceof ApiFailure && q.error.status === 404 ? <EmptyState icon={Package} title={t('inventory.notFound')} /> : <ErrorState error={q.error} onRetry={() => q.refetch()} />}
      </>
    )

  const name = lang === 'nl' ? item.name_nl : item.name_en
  const unit = t(`inventory.unit.${item.unit}`)
  const withUnit = (milli: number) => `${fmt.qty(milli)} ${unit}`
  const d = demand.data
  const chip = stock && item.active ? stockChip(item.on_hand_milli, d) : null

  const moves: Column<ItemMove>[] = [
    { key: 'date', header: t('common.drill.date'), value: (m) => m.date, format: 'date' },
    { key: 'reason', header: t('inventory.move.reason'), value: (m) => t(`inventory.reason.${m.reason}`), className: 'whitespace-nowrap' },
    { key: 'description', header: t('common.drill.description'), value: (m) => m.description, className: 'min-w-40' },
    { key: 'qty', header: t('inventory.move.qty'), value: (m) => m.qty_milli, format: 'qty', cell: (m) => <span className={m.qty_milli < 0 ? 'text-danger' : undefined}>{m.qty_milli > 0 ? '+' : ''}{fmt.qty(m.qty_milli)}</span> },
    { key: 'value', header: t('inventory.move.value'), value: (m) => m.value_cents, format: 'money' },
  ]

  return (
    <div className="space-y-4">
      <PageHeader
        title={name}
        back="/inventory"
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {item.sku}
            {item.category && <span>· {item.category}</span>}
            {item.supplier_name && item.supplier_id && <span>· <Link to={`/contacts/${item.supplier_id}`} className="hover:underline">{item.supplier_name}</Link></span>}
            {!item.active ? <Badge>{t('inventory.status.archived')}</Badge> : chip ? <Badge tone={CHIP_TONE[chip]}>{t(`inventory.status.${chip}`)}</Badge> : <Badge>{t('inventory.kind.service')}</Badge>}
          </span>
        }
        actions={
          <>
            <Button variant="ghost" loading={archive.isPending} onClick={() => archive.mutate(!item.active, { onSuccess: () => toast(t(item.active ? 'inventory.archived' : 'inventory.restored', { name })) })}>
              {t(item.active ? 'inventory.archive' : 'inventory.restore')}
            </Button>
            <Button icon={Pencil} onClick={() => setEditing(true)}>
              {t('common.edit')}
            </Button>
            {stock && (
              <Button variant="primary" icon={ClipboardCheck} onClick={() => setCounting(true)}>
                {t('inventory.count.title')}
              </Button>
            )}
          </>
        }
      />
      {archive.isError && <ErrorState error={archive.error} />}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 2xl:grid-cols-6">
        {stock && (
          <>
            <KpiTile label={t('inventory.col.onHand')} value={withUnit(item.on_hand_milli)} />
            <KpiTile label={t('inventory.col.onOrder')} value={withUnit(item.on_order_milli)} to={item.on_order_milli ? '/purchases?tab=orders&status=ordered' : undefined} />
            <KpiTile label={t('inventory.col.avgCost')} value={item.avg_cost_cents == null ? '—' : fmt.money(item.avg_cost_cents)} />
            <KpiTile
              label={t('inventory.col.value')}
              value={
                item.inventory_account_id != null ? (
                  <Drillable title={t('inventory.valueOf', { name })} query={{ item_id: item.id, account_id: item.inventory_account_id }}>
                    {fmt.money(item.stock_value_cents)}
                  </Drillable>
                ) : (
                  fmt.money(item.stock_value_cents)
                )
              }
            />
          </>
        )}
        <KpiTile label={t('inventory.form.salesPrice')} value={fmt.money(item.sales_price_cents)} />
        <KpiTile label={t('inventory.form.purchasePrice')} value={fmt.money(item.purchase_price_cents)} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card title={t('inventory.sold.title')}>
          {q.data.sold.every((m) => m.qty_milli === 0) ? (
            <EmptyState title={t('inventory.fc.none')} />
          ) : (
          <BarSeries
            label={t('inventory.sold.label', { name })}
            unit="qty"
            height={220}
            data={q.data.sold.map((s) => ({ x: month.format(new Date(`${s.month}-01T00:00:00Z`)), sold: s.qty_milli }))}
            series={[{ key: 'sold', label: t('inventory.sold.series', { unit }) }]}
          />
          )}
        </Card>

        {stock && (
          <Card
            title={t('inventory.fc.title')}
            action={d?.reorder && <Link to={`/purchases?tab=reorder&item=${item.id}`} className="inline-flex min-h-10 items-center font-medium text-brand underline md:min-h-0">{t('inventory.fc.toAdvice')}</Link>}
          >
            {demand.isPending ? (
              <Skeleton className="h-40 w-full" />
            ) : demand.isError || !d ? (
              <ErrorState error={demand.error} onRetry={() => demand.refetch()} />
            ) : d.demand.class === 'none' ? (
              <EmptyState title={t('inventory.fc.none')} text={t('inventory.fc.noneText')} />
            ) : (
              <>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
                  <Fact label={t('inventory.fc.demand')} value={t('inventory.fc.perWeek', { qty: withUnit(d.demand.per_period_milli) })} />
                  <Fact label={t('purchases.reorder.cover')} value={d.advice.days_of_cover == null ? '—' : t('purchases.days', { n: d.advice.days_of_cover })} />
                  <Fact label={t('purchases.reorder.stockout')} value={fmt.date(d.advice.stockout_date)} />
                  <Fact
                    label={t('purchases.reorder.orderBy')}
                    value={d.advice.order_by_date ? <span className={d.advice.alert ? 'text-danger' : undefined}>{fmt.date(d.advice.order_by_date)}</span> : '—'}
                    sub={d.advice.order_by_date && fmt.relDays(d.advice.order_by_date)}
                  />
                  <Fact label={t('purchases.reorder.suggested')} value={withUnit(d.advice.suggested_qty_milli)} sub={<FormulaWhy formula={d.advice.explain.suggested} />} />
                  <Fact label={t('inventory.fc.reorderPoint')} value={withUnit(d.advice.reorder_point_milli)} sub={<FormulaWhy formula={d.advice.explain.reorder_point} />} />
                  <Fact label={t('inventory.fc.safety')} value={withUnit(d.advice.safety_stock_milli)} sub={<FormulaWhy formula={d.advice.explain.safety_stock} />} />
                  <Fact label={t('inventory.fc.sold52')} value={withUnit(d.sold_milli)} />
                </dl>
                {d.demand.confidence === 'low' && <p className="mt-3 text-xs text-ink-3">{t('inventory.fc.lowConfidence')}</p>}
              </>
            )}
          </Card>
        )}
      </div>

      {stock && (
        <Card flush title={t('inventory.move.title')} action={q.data.moves_total > q.data.moves.length && <span className="text-xs text-ink-3">{t('inventory.move.newest', { shown: q.data.moves.length, total: q.data.moves_total })}</span>}>
          <Table columns={moves} rows={q.data.moves} rowKey={(m) => m.id} onRowClick={(m) => drill.openEntry(m.journal_entry_id)} csvName={`voorraadmutaties-${item.sku}`} maxHeight="60dvh" empty={t('inventory.move.empty')} />
        </Card>
      )}

      <ItemDialog
        open={editing}
        item={item}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false)
          toast(t('inventory.saved', { name }))
        }}
      />
      <Dialog open={counting} onClose={() => setCounting(false)} title={t('inventory.count.title')}>
        <CountBody
          item={item}
          onCancel={() => setCounting(false)}
          onDone={(message) => {
            setCounting(false)
            toast(message)
          }}
        />
      </Dialog>
    </div>
  )
}

function Fact({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-ink-2">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
      {sub && <dd className="text-xs text-ink-3">{sub}</dd>}
    </div>
  )
}

/** "Voorraad tellen": type what is on the shelf; the difference with the books is booked after an explicit confirmation. */
function CountBody({ item, onCancel, onDone }: { item: ItemRow; onCancel: () => void; onDone: (message: string) => void }) {
  const { t } = useI18n()
  const fmt = useFmt()
  const meta = useMeta().data
  const [counted, setCounted] = useState<number | null>(null)
  const date = meta?.today ?? null // a count is of today: the server refuses another date, the books of an earlier day are not these
  const [memo, setMemo] = useState('')
  const adjust = useApiMutation(() => api.post<ItemRow>(`/items/${item.id}/adjust`, { counted_milli: counted, memo: memo.trim() || null }))
  const unit = t(`inventory.unit.${item.unit}`)
  const withUnit = (milli: number) => `${fmt.qty(milli)} ${unit}`
  // a quantity, not money: the value of the difference is worked out by the server when it books
  const diff = counted == null ? null : counted - item.on_hand_milli
  const signed = diff == null ? '' : `${diff > 0 ? '+' : ''}${withUnit(diff)}`

  return (
    <div className="space-y-4">
      <p className="text-ink-2">{t('inventory.count.intro', { booked: withUnit(item.on_hand_milli) })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('inventory.count.counted')} required>
          <QtyInput data-autofocus unit={unit} value={counted} onChange={(v) => setCounted(v != null && v >= 0 ? v : null)} />
        </Field>
        <Field label={t('inventory.count.memo')} hint={t('inventory.count.memoHint')} className="sm:col-span-2">
          <TextInput value={memo} maxLength={300} onChange={(e) => setMemo(e.target.value)} />
        </Field>
      </div>
      {diff == null || !date ? (
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
        </div>
      ) : diff === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-ok-soft p-3">
          <p>{t('inventory.count.same')}</p>
          <Button onClick={onCancel}>{t('common.close')}</Button>
        </div>
      ) : (
        <ConfirmStep
          summary={
            <>
              <p>{t('inventory.count.summary', { booked: withUnit(item.on_hand_milli), counted: withUnit(counted!), diff: signed })}</p>
              <p className="mt-1 text-xs text-ink-2">{t(diff > 0 ? 'inventory.count.consequenceUp' : 'inventory.count.consequenceDown', { date: fmt.date(date) })}</p>
            </>
          }
          confirmLabel={t('inventory.count.confirm', { diff: signed, date: fmt.date(date) })}
          busy={adjust.isPending}
          error={adjust.error}
          onCancel={onCancel}
          onConfirm={() => adjust.mutate(undefined, { onSuccess: () => onDone(t('inventory.count.done', { diff: signed })) })}
        />
      )}
    </div>
  )
}
