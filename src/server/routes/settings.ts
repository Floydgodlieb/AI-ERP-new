// Settings over HTTP: the company, the local AI, autopilot, bank accounts, exchange rates and starting over.
// Mounted at /api/settings. GET /meta is one of the fixed endpoints (shared/types.ts).
import { Hono } from 'hono'
import { z } from 'zod'
import { DomainError } from '../../shared/errors'
import type { AiSettings, BankAccount, CompanyProfile, L10n, Meta } from '../../shared/types'
import { isValidIban, normalizeIban } from '../../shared/validators'
import { aiStatus, type AiStatus } from '../ai/engine'
import type { Ctx } from '../app'
import { today } from '../clock'
import { audit } from '../core/audit'
import { createBankAccount, getCompany, initCompany } from '../core/company'
import { listRates, setRate } from '../core/fx'
import { listAccounts, listTaxCodes } from '../core/masterdata'
import { all, get, getSetting, resetDb, setSetting, tx, type DB } from '../db'
import { autopilotSettings, type AutopilotSettings } from '../insights/settings'
import { getPack } from '../jurisdictions'
import { seedDemo } from '../seed'

export type { FxRate } from '../core/fx'
export type { AutopilotSettings }

/** The company with what its form needs: the pick-list of legal forms and which fields are fixed. */
export interface CompanyView {
  company: CompanyProfile | null // null: nothing is set up yet
  locked: boolean // something is posted: legal form and country can no longer change (jurisdiction and currency never can)
  pack: { code: string; name: L10n; base_currency: string; legal_forms: { code: string; name: L10n }[] }
}
export type BankAccountView = BankAccount & { account_code: string }
export interface AiFeature { key: string; label: L10n; without_model: L10n }
export interface AiStatusView extends AiStatus {
  enabled: boolean // the switch in the settings
  reachable: boolean // Ollama answered and has a model installed
  vision: boolean // a model that reads scans and photos is installed
  features: AiFeature[] // what Helder does when no model is used
}

// shortcut: one country pack, so a company that does not exist yet gets it; offer a country pick-list when a second pack is added
const DEFAULT_JURISDICTION = 'NL'

const FEATURES: AiFeature[] = [
  { key: 'documents', label: { nl: 'Facturen en e-mails lezen', en: 'Reading invoices and e-mails' },
    without_model: { nl: 'Vaste leesregels voor Nederlandse en Engelse facturen; e-facturen (UBL) worden altijd exact gelezen', en: 'Fixed reading rules for Dutch and English invoices; e-invoices (UBL) are always read exactly' } },
  { key: 'scans', label: { nl: "Scans en foto's lezen", en: 'Reading scans and photos' },
    without_model: { nl: 'Niet mogelijk: hiervoor is een model nodig dat beelden leest', en: 'Not possible: this needs a model that reads images' } },
  { key: 'categorize', label: { nl: 'Kosten en bankregels indelen', en: 'Categorising costs and bank lines' },
    without_model: { nl: 'Op basis van eerdere boekingen van dezelfde partij, daarna trefwoorden', en: 'From earlier postings of the same party, then keywords' } },
  { key: 'commands', label: { nl: 'Opdrachten en vragen', en: 'Commands and questions' },
    without_model: { nl: 'Vaste zinspatronen in het Nederlands en Engels', en: 'Fixed sentence patterns in Dutch and English' } },
  { key: 'briefing', label: { nl: 'Samenvatting op Overzicht', en: 'Summary on the overview' },
    without_model: { nl: 'Vaste tekst met dezelfde cijfers', en: 'Fixed wording with the same figures' } },
  { key: 'numbers', label: { nl: 'Bedragen, btw, prognoses en controles', en: 'Amounts, VAT, forecasts and checks' },
    without_model: { nl: 'Rekent Helder altijd zelf uit; een model rekent nooit', en: 'Always calculated by Helder itself; a model never calculates' } },
]

// ------------------------------------------------------------------ input

const str = (max: number) => z.string().trim().max(max)
const CompanyInput = z.strictObject({
  name: str(120).min(1), legal_form: str(20).min(1),
  jurisdiction: z.string().regex(/^[A-Z]{2}$/), base_currency: z.string().regex(/^[A-Z]{3}$/),
  company_no: str(40).min(1), vat_id: str(40).min(1), iban: str(40).min(1),
  email: str(120).pipe(z.union([z.literal(''), z.email()])), phone: str(40),
  street: str(120).min(1), postal_code: str(20).min(1), city: str(80).min(1), country: z.string().regex(/^[A-Z]{2}$/),
  vat_period: z.enum(['month', 'quarter', 'year']),
}) satisfies z.ZodType<CompanyProfile>

const AiPatch = z.strictObject({
  enabled: z.boolean(), base_url: str(200), model: str(120).nullable().transform((m) => m || null), timeout_ms: z.int().min(1_000).max(600_000),
} satisfies Record<keyof AiSettings, z.ZodType>).partial()

const AutopilotPatch = z.strictObject({
  auto_book_exact: z.boolean(), auto_book_max_cents: z.int().min(0).max(1e12), reminder_after_days: z.int().min(0).max(365),
} satisfies Record<keyof AutopilotSettings, z.ZodType>).partial()

const BankAccountInput = z.strictObject({ name: str(80).min(1), iban: str(40).min(1), account_code: str(20).min(1).optional() })
const FxInput = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), date: z.iso.date(), rate_micro: z.int().positive() })
const Confirm = z.strictObject({ confirm: z.literal(true) })
const Fresh = Confirm.extend({ company: CompanyInput, bank: BankAccountInput.omit({ account_code: true }) })

const invalid = (code: string, nl: string, en: string, field: string) => new DomainError(code, { nl, en }, 422, { field })

/** Identifiers normalised and checked with the country pack. Throws UNKNOWN_JURISDICTION, INVALID_COMPANY, INVALID_COMPANY_NO, INVALID_VAT_ID, INVALID_IBAN. */
function checkedCompany(input: CompanyProfile): CompanyProfile {
  const pack = getPack(input.jurisdiction)
  const p = { ...input, company_no: input.company_no.replace(/\s/g, ''), vat_id: input.vat_id.replace(/[\s.]/g, '').toUpperCase(), iban: normalizeIban(input.iban) }
  if (p.base_currency !== pack.baseCurrency || !pack.legalForms.some((f) => f.code === p.legal_form))
    throw invalid('INVALID_COMPANY', 'Deze rechtsvorm of valuta past niet bij het gekozen land', 'This legal form or currency does not fit the chosen country', 'legal_form')
  if (!pack.validate.companyNo(p.company_no)) throw invalid('INVALID_COMPANY_NO', 'Dit KVK-nummer klopt niet', 'This company registration number is not valid', 'company_no')
  if (!pack.validate.vatId(p.vat_id)) throw invalid('INVALID_VAT_ID', 'Dit btw-nummer klopt niet', 'This VAT number is not valid', 'vat_id')
  if (!isValidIban(p.iban)) throw invalid('INVALID_IBAN', 'Dit IBAN klopt niet', 'This IBAN is not valid', 'iban')
  return p
}

/** The Ollama address as it is stored: an origin on this machine. Helder never talks to another computer (ARCHITECTURE 1.5). */
function localUrl(text: string): string {
  const url = URL.canParse(text) ? new URL(text) : null
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash)
    throw invalid('AI_URL_NOT_LOCAL', 'Helder gebruikt alleen AI op deze computer: het adres moet beginnen met http://127.0.0.1 of http://localhost',
      'Helder only uses AI on this computer: the address must start with http://127.0.0.1 or http://localhost', 'base_url')
  return url.origin
}

// ------------------------------------------------------------------ reads

const RULES: AiStatus = { available: false, engine: 'rules', model: null, models: [] }
const META_WAIT_MS = 150
const STATUS_TTL_MS = 30_000
let asked: { key: string; at: number; status: Promise<AiStatus> } | null = null

/** Ollama is asked once per 30 s per configuration; whoever asks meanwhile shares the answer. `fresh` asks again now. */
function cachedStatus(settings: AiSettings, fresh = false): Promise<AiStatus> {
  const key = JSON.stringify(settings)
  if (fresh || asked?.key !== key || Date.now() - asked.at > STATUS_TTL_MS) asked = { key, at: Date.now(), status: aiStatus(settings) }
  return asked.status
}

/** Settings key 'ai'. initCompany writes it, so it is there whenever a company is. Throws NO_COMPANY. */
function aiSettings(db: DB): AiSettings {
  getCompany(db)
  return getSetting<AiSettings | null>(db, 'ai', null)!
}

export async function meta(db: DB): Promise<Meta> {
  const ai = getSetting<AiSettings | null>(db, 'ai', null)
  // every screen waits for meta: it gives Ollama 150 ms and says 'rules' until the answer is in (a closed port takes seconds to refuse on Windows)
  const status = ai ? await Promise.race([cachedStatus(ai), new Promise<AiStatus>((done) => setTimeout(done, META_WAIT_MS, RULES))]) : RULES
  return {
    company: getSetting<CompanyProfile | null>(db, 'company', null),
    today: today(),
    lock_date: getSetting<string | null>(db, 'lock_date', null),
    accounts: listAccounts(db).filter((a) => a.active),
    tax_codes: listTaxCodes(db),
    bank_accounts: all<BankAccount>(db, 'SELECT * FROM bank_accounts ORDER BY id'),
    ai: { available: status.available, engine: status.engine, model: status.model },
  }
}

function companyView(db: DB): CompanyView {
  const company = getSetting<CompanyProfile | null>(db, 'company', null)
  const pack = getPack(company?.jurisdiction ?? DEFAULT_JURISDICTION)
  return {
    company, locked: !!get(db, 'SELECT 1 FROM journal_entries LIMIT 1'),
    pack: { code: pack.code, name: pack.name, base_currency: pack.baseCurrency, legal_forms: pack.legalForms },
  }
}

const bankAccounts = (db: DB): BankAccountView[] =>
  all<BankAccountView>(db, 'SELECT b.*, a.code AS account_code FROM bank_accounts b JOIN accounts a ON a.id = b.account_id ORDER BY b.id')

// ------------------------------------------------------------------ writes

/** Store one settings key with its audit row. */
function save<T>(db: DB, key: string, value: T, detail: unknown = value): T {
  tx(db, () => {
    setSetting(db, key, value)
    audit(db, 'user', 'settings.update', 'settings', null, { key, ...(detail as object) })
  })
  return value
}

function updateCompany(db: DB, input: CompanyProfile): CompanyView {
  const old = getCompany(db)
  const next = checkedCompany(input)
  const changed = (Object.keys(next) as (keyof CompanyProfile)[]).filter((k) => next[k] !== old[k])
  // the chart of accounts and the tax codes were loaded for this country: another one is a new company
  const never = changed.filter((k) => k === 'jurisdiction' || k === 'base_currency')
  const posted = companyView(db).locked ? changed.filter((k) => k === 'legal_form' || k === 'country') : []
  if (never.length)
    throw new DomainError('COMPANY_LOCKED', { nl: 'Land en valuta van de administratie liggen vast. Begin een nieuwe administratie om ze te wijzigen', en: 'The country and currency of the books are fixed. Start a new company to change them' }, 409, { fields: never })
  if (posted.length)
    throw new DomainError('COMPANY_LOCKED', { nl: 'Rechtsvorm en land kunnen niet meer worden gewijzigd nu er is geboekt', en: 'Legal form and country can no longer be changed now that something is posted' }, 409, { fields: posted })
  if (changed.length) save(db, 'company', next, { changed })
  return companyView(db)
}

export default function routes(ctx: Ctx): Hono {
  const app = new Hono()

  app.get('/meta', async (c) => c.json(await meta(ctx.db)))

  app.get('/company', (c) => c.json(companyView(ctx.db)))
  app.put('/company', async (c) => c.json(updateCompany(ctx.db, CompanyInput.parse(await c.req.json()))))

  app.get('/ai', (c) => c.json(aiSettings(ctx.db)))
  // only the fields that are sent change
  app.put('/ai', async (c) => {
    const patch = AiPatch.parse(await c.req.json())
    if (patch.base_url !== undefined) patch.base_url = localUrl(patch.base_url)
    return c.json(save<AiSettings>(ctx.db, 'ai', { ...aiSettings(ctx.db), ...patch }))
  })
  app.get('/ai/status', async (c) => {
    const settings = aiSettings(ctx.db)
    const status = await cachedStatus(settings, true)
    // shortcut: a running Ollama without any model reads as not reachable (the engine reports models only), ask /api/version when the screen must tell the two apart
    return c.json<AiStatusView>({ ...status, enabled: settings.enabled, reachable: status.models.length > 0, vision: status.models.some((m) => m.vision), features: FEATURES })
  })

  app.get('/autopilot', (c) => c.json(autopilotSettings(ctx.db)))
  app.put('/autopilot', async (c) => {
    const patch = AutopilotPatch.parse(await c.req.json())
    getCompany(ctx.db)
    return c.json(save<AutopilotSettings>(ctx.db, 'autopilot', { ...autopilotSettings(ctx.db), ...patch }))
  })

  app.get('/bank-accounts', (c) => c.json(bankAccounts(ctx.db)))
  app.post('/bank-accounts', async (c) => {
    const { id } = createBankAccount(ctx.db, BankAccountInput.parse(await c.req.json()))
    return c.json(bankAccounts(ctx.db).find((b) => b.id === id)!, 201)
  })

  app.get('/fx', (c) => c.json(listRates(ctx.db)))
  app.put('/fx', async (c) => {
    const r = FxInput.parse(await c.req.json())
    tx(ctx.db, () => {
      setRate(ctx.db, r.currency, r.date, r.rate_micro)
      audit(ctx.db, 'user', 'fx_rate.set', 'fx_rate', null, r)
    })
    return c.json(listRates(ctx.db))
  })

  app.post('/reset-demo', async (c) => {
    Confirm.parse(await c.req.json())
    resetDb(ctx.db)
    tx(ctx.db, () => seedDemo(ctx.db, today())) // a seed that fails leaves an empty database, never half a company
    return c.json(await meta(ctx.db))
  })

  app.post('/start-fresh', async (c) => {
    const body = Fresh.parse(await c.req.json())
    const company = checkedCompany(body.company)
    const iban = normalizeIban(body.bank.iban)
    if (!isValidIban(iban)) throw invalid('INVALID_IBAN', 'Dit IBAN klopt niet', 'This IBAN is not valid', 'bank.iban')
    // everything that can be refused is checked above: the books are not thrown away for a form that is not accepted
    resetDb(ctx.db)
    tx(ctx.db, () => {
      initCompany(ctx.db, company)
      createBankAccount(ctx.db, { name: body.bank.name, iban })
    })
    return c.json(await meta(ctx.db), 201)
  })

  return app
}
