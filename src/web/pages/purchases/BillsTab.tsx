import { InvoiceList } from '../../features/invoice/InvoiceList'

/** The bills tab of /purchases: the same list as sales invoices, for the other side. */
export default function BillsTab() {
  return <InvoiceList kind="purchase" />
}
