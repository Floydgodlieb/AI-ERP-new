import { useSearchParams } from 'react-router-dom'
import { Card, PageHeader, Tabs } from '../../components/ui'
import { useI18n } from '../../lib/i18n'
import { useCounts } from '../../lib/meta'
import BillsTab from './BillsTab'
import OrdersTab from './OrdersTab'
import ReorderTab from './ReorderTab'

const TABS = { bills: BillsTab, orders: OrdersTab, reorder: ReorderTab }
type TabId = keyof typeof TABS
const IDS = Object.keys(TABS) as TabId[]

/** Tabs container: /purchases?tab=bills|orders|reorder. Each tab is its own file. */
export default function PurchasesPage() {
  const { t } = useI18n()
  const [params, setParams] = useSearchParams()
  const counts = useCounts().data
  const active = IDS.find((id) => id === params.get('tab')) ?? 'bills'
  const Tab = TABS[active]
  return (
    <>
      <PageHeader title={t('purchases.title')}>
        <Tabs
          tabs={IDS.map((id) => ({ id, label: t(`purchases.tab.${id}`), count: id === 'reorder' ? counts?.reorder : undefined }))}
          active={active}
          onChange={(tab) => setParams({ tab }, { replace: true })}
        />
      </PageHeader>
      {/* the reorder advice is a card per supplier; the other tabs are one list */}
      {active === 'reorder' ? (
        <Tab />
      ) : (
        <Card flush>
          <Tab />
        </Card>
      )}
    </>
  )
}
