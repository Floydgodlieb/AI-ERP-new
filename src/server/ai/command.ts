// "Ask or do": one sentence in, one of seven things out - an answer, a draft to approve, a question back, a page,
// a what-if, a refusal or "I did not get that". It is not a chat and it never commits: the model (or the patterns)
// only says what the sentence means, every number comes from query.ts, every name is looked up in the books, and
// the only thing written is a pending proposal that a person still has to approve (ARCHITECTURE 6, 9.3).
import { z } from 'zod'
import type { ISODate } from '../../shared/dates'
import { LEVER_LABELS, LEVER_RANGES, type Levers } from '../../shared/forecast/cash'
import { BP_SCALE, QTY_SCALE, formatMoney, formatPercentBp, formatQty, lineNet, mulDiv } from '../../shared/money'
import { ContactInput, type AiSettings, type Contact, type Evidence, type InvoiceProposalPayload, type Item, type L10n } from '../../shared/types'
import { today } from '../clock'
import { getCompany } from '../core/company'
import { previewTotals } from '../core/documents'
import { getContact, getItem, listContacts, listItems } from '../core/masterdata'
import { createProposal } from '../core/proposals'
import { taxPeriod } from '../core/taxreturn'
import { get, getSetting, type DB } from '../db'
import { parseCommand, resolvePeriod, type Intent } from './intent'
import { guessCostAccount, matchCustomer, matchItem, matchSupplier, normName, taxCodeFor, usualCostAccount } from './match'
import { CONFIDENCE } from './pipeline'
import { answerQuery, type Dimension, type QueryAnswer, type QueryMetric } from './query'
import { commandByRules } from './rules/intent'

export type Lang = 'nl' | 'en'

/** Answers to an earlier question, sent back with the same text: the contact, "make it a new contact", the product per line (line number -> item id). */
export const CommandPicks = z.strictObject({
  contact_id: z.int().positive().optional(),
  new_contact: z.boolean().optional(),
  items: z.record(z.string().regex(/^\d{1,3}$/), z.int().positive()).optional(),
})
export type CommandPicks = z.infer<typeof CommandPicks>

export interface CommandOptions {
  settings?: AiSettings | null // default: settings key 'ai'; null = patterns only
  picks?: CommandPicks
}

export type CommandOutcome =
  | ({ kind: 'answer'; sentence: L10n } & QueryAnswer)
  | { kind: 'draft'; proposal_id: number; title: L10n; consequence: L10n; href: string } // a pending proposal; nothing else was written
  | { kind: 'clarify'; question: L10n; options: { label: L10n; picks: CommandPicks }[] } // send the same text again with the chosen picks; no options: type it again, more fully
  | { kind: 'navigate'; href: string; label: L10n }
  | { kind: 'what_if'; levers: Partial<Levers>; href: string; label: L10n } // levers under the names of shared/forecast
  | { kind: 'refused'; reason: L10n; href: string; label: L10n } // a commitment: where the person does it
  | { kind: 'unknown'; examples: string[] }
/** `understood` is the intent as it was read and `engine` who read it ('rules' or 'ollama:<model>'): "zo heb ik het begrepen". */
export type CommandResult = CommandOutcome & { engine: string; understood: Intent }

type DraftInvoice = z.input<typeof InvoiceProposalPayload>['invoice']
const l = (nl: string, en: string): L10n => ({ nl, en })
const both = (f: (nl: boolean) => string): L10n => ({ nl: f(true), en: f(false) })
const quote = (s: string) => `"${s.slice(0, 80)}"`
const itemName = (i: Item, nl: boolean) => `${i.sku} ${nl ? i.name_nl : i.name_en}`
const MAX_OPTIONS = 8

// ------------------------------------------------------------------ commitments

// Posting, sending, paying and filing are never done from a sentence. An order at the start of the sentence is
// refused whatever it was understood as; so is a verb at the end ("factuur 12 versturen"), unless the sentence is a question.
const ORDER_FIRST = /^(?:(?:kun je|kan je|wil je|graag|please|can you|could you)\s+)?(boek|verstuur|verzend|stuur|mail|e-?mail|betaal|maak\b.*\bover|dien|keur|post|book|send|pay|file|submit|approve|transfer|wire)\b/i
const ORDER_LAST = /\b(?:boeken|versturen|verzenden|betalen|overmaken|indienen|goedkeuren|mailen)$/i
const QUESTION = /^(?:wie|wat|hoeveel|hoe|welke?|waar|wanneer|who|what|how|which|when|where)\b|\?$/i
const WHERE: [RegExp, string, L10n][] = [
  [/btw|\bvat\b|aangifte|tax return|belasting/i, '/tax', l('Naar Btw', 'Go to VAT')],
  [/betaal|betal|\bpay|overma|transfer|wire/i, '/bank', l('Naar Bank', 'Go to Bank')],
  [/inkoop|\bbills?\b|leverancier|supplier|bestel/i, '/purchases', l('Naar Inkoop', 'Go to Purchases')],
  [/factu|invoice|verstuur|verzend|stuur|send|mail/i, '/sales', l('Naar Verkoop', 'Go to Sales')],
]

function refusal(text: string): CommandOutcome {
  const [, href, label] = WHERE.find(([re]) => re.test(text)) ?? [null, '/inbox', l('Naar Voorstellen', 'Go to Proposals')]
  return {
    kind: 'refused', href, label,
    reason: l(
      'Boeken, versturen, betalen en indienen doe je altijd zelf, met een knop op de pagina waar het staat. Vanuit dit vak bereid ik alleen voor: er is nu niets gedaan.',
      'Posting, sending, paying and filing are always done by you, with a button on the page itself. From this box I only prepare things: nothing has been done.'),
  }
}

// ------------------------------------------------------------------ names -> records

type Side = 'customer' | 'supplier'
const onSide = (c: Contact, side: Side) => c.active && (c.kind === side || c.kind === 'both')
const words = (s: string) => normName(s).split(' ').filter(Boolean)

/**
 * The contact a typed name stands for: the exact name (legal form, case and accents aside), else the only contact
 * whose name holds every typed word. Anything else is a list to pick from - closest names first - never a guess.
 */
function findContact(db: DB, name: string, side: Side): { contact: Contact } | { candidates: Contact[] } {
  const exact = (side === 'customer' ? matchCustomer : matchSupplier)(db, { name, vat_id: null, company_no: null, iban: null, email: null, street: null, postal_code: null, city: null, country: null }).contact
  if (exact) return { contact: exact }
  const typed = words(name)
  const scored = listContacts(db).filter((c) => onSide(c, side)).map((c) => ({ c, hits: typed.filter((w) => words(c.name).includes(w)).length }))
  const holding = scored.filter((s) => typed.length > 0 && s.hits === typed.length)
  if (holding.length === 1) return { contact: holding[0].c }
  const near = (holding.length ? holding : scored.filter((s) => s.hits > 0).sort((a, b) => b.hits - a.hits)).map((s) => s.c)
  return { candidates: (near.length ? near : scored.map((s) => s.c)).slice(0, MAX_OPTIONS) }
}

const askContact = (side: Side, name: string | null, candidates: Contact[], allowNew: boolean): CommandOutcome => ({
  kind: 'clarify',
  question: side === 'customer'
    ? (name ? l(`Welke klant bedoel je met ${quote(name)}?`, `Which customer do you mean by ${quote(name)}?`) : l('Voor welke klant is dit?', 'Which customer is this for?'))
    : (name ? l(`Welke leverancier bedoel je met ${quote(name)}?`, `Which supplier do you mean by ${quote(name)}?`) : l('Bij welke leverancier is dit?', 'Which supplier is this from?')),
  options: [
    ...candidates.map((c) => ({ label: l(c.name, c.name), picks: { contact_id: c.id } })),
    ...(name && allowNew ? [{
      label: side === 'customer' ? l(`Nieuwe klant ${quote(name)} aanmaken`, `Create new customer ${quote(name)}`) : l(`Nieuwe leverancier ${quote(name)} aanmaken`, `Create new supplier ${quote(name)}`),
      picks: { new_contact: true },
    }] : []),
  ],
})

type Who = { contact: Contact; fresh: null } | { contact: null; fresh: ContactInput }
/** The contact of a draft: picked, found by name, to be created on approval, or (the outcome) a question. */
function whoIs(db: DB, name: string | null, side: Side, picks: CommandPicks, allowNew = true): Who | CommandOutcome {
  if (picks.contact_id != null) return { contact: getContact(db, picks.contact_id), fresh: null }
  if (!name) return askContact(side, null, listContacts(db).filter((c) => onSide(c, side)).slice(0, MAX_OPTIONS), false)
  if (picks.new_contact && allowNew) return { contact: null, fresh: ContactInput.parse({ kind: side, name: name.slice(0, 120) }) }
  const found = findContact(db, name, side)
  return 'contact' in found ? { contact: found.contact, fresh: null } : askContact(side, name, found.candidates, allowNew)
}
const isOutcome = (x: Who | CommandOutcome): x is CommandOutcome => 'kind' in x

const PERIOD_WORDS = new Set(['maand', 'maanden', 'month', 'months', 'kwartaal', 'quarter', 'vandaag', 'today'])
/** The product a sentence names without saying which word is the name: its code, or the product most of whose name words occur - when one is strictly best. */
function itemInText(db: DB, text: string): Item | null {
  const hay = ` ${normName(text)} `
  const typed = new Set(words(text))
  // the unit in brackets is not the name: 'omzet deze maand' is not about 'Onderhoudsabonnement (per maand)'
  const nameWords = (name: string) => words(name.replace(/\([^)]*\)/g, ' ')).filter((w) => w.length >= 5 && !PERIOD_WORDS.has(w))
  const score = (i: Item) => (hay.includes(` ${normName(i.sku)} `) ? 100 : 0) + new Set([...nameWords(i.name_nl), ...nameWords(i.name_en)].filter((w) => typed.has(w))).size
  const [best, second] = listItems(db).filter((i) => i.active).map((item) => ({ item, score: score(item) })).sort((a, b) => b.score - a.score)
  return best && best.score > 0 && best.score > (second?.score ?? 0) ? best.item : null
}

/** Products whose code or name holds the typed text. */
function nearItems(db: DB, said: string | null, kind?: Item['kind']): Item[] {
  const typed = said ? normName(said) : ''
  return typed ? listItems(db, kind).filter((i) => i.active && [i.sku, i.name_nl, i.name_en].some((n) => normName(n).includes(typed))) : []
}

const askItem = (db: DB, line: number, said: string | null, kind?: Item['kind'], question?: L10n): CommandOutcome => {
  const near = nearItems(db, said, kind)
  const items = listItems(db, kind).filter((i) => i.active)
  return {
    kind: 'clarify',
    question: question ?? (said ? l(`Welk product bedoel je met ${quote(said)}?`, `Which product do you mean by ${quote(said)}?`) : l('Om welk product gaat het?', 'Which product is it about?')),
    options: (near.length ? near : items).slice(0, MAX_OPTIONS).map((i) => ({ label: both((nl) => itemName(i, nl)), picks: { items: { [line]: i.id } } })),
  }
}

// ------------------------------------------------------------------ drafts

/** What a sentence was read as, to compare two readings of it: names without case, accents and legal form. */
const reading = (i: Intent) => JSON.stringify([i.intent, normName(i.contact_name), i.lines.map((x) => [normName(x.description), x.qty_milli, x.unit_price_cents]), i.amount_cents])

function propose(db: DB, input: Parameters<typeof createProposal>[1] & { title: L10n }, text: string, intent: Intent, found: Evidence[], consequence: L10n): CommandOutcome {
  // A model can name a customer, a quantity or a price the sentence does not hold, and every lookup after that
  // succeeds. Only a reading the fixed patterns share is "zeker"; any other is for a person to compare.
  const evidence: Evidence[] = input.engine === 'rules' || reading(commandByRules(text, today())) === reading(intent) ? found : [...found, { kind: 'warning', text: l(
    'Gelezen door het lokale AI-model. Vergelijk klant of leverancier, producten, aantallen en prijzen met wat je typte.',
    'Read by the local AI model. Compare the customer or supplier, products, quantities and prices with what you typed.') }]
  const p = createProposal(db, {
    ...input,
    evidence: [...evidence, { kind: 'info', text: l(`Gemaakt van je opdracht: ${quote(text)}`, `Made from your command: ${quote(text)}`) }],
    confidence: evidence.some((e) => e.kind === 'warning') ? CONFIDENCE.check : CONFIDENCE.sure,
  })
  return { kind: 'draft', proposal_id: p.id, title: input.title, consequence, href: `/inbox?proposal=${p.id}` }
}

const NOT_COMMITTED = l('Er is nog niets geboekt, verstuurd of betaald.', 'Nothing has been posted, sent or paid yet.')
const after = (nl: string, en: string): L10n => l(`Als je het voorstel goedkeurt, ${nl} ${NOT_COMMITTED.nl}`, `When you approve the proposal, ${en} ${NOT_COMMITTED.en}`)

/** The lines of a sentence against the product list. A line needs a product or a typed price; without either it is a question. */
function resolveLines(db: DB, intent: Intent, picks: CommandPicks, kind?: Item['kind']) {
  // "factuur voor X" without lines: the first pick becomes one line of one unit
  const typed = intent.lines.length || picks.items?.[0] == null ? intent.lines : [{ description: '', qty_milli: QTY_SCALE, unit_price_cents: null }]
  return typed.map((line, i) => {
    const picked = picks.items?.[i]
    const match = picked != null ? { item: getItem(db, picked), by: 'name' as const } : matchItem(db, line.description, kind)
    return { ...line, ...match }
  })
}

function salesInvoice(db: DB, text: string, intent: Intent, engine: string, lang: Lang, picks: CommandPicks): CommandOutcome {
  const who = whoIs(db, intent.contact_name, 'customer', picks)
  if (isOutcome(who)) return who
  const lines = resolveLines(db, intent, picks)
  if (!lines.length) return askItem(db, 0, null, undefined, l('Wat wil je factureren? Kies een product, of typ het erbij: "factuur Jansen 2 uur advies à 80".', 'What do you want to invoice? Pick a product, or add it: "invoice Jansen 2 hours advice at 80".'))
  const missing = lines.findIndex((x) => !x.item && x.unit_price_cents == null)
  if (missing >= 0) return askItem(db, missing, lines[missing].description)

  const company = getCompany(db)
  const party = who.contact ?? who.fresh
  const name = party.name
  const currency = who.contact?.currency ?? company.base_currency
  const evidence: Evidence[] = []
  const warn = (field: string, nl: string, en: string) => evidence.push({ kind: 'warning', field, text: l(nl, en) })
  if (who.fresh) warn('new_contact', `Nieuwe klant: ${name} staat nog niet in je contacten en wordt aangemaakt als je goedkeurt.`, `New customer: ${name} is not in your contacts yet and will be created when you approve.`)
  else evidence.push({ kind: 'check_ok', field: 'invoice.contact_id', text: l(`Klant: ${name}`, `Customer: ${name}`) })
  if (currency !== company.base_currency) warn('invoice.currency', `${name} wordt gefactureerd in ${currency}; de prijzen uit je prijslijst zijn in ${company.base_currency}. Controleer de prijzen.`, `${name} is invoiced in ${currency}; your price list is in ${company.base_currency}. Check the prices.`)
  const invoice: DraftInvoice = {
    kind: 'sale', contact_id: who.contact?.id ?? null, issue_date: today(), currency,
    lines: lines.map(({ item, by, description, qty_milli, unit_price_cents }, i) => {
      const field = `invoice.lines.${i}.item_id`
      const n = i + 1
      if (!item) warn(field, `Regel ${n}: ${quote(description)} staat niet in je producten en is een vrije regel met je eigen prijs.`, `Line ${n}: ${quote(description)} is not one of your products; it is a free line at your own price.`)
      else if (by === 'similar') warn(field, `Regel ${n}: ${quote(description)} lijkt op ${itemName(item, true)}. Controleer of dit het juiste product is.`, `Line ${n}: ${quote(description)} looks like ${itemName(item, false)}. Check that this is the right product.`)
      else if (unit_price_cents == null && !item.sales_price_cents) warn(field, `Regel ${n}: ${itemName(item, true)} heeft nog geen verkoopprijs. Vul een prijs in.`, `Line ${n}: ${itemName(item, false)} has no sales price yet. Enter a price.`)
      else evidence.push({ kind: 'check_ok', field, text: both((nl) => `${nl ? 'Regel' : 'Line'} ${n}: ${itemName(item, nl)}, ${unit_price_cents == null ? (nl ? 'prijs uit je prijslijst' : 'price from your price list') : (nl ? 'prijs zoals getypt' : 'price as typed')}`) })
      const usual = item?.sales_tax_code_id == null ? undefined : get<{ rate_bp: number }>(db, 'SELECT rate_bp FROM tax_codes WHERE id = ?', item.sales_tax_code_id)?.rate_bp
      return {
        item_id: item?.id ?? null, description: item ? (lang === 'nl' ? item.name_nl : item.name_en) : description.slice(0, 300), qty_milli,
        unit_price_fc: unit_price_cents ?? item!.sales_price_cents, discount_bp: 0,
        tax_code_id: taxCodeFor(db, 'sale', null, party, item ? item.kind === 'stock' : false, usual).id, account_id: null,
      }
    }),
  }
  const gross = previewTotals(db, invoice).gross_fc // also proves the core can compute this draft
  return propose(db, { kind: 'invoice', title: l(`Factuur voor ${name}`, `Invoice for ${name}`), payload: { invoice, new_contact: who.fresh }, engine }, text, intent, evidence,
    after(
      `staat er een conceptfactuur voor ${name} van ${formatMoney(gross, currency, 'nl-NL')} incl. btw klaar bij Verkoop.`,
      `a draft invoice for ${name} of ${formatMoney(gross, currency, 'en-GB')} incl. VAT is ready under Sales.`))
}

function purchaseOrder(db: DB, text: string, intent: Intent, engine: string, picks: CommandPicks): CommandOutcome {
  const lines = resolveLines(db, intent, picks, 'stock')
  if (!lines.length) return askItem(db, 0, null, 'stock', l('Wat wil je bestellen?', 'What do you want to order?'))
  const missing = lines.findIndex((x) => !x.item)
  if (missing >= 0) return askItem(db, missing, lines[missing].description, 'stock')
  if (lines.some((x) => x.qty_milli <= 0)) return { kind: 'clarify', question: l('Hoeveel wil je bestellen? Typ het aantal erbij.', 'How many do you want to order? Add the quantity.'), options: [] }
  // no supplier typed: the one supplier all these products come from is not a guess
  const usual = new Set(lines.map((x) => x.item!.supplier_id))
  const own = picks.contact_id == null && !intent.contact_name && usual.size === 1 ? [...usual][0] : null
  const who = own != null ? { contact: getContact(db, own), fresh: null } : whoIs(db, intent.contact_name, 'supplier', picks, false)
  if (isOutcome(who)) return who
  const supplier = who.contact!
  const evidence: Evidence[] = [{ kind: 'check_ok', field: 'supplier_id', text: l(`Leverancier: ${supplier.name}`, `Supplier: ${supplier.name}`) }]
  lines.forEach(({ item, by, description }, i) => {
    if (by === 'similar') evidence.push({ kind: 'warning', field: `lines.${i}.item_id`, text: l(
      `Regel ${i + 1}: ${quote(description)} lijkt op ${itemName(item!, true)}. Controleer of dit het juiste product is.`, `Line ${i + 1}: ${quote(description)} looks like ${itemName(item!, false)}. Check that this is the right product.`) })
    if (item!.supplier_id != null && item!.supplier_id !== supplier.id) evidence.push({ kind: 'warning', field: `lines.${i}.item_id`, text: l(
      `Regel ${i + 1}: ${itemName(item!, true)} koop je meestal bij een andere leverancier.`, `Line ${i + 1}: you usually buy ${itemName(item!, false)} from another supplier.`) })
  })
  const total = lines.reduce((s, x) => s + lineNet(x.qty_milli, x.unit_price_cents ?? x.item!.purchase_price_cents), 0)
  return propose(db, {
    kind: 'purchase_order', title: l(`Bestelling bij ${supplier.name}`, `Order from ${supplier.name}`), engine,
    payload: { supplier_id: supplier.id, order_date: today(), lines: lines.map((x) => ({ item_id: x.item!.id, qty_milli: x.qty_milli, unit_price_fc: x.unit_price_cents })) },
  }, text, intent, evidence, after(
    `staat er een conceptbestelling bij ${supplier.name} van ${formatMoney(total, supplier.currency, 'nl-NL')} klaar bij Inkoop. Bestellen doe je daarna zelf.`,
    `a draft order from ${supplier.name} of ${formatMoney(total, supplier.currency, 'en-GB')} is ready under Purchases. Placing the order is up to you.`))
}

/** "45,90 getankt bij Shell": a bill to approve. The amount is what was paid, so it includes VAT. */
async function expense(db: DB, text: string, intent: Intent, engine: string, picks: CommandPicks, settings: AiSettings | null): Promise<CommandOutcome> {
  if (!intent.amount_cents || intent.amount_cents <= 0) return { kind: 'clarify', question: l('Hoeveel heb je betaald? Typ het bedrag erbij.', 'How much did you pay? Add the amount.'), options: [] }
  const who = whoIs(db, intent.contact_name, 'supplier', picks)
  if (isOutcome(who)) return who
  const party = who.contact ?? who.fresh
  const description = (intent.lines[0]?.description || text).slice(0, 300)
  const code = taxCodeFor(db, 'purchase', null, party, false)
  const rate = code.treatment === 'standard' ? code.rate_bp : 0
  const pick = (who.contact && usualCostAccount(db, who.contact)) ?? await guessCostAccount(db, { description, counterparty: party.name, amountCents: intent.amount_cents }, settings)
  const evidence: Evidence[] = [
    { kind: 'warning', field: 'invoice.lines.0.unit_price_fc', text: both((nl) => nl
      ? `Het bedrag is opgevat als ${formatMoney(intent.amount_cents!, party.currency, 'nl-NL')} inclusief ${formatPercentBp(rate, 'nl-NL')} btw (${code.name_nl}). Controleer dit met de bon.`
      : `The amount was taken as ${formatMoney(intent.amount_cents!, party.currency, 'en-GB')} including ${formatPercentBp(rate, 'en-GB')} VAT (${code.name_en}). Check it against the receipt.`) },
    { kind: pick.certainty === 'sure' ? 'check_ok' : 'warning', field: 'invoice.lines.0.account_id', text: pick.reason },
    ...(who.fresh ? [{ kind: 'warning' as const, field: 'new_contact', text: l(`Nieuwe leverancier: ${party.name} wordt aangemaakt als je goedkeurt.`, `New supplier: ${party.name} will be created when you approve.`) }] : []),
  ]
  const invoice: DraftInvoice = {
    kind: 'purchase', contact_id: who.contact?.id ?? null, issue_date: today(), currency: party.currency,
    lines: [{ description, qty_milli: QTY_SCALE, unit_price_fc: mulDiv(intent.amount_cents, BP_SCALE, BP_SCALE + rate), discount_bp: 0, tax_code_id: code.id, account_id: pick.account.id }],
  }
  previewTotals(db, invoice)
  return propose(db, { kind: 'bill', title: l(`Uitgave bij ${party.name}`, `Expense at ${party.name}`), payload: { invoice, new_contact: who.fresh }, engine }, text, intent, evidence, after(
    `staat er een concept-inkoopfactuur van ${party.name} klaar bij Inkoop, op ${pick.account.code} ${pick.account.name_nl}.`,
    `a draft bill from ${party.name} is ready under Purchases, on ${pick.account.code} ${pick.account.name_en}.`))
}

function newContact(db: DB, text: string, intent: Intent, engine: string): CommandOutcome {
  const name = intent.contact_name?.slice(0, 120)
  if (!name) return { kind: 'clarify', question: l('Hoe heet het contact? Typ de naam erbij.', 'What is the contact called? Add the name.'), options: [] }
  const known = listContacts(db).find((c) => normName(c.name) === normName(name))
  if (known) return { kind: 'navigate', href: `/contacts/${known.id}`, label: l(`${known.name} staat al in je contacten`, `${known.name} is already in your contacts`) }
  const kind = /leverancier|supplier/i.test(text) ? 'supplier' : /klant|customer/i.test(text) ? 'customer' : 'both'
  return propose(db, { kind: 'contact', title: l(`Nieuw contact: ${name}`, `New contact: ${name}`), payload: { kind, name }, engine }, text, intent,
    [{ kind: 'warning', field: 'name', text: l('Alleen de naam is bekend. Vul de rest aan bij Contacten.', 'Only the name is known. Fill in the rest under Contacts.') }],
    after(`wordt ${name} toegevoegd aan je contacten.`, `${name} is added to your contacts.`))
}

// ------------------------------------------------------------------ questions

const METRIC: Record<Exclude<Intent['metric'], 'none' | 'cash_runway'>, QueryMetric> = {
  revenue: 'revenue', expenses: 'costs', profit: 'result', margin: 'gross_margin', cash_balance: 'cash',
  vat_due: 'vat_due', receivables: 'receivables', payables: 'payables', stock_level: 'stock_value',
}
// figures the intent schema has no name for; read from the sentence itself
const SIDE = '(klant|customer|debiteur)|(product|artikel|item)|(leverancier|supplier|crediteur)'
const TOP = new RegExp(`\\b(?:top|beste|grootste|belangrijkste|best|biggest|largest)\\b.*?(?:${SIDE})`, 'i')
const SOLD = /(?:hoeveel|aantal|how many|how much|units).*(?:verkocht|verkochte|\bsold\b)|(?:verkocht|\bsold\b).*(?:hoeveel|aantal|how many|units)/i
const LATE = /te laat|achterstallig|vervallen|over ?due|\blate\b/i
// words about time that no period pattern took: answering with the whole year would be a figure for a period nobody asked for
const VAGUE_TIME = /\bweek\b|\bweken\b|\bweeks\b|gisteren|yesterday|\b(?:afgelopen|laatste|last|past) \d+|half ?jaar|half[- ]year/i

function extraMetric(text: string, metric: Intent['metric']): QueryMetric | null {
  if (SOLD.test(text) && (metric === 'none' || metric === 'revenue' || metric === 'stock_level')) return 'units_sold'
  const top = TOP.exec(text)
  if (top && metric !== 'stock_level') return top[1] ? 'top_customers' : top[2] ? 'top_products' : 'top_suppliers'
  if (LATE.test(text) && (metric === 'none' || metric === 'receivables')) return 'overdue'
  return null
}

const day = (d: ISODate, nl: boolean) => new Intl.DateTimeFormat(nl ? 'nl-NL' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))

function sentence(a: QueryAnswer, currency: string): L10n {
  return both((nl) => {
    const locale = nl ? 'nl-NL' : 'en-GB'
    const show = (v: number) => (a.unit === 'cents' ? formatMoney(v, currency, locale) : formatQty(v, locale))
    const when = a.from ? (nl ? `van ${day(a.from, nl)} t/m ${day(a.to, nl)}` : `from ${day(a.from, nl)} to ${day(a.to, nl)}`) : `${nl ? 'op' : 'on'} ${day(a.to, nl)}`
    const share = a.share_bp == null ? '' : ` (${formatPercentBp(a.share_bp, locale, 1)} ${nl ? 'van de omzet' : 'of revenue'})`
    const diff = a.compare ? a.value - a.compare.value : 0
    const versus = !diff ? '' : nl
      ? ` Dat is ${show(Math.abs(diff))} ${diff > 0 ? 'meer' : 'minder'} dan ${a.from ? 'in de periode ervoor' : 'een maand eerder'}.`
      : ` That is ${show(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${a.from ? 'in the period before' : 'a month earlier'}.`
    return `${nl ? a.label.nl : a.label.en} ${when}: ${show(a.value)}${share}.${versus}`
  })
}

function ask(db: DB, text: string, asked: Intent, picks: CommandPicks): CommandOutcome {
  const extra = extraMetric(text, asked.metric)
  // a figure the patterns have no word for still has a period and a "per ..." in the sentence: read them as for revenue
  const intent = extra && asked.intent !== 'query' ? commandByRules(`omzet ${text}`, today()) : asked
  if (!extra && intent.metric === 'none') return unknown('nl')
  if (!extra && intent.metric === 'cash_runway') return { kind: 'navigate', href: '/forecast', label: l('Hoe lang je vooruit kunt, staat bij Prognose', 'How long your money lasts is under Forecast') }

  let metric = extra ?? METRIC[intent.metric as keyof typeof METRIC]
  const contact = picks.contact_id != null ? getContact(db, picks.contact_id)
    : listContacts(db).filter((c) => normName(c.name) && ` ${normName(text)} `.includes(` ${normName(c.name)} `)).find((_, __, hits) => hits.length === 1) ?? null
  if (!contact && intent.contact_name) {
    const found = findContact(db, intent.contact_name, metric === 'payables' || metric === 'top_suppliers' || metric === 'costs' ? 'supplier' : 'customer')
    if ('candidates' in found) return askContact(metric === 'payables' ? 'supplier' : 'customer', intent.contact_name, found.candidates, false)
    return ask(db, text, asked, { ...picks, contact_id: found.contact.id })
  }
  const named = intent.sku && intent.group_by === 'none' ? intent.sku : null
  const item = picks.items?.[0] != null ? getItem(db, picks.items[0]) : (named ? matchItem(db, named).item : null) ?? itemInText(db, text)
  // a product was named and it is not clear which: ask, when anything in the list resembles it
  if (!item && named && metric === 'stock_value' && nearItems(db, named).length) return askItem(db, 0, named)
  if (item && metric === 'stock_value' && item.kind === 'stock') metric = 'stock_on_hand'

  if (intent.period === 'none' && intent.year == null && VAGUE_TIME.test(text)) return {
    kind: 'clarify', options: [],
    question: l(
      'Over welke periode wil je dit weten? Ik ken vandaag, gisteren, deze en vorige week, maand, kwartaal en jaar, en een maand, kwartaal of jaar bij naam ("oktober", "Q3", "2025").',
      'Which period do you mean? I know today, yesterday, this and last week, month, quarter and year, and a month, quarter or year by name ("October", "Q3", "2025").'),
  }
  const now = today()
  const period = metric === 'vat_due' && intent.period === 'none' && intent.year == null ? taxPeriod(db, now) : resolvePeriod(intent.period, intent.year, now)
  const dimension: Dimension | null = intent.group_by === 'none' ? null : intent.group_by
  const answer = answerQuery(db, { metric, period: { from: period.from, to: period.to }, dimension, contact: contact?.id, item: item?.id })
  return { kind: 'answer', ...answer, sentence: sentence(answer, getCompany(db).base_currency) }
}

// ------------------------------------------------------------------ pages, what-if, unknown

const PAGE_LABEL: Record<NonNullable<Intent['page']>, L10n> = {
  overview: l('Overzicht', 'Overview'), inbox: l('Voorstellen', 'Proposals'), sales: l('Verkoop', 'Sales'), purchases: l('Inkoop', 'Purchases'),
  inventory: l('Voorraad', 'Inventory'), bank: l('Bank', 'Bank'), forecast: l('Prognose', 'Forecast'), books: l('Boekhouding', 'Books'),
  tax: l('Btw', 'VAT'), contacts: l('Contacten', 'Contacts'), settings: l('Instellingen', 'Settings'),
}

function whatIf(intent: Intent, currency: string): CommandOutcome {
  const v = intent.levers
  // the intent's names -> the forecast's (foundation note); a start month only means something with its amount
  const named: Partial<Record<keyof typeof LEVER_RANGES, number | null>> = {
    revenue_growth_bp: v?.growth_bp, customer_delay_days: v?.payment_delay_days,
    hire_monthly_cents: v?.hire_monthly_cents, hire_start_month: v?.hire_monthly_cents ? v.hire_start_month : null,
    investment_cents: v?.one_off_cents, investment_month: v?.one_off_cents ? v.one_off_month : null,
  }
  const levers: Partial<Levers> = {}
  for (const [key, value] of Object.entries(named) as [keyof typeof LEVER_RANGES, number | null | undefined][])
    if (value != null) levers[key] = Math.min(Math.max(value, LEVER_RANGES[key].min), LEVER_RANGES[key].max) // the forecast refuses a lever outside its slider
  const keys = Object.keys(levers) as (keyof typeof LEVER_RANGES)[]
  if (!keys.length) return { kind: 'what_if', levers, href: '/forecast', label: l('Open de prognose en schuif zelf met de knoppen', 'Open the forecast and move the sliders yourself') }
  const show = (k: keyof typeof LEVER_RANGES, nl: boolean) => {
    const n = levers[k]!
    return k.endsWith('_bp') ? formatPercentBp(n, nl ? 'nl-NL' : 'en-GB') : k.endsWith('_cents') ? formatMoney(n, currency, nl ? 'nl-NL' : 'en-GB', { noCents: true }) : String(n)
  }
  return {
    kind: 'what_if', levers, href: `/forecast?${new URLSearchParams(keys.map((k) => [k, String(levers[k])]))}`,
    label: both((nl) => `${nl ? 'Prognose met' : 'Forecast with'} ${keys.map((k) => `${LEVER_LABELS[k][nl ? 'nl' : 'en']}: ${show(k, nl)}`).join('; ')}`),
  }
}

const EXAMPLES: Record<Lang, string[]> = {
  nl: ['omzet dit kwartaal per klant', 'wie moet mij nog betalen?', 'hoeveel btw moet ik betalen?', 'factuur Jansen 2 uur advies à 80', 'bestel 20 espressobonen', 'wat als de omzet 10% daalt?', 'ga naar bank'],
  en: ['revenue this quarter by customer', 'who still owes me?', 'how much VAT do I have to pay?', 'invoice Jansen 2 hours advice at 80', 'order 20 espresso beans', 'what if revenue drops 10%?', 'go to bank'],
}
const unknown = (lang: Lang): CommandOutcome => ({ kind: 'unknown', examples: EXAMPLES[lang] })

// ------------------------------------------------------------------ entry points

/**
 * Act on a parsed command. Writes at most one pending proposal. Throws NOT_FOUND for a pick that does not exist and
 * the core's refusal when a draft cannot be computed (nothing is written then).
 */
export async function runIntent(db: DB, text: string, parsed: { intent: Intent; engine: string }, lang: Lang, opts: CommandOptions = {}): Promise<CommandResult> {
  const { intent, engine } = parsed
  const picks = opts.picks ?? {}
  const settings = opts.settings === undefined ? getSetting<AiSettings | null>(db, 'ai', null) : opts.settings
  const outcome = await (async (): Promise<CommandOutcome> => {
    const harmless = intent.intent === 'navigate' || intent.intent === 'what_if'
    const newInvoice = intent.intent === 'create_sales_invoice' && /^(?:\S+ ){0,2}(?:stuur|send)\b/i.test(text) // "stuur X een factuur" makes a draft; sending stays a button
    if (intent.intent === 'record_payment' || (!harmless && !newInvoice && (ORDER_FIRST.test(text) || (!QUESTION.test(text) && ORDER_LAST.test(text.replace(/[.!]+$/, '')))))) return refusal(text)
    switch (intent.intent) {
      case 'navigate': return intent.page ? { kind: 'navigate', href: intent.page === 'overview' ? '/' : `/${intent.page}`, label: PAGE_LABEL[intent.page] } : unknown(lang)
      case 'what_if': return whatIf(intent, getCompany(db).base_currency)
      case 'create_sales_invoice': return salesInvoice(db, text, intent, engine, lang, picks)
      case 'create_purchase_order': return purchaseOrder(db, text, intent, engine, picks)
      case 'record_expense': return expense(db, text, intent, engine, picks, settings)
      case 'create_contact': return newContact(db, text, intent, engine)
      case 'adjust_stock': {
        // shortcut: no proposal kind can carry a stock correction (a journal may not touch the stock account); add one when counts are typed often
        const item = picks.items?.[0] != null ? getItem(db, picks.items[0]) : matchItem(db, intent.sku ?? intent.lines[0]?.description ?? '', 'stock').item ?? itemInText(db, text)
        return item
          ? { kind: 'navigate', href: `/inventory/${item.id}`, label: both((nl) => `${nl ? 'Voorraad corrigeren doe je bij' : 'Correct the stock on the page of'} ${itemName(item, nl)}`) }
          : askItem(db, 0, intent.sku, 'stock')
      }
      default: {
        const out = ask(db, text, intent, picks)
        return out.kind === 'unknown' ? unknown(lang) : out
      }
    }
  })()
  return { ...outcome, engine, understood: intent }
}

/** One typed sentence -> what Helder makes of it. The model, when there is one, only names the intent. */
export async function runCommand(db: DB, text: string, lang: Lang, opts: CommandOptions = {}): Promise<CommandResult> {
  const clean = text.trim().replace(/\s+/g, ' ').slice(0, 500)
  const settings = opts.settings === undefined ? getSetting<AiSettings | null>(db, 'ai', null) : opts.settings
  const byRules = await parseCommand(clean, null, { today: today() })
  // A question about a figure that the fixed patterns understand gets the same answer with or without a model:
  // llama3.1 was seen to read "omzet deze maand" as this quarter for one product.
  const parsed = byRules.intent.intent === 'query' ? byRules : await parseCommand(clean, settings, { today: today() })
  return runIntent(db, clean, parsed, lang, { ...opts, settings })
}
