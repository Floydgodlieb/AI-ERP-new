import { Card, PageHeader } from '../../components/ui'
import { InvoiceList } from '../../features/invoice/InvoiceList'
import { useI18n } from '../../lib/i18n'

export default function SalesPage() {
  const { t } = useI18n()
  return (
    <>
      <PageHeader title={t('sales.title')} />
      <Card flush>
        <InvoiceList kind="sale" />
      </Card>
    </>
  )
}
