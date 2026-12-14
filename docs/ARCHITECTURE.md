# Helder — architecture

Helder is an AI-native, local-first ERP for Dutch SMBs (B.V. / V.O.F.), built so another country is a
new localisation pack, not a rewrite. This document is the contract every module is built against.

## 1. Principles

1. **AI proposes, the core disposes.** AI code can only write rows in `proposals`. A proposal's `payload`
   is one of the zod input schemas in `src/shared/types.ts`; on human approval it is handed to the same
   deterministic core function the UI uses. No AI output ever becomes a number in the books unchecked.
2. **The database refuses bad books.** Balanced entries, immutability of posted history, gapless numbering,
   the hash chain, no over-payment and no negative stock are enforced by SQLite triggers and CHECKs
   (`src/server/schema.sql`), so no code path — UI, AI, seed or bug — can bypass them.
3. **Integers only.** Money is integer cents, quantities integer thousandths, rates basis points
   (`src/shared/money.ts`). No floats in any ledger value. Rounding: half away from zero, once.
4. **One ledger, everything derived.** Reports, KPIs, the tax return, forecasts and AI answers are computed
   from posted journal lines (view `gl`) and sub-ledgers that are proven to tie to it (`verifyBooks`).
   Every figure on screen drills down to journal lines and their source document.
5. **100% local.** No network call leaves the machine except to the local Ollama daemon. No CDN fonts,
   no telemetry. Every AI feature has a deterministic fallback, so the app is fully usable with Ollama off.
6. **Country rules live in a pack.** The core knows "tax codes", "return boxes" and "account roles"; only
   `src/server/jurisdictions/nl` knows what BTW, KVK or rubriek 1a mean.
7. **Exception-first UI.** The default screen says what needs attention and what is coming; routine work
   arrives pre-filled for one-click approval. Pick from lists, sensible defaults, no jargon, NL + EN.

## 2. Stack

| Concern | Choice | Why |
|---|---|---|
| Runtime | Node ≥ 24, TypeScript everywhere, run with `tsx` | one language, no build step for the server |
| Database | built-in `node:sqlite` (file `data/helder.db`, WAL) | zero native builds, single file, trigger-enforced integrity |
| API | Hono on `127.0.0.1:4680`, JSON, zod-validated | tiny, typed |
| Web | React 19 + Vite + Tailwind 4 + TanStack Query + Recharts + lucide icons | fast, interactive charts, no UI kit to fight |
| AI | Ollama HTTP API (`/api/chat` with JSON-schema `format`) + rule-based fallback | local, structured, optional |
| Tests | Vitest, in-memory SQLite, seeded fuzzing (no extra libs) | financial invariants are executable |

Run modes: `npm run dev` (API 4680 + Vite 5180 with `/api` proxy) and `npm start` (build, then one server on 4680).

## 3. Layout and ownership

```
src/shared/            pure TS used by server and web (no Node or DOM APIs)
  money.ts dates.ts errors.ts types.ts        contract (done)
  forecast/                                   deterministic forecasting + anomaly maths
src/server/
  schema.sql db.ts clock.ts app.ts index.ts   contract (done)
  core/            the financial kernel: the ONLY code that writes ledger/document/stock tables
  jurisdictions/   pack interface + registry, nl/ pack
  einvoice/        UBL build + parse (pure)
  ai/              Ollama engine, extraction, intent, categorisation, narration (+ rules/ fallbacks),
                   document pipeline, semantic query layer, bank matcher
  insights/        KPIs, insight detectors, autopilot (rule-driven proposals)
  routes/          one Hono sub-app per area; thin: validate -> core -> JSON
  seed/            demo company generator
  cli/verify.ts    `npm run verify` — prints the integrity report for the live database
src/web/
  lib/ components/ i18n/                      shell, design system, charts, API client
  features/                                   cross-page widgets (command bar)
  pages/<area>/                               one folder per screen
samples/               demo documents to drop into the inbox
```

Rules for every contributor:
- Only `core/` writes to `journal_*`, `invoices`, `invoice_lines`, `payments`, `stock_moves`, `items.on_hand*`,
  `bank_transactions.status`, `tax_returns`, `sequences`. Everything else calls core functions.
- AI modules never import a core *write* function. They return data; `core/proposals.ts` stores and applies it.
- Server-generated text for people is always `{ nl, en }` (`L10n`). The web picks the language.
- Errors a user can cause are `DomainError(code, {nl,en}, status)`; routes just throw. `app.ts` renders them.
- "Today" is `today()` from `server/clock.ts` (env `HELDER_TODAY` pins it). Never `new Date()` in business logic.
- All reads for reports go through the `gl` view (posted lines only, `amount_cents` debit-positive).
- No new dependencies without the lead's approval; no network access other than the configured Ollama URL.
- Tests live next to the code as `*.test.ts`, use `openDb(':memory:')`, and never touch `data/`.

## 4. The financial kernel (`src/server/core`)

All functions take `db` first, run inside `tx(db, …)`, throw `DomainError`, and write one `audit_log` row per
business action. `origin` is `'user' | 'ai_approved' | 'system' | 'seed'`.

### 4.1 Ledger — `ledger.ts`
- `postEntry(db, { date, description, source_type, source_id?, origin?, reverses_id?, lines }) → entryId`
  Lines: `{ account_id, debit_cents, credit_cents, contact_id?, item_id?, tax_code_id?, tax_kind?, memo?, currency?, amount_fc? }`.
  Zero-amount lines are dropped. Inserts the entry as `building`, its lines, then flips it to `posted` with
  `entry_no = max+1`, `prev_hash`, `hash = sha256(prev_hash + canonical JSON of header and lines)`. Pre-validates
  (balanced, ≥ 2 lines, active accounts, open period) for friendly errors; the triggers are the backstop.
- `postManualEntry(db, JournalInput, origin)` — a line on a tax account must carry a tax code.
- `reverseEntry(db, entryId, date?)` — only `manual` entries; mirror entry linked by `reverses_id`.
- `accountByRole(db, role)`, `nextNumber(db, name, year?)` (gapless: consumed inside the posting transaction).
- `verifyChain(db)` recomputes every hash.

### 4.2 Documents — `documents.ts`
- `computeTotals(db, InvoiceInput)` → resolved lines (`net_fc`, defaulted `account_id`), `taxLines` per tax code,
  `net_fc`, `tax_fc`, `gross_fc`. Line net = `lineNet(qty, price, discount)`. Tax is computed **per tax code on
  the summed base** (EN 16931 rule): `taxOn(Σ net, rate)` for `standard`, else 0.
- `createInvoice`, `updateInvoice`, `deleteInvoice` (drafts only), `getInvoice` (invoice + lines + taxLines +
  payments + contact), `listInvoices(filter)`, `invoiceIssues(db, id)` (pack rules: errors block posting).
- `postInvoice(db, id, origin?)` assigns the number (`sale:YYYY` → `2026-0001`, `purchase:YYYY` → `INK-2026-0001`),
  converts to base currency, posts the entry, moves stock, marks a linked PO received.
- `creditInvoice(db, id, date?)` creates and posts a full credit note (negated quantities, `credit_of_id`) and
  sets it off against the original's open amount (`payments.method = 'credit_note'`, no ledger effect).
  shortcut: full credit only; partial credits need per-line credited-quantity tracking.

Posting rules (base currency; a credit note flips every side):

```
Sale      Dr  AR (role ar)                 gross            contact, currency/amount_fc when foreign
          Cr  line account (revenue)       net per line     tax_code, tax_kind 'base', item, contact
          Cr  tax_code.tax_account         tax per code     tax_code, tax_kind 'tax'
          per stock line:  Dr item.cogs_account / Cr item.inventory_account   issue value (moving average)

Purchase  Cr  AP (role ap)                 gross            contact
          Dr  line account                 net per line     tax_code, 'base'   (stock line: item.inventory_account)
          Dr  tax_code.tax_account         tax per code     tax_code, 'deduct'            [standard]
          reverse charge:  Dr tax_account ('deduct') / Cr rc_account ('tax')   = taxOn(base, rate), not in gross
```
Base conversion: `gross_cents = toBase(gross_fc)`, tax per code `toBase(tax_fc)`, and the net lines are
`allocate(gross_cents − Σ tax_cents, line nets)` so the entry balances to the cent.

### 4.3 Inventory — `inventory.ts` (perpetual, moving average)
- Receipts carry their own cost; issues always leave at the current average:
  `value = on_hand == qty ? stock_value : mulDiv(qty, stock_value, on_hand)`. Insufficient stock → `INSUFFICIENT_STOCK`.
- Purchase bill, stock line: receipt at the line's base net value. Purchase credit note: issue at average; the
  difference with the credited amount goes to role `price_variance`.
- Sales credit note: receipt at the original issue's unit cost (from the original `stock_moves` row), reversing COGS.
- `adjustStock(db, StockAdjustmentInput, origin)` against role `stock_adjustment`.
- `items.on_hand_milli / stock_value_cents` are maintained by the `stock_moves` trigger only.
  shortcut: goods receipt = bill posting (no goods-received-not-invoiced accrual); a purchase order has no ledger effect.

### 4.4 Payments and bank — `payments.ts`, `bank.ts`
- `recordPayment(db, PaymentInput, origin)` — "mark as paid": creates a reconciled `manual` bank line, the entry and
  the payment row.
- `importBankTransactions(db, BankTxInput[])` → `{ inserted, duplicates }` (dedupe on `external_id`, else a content hash).
- `reconcile(db, BankReconcileInput, origin)` → one entry: the bank line against invoice allocations (AR/AP +
  payment rows) and/or account allocations (tax-inclusive split when a tax code is given). Allocations must
  equal the bank amount. Direction must make sense (money in ↔ sales invoice or purchase credit; out ↔ the reverse).
- `unreconcile(db, bankTxId)` — reversal entry, opposite-sign payment rows, line back to `open`.
- Carrying amount relieved per payment (`payments.amount_cents`) = pro-rata of `gross_cents`, the last payment taking
  the remainder; cash minus carrying amount → role `fx_result` (realised FX result).
  shortcut: bank accounts are base-currency only; no unrealised FX revaluation at period end.

### 4.5 Tax return — `taxreturn.ts`
- Tax facts live on journal lines: `tax_kind 'base'` (the taxable amount, on revenue/expense/inventory lines),
  `'tax'` (tax due, on output or reverse-charge accounts), `'deduct'` (deductible input tax).
- `computeTaxReturn(db, from, to)` sums them per `tax_codes.box_*` (sales and tax due credit-positive, purchases
  and deductions debit-positive), lets the pack finalise (totals, rounding) and returns boxes with drill-down ids.
- `fileTaxReturn(db, from, to)` — periods must be contiguous and not overlap; posts the settlement entry on the
  period end (tax accounts → role `vat_settlement`, rounding difference → role `rounding`), stores the snapshot,
  sets `lock_date = period end`. Filed returns are immutable.
- `taxPeriod(db, date)`, `listTaxReturns(db)`, `ecSalesList(db, from, to)` (per customer VAT id).
  shortcut: no supplementary return; corrections to a locked period are booked in the open period.

### 4.6 Reports and integrity — `reports.ts`, `integrity.ts`
- `trialBalance`, `profitAndLoss(from, to, by month)`, `balanceSheet(asOf)` (current-year result and retained
  earnings are derived, there are no closing entries), `agedItems(kind, asOf)`, `accountLedger`, `entryDetail`.
- `verifyBooks(db)` → `{ ok, checks[] }`. Checks: every entry balances; trial balance is zero; assets = liabilities
  + equity + result; numbering gapless and hash chain intact; no `building` entries; AR and AP sub-ledgers equal
  their control accounts; `items` state equals Σ `stock_moves` and equals the inventory accounts; invoice totals
  equal their lines and `paid_fc` equals Σ payments; each bank ledger account equals its reconciled bank lines
  plus opening balance; tax accounts equal unfiled tagged tax.

### 4.7 Company, FX, audit, proposals
- `company.ts`: `initCompany(db, CompanyProfile)` loads the pack (accounts, tax codes), default settings.
- `fx.ts`: `rateOn(db, currency, date)` — latest rate on or before the date; base currency = 1 000 000.
- `audit.ts`: `audit(db, actor, action, entity, entityId, detail?)`.
- `proposals.ts`: `createProposal` (validates payload with `PROPOSAL_PAYLOADS[kind]`, de-dupes on `dedupe_key`),
  `listProposals`, `approveProposal(db, id, editedPayload?)` (re-validates, dispatches to the core function,
  records `result_*`, origin `ai_approved`), `rejectProposal`.

## 5. Localisation packs (`src/server/jurisdictions`)

```ts
interface JurisdictionPack {
  code: string; name: L10n; baseCurrency: string; locale: string
  legalForms: { code: string; name: L10n }[]
  accounts: AccountSeed[]            // chart template incl. roles and reporting groups
  taxCodes: TaxCodeSeed[]            // reference accounts by code
  taxReturn: {
    boxes: { code: string; label: L10n; section: L10n; hasBase: boolean; hasTax: boolean }[]
    finalize(raw: Record<string, { base_cents: number; tax_cents: number }>): { boxes: …; payable_cents: number }
    dueDate(periodEnd: ISODate): ISODate
    period: 'month' | 'quarter' | 'year'
  }
  validate: { vatId(s: string): boolean; companyNo(s: string): boolean }
  invoiceIssues(doc): { severity: 'error' | 'warning'; code: string; text: L10n }[]
  suggestTaxCode(ctx): string        // domestic / EU business / outside EU, goods or services, usual rate
  einvoice: { customizationId: string; profileId: string; companyScheme: string; vatScheme: string }
  corporateTax?(profitCents: number, legalForm: string): number   // forecast estimate only
}
```
Adding a country = one folder implementing this interface. A test registers a fictitious pack and runs
invoice → tax return end to end to prove the core holds no Dutch assumptions.

## 6. AI layer (`src/server/ai`)

| Capability | With Ollama | Without (fallback) | Always deterministic |
|---|---|---|---|
| Read documents (PDF, e-mail, text, UBL) | LLM fills a JSON schema | regex/keyword parser (NL + EN); UBL parsed exactly | arithmetic, IBAN/VAT-id checks, duplicate check, supplier and item matching, confidence |
| Categorise costs / bank lines | LLM picks from the chart (enum) | supplier history, then keywords | posting |
| Commands and questions | LLM maps text → intent JSON | pattern parser (NL + EN) | entity resolution, the query itself (semantic layer, no free SQL) |
| Briefing text | LLM words the facts | template | the facts |
| Forecasts, anomalies, reorder advice | — | — | all of it (`shared/forecast`) |

- `engine.ts`: `aiStatus(settings)`, `generateJson({ system, prompt, schema, zod, images?, timeoutMs })` →
  `{ data, engine } | null` (null on daemon down, timeout or invalid output → caller falls back).
- Documents are untrusted input: the model has no tools, can only fill a schema, and its output is validated and
  shown to a human. Engine name and evidence are stored on every proposal.

## 7. API conventions

- JSON under `/api`. Money = integer cents, quantities = thousandths, dates = `YYYY-MM-DD`.
- Mutations need header `X-Helder: 1` and `Content-Type: application/json` (uploads: `multipart/form-data`).
- Errors: `{ error: { code, message: { nl, en }, details? } }` with 400 / 403 / 404 / 409 / 422.
- Routes are thin and return the core function's result unchanged, so the core's return types are the API types.
- The server binds to 127.0.0.1 only and rejects non-local `Host`/`Origin`.
- Three endpoints are fixed up front because every screen uses them (types in `shared/types.ts`):
  `GET /api/settings/meta` → `Meta`; `GET /api/insights/counts` → `Counts`;
  `GET /api/ledger/lines?…GlQuery` → `GlResult` and `GET /api/ledger/entries/:id` → `EntryDetail` (universal drill-down).

## 8. Netherlands pack (`jurisdictions/nl`) — decisions

Source: `research/dutch.md` (fact-checked; where its VERIFICATION section corrects the spec, the correction wins).

Tax codes (these exact `code` strings are relied on by seed data, AI and UI):

| Code | Situation shown to the user | Rate | Treatment | Boxes (base / tax / deduct) | E-invoice |
|---|---|---|---|---|---|
| `NL-S-21` | 21% | 2100 | standard | 1a / 1a / – | S |
| `NL-S-9` | 9% | 900 | standard | 1b / 1b / – | S |
| `NL-S-0` | 0% binnenland | 0 | standard | 1e / – / – | Z |
| `NL-S-RC` | Btw verlegd (binnenland) | 0 | reverse_charge | 1e / – / – | AE, VATEX-EU-AE |
| `NL-S-EU-G` | Levering goederen binnen EU | 0 | reverse_charge | 3b / – / – | K, VATEX-EU-IC |
| `NL-S-EU-S` | Diensten binnen EU (verlegd) | 0 | reverse_charge | 3b / – / – | AE, VATEX-EU-AE |
| `NL-S-EXP` | Export buiten EU | 0 | standard | 3a / – / – | G, VATEX-EU-G |
| `NL-S-OOS` | Diensten buiten EU | 0 | out_of_scope | – | O, VATEX-EU-O |
| `NL-S-EX` | Vrijgesteld | 0 | exempt | – | E |
| `NL-P-21` / `NL-P-9` | Inkoop 21% / 9% | 2100 / 900 | standard | – / – / 5b | S |
| `NL-P-0` | Inkoop zonder btw | 0 | out_of_scope | – | – |
| `NL-P-EU-G` / `NL-P-EU-G9` | Inkoop goederen binnen EU 21% / 9% | 2100 / 900 | reverse_charge | 4b / 4b / 5b | – |
| `NL-P-EU-S` | Diensten uit EU | 2100 | reverse_charge | 4b / 4b / 5b | – |
| `NL-P-NEU-S` | Diensten van buiten EU | 2100 | reverse_charge | 4a / 4a / 5b | – |
| `NL-P-RC` | Btw naar u verlegd (binnenland) | 2100 | reverse_charge | 2a / 2a / 5b | – |

- Chart of accounts: the Dutch decimal scheme from the research (0 fixed assets/equity, 1 financial + VAT, 3 stock,
  4 costs, 7 cost of sales, 8 revenue) with RGS reference codes where verified, both languages, roles and groups.
- Return: boxes 1a–5b (+ computed 5a and total). Rounding per the verified order: sum unrounded cents per box, round
  **each box** to whole euros in the taxpayer's favour (tax due toward −∞, 5b toward +∞, bases to nearest), then
  5a = Σ rounded tax, total = 5a − 5b. The cents difference is booked to role `rounding` at settlement.
- Quarterly by default (company setting, never derived); due the last day of the following month.
- Validators: BTW-id (`NL#########B##`, 11-proef OR mod-97), KVK (8 digits), IBAN mod-97.
- Invoice rules (errors block posting): seller identity complete; reverse-charge and intra-EU codes need the
  customer's VAT id and print the mandatory wording; foreign EU customer with a domestic rate → warning.
- `suggestTaxCode` decides by (contact country, has VAT id, goods or services). Northern Ireland = EU for goods only.
- E-invoice: UBL 2.1, **Peppol BIS Billing 3.0** identifiers by default (NLCIUS id is a per-export parameter, never
  both); KVK scheme 0106, VAT scheme 9944; credit notes are a separate `CreditNote` document (type 381).
- Corporate tax estimate for forecasts: 19% to €200,000, 25.8% above (B.V. only).
- shortcuts (documented limits): tax point = posting date (EU services by performance period not modelled); no KOR
  scheme, no private-use (1d), no suppletie, no bad-debt relief; the return is prepared and locked, not submitted
  to the Belastingdienst (Digipoort needs certificates); no XAF audit file export yet; RGS codes need a check
  against the official list before production use.

## 9. Product decisions (from the YC benchmark and incumbent pain points)

Sources: `research/yc.md` (21 companies, S26–W27), `research/pains.md`.

1. **Home is "Overzicht", not a chat.** A *Vandaag* card states coverage ("412 regels gecontroleerd — 7 vragen om
   jou") with at most four counts that deep-link into filtered queues; KPI tiles with sparklines; cash forecast
   with runway; a btw card with deadline, estimate and a computed checklist; insights that each end in one action.
   Counts on home, nav badges and queues come from one query (`insights/counts.ts`).
2. **Reasons, not percentages.** Proposals show reason chips and a three-level certainty (*zeker / controleer /
   onzeker*) derived from which deterministic checks passed — never from the model's self-reported confidence.
   Every figure has a "Waarom?" with the formula filled in, and drills to entries and the source document.
3. **The approve button states its consequence** ("Boek € 1.210,00 op 4400 — btw € 210,00"). Keyboard: J/K move,
   Enter approve, E edit, X reject, Shift+A approve all *zeker*. Commitments (post invoice, file btw, mark paid)
   are always an explicit human step and are never triggered by a command or by autopilot.
4. **Nothing is autonomous by default.** Autopilot only prepares proposals. One opt-in exception (Settings):
   exact bank matches (amount + IBAN + invoice number) may be booked automatically, labelled *auto*, capped by
   amount, undoable in one click. Graduated per-counterparty autonomy is a later step.
5. **Learning is visible.** A contact page shows "Wat Helder weet": usual account and btw situation, typical
   amount, payment behaviour, known IBANs — derived from approved history, which is also what the rule-based
   fallback uses, so behaviour is the same with or without a model.
6. **Messy input in, draft out.** Global drop zone + Ctrl+K command bar. PDF, e-mail text, UBL XML or a sentence
   becomes a pre-filled draft next to its source; unknowns are pick-lists, never free text.
7. **Bank:** file import first (CAMT.053, CSV), idempotent; header "N van M gematcht"; exceptions carry a reason.
8. **Forecast:** named scenarios (Basis, Groei, Tegenwind + own levers), each reduced to runway and lowest balance
   with date; uncertainty band; a line stating backtest error on the company's own history.
9. **Stock:** risk as a date to act by ("Bestel uiterlijk"), quantity with its arithmetic shown.
10. **Owner vocabulary** (Overzicht, Facturen, Inkoopfacturen, Bank, Btw-aangifte, Contacten, Producten en
    diensten, Voorraad, Boekhouding, Nog te ontvangen / Nog te betalen). No tax codes in the UI: situations.
11. One install, every module on; the data is one local file; every table exports CSV.

## 10. Local AI specifics (measured, see `research/ai.md`)

- One request shape everywhere: `POST {base}/api/chat`, `stream:false`, `think:false`, `format: <JSON schema>`,
  `options: { temperature: 0, seed: 42, num_ctx: 8192, num_predict }`, `keep_alive: '30m'`. Never send `num_gpu`.
- Model: the configured one, else the first installed from the preference list in the research; shown in Settings.
- Guards: daemon down / timeout / `done_reason: 'length'` / truncated prompt (`prompt_eval_count < chars/5`) /
  schema-invalid output → `null` → rule-based fallback. Document text capped at 12,000 characters.
- Amounts are requested as decimal numbers and converted in code; tax as a `vat_breakdown` array summed in code;
  the due date is derived in code. The model never computes.
- Timeouts: health 1.5 s, categorise 20 s, intent 45 s, extraction 180 s (CPU-only machines take ~70 s). Document
  processing is therefore asynchronous: upload returns at once, the inbox shows progress.
- PDF text: `unpdf` with the layout-preserving extractor from the research (columns matter for accuracy).
  shortcut: scanned PDFs and photos need a local vision model; without one the inbox says so.

## 11. node:sqlite notes for implementers

- JS numbers bind as REAL. Never do arithmetic on a bound parameter in SQL (compute in JS, or `CAST(? AS INTEGER)`);
  plain inserts into STRICT INTEGER columns and equality comparisons are fine.
- `undefined` binds NULL silently: pass `null` explicitly and validate with zod first.
- `prepare()` ignores everything after the first statement; use `db.exec` for scripts.
- Always go through `tx()` from `db.ts` (it rolls back and supports nesting via savepoints).

## 12. As built

Where this document and the code differ, the code wins. Deviations reported by the build stages (per stage, with
known limits) are in `research/foundation-notes.md`; the exported API of every foundation module is in
`research/foundation-api.md`. Decisions taken after the foundation review:

- Control accounts (receivables, payables, bank ledger accounts, stock accounts, tax accounts without a tax code)
  take no manual line, invoice line or loose bank amount (`CONTROL_ACCOUNT`); `controlOf(db, accountId)` tells
  pick-lists which accounts to leave out. Opening balances come in as bank opening entries, invoices and stock.
- Every amount field is capped at 10 billion (`shared/types.ts`), so account totals cannot leave the exact range.
- A bank line dated in a closed period is booked on the first open day instead of being refused.
- Local-only is enforced, not assumed: `engine.ts` leaves out Ollama models that run on Ollama's servers (`remote_host`,
  `remote_model` or a `cloud` name), checks the address again at every call, and follows no redirect and no proxy; the app page gets a Content-Security-Policy that allows this
  server only. `src/server/privacy.test.ts` records every TCP connection while all read routes and AI functions are used.
- `npm run demo` (`src/server/demo.ts`): fictional data in `data/demo`, port 4681, made new at every start.
- Settings key `autopilot` (`src/server/insights/settings.ts`): booking bank lines is off by default. Accepting small supplier invoices as a draft is on by default (up to EUR 500, every check passed, trusted supplier); from EUR 5,000 an invoice gets a high-amount warning.
