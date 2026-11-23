import { useSearchParams } from 'react-router-dom'
import { PageHeader, Tabs } from '../../components/ui'
import { useI18n } from '../../lib/i18n'
import { useCounts } from '../../lib/meta'
import { CashTab } from './Cash'
import { StockTab } from './Stock'

/** /forecast (money, with what-if levers in the query string) and /forecast?tab=stock (stock and demand per product). */
export default function ForecastPage() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const counts = useCounts().data
  const active = params.get('tab') === 'stock' ? 'stock' : 'cash'
  return (
    <>
      <PageHeader title={t('forecast.title')} subtitle={t(`forecast.subtitle.${active}`)}>
        <Tabs
          tabs={[{ id: 'cash', label: t('forecast.tab.cash') }, { id: 'stock', label: t('forecast.tab.stock'), count: counts?.reorder }]}
          active={active}
          onChange={(tab) => {
            // the levers stay in the query string, so coming back to the money tab shows the same what-if
            const q = new URLSearchParams(params)
            if (tab === 'stock') q.set('tab', tab)
            else q.delete('tab')
            setParams(q, { replace: true })
          }}
        />
      </PageHeader>
      {active === 'cash' ? <CashTab /> : <StockTab />}
    </>
  )
}
