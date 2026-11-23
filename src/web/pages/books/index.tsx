import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { PageHeader, Tabs } from '../../components/ui'
import { useDrill } from '../../features/drill'
import { useI18n } from '../../lib/i18n'
import AccountsTab from './AccountsTab'
import IntegrityTab from './IntegrityTab'
import JournalTab from './JournalTab'
import ReportsTab from './ReportsTab'

const TABS = { reports: ReportsTab, journal: JournalTab, accounts: AccountsTab, integrity: IntegrityTab }
type TabId = keyof typeof TABS
const IDS = Object.keys(TABS) as TabId[]

/** Tabs container: /books?tab=reports|journal|accounts|integrity. /books?entry=<id> opens that entry over the journal. */
export default function BooksPage() {
  const { t } = useI18n()
  const { openEntry } = useDrill()
  const [params, setParams] = useSearchParams()
  const entry = Number(params.get('entry')) || null
  const active = IDS.find((id) => id === params.get('tab')) ?? (entry ? 'journal' : 'reports')
  const Tab = TABS[active]
  useEffect(() => {
    if (entry) openEntry(entry)
  }, [entry, openEntry])
  return (
    <>
      <PageHeader title={t('books.title')}>
        <div className="print:hidden">
          <Tabs tabs={IDS.map((id) => ({ id, label: t(`books.tab.${id}`) }))} active={active} onChange={(tab) => setParams({ tab }, { replace: true })} />
        </div>
      </PageHeader>
      <Tab />
    </>
  )
}
