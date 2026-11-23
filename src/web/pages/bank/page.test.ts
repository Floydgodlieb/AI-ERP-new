import { createElement as h } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToString } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { expect, test, vi } from 'vitest'
import type { ProposalView } from '../../../server/routes/ai'
import type { BankAccountRow, BankTxDetail, BankTxList, BankTxOptions, BankTxRow } from '../../../server/routes/bank'
import type { Account, TaxCode } from '../../../shared/types'
import { LanguageProvider } from '../../lib/i18n'
import BankPage from '.'

const RAW_KEY = /\b(common|bank)\.[a-z]/

const account: BankAccountRow = { id: 1, name: 'Zakelijke rekening', iban: 'NL00DEMO0123456789', currency: 'EUR', account_id: 11, balance_cents: 5836000, last_line_date: '2026-11-13', open_count: 2 }
const line = (over: Partial<BankTxRow>): BankTxRow => ({
  id: 5, bank_account_id: 1, date: '2026-11-12', amount_cents: 121000, counterparty_name: 'Bakkerij Jansen', counterparty_iban: 'NL00DEMO0987654321', description: 'Factuur 2026-0187',
  external_id: null, status: 'open', journal_entry_id: null, manual: 0, created_at: '2026-11-13T08:00:00.000Z', invoice_numbers: [], proposal_id: null, ...over,
})
const header = { total: 220, matched: 218, open: 2, open_in_cents: 121000, open_out_cents: 4250 }
const proposal = {
  id: 9, kind: 'bank_match', status: 'pending', bank_tx_id: 5, payload: { bank_tx_id: 5, allocations: [{ type: 'invoice', invoice_id: 187, amount_cents: 121000 }] },
  title: { nl: 'Betaling van factuur 2026-0187', en: 'Payment of invoice 2026-0187' }, certainty: 'sure',
  consequence: { nl: 'Boek de bankregel op factuur 2026-0187 van Bakkerij Jansen.', en: 'Book the bank line on invoice 2026-0187 of Bakkerij Jansen.' },
  evidence: [{ kind: 'check_ok', text: { nl: 'Bedrag is precies wat nog openstaat', en: 'Amount is exactly what is still open' } }],
} as unknown as ProposalView

function render(path: string, seed: (client: QueryClient) => void, lang = 'nl'): string {
  const client = new QueryClient()
  client.setQueryData(['/bank/accounts', null], [account])
  client.setQueryData(['/bank/transactions', { bank_account_id: 1, limit: 1 }], { rows: [], next_offset: null, header } satisfies BankTxList)
  seed(client)
  vi.stubGlobal('localStorage', { getItem: () => lang, setItem: () => {} })
  const html = renderToString(h(QueryClientProvider, { client }, h(LanguageProvider, null, h(MemoryRouter, { initialEntries: [path] }, h(BankPage)))))
  vi.unstubAllGlobals()
  return html.replaceAll('&nbsp;', ' ').replaceAll(String.fromCharCode(160), ' ').replaceAll('<!-- -->', '').replaceAll('&#x27;', "'")
}
const listKey = (status: string) => ['/bank/transactions', { bank_account_id: 1, status, text: '', from: null, to: null, limit: 50, offset: 0 }]

test('open lines show the suggestion with its consequence, or why there is none', () => {
  const seed = (client: QueryClient) => {
    client.setQueryData(listKey('open'), { rows: [line({ proposal_id: 9 }), line({ id: 6, amount_cents: -4250, counterparty_name: 'Bank', description: 'Kosten zakelijk pakket' })], next_offset: null, header } satisfies BankTxList)
    client.setQueryData(['/ai/proposals', { status: 'pending', kind: 'bank_match' }], [proposal])
  }
  const nl = render('/bank', seed)
  for (const text of [
    'Zakelijke rekening · NL00DEMO0123456789', '€ 58.360,00', 'bijgewerkt t/m 13 nov 2026', '218 van 220', '€ 1.210,00', '€ 42,50', 'Zoek matches', 'Sleep je bankbestand hierheen',
    'Betaling van factuur 2026-0187', 'Zeker', 'Boek de bankregel op factuur 2026-0187 van Bakkerij Jansen.', 'Bedrag is precies wat nog openstaat', 'Goedkeuren', 'Afwijzen', 'Anders',
    'Geen voorstel van Helder', 'Verklaar', '€ -42,50', '1–2 van 2', 'voorstel goedkeuren',
  ]) expect(nl).toContain(text)
  expect(nl).not.toMatch(RAW_KEY)
  const en = render('/bank', seed, 'en')
  for (const text of ['Find matches', '218 of 220', 'Payment of invoice 2026-0187', 'Certain', 'Approve', 'Reject', 'No proposal', 'Explain']) expect(en).toContain(text)
  expect(en).not.toMatch(RAW_KEY)
})

test('?status= presets the filter; processed lines say what they were booked to and carry the auto label', () => {
  const html = render('/bank?status=reconciled', (client) => {
    client.setQueryData(listKey('reconciled'), { rows: [line({ status: 'reconciled', journal_entry_id: 77, invoice_numbers: ['2026-0187'] }), line({ id: 6, status: 'reconciled', journal_entry_id: 78 })], next_offset: 50, header } satisfies BankTxList)
    client.setQueryData(['/ai/proposals', { status: 'approved', kind: 'bank_match' }], [{ ...proposal, status: 'approved', evidence: [{ kind: 'info', field: 'auto', text: { nl: 'Automatisch geboekt', en: 'Booked automatically' } }] }])
  })
  for (const text of ['Geboekt op factuur 2026-0187', '>auto<', 'Geboekt zonder factuur', 'Bekijk', '1–2 van 218']) expect(html).toContain(text)
  expect(html.match(/>auto</g)).toHaveLength(1)
  expect(html).not.toContain('Goedkeuren')
  expect(html).not.toMatch(RAW_KEY)
})

test('?tx= opens the line: the suggestion is filled in, the amounts add up and the button states the consequence', () => {
  const tx = line({})
  const detail: BankTxDetail = { transaction: tx, account, journal_entry_id: null, payments: [], proposal: { ...proposal, title_nl: '', title_en: '' } as unknown as BankTxDetail['proposal'] }
  const options: BankTxOptions = {
    transaction: tx,
    invoices: [
      { invoice_id: 187, kind: 'sale', credit_note: false, number: '2026-0187', external_ref: null, contact_id: 3, contact_name: 'Bakkerij Jansen', issue_date: '2026-10-14', due_date: '2026-11-13', currency: 'EUR', open_fc: 121000, open_cents: 121000,
        reasons: [{ code: 'number', text: { nl: 'Factuurnummer staat in de omschrijving', en: 'Invoice number is in the description' } }] },
      { invoice_id: 190, kind: 'sale', credit_note: false, number: '2026-0190', external_ref: null, contact_id: 4, contact_name: 'Lunchroom Vos', issue_date: '2026-10-20', due_date: '2026-11-19', currency: 'EUR', open_fc: 60500, open_cents: 60500, reasons: [] },
    ],
    accounts: [{ id: 44, code: '4400', name_nl: 'Kantoorkosten', name_en: 'Office costs' } as Account],
    tax_codes: [{ id: 2, direction: 'sale', name_nl: '21%', name_en: '21%' } as TaxCode],
    manual_matches: [{ ...tx, id: 3, manual: 1, status: 'reconciled', date: '2026-11-10' }],
  }
  const seed = (client: QueryClient) => {
    client.setQueryData(listKey('open'), { rows: [line({ proposal_id: 9 })], next_offset: null, header } satisfies BankTxList)
    client.setQueryData(['/bank/transactions/5', null], detail)
    client.setQueryData(['/bank/transactions/5/options', null], options)
  }
  const html = render('/bank?tx=5', seed)
  for (const text of [
    'Ingevuld volgens het voorstel van Helder', 'Koppel aan de betaling van 10 nov 2026', 'vervalt 13 nov 2026 · open € 1.210,00', 'Factuurnummer staat in de omschrijving', 'Lunchroom Vos',
    'value="1210,00"', 'Verdeeld: € 1.210,00 van € 1.210,00', 'Het klopt precies', 'Boek € 1.210,00 op factuur 2026-0187', 'Regel toevoegen',
  ]) expect(html).toContain(text)
  expect(html).not.toMatch(RAW_KEY)

  const done = render('/bank?tx=5', (client) => {
    seed(client)
    client.setQueryData(['/bank/transactions/5', null], {
      ...detail, transaction: { ...tx, status: 'reconciled', journal_entry_id: 77 }, journal_entry_id: 77, proposal: null,
      payments: [{ id: 1, invoice_id: 187, date: tx.date, amount_fc: 121000, amount_cents: 121000, method: 'bank', bank_tx_id: 5, journal_entry_id: 77, created_at: '', invoice_number: '2026-0187', invoice_kind: 'sale', contact_id: 3, contact_name: 'Bakkerij Jansen' }],
    } satisfies BankTxDetail)
  })
  for (const text of ['Verwerkt', 'Betaling van', 'href="/sales/187"', 'Ongedaan maken']) expect(done).toContain(text)
  expect(done).not.toContain('Regel toevoegen')
})

test('ux-UX-03: the balance tile says it is the balance in the books and what the open lines still add to it', () => {
  const seed = (client: QueryClient) => client.setQueryData(listKey('open'), { rows: [line({})], next_offset: null, header } satisfies BankTxList)
  const nl = render('/bank', seed)
  for (const text of ['Saldo volgens je boekhouding', 'nog 2 bankregels te verwerken: +€ 1.167,50']) expect(nl).toContain(text)
  expect(nl).not.toContain('Banksaldo')
  expect(render('/bank', seed, 'en')).toContain('2 bank lines still to process: +€1,167.50')
  const one = (client: QueryClient) => {
    seed(client)
    client.setQueryData(['/bank/transactions', { bank_account_id: 1, limit: 1 }], { rows: [], next_offset: null, header: { ...header, open: 1, open_in_cents: 0 } } satisfies BankTxList)
  }
  expect(render('/bank', one)).toContain('nog 1 bankregel te verwerken: € -42,50')
})
