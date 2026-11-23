# Helder backend API — for the front-end

Generated from the code on 2026-11-17: the endpoint list is `createApp().routes` (95 routes + `/api/health`), and
`src/server/smoke.test.ts` fails when a GET route is added without being listed there. Every endpoint below was called
on the demo company (seed as of 2026-11-16). Types: `import type { X } from '<file>'` (paths relative to `src/`).
`S` = `shared/types.ts`, `R/x` = `server/routes/x.ts`.

## 1. Conventions

**Base** `http://localhost:4680/api` (dev: Vite proxy). Single user, no login.

**Headers**
- Every request: the browser's own `Host` (localhost / 127.0.0.1). A foreign `Host` or `Origin` gets 403 `FORBIDDEN`.
- Every POST / PUT / PATCH / DELETE: `X-Helder: 1`, else 403 `FORBIDDEN`. JSON bodies: `Content-Type: application/json`.
- Uploads: `multipart/form-data` (do not set the content type yourself; let `fetch` do it for a `FormData`).

**Errors** — every non-2xx body is `ApiError` (S): `{ error: { code, message: { nl, en }, details? } }`.
Show `message[lang]`; branch on `code`, never on the text.
- 400 `INVALID_INPUT`: zod refused the query or body; `details` = zod issues (`path` names the field). Query objects of
  ledger, tax and purchase orders are strict: an unknown key is 400.
- 403 `FORBIDDEN`, 404 `NOT_FOUND`, 500 `INTERNAL` (generic sentence; the cause is only in the server log).
- 409 / 422: a business refusal with its own code (`PERIOD_LOCKED`, `OVERPAYMENT`, `EINVOICE_INVALID`, ...). `details`
  often carries the field (`{ field }`) or the alternative (`NOT_A_TAX_PERIOD` -> `{ from, to }`).

**Units** — money: integer cents (`*_cents` base currency EUR, `*_fc` the document's own currency). Quantities: integer
thousandths (`*_milli`, 1500 = 1.5). Rates and shares: basis points (`*_bp`, 2100 = 21%). FX: `rate_micro` (1 000 000 =
1.0). Dates `YYYY-MM-DD`; timestamps ISO UTC. Booleans from SQLite are `0 | 1` (`active`, `manual`). Never do money
arithmetic in the browser: sums and totals are in the responses.

**Text** — anything for people is `L10n` `{ nl, en }`. Master data has `name_nl` / `name_en`.

**"Today"** is the server's (`Meta.today`), not the browser's clock.

**Lists** are bare arrays, except: `{ rows, next_offset }` for journal entries, audit, bank lines (`next_offset` null =
end); `GlResult { rows, count, total_cents }` for journal lines; `InvoiceList { rows, totals }` for invoices.

**Drill-down ("Waarom?")** — one endpoint proves every figure: `GET /ledger/lines?<GlQuery>`.
Reports, KPIs, tax boxes, answers and some insights carry a `GlQuery` (as `query`, `drill` or `drill.gl`): pass it as
the query string unchanged (`new URLSearchParams(query)`), add `limit` / `offset` to page (`limit=0` = only `count` and
`total_cents`). `total_cents` is debit-positive. Where a `Drill { sign, query }` is given, `total_cents === sign *
amount`. For KPI tiles revenue and payables are credit balances (`-total_cents === value_cents`). A tax box's query
returns its base and tax lines together: the line count equals `box.lines`, the total is not the box figure.
From a line go on to `GET /ledger/entries/:entry_id` (`EntryDetail.source.href` = the document's page).

## 2. Endpoints by screen

Format: `METHOD path` — params — response type (file) — meaning.

### Shell (every screen)
- `GET /settings/meta` — – — `Meta` (S) — company, today, lock date, accounts, tax codes, bank accounts, AI pill. Cache it; refetch after any settings change and after reset.
- `GET /insights/counts` — – — `Counts` (S) — nav badges: proposals, bank_open, drafts, reorder, overdue_receivables, checked.
- `GET /health` — – — `{ ok: true }`.

### Overzicht
- `GET /insights/overview` — – — `Overview` (R/insights) — `{ counts, kpis, insights (top 8, at most 2 of a kind), tax }` in one call (about 260 ms on the demo).
- `GET /insights/kpis` — `months?` 1-36 (default 12) — `Kpis` (server/insights/kpis.ts) — 8 tiles with series, comparison, `why` formula, `drill`; `charts` (months, cash_weeks, revenue_by_group, top_customers, aged_receivables).
- `GET /insights/insights` — `all?` 1 (every insight; default the home screen's top 8, at most 2 of a kind) — `Insight[]` (server/insights/detectors.ts) — ranked by severity then amount; `action.href` is an in-app route; `why` is a `Formula` (shared/forecast/explain.ts).
- `POST /insights/insights/:key/dismiss` — body `{ until? }` (default 30 days) — `Dismissal` (R/insights) — hide an insight.
- `DELETE /insights/insights/:key/dismiss` — – — `Dismissal` — show it again.
- `GET /insights/briefing` — `lang?` nl|en — `Briefing` (server/insights/briefing.ts) — `{ text, facts, engine, generated_at }`; the day's summary.
- `POST /insights/autopilot/run` — – — `AutopilotResult` (server/insights/autopilot.ts) — prepares bank matches, reorders, reminders as proposals; running again creates nothing.

### Inbox
- `POST /ai/documents` — multipart, one or more files, any field name — `UploadedDocument[]` (R/ai), 201 — stores and queues; `existing: true` = this exact file was dropped before. Errors `NO_FILE`, `FILE_EMPTY`, `FILE_TOO_LARGE` (15 MB per file, 120 MB per drop), all 400; all-or-nothing.
- `GET /ai/documents` — `status?` new|processed|failed — `DocumentView[]` (R/ai) — newest 200; `progress { state, ahead, text }`, `note` (why there is no proposal), `proposal_id`.
- `GET /ai/documents/:id` — – — `DocumentDetail` (R/ai) — plus `text` as read.
- `GET /ai/documents/:id/file` — – — the original bytes — `application/pdf` or an image inline, everything else `text/plain`. Use in `<iframe>` / `<img>`.
- `GET /ai/proposals` — `status?` pending|approved|rejected|superseded, `kind?` bill|invoice|bank_match|purchase_order|reminder|journal|contact — `ProposalView[]` (R/ai) — newest 500; `certainty` sure|check|unsure, `display` (resolved for the screen, with totals), `consequence` (what approving does), `evidence`, `document`, `result`.
- `GET /ai/proposals/:id` — – — `ProposalView`.
- `POST /ai/proposals/:id/approve` — body `{ payload? }` (the payload as edited on screen) — `ProposalView` — errors: `PROPOSAL_DECIDED` (already approved or rejected), `PROPOSAL_KIND_MISMATCH`, `PROPOSAL_MISMATCH` 400 (bank line changed), any core refusal of what it creates.
- `POST /ai/proposals/:id/reject` — – — `ProposalView`.
- `POST /ai/proposals/approve-all` — body `{ kind? }` — `ApproveAllResult` (R/ai) — approves every pending `sure` proposal; `skipped[]` has a reason each.
- `GET /ai/status` — – — `AiStatusView` (R/ai) — model availability and `queue` (documents waiting or being read).

### Verkoop (sales) and Inkoop > facturen (bills) — one module, `kind` = sale | purchase
- `GET /invoices` — `kind?`, `status?` draft|posted, `open?` true|false, `overdue?` true|false, `contact_id?`, `text?`, `from?`, `to?` — `InvoiceList` (R/invoices) — rows with `contact_name`, `open_cents`, `overdue`; `totals { count, gross_cents, open_cents, overdue_cents }`. Not paged: always send `kind` and a filter (the unfiltered demo list is 1.5 MB).
- `GET /invoices/defaults` — `kind`, `contact_id?` — `InvoiceDefaults` (R/invoices) — dates, terms, currency, rate, tax codes, account, pick-lists for a new document.
- `POST /invoices/preview` — body `InvoiceInput` (S) — `InvoicePreview` (R/invoices) — totals per tax code, due date, `issues` (error blocks posting); writes nothing. Call on every edit.
- `GET /invoices/:id` — – — `InvoiceView` (R/invoices) — invoice, lines, payments, contact, `issues`, `journal_entry_id`, `source_document`, `prepared_by`, `purchase_order`.
- `GET /invoices/:id/ubl` — `profile?` peppol|nlcius — XML (`application/xml`) — e-invoice of a posted sales invoice; 422 `EINVOICE_INVALID` with `details: L10n[]` listing what is missing (customer Peppol id, ...).
- `POST /invoices` — body `InvoiceInput` — `InvoiceView`, 201 — creates a draft.
- `PUT /invoices/:id` — body `InvoiceInput` (whole document) — `InvoiceView` — drafts only.
- `DELETE /invoices/:id` — – — `{ ok: true }` — drafts only.
- `POST /invoices/:id/post` — – — `InvoiceView` — books it; from here it cannot be edited. Refusals: pack issues, `PERIOD_LOCKED`, stock shortage, missing FX rate.
- `POST /invoices/:id/credit` — body `{ date? }` — `InvoiceView` of the credit note, 201.
- `POST /invoices/:id/payments` — body `{ date?, amount_fc?, amount_cents?, bank_account_id? }` (all default: today, whole open amount, first bank account) — `InvoiceView`, 201 — "mark as paid" without a bank line; `OVERPAYMENT` when too much; `DATE_IN_FUTURE` (422) for a date after today.

### Inkoop > bestellingen (purchase orders)
- `GET /purchase-orders` — `status?` draft|ordered|received|cancelled, `supplier_id?`, `text?` (strict) — `PurchaseOrderRow[]` (R/purchasing).
- `GET /purchase-orders/on-order` — – — `OnOrderRow[]` (R/purchasing) — per item what is ordered and not received.
- `GET /purchase-orders/:id` — – — `PurchaseOrderView` (R/purchasing) — order, lines, supplier, `bill`.
- `POST /purchase-orders` — body `PurchaseOrderInput` (S) — `PurchaseOrderView`, 201.
- `PUT /purchase-orders/:id` — body `PurchaseOrderInput` — `PurchaseOrderView` — drafts only (`PO_NOT_DRAFT`).
- `POST /purchase-orders/:id/status` — body `{ status: ordered|received|cancelled }` — `PurchaseOrderView` — `PO_STATUS_INVALID` for a step that is not allowed.
- `POST /purchase-orders/:id/bill` — – — `{ invoice_id }`, 201 — makes the draft bill; `PO_STATUS_INVALID`, `PO_ALREADY_BILLED` (`details.invoice_id`).
- Reorder advice: `GET /forecast/demand` (below); reorder proposals arrive in the Inbox as kind `purchase_order`.

### Bank
- `GET /bank/accounts` — – — `BankAccountRow[]` (R/bank) — with `balance_cents`, `last_line_date`, `open_count`.
- `GET /bank/transactions` — `bank_account_id?`, `status?` open|reconciled|all, `text?`, `from?`, `to?`, `limit?` 1-500 (100), `offset?` — `BankTxList` (R/bank) — rows carry `invoice_numbers`, `proposal_id`; `header` = "matched van total" (ignores the status filter).
- `GET /bank/transactions/:id` — – — `BankTxDetail` (R/bank) — line, account, `journal_entry_id`, `payments`, pending `proposal`.
- `GET /bank/transactions/:id/options` — – — `BankTxOptions` (R/bank) — open invoices ranked with reason chips, accounts, tax codes, `manual_matches`.
- `POST /bank/import` — multipart `file` (+ `bank_account_id`) — `BankImportResult` (R/bank) — CAMT.053, ING CSV, Rabobank CSV, max 5 MB; same file twice inserts 0; runs the matcher (`match`). Errors `BANK_FILE_*`, `BANK_ACCOUNT_UNKNOWN`.
- `POST /bank/match` — body `{ use_model? }` — `BankMatchResult` (server/ai/bankmatch.ts) — proposes for open lines (results are Inbox proposals of kind `bank_match`).
- `POST /bank/transactions/:id/reconcile` — body `{ allocations }` (`BankReconcileInput` in S, without `bank_tx_id`) — `BankTxDetail`. `PERIOD_LOCKED` (409, `details.open_from`) when an invoice would be settled on a day still to come (the running period was filed early).
- `POST /bank/transactions/:id/unreconcile` — – — `BankTxDetail` — undo.
- `POST /bank/transactions/:id/link` — body `{ manual_tx_id }` — `BankTxDetail` of the surviving (manual) line; the imported line id is gone afterwards.

### Voorraad (items)
- `GET /items` — `text?`, `kind?` stock|service, `active?` true|false — `ItemRow[]` (R/items) — with `avg_cost_cents`, `on_order_milli`, `supplier_name`.
- `GET /items/:id` — – — `ItemDetail` (R/items) — item, newest 200 `moves` (`moves_total`), `sold` per month (12).
- `POST /items` — body `ItemInput` (S) — `ItemRow`, 201.
- `PUT /items/:id` — partial `ItemInput` + `{ active? }` — `ItemRow` — `ITEM_LOCKED` when history forbids the change.
- `POST /items/:id/adjust` — body `{ qty_milli | counted_milli, date?, unit_cost_cents?, memo? }` (exactly one of the two) — `ItemRow` — stock correction, booked at once. `DATE_IN_FUTURE` (422) for a date after today; `counted_milli` takes no date but today (400).
- `GET /forecast/demand` — – — `ItemDemand[]` (server/insights/demandInput.ts) — per stock item: 52 weeks of history, demand, advice (`order_by_date`, `suggested_qty_milli`, `explain`), `status`, `reorder`; worst first.
- `GET /forecast/demand/:itemId` — – — `ItemDemand` — 404 for a service.

### Contacten
- `GET /contacts` — `kind?` customer|supplier, `text?`, `active?` true|false — `ContactRow[]` (R/contacts) — contact + open amounts.
- `GET /contacts/:id` — – — `ContactDetail` (R/contacts) — contact, `open`, newest 10 `documents`.
- `GET /contacts/:id/knowledge` — – — `Knowledge` (server/insights/knowledge.ts) — "Wat Helder weet": usual account, tax code, amount, rhythm, payment behaviour, IBANs; every fact has a sentence.
- `POST /contacts` — body `ContactInput` (S) — `Contact` (S), 201 — validates KVK / VAT id / IBAN (`INVALID_*`, 422).
- `PUT /contacts/:id` — partial `ContactInput` + `{ active? }` — `Contact`.

### Boekhouding
- `GET /ledger/lines` — `GlQuery` (S): account_id, grp, type, from, to, contact_id, item_id, tax_code, box, source_type, statement, entry_id, limit 0-1000, offset (strict) — `GlResult` (S) — the universal drill-down.
- `GET /ledger/entries` — `from?`, `to?`, `q?`, `origin?`, `source_type?`, `limit?` 1-200, `offset?` (strict) — `Page<JournalRow>` (R/ledger) — the journal, newest first.
- `GET /ledger/entries/:id` — – — `EntryDetail` (S) — lines, `source { label, href }`, `prepared_by`.
- `POST /ledger/entries` — body `JournalInput` (S) — `EntryDetail`, 201 — manual entry; `CONTROL_ACCOUNT`, `TAX_CODE_REQUIRED`, `PERIOD_LOCKED`, unbalanced.
- `POST /ledger/entries/:id/reverse` — body `{ date? }` — `EntryDetail` of the reversal, 201.
- `GET /ledger/accounts` — `as_of?` — `AccountRow[]` (R/ledger) — chart with balance, ytd, postings, `control`, `locked`, `query`.
- `POST /ledger/accounts` — body `AccountInput` (S) — `Account`, 201 — `ACCOUNT_CODE_EXISTS` 409, `ACCOUNT_GROUP_INVALID` 422.
- `PATCH /ledger/accounts/:id` — body `AccountPatch` (S) — `Account` — `ACCOUNT_LOCKED`, `ACCOUNT_REQUIRED` 409.
- `GET /ledger/reports/trial-balance` — `from?`, `to?` (today) — `TrialBalanceReport` (R/ledger).
- `GET /ledger/reports/profit-loss` — `from?` (1 Jan), `to?` (today) — `PnlReport` (R/ledger) — `sections` with accounts and `Drill`, `months`, `previous` (same period last year).
- `GET /ledger/reports/balance-sheet` — `as_of?` — `BalanceSheetReport` (R/ledger) — `sections` with rows and `Drill`.
- `GET /ledger/reports/aged` — `kind` sale|purchase (required), `as_of?` — `AgedReport` (R/ledger) — per contact buckets with `Drill`.
- `GET /ledger/integrity` — – — `IntegrityReport` (R/ledger) — 14 checks with bilingual labels; about 300 ms on the demo: load on demand, not on every page.
- `GET /ledger/audit` — `entity?`, `entity_id?`, `limit?`, `offset?` (strict) — `Page<AuditRow>` (R/ledger).

### Btw
- `GET /tax/current` — – — `CurrentTaxReturn` (R/tax) — running period: boxes with labels and `query`, `outcome`, `due_date`, `days_left`, `checklist` (each with `href`), `ready`.
- `GET /tax/return` — `from`, `to` — `TaxReturnView` (R/tax) — any range, computed live.
- `GET /tax/periods` — – — `TaxPeriodRow[]` (R/tax) — status open|current|filed, amount, outstanding.
- `GET /tax/returns` — – — `FiledTaxReturn[]` (server/core/taxreturn.ts) — filed returns as filed.
- `GET /tax/ec-sales` — `from`, `to` — `EcSalesRow[]` (server/core/taxreturn.ts) — ICP list.
- `POST /tax/file` — body `{ from, to }` — `FiledTaxReturn & { warnings }`, 201 — locks the books up to `to`. `NOT_A_TAX_PERIOD` 422 (`details` = the period that can be filed), `TAX_PERIOD_IN_FUTURE`, `TAX_PERIOD_NOT_CONTIGUOUS` (already filed, or a gap), `TAX_LINES_UNMAPPED`.

### Prognose
- `GET /forecast/scenarios` — – — `ScenarioList` (R/forecast) — named scenarios, neutral levers, lever ranges and labels.
- `GET /forecast/cash` — `scenario?` (key from /scenarios) — `CashView` (R/forecast) — 13 weeks, 12 months, band, drivers with documents, runway, scenarios side by side (each with `endBalance_cents`: the balance after 12 months), backtest, `quality`, and `input` (recompute sliders locally with `shared/forecast`). About 340 ms on the demo.
- `POST /forecast/cash` — body `{ levers }` (strict, ranges from /scenarios) — `CashView` — a what-if; stores nothing.

### Instellingen
- `GET /settings/company` — – — `CompanyView` (R/settings) — company, `locked`, pack with legal forms.
- `PUT /settings/company` — body `CompanyProfile` (S, all fields) — `CompanyView` — `INVALID_COMPANY_NO`, `INVALID_VAT_ID`, `INVALID_IBAN`, `INVALID_COMPANY` (422, `details.field`); jurisdiction and currency never change.
- `GET /settings/ai` / `PUT /settings/ai` — partial `AiSettings` (S), strict — `AiSettings` — `AI_URL_NOT_LOCAL` unless `http://127.0.0.1:<port>` or `http://localhost:<port>`.
- `GET /settings/ai/status` — – — `AiStatusView` (R/settings; not the one in R/ai) — enabled, reachable, models, vision, `features` (what works without a model).
- `GET /settings/autopilot` / `PUT /settings/autopilot` — partial `AutopilotSettings` (server/insights/settings.ts) — auto_book_exact, auto_book_max_cents, reminder_after_days.
- `GET /settings/bank-accounts` — – — `BankAccountView[]` (R/settings).
- `POST /settings/bank-accounts` — body `{ name, iban, account_code? }` — `BankAccountView`, 201.
- `GET /settings/fx` — – — `FxRate[]` (server/core/fx.ts). `PUT /settings/fx` — body `{ currency, date, rate_micro }` — `FxRate[]`.
- `POST /settings/reset-demo` — body `{ confirm: true }` — `Meta` — throws everything away and loads the demo company (about 12 s; show a spinner).
- `POST /settings/start-fresh` — body `{ confirm: true, company: CompanyProfile, bank: { name, iban } }` — `Meta`, 201 — empty books for a real company; validated before anything is emptied.

### Command bar (Ctrl+K)
- `POST /ai/command` — body `{ text (1-500), lang?, picks? }` — `CommandResponse` (R/ai; union in server/ai/command.ts) — by `kind`:
  - `answer`: `QueryAnswer` (server/ai/query.ts) + `sentence`; `value` in `unit` cents|milli, `formula`, `rows?`, `compare?`, `drill` = `{ gl: GlQuery }` or `{ href }`.
  - `draft`: a pending proposal was made (`proposal` = its `ProposalView`, `href`); nothing is booked.
  - `clarify`: `question` + `options[]`; send the same text again with the chosen `picks`. No options = ask to retype.
  - `navigate` `{ href, label }`, `what_if` `{ levers, href }`, `refused` `{ reason, href, label }` (a commitment: the person does it on that page), `unknown` `{ examples }`.
  - Always `engine` ('rules' | 'ollama:<model>') and `understood` (the intent as read).

## 3. Sharp edges a screen must handle

**Statuses**
- Invoice / bill: `draft` -> `posted` (final). Only drafts can be edited or deleted; a posted one is corrected with a credit note (`POST :id/credit`). Paid = `open_fc === 0`; overdue is the `overdue` flag, not a status. A credit note has `credit_of_id`.
- Purchase order: `draft` -> `ordered` | `cancelled`; `ordered` -> `received` | `cancelled`. "Make bill" only when `ordered` and `bill` is null. Posting the bill sets the order to `received`. The response has no list of allowed steps: the screen encodes the above.
- Bank line: `open` | `reconciled`. `manual: 1` = a payment recorded by hand (no bank file); `link` merges an imported line into it.
- Proposal: `pending` -> `approved` | `rejected` | `superseded` (withdrawn by the system: do not show as an error). Proposal ids are not stable for autopilot proposals: a reorder or reminder whose content changed is superseded and replaced.
- Document: `new` -> `processed` | `failed`. `failed` always has a `note` to show; dropping the same file again retries.
- Tax period: `open` (over, not filed), `current`, `filed`.

**What is refused when**
- Anything dated on or before `Meta.lock_date` (set by filing a tax return): `PERIOD_LOCKED`. Disable date pickers before it.
- Posting: pack `issues` with severity `error` block it (shown by preview and by `InvoiceView.issues`); stock shortage and lock date only surface at `POST :id/post`.
- Approving a bill / invoice proposal creates a draft, never a posting; approving `bank_match` or `journal` posts at once. `approve-all` takes every `sure` proposal of every kind unless `kind` is sent: send `kind`.
- A commitment typed in the command bar (boek, verstuur, betaal, dien in, ...) is `refused` with the page to do it on.
- `PUT /settings/company`: legal form and country are fixed once anything is posted (`CompanyView.locked`).
- Control accounts (`AccountRow.control` not null) cannot be used in manual entries or bank allocations: leave them out of pick-lists (`BankTxOptions.accounts` already does).

**Asynchronous work**
- Upload answers at once with `status: 'new'`; poll `GET /ai/documents` (or `/ai/status.queue`) about every 2 s while any document is `new`, then refetch proposals and counts. With a model a document takes seconds to a minute; without one, well under a second. Photos and scans end `failed` (no vision model).
- After `reset-demo` and on first start the 4 demo documents are read just after the response: proposals grow from 1 to 5 within a second. Refetch.
- `GET /settings/meta` waits at most 150 ms for Ollama and says `engine: 'rules'` until it knows; refetch meta once after a few seconds (or use `/settings/ai/status`).
- `GET /insights/briefing`: the first call of the day can take up to 1.5 s (it gives the model that long) and may return the template text; a later call returns the model's wording. Load it separately from `/overview`.
- `POST /bank/import` already ran the matcher: refetch bank lines, proposals and counts after it.

**Size and speed**
- Unpaged lists: invoices (always filter), proposals (500), documents (200), purchase orders, contacts, items, tax returns.
- Over 300 ms on the demo year: `GET /ledger/integrity` (about 300 ms), `GET /forecast/cash` (about 340 ms), first `GET /insights/briefing` (up to 1.5 s). `GET /insights/overview` about 260 ms.
- The home screen gets 8 insights, at most 2 of a kind (`?all=1` on `/insights/insights` gives the rest). More than 2 stock-outs come as one insight, key `stockouts`, action `/purchases?tab=reorder` (no `item`). Cash heading below zero or below a month of operating costs: key `cash-dip`, action `/forecast`. Insight `key`s are stable (dismissal sticks).

**Other**
- `InvoiceList.totals` without `kind` adds sales and bills together.
- Text filters use SQL LIKE: `%` and `_` typed by the user act as wildcards.
- Hrefs in responses are in-app routes the pages must honour: `/sales/:id`, `/purchases/:id`, `/purchases?tab=orders`, `/purchases?tab=reorder&item=`, `/purchases/new?contact=`, `/sales?filter=overdue`, `/sales?status=draft`, `/purchases?tab=bills&status=draft`, `/bank?status=open`, `/bank?tx=`, `/inventory/:id`, `/contacts/:id`, `/books?entry=`, `/books?tab=journal`, `/inbox?proposal=`, `/forecast?revenue_growth_bp=..`, `/tax`.
- Two different `AiStatusView` types exist (R/ai with `queue`, R/settings with `features`): import the one of the endpoint you call.
- A foreign-currency document needs a rate: `InvoiceDefaults.fx_rate_micro` null = ask the user (or add one in Instellingen > fx).
- Reminders: approving one sends nothing (no mail in this version); the payload holds both `nl` and `en` text to copy.
