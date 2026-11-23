// The demo company's master data. Everything is invented: names, addresses and numbers belong to nobody.
// Identifiers are generated with their real check digits, so they pass the same validators a user's input does.
import type { CompanyProfile } from '../../shared/types'

const mod97 = (s: string) => [...s].reduce((r, ch) => {
  const v = parseInt(ch, 36)
  return (r * (v > 9 ? 100 : 10) + v) % 97
}, 0)
const digits = (n: number, len: number) => String(n).padStart(len, '0')

export const iban = (country: string, bban: string) => `${country}${digits(98 - mod97(`${bban}${country}00`), 2)}${bban}`
/** Dutch IBAN at the bank 'DEMO', which does not exist. */
export const nlIban = (n: number) => iban('NL', `DEMO${digits(1_000_000_007 + n * 7_654_321, 10)}`)
export const kvk = (n: number) => digits(60_000_000 + n * 104_729, 8)
/** Dutch btw-id of a legal entity: nine digits that pass the 11-proef. */
export function nlVat(n: number): string {
  for (let base = 80_000_000 + n * 13_577; ; base++) {
    const check = [...String(base)].reduce((s, d, i) => s + Number(d) * (9 - i), 0) % 11
    if (check < 10) return `NL${base}${check}B01`
  }
}
const beVat = (n: number) => `BE${digits(n, 8)}${digits(97 - (n % 97), 2)}`
// shortcut: German, Italian, Danish and British VAT ids only have the right shape (the core stores foreign ids unchecked); add their check digits when a validator for them exists

export const COMPANY: CompanyProfile = {
  name: 'De Zevende Boon Koffiebranders B.V.', legal_form: 'bv', jurisdiction: 'NL', base_currency: 'EUR',
  company_no: kvk(0), vat_id: nlVat(0), iban: nlIban(0),
  email: 'administratie@zevendeboon.example', phone: '078 555 01 40',
  street: 'Roosterkade 14', postal_code: '3311 ZB', city: 'Dordrecht', country: 'NL', vat_period: 'quarter',
}

// ------------------------------------------------------------------ customers

export interface CustomerDef {
  name: string; city: string; country: string; type: 'cafe' | 'office' | 'shop' | 'consumer'
  days: number[] // weekdays they order on, 1 = Monday
  every: 1 | 2 // every week or every other week
  kg: number // coffee per order
  coffee: string[] // favourite coffees, most bought first
  pay: number // days from invoice to payment
  terms: number
  vat?: string // foreign VAT id; Dutch ones are generated
  plan?: boolean // has a maintenance plan, invoiced monthly
  /** drift: pays later and later; bad: stopped paying and then stopped ordering */
  story?: 'drift' | 'bad'
}

const c = (name: string, city: string, type: CustomerDef['type'], days: number[], kg: number, coffee: string, pay: number, terms = 30, extra: Partial<CustomerDef> = {}): CustomerDef =>
  ({ name, city, country: 'NL', type, days, every: 1, kg, coffee: coffee.split(' '), pay, terms, ...extra })

export const CUSTOMERS: CustomerDef[] = [
  c('Café De Blauwe Reiger', 'Amsterdam', 'cafe', [1, 4], 30, 'HUIS DEC ETH', 28, 30, { plan: true }),
  c('Koffiebar Stoom & Zo', 'Utrecht', 'cafe', [2, 5], 24, 'DARK COL DEC', 9, 14),
  c("Lunchroom 't Zonnetje aan de Vaart", 'Zwolle', 'cafe', [1], 18, 'HUIS FIL', 30),
  c('Brasserie Het Derde Anker', 'Rotterdam', 'cafe', [1, 3, 5], 36, 'HUIS DARK DEC', 32, 30, { plan: true }),
  c('Restaurant De Lange Tafel', 'Haarlem', 'cafe', [2, 4], 22, 'BRA DEC', 26),
  c('Grand Café Wisselkoers', 'Den Haag', 'cafe', [1, 4], 34, 'HUIS BRA COL', 35, 30, { plan: true }),
  c('Bakkerij Korst en Kruim', 'Leiden', 'shop', [3], 16, 'FIL HUIS', 8, 14),
  c('Hotel Duinzicht aan Zee', 'Zandvoort', 'cafe', [1, 3, 5], 42, 'HUIS FIL DEC', 31, 30, { plan: true }),
  c('Espressobar Zwarte Kat', 'Groningen', 'cafe', [2, 4], 20, 'ETH COL DARK', 10, 14),
  c('Vlinder & Partners Notarissen', 'Amersfoort', 'office', [3], 14, 'FIL DEC', 27, 30, { every: 2 }),
  c('Studio Tandwiel B.V.', 'Eindhoven', 'office', [2], 12, 'BIO FIL', 12, 14, { every: 2 }),
  c('Coworking De Werkplaats Oost', 'Arnhem', 'office', [1, 4], 16, 'BIO HUIS', 30),
  c('Delicatessen Van Ouds', 'Gouda', 'shop', [4], 14, 'ETH BIO', 24),
  c('Koffie- en Theewinkel Het Blaadje', 'Delft', 'shop', [2, 5], 20, 'ETH COL BIO', 15, 14),
  c('Biowinkel Groen Geluk', 'Nijmegen', 'shop', [3], 15, 'BIO DEC', 29),
  c('Strandpaviljoen Zilte Wind', 'Scheveningen', 'cafe', [1, 4], 28, 'HUIS DARK', 33, 30, { plan: true }),
  c('Restaurant Vuur & Vork', 'Breda', 'cafe', [2, 5], 26, 'DARK BRA', 62), // chronically late
  c('Eetcafé De Gouden Karper', 'Deventer', 'cafe', [1], 18, 'HUIS DARK', 38, 30, { story: 'bad' }),
  c('Theatercafé Het Pakhuis', 'Dordrecht', 'cafe', [2, 4], 16, 'HUIS DEC', 29, 30, { plan: true }),
  c('Sportcentrum De Sprong', 'Almere', 'cafe', [2], 14, 'FIL HUIS', 30),
  c('Zorggroep Lindenhof', 'Apeldoorn', 'office', [1, 3], 34, 'FIL DEC HUIS', 30),
  c('Cateraar Tafelgeluk B.V.', 'Tilburg', 'cafe', [1, 3, 5], 30, 'BRA FIL DARK', 58, 30, { plan: true }), // chronically late
  c('Boekcafé Het Kaft', 'Maastricht', 'cafe', [3], 14, 'ETH HUIS', 21),
  c('Pannenkoekenhuis De Koperen Pan', 'Ede', 'cafe', [5], 22, 'HUIS BRA', 20, 14, { story: 'drift' }),
  c('Campus Catering Noord B.V.', 'Enschede', 'cafe', [2, 4], 36, 'FIL HUIS DARK', 44, 30, { plan: true }),
  c('Mevrouw T. Windhoek', 'Baarn', 'consumer', [5], 2, 'ETH', 0, 14, { every: 2 }),
  c('Koffiehuis Scheldezicht BV', 'Antwerpen', 'cafe', [2, 4], 24, 'DARK BRA', 30, 30, { country: 'BE', vat: beVat(7_512_346) }),
  c('Brasserie Le Petit Quai SRL', 'Liège', 'cafe', [4], 18, 'HUIS DEC', 34, 30, { country: 'BE', vat: beVat(6_840_219) }),
  c('Kaffeekontor Niederrhein GmbH', 'Kleve', 'shop', [1, 3], 30, 'ETH COL BIO', 20, 30, { country: 'DE', vat: 'DE293847561' }),
  c('Café Grenzblick GmbH', 'Aachen', 'cafe', [1], 16, 'HUIS FIL', 28, 30, { country: 'DE', every: 2, vat: 'DE318475902' }),
  c('The Copper Kettle Coffee Rooms Ltd', 'Norwich', 'cafe', [2], 20, 'ETH DARK', 33, 30, { country: 'GB', every: 2, vat: 'GB483920175' }),
]

// ------------------------------------------------------------------ suppliers

export interface SupplierDef {
  key: string; name: string; city: string; country: string; terms: number
  lead?: number // days from order to delivery, for suppliers of stock
  currency?: string; vat?: string; iban?: string | null
}

const s = (key: string, name: string, city: string, terms: number, extra: Partial<SupplierDef> = {}): SupplierDef => ({ key, name, city, country: 'NL', terms, ...extra })

export const SUPPLIERS: SupplierDef[] = [
  s('SK', 'Scheldekaai Koffie-Import NV', 'Antwerpen', 30, { country: 'BE', lead: 7, vat: beVat(4_471_903), iban: iban('BE', '999045678123') }),
  s('HR', 'Hanseatisches Rohkaffee-Kontor GmbH', 'Bremen', 30, { country: 'DE', lead: 10, vat: 'DE274618395', iban: iban('DE', '999900000451827360') }),
  s('AM', 'Cooperativa Cafetera Alto Mirador', 'Pitalito', 45, { country: 'CO', lead: 28, currency: 'USD', iban: null }),
  s('MW', 'Molenwerk Mahltechnik GmbH', 'Solingen', 30, { country: 'DE', lead: 14, vat: 'DE305172846', iban: iban('DE', '999900000273645189') }),
  s('OL', 'Officina Leva Macchine S.r.l.', 'Brescia', 30, { country: 'IT', lead: 14, vat: 'IT04718290365', iban: iban('IT', 'X9990011200000004718290') }),
  s('VH', 'Verpakkingshuis De Vouw B.V.', 'Waalwijk', 30, { lead: 7 }),
  s('BL', 'Baristagroothandel Lindhout B.V.', 'Zoetermeer', 30, { lead: 5 }),
  s('VG', 'Vastgoed Roosterkade B.V.', 'Dordrecht', 14),
  s('SE', 'Stroomlijn Energie B.V.', 'Zwijndrecht', 14),
  s('AC', 'Stam & Wolters Accountants', 'Dordrecht', 30),
  s('PD', 'Pakketdienst Snelweg B.V.', 'Ridderkerk', 30),
  s('KM', 'Klikwerk Media B.V.', 'Rotterdam', 14),
  s('BF', 'Brewflow ApS', 'Aarhus', 14, { country: 'DK', vat: 'DK38471926', iban: iban('DK', '99900004718263') }),
]

// ------------------------------------------------------------------ items

export interface ItemDef {
  sku: string; nl: string; en: string; cat: 'Koffie' | 'Apparatuur' | 'Accessoires' | 'Diensten'
  unit: 'kg' | 'pc' | 'box' | 'hr' | 'mo'
  price: number // sales price, cents
  cost: number // purchase price in the supplier's currency, cents (0 for services)
  sup?: string; stc: string; ptc?: string
  moq?: number // minimum order quantity, whole units
  open?: number // opening stock, whole units (coffee: derived from what the customers drink)
  min?: number // never let stock fall under this many units (items that sell a few a month)
  /** runout: ordered too little, about to run out; slow: stopped selling; price: the supplier raised its price */
  story?: 'runout' | 'slow' | 'price'
}

const coffee = (code: string, nl: string, en: string, price: number, cost: number, sup: string, extra: Partial<ItemDef> = {}): ItemDef =>
  ({ sku: `KOF-${code}`, nl: `${nl} (per kg)`, en: `${en} (per kg)`, cat: 'Koffie', unit: 'kg', price, cost, sup, stc: 'NL-S-9', ptc: 'NL-P-EU-G9', moq: 60, ...extra })
const goods = (sku: string, nl: string, en: string, cat: ItemDef['cat'], unit: ItemDef['unit'], price: number, cost: number, sup: string, moq: number, open: number, extra: Partial<ItemDef> = {}): ItemDef =>
  ({ sku, nl, en, cat, unit, price, cost, sup, stc: 'NL-S-21', ptc: 'NL-P-21', moq, open, ...extra })
const service = (sku: string, nl: string, en: string, unit: ItemDef['unit'], price: number): ItemDef =>
  ({ sku, nl, en, cat: 'Diensten', unit, price, cost: 0, stc: 'NL-S-21' })

// shortcut: there is no roasting step: a coffee is bought and sold as the same item (roast loss ignored), until Helder has production orders
export const ITEMS: ItemDef[] = [
  coffee('HUIS', 'Huismelange espresso', 'House blend espresso', 17_90, 9_80, 'SK', { story: 'price' }),
  coffee('DARK', 'Donkere branding', 'Dark roast', 18_40, 10_10, 'SK'),
  coffee('BRA', 'Brazilië Santos', 'Brazil Santos', 19_50, 10_90, 'SK'),
  coffee('FIL', 'Filtermelange', 'Filter blend', 17_50, 9_60, 'SK'),
  coffee('DEC', 'Decafé', 'Decaf', 20_90, 12_20, 'HR', { story: 'runout' }),
  coffee('BIO', 'Biologische melange', 'Organic blend', 21_50, 12_60, 'HR', { story: 'runout' }),
  coffee('ETH', 'Ethiopië Yirgacheffe', 'Ethiopia Yirgacheffe', 24_50, 14_80, 'HR'),
  coffee('COL', 'Colombia Huila', 'Colombia Huila', 23_50, 15_20, 'AM', { ptc: 'NL-P-0', moq: 70, story: 'runout' }), // cost in USD
  goods('APP-ESP2', 'Espressomachine 2-groeps Leva Due', 'Espresso machine 2-group Leva Due', 'Apparatuur', 'pc', 4250_00, 2950_00, 'OL', 1, 5, { ptc: 'NL-P-EU-G', min: 3 }),
  goods('APP-MOL', 'Koffiemolen on-demand', 'On-demand coffee grinder', 'Apparatuur', 'pc', 389_00, 240_00, 'MW', 2, 14, { ptc: 'NL-P-EU-G', min: 6 }),
  goods('APP-FLT', 'Filterkoffiezetter 1,8 liter', 'Filter coffee brewer 1.8 litre', 'Apparatuur', 'pc', 279_00, 172_00, 'BL', 1, 8, { min: 4 }),
  goods('APP-PERC', 'Percolator 60 kopjes', 'Percolator 60 cups', 'Apparatuur', 'pc', 269_00, 165_00, 'BL', 1, 12, { min: 8, story: 'slow' }),
  goods('ACC-BEK', 'Kartonnen bekers 250 ml (doos 1000)', 'Paper cups 250 ml (box of 1000)', 'Accessoires', 'box', 64_00, 41_00, 'VH', 10, 50, { story: 'runout' }),
  goods('ACC-DEK', 'Deksels voor bekers (doos 1000)', 'Cup lids (box of 1000)', 'Accessoires', 'box', 38_00, 24_00, 'VH', 10, 30),
  goods('ACC-FILT', 'Filterpapier (doos 250)', 'Filter paper (box of 250)', 'Accessoires', 'box', 18_50, 11_20, 'VH', 10, 50),
  goods('ACC-SUI', 'Suikersticks (doos 1000)', 'Sugar sticks (box of 1000)', 'Accessoires', 'box', 21_50, 13_20, 'VH', 10, 40, { stc: 'NL-S-9', ptc: 'NL-P-9' }),
  goods('ACC-TMP', 'Tamper 58 mm rvs', 'Tamper 58 mm stainless steel', 'Accessoires', 'pc', 34_50, 19_80, 'BL', 5, 10, { min: 4 }),
  goods('ACC-KAN', 'Melkkan 600 ml', 'Milk jug 600 ml', 'Accessoires', 'pc', 22_00, 12_40, 'BL', 6, 18),
  goods('ACC-RNG', 'Reinigingstabletten (pot 100)', 'Cleaning tablets (jar of 100)', 'Accessoires', 'pc', 16_90, 9_30, 'BL', 12, 36),
  goods('ACC-ONT', 'Ontkalker 1 liter', 'Descaler 1 litre', 'Accessoires', 'pc', 13_50, 7_10, 'BL', 6, 12, { min: 4 }),
  service('DNS-TRAIN', 'Baristatraining (per uur)', 'Barista training (per hour)', 'hr', 85_00),
  service('DNS-OND', 'Onderhoudsbeurt espressomachine', 'Espresso machine service visit', 'pc', 165_00),
  service('DNS-ABO', 'Onderhoudsabonnement (per maand)', 'Maintenance plan (per month)', 'mo', 79_00),
  service('DNS-INST', 'Installatie op locatie', 'On-site installation', 'pc', 245_00),
]

/** What a customer adds to a coffee order now and then: [sku, weight, most units per line] by kind of customer. */
export const EXTRAS: Record<CustomerDef['type'], { chance: number; lines: [string, number, number][] }> = {
  cafe: { chance: 0.45, lines: [['ACC-BEK', 30, 3], ['ACC-DEK', 20, 2], ['ACC-SUI', 20, 3], ['ACC-RNG', 15, 3], ['ACC-KAN', 10, 2], ['ACC-TMP', 5, 1]] },
  office: { chance: 0.5, lines: [['ACC-FILT', 50, 4], ['ACC-ONT', 25, 2], ['ACC-SUI', 15, 2], ['ACC-BEK', 10, 1]] },
  shop: { chance: 0.4, lines: [['ACC-FILT', 40, 6], ['ACC-TMP', 15, 2], ['ACC-KAN', 20, 2], ['ACC-RNG', 25, 3]] },
  consumer: { chance: 0.2, lines: [['ACC-FILT', 1, 1]] },
}

/** Sales by calendar month against an average month (percent): strong autumn and winter, a summer dip, a December peak. */
export const SEASON = [100, 98, 100, 97, 95, 90, 80, 84, 100, 108, 114, 130]
/** What roasting costs in gas and power by calendar month (percent). */
export const ENERGY = [150, 145, 125, 100, 85, 75, 70, 70, 80, 100, 125, 145]
