import { Card, PageHeader, Segmented } from '../../components/ui'
import { useI18n, type Lang } from '../../lib/i18n'
import { AiCard, AutopilotCard, BillsCard } from './Ai'
import CompanyCard from './Company'
import { BankAccountsCard, FxCard } from './Money'
import StartOverCard from './StartOver'

/** Instellingen: one page, a card per subject; two columns on a wide screen. */
export default function SettingsPage() {
  const { t, lang, setLang } = useI18n()
  return (
    <>
      <PageHeader title={t('settings.title')} />
      <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-2">
        <div className="space-y-4">
          <CompanyCard />
          <BankAccountsCard />
          <FxCard />
        </div>
        <div className="space-y-4">
          <Card title={t('common.language')}>
            <Segmented<Lang> label={t('common.language')} value={lang} onChange={setLang} options={[{ value: 'nl', label: t('settings.lang.nl') }, { value: 'en', label: t('settings.lang.en') }]} />
            <p className="mt-2 text-xs text-ink-3">{t('settings.lang.hint')}</p>
          </Card>
          <AiCard />
          <AutopilotCard />
          <BillsCard />
          <StartOverCard />
        </div>
      </div>
    </>
  )
}
