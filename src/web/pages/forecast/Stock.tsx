import { useRef } from 'react'
import { Download, PackageCheck, ShoppingCart } from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import type { ItemDemand } from '../../../server/insights/demandInput'
import type { Formula } from '../../../shared/forecast/explain'
import { ForecastBand } from '../../components/charts'
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, Table, WhyPopover, downloadCsv, toCsv, type Column, type Tone } from '../../components/ui'
import { useApiQuery } from '../../lib/api'
import { cx } from '../../lib/cx'
import { useFmt } from '../../lib/format'
import { useI18n } from '../../lib/i18n'
import { useMeta } from '../../lib/meta'
import { termValue, unitText, whyProps } from '../overview/model'
import { demandPoints } from './model'

/** What the row asks of the owner, in one word. */
function state(d: ItemDemand): { key: string; tone: Tone } {
  if (d.reorder) return d.advice.alert ? { key: 'now', tone: 'danger' } : { key: 'reorder', tone: 'warn' }
  return d.status.status === 'ok' ? { key: 'ok', tone: 'ok' } : { key: d.status.status, tone: 'neutral' }
}

export function StockTab() {
  const { t, lang } = useI18n()
  const fmt = useFmt()
  const navigate = useNavigate()
  const today = useMeta().data?.today
  const [params, setParams] = useSearchParams()
  const detail = useRef<HTMLDivElement>(null)
  const demand = useApiQuery<ItemDemand[]>('/forecast/demand')

  if (demand.isError) return <ErrorState error={demand.error} onRetry={() => void demand.refetch()} />
  if (!demand.data) return <Skeleton className="h-80 w-full" />
  const rows = demand.data
  if (rows.length === 0)
    return (
      <Card>
        <EmptyState icon={PackageCheck} title={t('forecast.stock.none')} text={t('forecast.stock.noneText')} />
      </Card>
    )

  const name = (d: ItemDemand) => (lang === 'nl' ? d.item.name_nl : d.item.name_en) || d.item.name_nl
  const unit = (d: ItemDemand) => t(`forecast.unit.${d.item.unit}`)
  const amount = (d: ItemDemand, milli: number) => `${fmt.qty(milli)} ${unit(d)}`
  const picked = rows.find((d) => d.item.id === Number(params.get('item'))) ?? rows[0]
  const pick = (d: ItemDemand) => {
    const q = new URLSearchParams(params)
    q.set('item', String(d.item.id))
    setParams(q, { replace: true })
    detail.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }) // on a phone the detail sits below the list
  }

  const columns: Column<ItemDemand>[] = [
    { key: 'name', header: t('forecast.stock.product'), value: name },
    { key: 'state', header: t('forecast.stock.state'), value: (d) => t(`forecast.stock.is.${state(d).key}`), cell: (d) => <Badge tone={state(d).tone}>{t(`forecast.stock.is.${state(d).key}`)}</Badge> },
    {
      key: 'on_hand', header: t('forecast.stock.onHand'), value: (d) => d.on_hand_milli, format: 'qty',
      cell: (d) => (
        <>
          {fmt.qty(d.on_hand_milli)}
          {d.on_order_milli > 0 && <span className="block text-xs font-normal text-ink-3">{t('forecast.stock.plusOrdered', { qty: fmt.qty(d.on_order_milli) })}</span>}
        </>
      ),
    },
    { key: 'on_order', header: t('forecast.stock.onOrder'), value: (d) => d.on_order_milli, format: 'qty' },
    {
      // eight columns do not fit next to the detail card: what is on order and the stock-out date are second lines on screen, own columns in the CSV
      key: 'cover', header: t('forecast.stock.cover'), value: (d) => d.advice.days_of_cover, align: 'right',
      cell: (d) =>
        d.advice.days_of_cover == null ? '—' : (
          <>
            {unitText(d.advice.days_of_cover, 'day', lang)}
            {d.advice.stockout_date && <span className="block text-xs font-normal text-ink-3">{t('forecast.stock.until', { date: fmt.date(d.advice.stockout_date) })}</span>}
          </>
        ),
    },
    { key: 'stockout', header: t('forecast.stock.stockout'), value: (d) => d.advice.stockout_date, format: 'date' },
    {
      key: 'order_by', header: t('forecast.stock.orderBy'), value: (d) => d.advice.order_by_date, format: 'date',
      cell: (d) => d.advice.order_by_date && <span className={cx(d.advice.alert && 'font-medium text-danger')}>{fmt.date(d.advice.order_by_date)}</span>,
    },
    { key: 'suggested', header: t('forecast.stock.suggested'), value: (d) => d.advice.suggested_qty_milli, format: 'qty', cell: (d) => (d.advice.suggested_qty_milli ? amount(d, d.advice.suggested_qty_milli) : '—') },
  ]

  const d = picked
  const { advice } = d
  const fact = (label: string, value: string, why?: Formula, strong = false) => (
    <div className="flex items-baseline justify-between gap-3 border-b py-1.5 last:border-b-0">
      <dt className="flex flex-wrap items-center gap-x-2 text-ink-2">
        {label}
        {why && <WhyPopover {...whyProps(why, lang)} />}
      </dt>
      <dd className={cx('text-right tabular-nums', strong && 'font-semibold')}>{value}</dd>
    </div>
  )
  const notes = [
    d.demand.class === 'none' && t('forecast.stock.neverSold'),
    d.demand.class !== 'none' && d.demand.confidence === 'low' && t('forecast.stock.lowConfidence'),
    d.demand.outliers.length > 0 && t('forecast.stock.outliers', { n: d.demand.outliers.length }),
    ...d.on_order.map((o) => t(o.date ? 'forecast.stock.arrives' : 'forecast.stock.arrivesUnknown', { number: o.number ?? '', qty: amount(d, o.qty_milli), date: fmt.date(o.date) })),
  ].filter((n): n is string => !!n)

  return (
    <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_23rem] 2xl:grid-cols-[minmax(0,1fr)_28rem]">
      <Card flush className="min-w-0" title={t('forecast.stock.title')} action={
          <span className="flex items-center gap-2">
            <span className="text-xs text-ink-3">{t('forecast.stock.clickRow')}</span>
            <Button size="sm" variant="ghost" icon={Download} onClick={() => downloadCsv('voorraadprognose', toCsv(columns, rows, lang))}>
              {t('common.exportCsv')}
            </Button>
          </span>
        }
      >
        <Table columns={columns.filter((c) => c.key !== 'on_order' && c.key !== 'stockout')} rows={rows} rowKey={(r) => r.item.id} onRowClick={pick} selected={(r) => r === picked} />
      </Card>

      <div ref={detail} className="min-w-0">
        <Card title={name(d)} action={<Badge tone={state(d).tone}>{t(`forecast.stock.is.${state(d).key}`)}</Badge>}>
          <dl>
            {fact(t('forecast.stock.onHand'), amount(d, d.on_hand_milli))}
            {fact(t('forecast.stock.onOrder'), amount(d, d.on_order_milli))}
            {fact(t('forecast.stock.demand'), `${termValue({ value: d.demand.daily_milli, unit: 'milli_per_day' }, lang)}`)}
            {fact(t('forecast.stock.cover'), advice.days_of_cover == null ? '—' : unitText(advice.days_of_cover, 'day', lang))}
            {fact(t('forecast.stock.stockout'), advice.stockout_date ? `${fmt.date(advice.stockout_date)} · ${fmt.relDays(advice.stockout_date)}` : t('forecast.stock.noStockout'))}
            {fact(t('forecast.stock.reorderPoint'), amount(d, advice.reorder_point_milli), advice.explain.reorder_point)}
            {fact(t('forecast.stock.safety'), amount(d, advice.safety_stock_milli), advice.explain.safety_stock)}
            {fact(t('forecast.stock.orderBy'), advice.order_by_date ? `${fmt.date(advice.order_by_date)} · ${fmt.relDays(advice.order_by_date)}` : '—', undefined, true)}
            {fact(t('forecast.stock.suggested'), advice.suggested_qty_milli ? amount(d, advice.suggested_qty_milli) : t('forecast.stock.noOrder'), advice.explain.suggested, true)}
          </dl>
          {notes.length > 0 && (
            <ul className="mt-2 list-disc pl-4 text-xs text-ink-3">
              {notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {/* a proposal, not an order: the reorder tab prepares it and a person approves it */}
            <Button variant={d.reorder ? 'primary' : 'secondary'} icon={ShoppingCart} wrap onClick={() => navigate(`/purchases?tab=reorder&item=${d.item.id}`)}>
              {t('forecast.stock.toReorder')}
            </Button>
            <Button onClick={() => navigate(`/inventory/${d.item.id}`)}>{t('forecast.stock.toItem')}</Button>
          </div>
          <h3 className="mt-4 mb-2 text-xs font-medium text-ink-2">{t('forecast.stock.chart', { unit: unit(d) })}</h3>
          <ForecastBand
            label={t('forecast.stock.chart', { unit: unit(d) })}
            unit="qty"
            height={200}
            today={today ?? d.history.at(-1)?.period ?? ''}
            data={demandPoints(d.history, d.demand.period_days === 7 ? d.demand.per_period_milli : Math.round(d.demand.daily_milli * 7))}
          />
        </Card>
      </div>
    </div>
  )
}
