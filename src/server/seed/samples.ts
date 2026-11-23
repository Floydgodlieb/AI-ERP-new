// Sample documents for the demo company: files to drop into Helder (samples/), and the handful that is already in
// the inbox on first start. Everything is read from a seeded database, so suppliers, customers, products, prices and
// open invoices are the ones the app shows. Fictional, and the same database always gives the same bytes.
// Run: npx tsx src/server/seed/samples.ts (writes samples/ for today's demo company).
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { addDays, addMonths, type ISODate } from '../../shared/dates'
import { lineNet, taxOn } from '../../shared/money'
import type { CompanyProfile, Contact, Item, L10n } from '../../shared/types'
import { writeTextPdf } from '../ai/textpdf'
import { today } from '../clock'
import { getCompany } from '../core/company'
import { listInvoices, type InvoiceListRow } from '../core/documents'
import { listContacts, listItems, listTaxCodes } from '../core/masterdata'
import { all, get, openDb, type DB } from '../db'
import { buildUbl } from '../einvoice/ubl'
import { ITEMS, kvk, nlIban, nlVat } from './data'
import { seedDemo } from './index'

export interface Sample {
  name: string; mime: string; bytes: Uint8Array
  shows: L10n // one sentence for the README
  /** What the inbox makes of it (bank files: absent). `contact` is the matched contact, null = a new one is proposed. */
  expect?: { kind: 'bill' | 'invoice'; certainty: 'sure' | 'check' | 'unsure'; contact: string | null }
}

// ------------------------------------------------------------------ text

const NL_MONTHS = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december']
const EN_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const utf8 = (s: string) => new TextEncoder().encode(s)
const grouped = (cents: number, thousands: string, decimal: string) =>
  `${String(Math.floor(Math.abs(cents) / 100)).replace(/\B(?=(\d{3})+$)/g, thousands)}${decimal}${String(Math.abs(cents) % 100).padStart(2, '0')}`
const eur = (cents: number) => `${cents < 0 ? '-' : ''}€ ${grouped(cents, '.', ',')}`
const usd = (cents: number) => `$${grouped(cents, ',', '.')}`
const dmy = (d: ISODate) => `${d.slice(8)}-${d.slice(5, 7)}-${d.slice(0, 4)}`
const longDate = (d: ISODate) => `${Number(d.slice(8))} ${EN_MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}`
const spaced = (iban: string) => iban.replace(/(.{4})(?=.)/g, '$1 ')
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const digits = (s: string) => s.replace(/\D/g, '')

type Party = Pick<Contact, 'name' | 'street' | 'postal_code' | 'city' | 'company_no' | 'vat_id' | 'iban' | 'email'>
interface Line { text: string; qty: number; price: number; rate: number; printed?: number } // whole units, cents, basis points; `printed` = a wrong line total

/** A Dutch invoice or credit note as monospaced text: the layout the rules reader is tested on. */
function invoiceNl(from: Party, to: CompanyProfile, o: { number: string; date: ISODate; due?: ISODate; credit?: boolean; lines: Line[] }): string[] {
  const rows = o.lines.map((l) => ({ ...l, net: l.printed ?? lineNet(l.qty * 1000, l.price) }))
  const row = (label: string, amount: number) => `${label.padEnd(70)}${eur(amount).padStart(14)}`
  const rates = [...new Set(rows.map((r) => r.rate))].sort((a, b) => a - b)
    .map((rate) => ({ rate, base: rows.filter((r) => r.rate === rate).reduce((sum, r) => sum + r.net, 0) }))
  const net = rows.reduce((sum, r) => sum + r.net, 0)
  return [
    from.name,
    `${from.street}, ${from.postal_code} ${from.city}`,
    `KvK ${from.company_no} | BTW ${from.vat_id}`,
    `IBAN ${spaced(from.iban!)}${from.email ? ` | ${from.email}` : ''}`,
    '',
    o.credit ? 'CREDITNOTA' : 'FACTUUR',
    `${o.credit ? 'Creditnotanummer' : 'Factuurnummer'}: ${o.number}`,
    `${o.credit ? 'Datum' : 'Factuurdatum'}: ${dmy(o.date)}`,
    ...(o.due ? [`Vervaldatum: ${dmy(o.due)}`] : []),
    '',
    `Aan: ${to.name}, ${to.street}, ${to.postal_code} ${to.city}`,
    '',
    `${'Omschrijving'.padEnd(44)}${'Aantal'.padStart(7)}${'Prijs'.padStart(12)}${'BTW'.padStart(7)}${'Bedrag'.padStart(14)}`,
    ...rows.map((r) => `${r.text.padEnd(44)}${String(r.qty).padStart(7)}${eur(r.price).padStart(12)}${`${r.rate / 100}%`.padStart(7)}${eur(r.net).padStart(14)}`),
    '',
    row('Subtotaal excl. BTW', net),
    ...rates.map((r) => row(`BTW ${r.rate / 100}% over ${eur(r.base)}`, taxOn(r.base, r.rate))),
    row(o.credit ? 'Totaal creditbedrag' : 'Totaal te betalen', net + rates.reduce((sum, r) => sum + taxOn(r.base, r.rate), 0)),
    '',
    o.credit ? 'Het bedrag wordt verrekend met uw eerstvolgende factuur.' : 'Gelieve te betalen voor de vervaldatum o.v.v. het factuurnummer.',
  ]
}

function orderMail(from: Contact, to: CompanyProfile, date: ISODate, subject: string, body: string[]): string {
  const day = `${DAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}, ${Number(date.slice(8))} ${EN_MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3)} ${date.slice(0, 4)}`
  return [
    `From: ${from.name} <${from.email}>`, `To: ${to.email}`, `Subject: ${subject}`, `Date: ${day} 08:42:00 +0100`,
    `Message-ID: <${digits(date)}.0842@${from.email!.split('@')[1]}>`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: 7bit',
    '', ...body, from.name, `${from.street}, ${from.postal_code} ${from.city}`, '',
  ].join('\r\n')
}

// ------------------------------------------------------------------ what the database knows

function known(db: DB) {
  const contacts = listContacts(db)
  const items = listItems(db)
  return {
    company: getCompany(db),
    contact: (name: string): Contact => contacts.find((c) => c.name === name)!,
    item: (sku: string): Item => items.find((i) => i.sku === sku)!,
    /** An invoice line for one of the supplier's products at its purchase price. */
    buy: (sku: string, qty: number, prefix = ''): Line => {
      const it = items.find((i) => i.sku === sku)!
      const rate = get<{ rate_bp: number }>(db, 'SELECT rate_bp FROM tax_codes WHERE id = ?', it.purchase_tax_code_id)!.rate_bp
      return { text: prefix + it.name_nl, qty, price: it.purchase_price_cents, rate }
    },
  }
}

/** A company Helder has never heard of, with identifiers that pass the checks. */
const stranger = (n: number, name: string, street: string, postal_code: string, city: string, email: string): Party =>
  ({ name, street, postal_code, city, company_no: kvk(n), vat_id: nlVat(n), iban: nlIban(n), email })

const pdf = (name: string, lines: string[], shows: L10n, expect: Sample['expect']): Sample => ({ name, mime: 'application/pdf', bytes: writeTextPdf(lines), shows, expect })

// ------------------------------------------------------------------ the inbox on first start

/** Already waiting when the demo opens: one bill of each certainty and a customer's order. */
export function inboxFiles(db: DB, asOf: ISODate): Sample[] {
  const k = known(db)
  const [lindhout, accountant, cafe] = [k.contact('Baristagroothandel Lindhout B.V.'), k.contact('Stam & Wolters Accountants'), k.contact('Bakkerij Korst en Kruim')]
  const studio = stranger(71, 'Fotostudio Lichtval V.O.F.', 'Wijnhaven 27', '3311 KL', 'Dordrecht', 'info@fotostudiolichtval.example')
  return [
    pdf('factuur-lindhout-BL-88412.pdf', invoiceNl(lindhout, k.company, {
      number: 'BL-88412', date: addDays(asOf, -1), due: addDays(asOf, 29), lines: [k.buy('ACC-KAN', 12), k.buy('ACC-TMP', 5), k.buy('ACC-ONT', 12)],
    }), { nl: 'Nette factuur van een bekende leverancier', en: 'Clean bill from a known supplier' }, { kind: 'bill', certainty: 'sure', contact: lindhout.name }),
    pdf('factuur-fotostudio-2026-117.pdf', invoiceNl(studio, k.company, {
      number: `${asOf.slice(0, 4)}-117`, date: addDays(asOf, -2), due: addDays(asOf, 12),
      lines: [{ text: 'Productfotografie nieuwe melanges', qty: 1, price: 650_00, rate: 2100 }, { text: 'Reiskosten', qty: 1, price: 38_00, rate: 2100 }],
    }), { nl: 'Factuur van een leverancier die Helder nog niet kent', en: 'Bill from a supplier Helder does not know yet' }, { kind: 'bill', certainty: 'check', contact: null }),
    pdf('factuur-accountant-SW-4471.pdf', invoiceNl(accountant, k.company, {
      number: 'SW-4471', date: addDays(asOf, -3), due: addDays(asOf, 27),
      lines: [{ text: 'Advies bedrijfsfinanciering (uren)', qty: 4, price: 95_00, rate: 2100, printed: 390_00 }, { text: 'Opstellen liquiditeitsprognose', qty: 1, price: 250_00, rate: 2100 }],
    }), { nl: 'Factuur met een rekenfout: 4 x 95,00 is geen 390,00', en: 'Bill with an arithmetic error: 4 x 95.00 is not 390.00' }, { kind: 'bill', certainty: 'unsure', contact: accountant.name }),
    {
      name: 'bestelling-bakkerij.eml', mime: 'message/rfc822',
      bytes: utf8(orderMail(cafe, k.company, asOf, 'Bestelling', [
        'Goedemorgen,', '', 'Graag bestellen wij voor deze week:', '',
        `- 16 x ${k.item('KOF-FIL').name_nl}`, `- 4 x ${k.item('ACC-FILT').name_nl}`, `- 2 x ${k.item('ACC-KAN').name_nl}`,
        '', 'Alvast bedankt!', '', 'Met vriendelijke groet,', 'Jolanda',
      ])),
      shows: { nl: 'Bestelling per e-mail van een bekende klant', en: 'Order by e-mail from a known customer' }, expect: { kind: 'invoice', certainty: 'sure', contact: cafe.name },
    },
  ]
}

// ------------------------------------------------------------------ samples/

/** The files of samples/ (README included) for a database seeded as of `asOf`. */
export function sampleFiles(db: DB, asOf: ISODate): Sample[] {
  const k = known(db)
  const [vouw, lindhout, parcels, mirador, cafe] = ['Verpakkingshuis De Vouw B.V.', 'Baristagroothandel Lindhout B.V.', 'Pakketdienst Snelweg B.V.', 'Cooperativa Cafetera Alto Mirador', 'Espressobar Zwarte Kat'].map(k.contact)
  const burner = stranger(70, 'Brandertechniek Van Rossum B.V.', 'Ambachtsweg 9', '4201 HM', 'Gorinchem', 'service@brandertechniekvanrossum.example')

  const files: Sample[] = [
    pdf('1-factuur-verpakkingshuis.pdf', invoiceNl(vouw, k.company, {
      number: 'VP-118377', date: addDays(asOf, -2), due: addDays(asOf, 28), lines: [k.buy('ACC-SUI', 20), k.buy('ACC-BEK', 30), k.buy('ACC-DEK', 20)],
    }), { nl: 'Nette Nederlandse factuur met 9% en 21% btw van een bekende leverancier, op voorraadartikelen', en: 'Clean Dutch bill with 9% and 21% VAT from a known supplier, on stock items' },
    { kind: 'bill', certainty: 'sure', contact: vouw.name }),
    pdf('2-factuur-nieuwe-leverancier.pdf', invoiceNl(burner, k.company, {
      number: `F${asOf.slice(0, 4)}-0931`, date: addDays(asOf, -4), due: addDays(asOf, 10),
      lines: [{ text: 'Jaarlijkse onderhoudsbeurt koffiebrander', qty: 1, price: 480_00, rate: 2100 }, { text: 'Voorrijkosten', qty: 1, price: 45_00, rate: 2100 }],
    }), { nl: 'Factuur van een leverancier die Helder nog niet kent: bij goedkeuren wordt de leverancier aangemaakt', en: 'Bill from a supplier Helder does not know yet: approving it creates the supplier' },
    { kind: 'bill', certainty: 'check', contact: null }),
    pdf('3-factuur-telfout.pdf', invoiceNl(parcels, k.company, {
      number: 'PS-60518', date: addDays(asOf, -3), due: addDays(asOf, 27),
      lines: [{ text: 'Pakketzendingen spoed', qty: 38, price: 9_40, rate: 2100, printed: 375_20 }, { text: 'Brandstoftoeslag', qty: 1, price: 18_50, rate: 2100 }],
    }), { nl: 'Factuur waarvan een regel niet klopt (38 x 9,40 is geen 375,20): Helder wijst de fout aan', en: 'Bill with a line that does not add up (38 x 9.40 is not 375.20): Helder points at the error' },
    { kind: 'bill', certainty: 'unsure', contact: parcels.name }),
    pdf('4-creditnota-lindhout.pdf', invoiceNl(lindhout, k.company, {
      number: 'BL-CN-0214', date: addDays(asOf, -1), credit: true, lines: [k.buy('ACC-KAN', -6, 'Retour: ')],
    }), { nl: 'Creditfactuur van een bekende leverancier: wordt een inkoopfactuur met negatieve bedragen', en: 'Credit note from a known supplier: becomes a bill with negative amounts' },
    { kind: 'bill', certainty: 'check', contact: lindhout.name }),
    pdf('5-invoice-usd.pdf', usdInvoice(mirador, k.company, asOf, k.item('KOF-COL')),
      { nl: 'Engelstalige factuur in dollars: omgerekend tegen de koers van de factuurdatum, met de vraag om de btw bij invoer na te kijken', en: 'English-language invoice in US dollars: converted at the rate of the invoice date, with a note to check the import VAT' },
      { kind: 'bill', certainty: 'check', contact: mirador.name }),
    {
      name: '6-bestelling-espressobar.eml', mime: 'message/rfc822',
      bytes: utf8(orderMail(cafe, k.company, asOf, 'bestelling voor donderdag', [
        'Hoi!', '', 'We zitten bijna zonder, kunnen jullie donderdag weer langskomen? Dit hebben we nodig:', '',
        '- 12 kg Donkere branding', '- 8 kg Colombia Huila', '- 3 x Reinigingstabletten', '- 2 x Melkkan 600 ml',
        '', 'Dankjewel alvast!', '', 'Groetjes,', 'Marit',
      ])),
      shows: { nl: 'Bestelling per e-mail in gewone taal: wordt een conceptfactuur met jouw producten en prijzen', en: 'Order by e-mail in everyday Dutch: becomes a draft invoice with your products and prices' },
      expect: { kind: 'invoice', certainty: 'check', contact: cafe.name },
    },
    {
      name: '7-e-factuur-lindhout.xml', mime: 'application/xml', bytes: utf8(ublBill(db, lindhout, k.company, asOf, [k.item('ACC-TMP'), k.item('ACC-RNG'), k.item('ACC-ONT')])),
      shows: { nl: 'E-factuur (UBL 2.1): de velden worden exact overgenomen, er wordt niets geraden', en: 'E-invoice (UBL 2.1): the fields are taken over exactly, nothing is guessed' },
      expect: { kind: 'bill', certainty: 'sure', contact: lindhout.name },
    },
    ...bankFiles(db, asOf, k.company),
  ]
  return [...files, { name: 'README.md', mime: 'text/markdown', bytes: utf8(readme(files, asOf)), shows: { nl: '', en: '' } }]
}

function usdInvoice(from: Contact, to: CompanyProfile, asOf: ISODate, coffee: Item): string[] {
  const qty = 140
  const price = ITEMS.find((i) => i.sku === coffee.sku)!.cost // the item itself carries the price in euros
  const total = lineNet(qty * 1000, price)
  return [
    from.name,
    `${from.street}, ${from.postal_code} ${from.city}, Colombia`,
    `E-mail: ${from.email}`,
    '',
    'INVOICE',
    'Invoice No: AM-2291',
    `Invoice Date: ${longDate(addDays(asOf, -5))}`,
    `Due Date: ${longDate(addDays(asOf, 40))}`,
    `Bill To: ${to.name}, ${to.street}, ${to.postal_code} ${to.city}, Netherlands`,
    '',
    `${'Description'.padEnd(40)}${'Qty'.padStart(6)}${'Unit Price'.padStart(14)}${'Amount'.padStart(16)}`,
    `${coffee.name_en.padEnd(40)}${String(qty).padStart(6)}${usd(price).padStart(14)}${usd(total).padStart(16)}`,
    '',
    `${'Subtotal'.padEnd(60)}${usd(total).padStart(16)}`,
    `${'Total Due (USD)'.padEnd(60)}${usd(total).padStart(16)}`,
    '',
    'All amounts in US dollars (USD). Export sale, no VAT charged. Payment terms: 45 days net.',
  ]
}

/** The supplier's own e-invoice: built as the sales invoice it is for them, with our company as the buyer. */
function ublBill(db: DB, from: Contact, to: CompanyProfile, asOf: ISODate, items: Item[]): string {
  const taxCodes = listTaxCodes(db)
  const vat = taxCodes.find((t) => t.code === 'NL-S-21')!
  const lines = items.map((it, i) => ({
    id: i + 1, invoice_id: 1, line_no: i + 1, item_id: null, description: it.name_nl, qty_milli: 12_000, unit_price_fc: it.purchase_price_cents, discount_bp: 0,
    tax_code_id: vat.id, account_id: 1, net_fc: lineNet(12_000, it.purchase_price_cents), unit: it.unit, item_name: it.name_nl,
  }))
  const net = lines.reduce((sum, l) => sum + l.net_fc, 0)
  const tax = taxOn(net, vat.rate_bp)
  const date = addDays(asOf, -1)
  const stamp = `${date} 09:00:00`
  return buildUbl({
    invoice: {
      id: 1, kind: 'sale', status: 'posted', number: 'BL-88467', external_ref: null, contact_id: 1, issue_date: date, due_date: addDays(date, 30),
      currency: 'EUR', fx_rate_micro: 1_000_000, credit_of_id: null, net_fc: net, tax_fc: tax, gross_fc: net + tax, net_cents: net, tax_cents: tax, gross_cents: net + tax,
      paid_fc: 0, journal_entry_id: 1, document_id: null, po_id: null, notes: null, origin: 'seed', created_at: stamp, posted_at: stamp,
    },
    lines, taxCodes, taxLines: [{ tax_code_id: vat.id, code: vat.code, rate_bp: vat.rate_bp, base_fc: net, tax_fc: tax }],
    seller: {
      name: from.name, legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR', company_no: from.company_no!, vat_id: from.vat_id!, iban: from.iban!,
      email: from.email!, phone: '', street: from.street!, postal_code: from.postal_code!, city: from.city!, country: from.country, vat_period: 'quarter',
    },
    buyer: {
      ...from, id: 1, kind: 'customer', name: to.name, company_no: to.company_no, vat_id: to.vat_id, iban: null, email: to.email,
      street: to.street, postal_code: to.postal_code, city: to.city, country: to.country, einvoice_id: null,
    },
  })
}

// ------------------------------------------------------------------ bank statements

interface BankLine { amount: number; name: string; iban: string | null; text: string } // + in, - out

/**
 * Two statements of today: customers paying open invoices, our payments of open bills, and the next collection of
 * four monthly costs. Invoices that an open line of the seeded statement already pays are left alone.
 */
function bankFiles(db: DB, asOf: ISODate, company: CompanyProfile): Sample[] {
  const paid = all<{ description: string }>(db, "SELECT description FROM bank_transactions WHERE status = 'open'").map((t) => digits(t.description))
  const ibanOf = (id: number) => get<{ iban: string | null }>(db, 'SELECT iban FROM contacts WHERE id = ?', id)!.iban
  const free = (kind: 'sale' | 'purchase') => listInvoices(db, { kind, open: true })
    .filter((i) => i.currency === 'EUR' && i.paid_fc === 0 && i.gross_fc > 0 && i.due_date >= addDays(asOf, -14) && ![i.number, i.external_ref].some((n) => n && paid.some((p) => p.includes(digits(n)))))
    .sort((a, b) => (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : a.id - b.id))
  const says = [(n: string) => `Factuur ${n}`, (n: string) => n, (n: string) => `fact. ${digits(n)}`, (n: string) => `Betaling factuur ${n}, bedankt`]
  const received = (i: InvoiceListRow, n: number): BankLine => ({ amount: i.gross_fc, name: i.contact_name, iban: ibanOf(i.contact_id), text: says[n % says.length](i.number!) })
  const sent = (i: InvoiceListRow): BankLine => ({ amount: -i.gross_fc, name: i.contact_name, iban: ibanOf(i.contact_id), text: `Factuur ${i.external_ref}` })
  /** The collection after the last one in the books: same payee and amount, the month moved on. */
  const collected = (payee: string): BankLine[] => {
    const last = get<{ date: ISODate; amount_cents: number; counterparty_iban: string | null; description: string }>(db,
      'SELECT date, amount_cents, counterparty_iban, description FROM bank_transactions WHERE counterparty_name = ? AND description LIKE ? ORDER BY date DESC, id DESC LIMIT 1', payee, 'Incasso%')
    if (!last) return []
    const next = addMonths(last.date, 1)
    return [{ amount: last.amount_cents, name: payee, iban: last.counterparty_iban, text: last.description.replace(/\S+ \d{4}$/, `${NL_MONTHS[Number(next.slice(5, 7)) - 1]} ${next.slice(0, 4)}`) }]
  }
  const sales = free('sale').map(received)
  const bills = free('purchase').map(sent)
  const camt = [...sales.slice(0, 5), ...bills.slice(0, 1), ...collected('Wielink Autolease B.V.'), ...collected('Belnet Zakelijk')]
  const csv = [...sales.slice(5, 8), ...bills.slice(1, 2), ...collected('Kassakoppel B.V.'), ...collected('Polderzeker Verzekeringen')]
  const ymd = digits(asOf)

  const entry = (l: BankLine, i: number) => {
    const [ind, party] = l.amount > 0 ? ['CRDT', 'Dbtr'] : ['DBIT', 'Cdtr']
    const amt = `<Amt Ccy="EUR">${(Math.abs(l.amount) / 100).toFixed(2)}</Amt><CdtDbtInd>${ind}</CdtDbtInd>`
    return `      <Ntry>
        ${amt}
        <Sts><Cd>BOOK</Cd></Sts>
        <BookgDt><Dt>${asOf}</Dt></BookgDt>
        <AcctSvcrRef>DEMO${ymd}${String(i + 1).padStart(4, '0')}</AcctSvcrRef>
        <NtryDtls><TxDtls>
          ${amt}
          <RltdPties><${party}><Pty><Nm>${xml(l.name)}</Nm></Pty></${party}>${l.iban ? `<${party}Acct><Id><IBAN>${l.iban}</IBAN></Id></${party}Acct>` : ''}</RltdPties>
          <RmtInf><Ustrd>${xml(l.text)}</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
      </Ntry>`
  }
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`
  const nl = (cents: number) => grouped(cents, '', ',')
  return [
    {
      name: '8-bankafschrift-camt053.xml', mime: 'application/xml',
      bytes: utf8(`<?xml version="1.0" encoding="UTF-8"?>
<!-- Demo statement (fictional) for the Helder demo company as of ${asOf}; not a real bank export. -->
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>DEMO-${ymd}-1</MsgId><CreDtTm>${asOf}T18:00:00+01:00</CreDtTm></GrpHdr>
    <Stmt>
      <Id>DEMO-STMT-${ymd}</Id>
      <Acct><Id><IBAN>${company.iban}</IBAN></Id><Ccy>EUR</Ccy></Acct>
${camt.map(entry).join('\n')}
    </Stmt>
  </BkToCstmrStmt>
</Document>
`),
      shows: {
        nl: `Bankafschrift (CAMT.053) met ${camt.length} regels: klanten die openstaande facturen betalen, een betaalde inkoopfactuur en twee maandelijkse incasso's`,
        en: `Bank statement (CAMT.053) with ${camt.length} lines: customers paying open invoices, a bill we paid and two monthly direct debits`,
      },
    },
    {
      name: '9-bankafschrift-ing.csv', mime: 'text/csv',
      bytes: utf8([
        ['Datum', 'Naam / Omschrijving', 'Rekening', 'Tegenrekening', 'Code', 'Af Bij', 'Bedrag (EUR)', 'Mutatiesoort', 'Mededelingen', 'Saldo na mutatie', 'Tag'],
        ...csv.map((l) => {
          const debit = l.text.startsWith('Incasso')
          return [ymd, l.name, company.iban, l.iban ?? '', debit ? 'IC' : 'OV', l.amount > 0 ? 'Bij' : 'Af', nl(l.amount), debit ? 'Incasso' : 'Overschrijving',
            `Naam: ${l.name} Omschrijving: ${l.text}${l.iban ? ` IBAN: ${l.iban}` : ''}`, '', '']
        }),
      ].map((cells) => cells.map(q).join(';')).join('\r\n') + '\r\n'),
      shows: {
        nl: `Bankafschrift (ING CSV) met ${csv.length} regels van dezelfde soort; de regels zijn andere dan in het CAMT-bestand`,
        en: `Bank statement (ING CSV) with ${csv.length} lines of the same kind; the lines differ from those in the CAMT file`,
      },
    },
  ]
}

// ------------------------------------------------------------------ README

const CERTAINTY = { sure: ['zeker', 'sure'], check: ['controleer', 'check'], unsure: ['onzeker', 'unsure'] }

function readme(files: Sample[], asOf: ISODate): string {
  const list = (nl: boolean) => files.map((f) => {
    const e = f.expect
    const result = !e ? (nl ? 'Importeer op het scherm Bank; Helder stelt daarna per regel een match voor.' : 'Import on the Bank screen; Helder then suggests a match for each line.')
      : nl ? `Voorstel: ${e.kind === 'bill' ? 'inkoopfactuur' : 'verkoopfactuur (concept)'}, ${CERTAINTY[e.certainty][0]} (${e.contact ?? 'nieuwe leverancier'})`
      : `Proposal: ${e.kind === 'bill' ? 'bill' : 'sales invoice (draft)'}, ${CERTAINTY[e.certainty][1]} (${e.contact ?? 'new supplier'})`
    return `- \`${f.name}\` - ${nl ? f.shows.nl : f.shows.en}. ${result}`
  }).join('\n')
  return `# Voorbeeldbestanden / Sample files

Gemaakt voor het demobedrijf van **${asOf}** / generated for the demo company as of **${asOf}**.

## Nederlands

Sleep een bestand naar de Inbox van Helder (bankafschriften: scherm Bank) en kijk wat er gebeurt. Alles is verzonnen.
De bestanden horen bij het demobedrijf van de datum hierboven: op een andere dag heeft het demobedrijf andere
factuurnummers en bedragen, en passen vooral de bankafschriften niet meer. Maak ze dan opnieuw:
\`npx tsx src/server/seed/samples.ts\`.

${list(true)}

## English

Drop a file into Helder's Inbox (bank statements: the Bank screen) and see what happens. Everything is fictional.
The files belong to the demo company of the date above: on another day the demo company has other invoice numbers
and amounts, and the bank statements in particular no longer fit. Generate them again:
\`npx tsx src/server/seed/samples.ts\`.

${list(false)}
`
}

// ------------------------------------------------------------------ npx tsx src/server/seed/samples.ts

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const asOf = today()
  const db = openDb(':memory:')
  seedDemo(db, asOf)
  const dir = join(fileURLToPath(new URL('../../..', import.meta.url)), 'samples')
  mkdirSync(dir, { recursive: true })
  const files = sampleFiles(db, asOf)
  for (const f of files) writeFileSync(join(dir, f.name), f.bytes)
  console.log(`[helder] ${files.length} sample files for the demo company as of ${asOf} written to ${dir}`)
}
