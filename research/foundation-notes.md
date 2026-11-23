results 13 [
  'type',
  'key',
  'agentId',
  'result',
  'remoteControlDeviceReport',
  'toolsUsed'
]

===== v2:e16503705a1d79bcd1e73e64e83015cfd90741c991353ae58eb9985ac5b0d926 | tests: {"command":"npx vitest run src/server/einvoice","passed":36,"failed":0}
CONTRACT: []
OPEN: [
 "Not validated against the official EN 16931 / Peppol BIS 3.0 Schematron or the UBL 2.1 XSD (no network, no validator installed); element order and rules were written from the research notes and memory. Run one exported Invoice and CreditNote through the official validator before production use.",
 "Credit note: PaymentMeans/PaymentDueDate plus PaymentTerms/Note are both written; the claim that BR-CO-25 only matches cbc:DueDate or PaymentTerms/Note is from memory, not re-read.",
 "Profile and scheme ids (both CustomizationIDs, ProfileID, KVK scheme 0106) are constants in ubl.ts, not read from JurisdictionPack.einvoice (jurisdictions/nl did not exist yet); marked as a shortcut in the file. The same ProfileID is written for the nlcius profile.",
 "No route calls buildUbl/parseUbl yet: the caller must assemble UblDocument (line unit + item name from items, taxCodes, company profile, credit_of number/date) and store the seller's Peppol id somewhere if it is not 0106:<KVK> (CompanyProfile has no endpoint field).",
 "Dutch parties are always written with legal-entity scheme 0106 (KVK); a customer identified by OIN (0190) in company_no would be mislabelled. Shortcut comment in the code.",
 "Category K: delivery date = invoice issue date and deliver-to country = customer address country (no separate delivery data in the model). Shortcut comment in the code.",
 "Foreign-currency invoices state VAT in the document currency only (no TaxCurrencyCode / second TaxTotal in EUR). Shortcut comment in the code.",
 "A negative-quantity line with a discount on an ordinary invoice produces a negative line allowance amount; arithmetic ties, acceptance by receivers not verified.",
 "EndpointID scheme codes and VAT/KVK formats are not checked against code lists here (the pack validators own that); invoice.notes is not exported.",
 "parseUbl: unit_price_cents is rounded to whole cents, so quantity x price can differ from net_cents for sub-cent prices (fixture: 39.90 per 100 -> 40 cents); line-level allowances are only reflected in net_cents. Consumers should trust net_cents.",
 "npx tsc --noEmit still reports errors in other engineers' files (e.g. src/web/lib/api.test.ts); none in src/server/einvoice.",
 "Ponytail note: skipped pack-driven ids, OIN detection, real delivery data and a EUR tax total as not asked for; the main risk is the missing official Schematron run."
]

===== v2:5ddd49ede7e6c19a117140846385edad9f9a7032a05dd4174aee7d79386c6407 | tests: {"command":"npx vitest run src/server/ai/engine.test.ts src/server/ai/read.test.ts src/server/ai/textpdf.test.ts","passed":45,"failed":0}
CONTRACT: [
 "No contract file was changed.",
 "docs/ARCHITECTURE.md section 6 (doc sync, not edited): it lists generateJson({ system, prompt, schema, zod, images?, timeoutMs }) -> { data, engine } | null. Implemented per the task as generateJson({ settings, system, prompt, schema, parse, images?, numPredict, timeoutMs }) -> { data, engine, ms } | null.",
 "docs/ARCHITECTURE.md section 10 (doc sync, not edited): the truncation guard is written as prompt_eval_count < chars/5. Implemented with each whitespace run counted as one character, because raw length would reject column-aligned PDF text (measured 4.25 chars/token raw, 2.25 collapsed).",
 "src/shared/types.ts AiSettings.timeout_ms is not read by the engine; callers pass timeoutMs per task. No change needed, but the field is currently unused by stage 1."
]
OPEN: [
 "Scanned PDFs cannot be read even with a vision model installed: there is no rasteriser (it needs @napi-rs/canvas, which is not installed). readDocument returns kind 'image' with `pages` set while the bytes are still a PDF, so stage 2 must not pass them as `images`; the note tells the user to upload a PNG/JPG.",
 "No vision model is installed on this machine: the images path of generateJson is proven only against the fake server.",
 ".eml attachments are ignored (for example an invoice PDF attached to a mail); only headers and body text are returned. Nested message/rfc822 parts are not descended into.",
 "UBL text is deliberately not capped at 12,000 characters, because the XML is parsed exactly; a UBL with an embedded base64 PDF can be large if stored in documents.text.",
 "UTF-16 text files are rejected as 'unsupported' (shortcut comment in read.ts).",
 "Image detection is by mime or extension only; a wrongly named non-image file is returned as kind 'image'.",
 "Truncation guard limits: it can miss a prompt of roughly 36k-41k characters of prose (just over 8192 tokens while chars/5 is still below 8192). That is unreachable through readDocument's 12k cap but possible if a caller builds a long prompt itself. It would false-reject text averaging more than 5 characters per token after whitespace collapse (for example mostly separator runs).",
 "A cold model load counts against timeoutMs (shortcut comment in engine.ts). The research suggests adding 60 s when the model is not in /api/ps; this is not implemented.",
 "generateJson calls GET /api/tags before every chat request to pick the model (a few ms locally, up to 1.5 s if the daemon stalls).",
 "Live latency was measured once, warm and on GPU only: 665 ms for a 2-field extraction with numPredict 64. CPU-only timing and full invoice extraction were not measured in this stage.",
 "pdf.js prints 'Warning: Indexing all PDF objects' to stderr when given a broken PDF; harmless, not suppressed.",
 "writeTextPdf: '€' becoming 'EUR' shifts the rest of that line by 2 columns, so sample invoices should write 'EUR' themselves or leave room. Blank lines and page-wide indentation are not reproduced on read-back.",
 "The PDF layout extractor is the research version and was verified only on monospaced Courier PDFs from writeTextPdf; no real-world proportional-font PDF was tested in this stage.",
 "Mutation checks were run for the buffer-copy and queue tests (both failed as expected when the code was broken). The whitespace-collapse mutation was not executed (shell escaping failed); the test exists and passes.",
 "No dev server was started and nothing was verified in a browser: these modules have no route or UI yet."
]

===== v2:bb2b36a8e0edf5cf998c2a8432942fea430bab395030be0872bff81a81e216ec | tests: {"command":"npx vitest run src/server/core src/server/jurisdictions","passed":60,"failed":0}
CONTRACT: [
 "No change made to schema.sql, shared/types.ts or any other contract file.",
 "docs/ARCHITECTURE.md section 5 needs updating (not written by me): JurisdictionPack gained `bankAccountCode: string` (chart code the first bank account links to; the core cannot find 'the bank account' otherwise, there is no bank role).",
 "docs/ARCHITECTURE.md section 5 needs updating: `taxReturn.dueDate(periodEnd, period?)` takes an optional second argument so a yearly return is due 31 March; one-argument calls behave as documented.",
 "docs/ARCHITECTURE.md section 5 left the finalize() box type open ('...'); it is now `BoxAmounts` in and out, keyed by box code, including computed boxes '5a', '5b' and 'total'.",
 "docs/ARCHITECTURE.md section 8: role `rounding` is on a new account 4595 and `price_variance` on a new account 7310, because accounts.role is UNIQUE and the research has one account (4590) for both payment and rounding differences. Section 8 and the research say rounding goes to 4590."
]
OPEN: [
 "Deviation from ARCHITECTURE section 8: warning EU_CUSTOMER_DOMESTIC_RATE fires only when the foreign EU customer has a VAT id. A consumer in another EU country is correctly charged Dutch VAT, so the unconditional rule would warn on every such invoice. Change one condition in jurisdictions/nl/rules.ts if the literal rule is wanted.",
 "postManualEntry does not block lines on control accounts (AR 1300, AP 1600, inventory 3000, bank ledger accounts). Such a manual entry will make the later verifyBooks sub-ledger tie-outs fail. Not in the contract, so not added; needs a decision.",
 "V.O.F. is an accepted legal form but gets the B.V. chart (0800/0840/1790/9700 present, no partner capital accounts).",
 "RGS ref_codes are the ones in the research table, which come from a vendor chart, not the official RGS file. Accounts 4300, 4595, 7200, 7300, 7310, 8010, 8020, 8100 have none. Nothing was checked against the official list.",
 "Chart differs from the research table: 0900, 1310, 1610, 2330, 3090 left out (to stay within 65); 4590 split into 4590 payment differences and 4595 rounding; 7310 added. 1530 input VAT is type asset, group receivables.",
 "audit_log.actor is written as the Origin string ('user', 'ai_approved', 'system', 'seed'), not 'ai:<engine>' as the schema comment says; the kernel does not know the engine.",
 "VAT ids and company numbers of foreign contacts are stored unchecked. A pre-2020 BSN-based Dutch btw-id passes the 11-proef and is accepted.",
 "suggestTaxCode does not model OSS distance sales, services to non-EU consumers (returns NL-S-OOS) or article-23 imports; EU supplier without VAT id and non-EU goods return NL-P-0.",
 "reverseEntry defaults to today(); if today is in a locked period it throws PERIOD_LOCKED and the caller must pass a date.",
 "journal_entries.posted_at uses the wall clock (new Date().toISOString()), not today(); it is an audit timestamp and is part of the hash.",
 "The system-written description of a reversal is one mixed string ('Tegenboeking / reversal N: ...') because journal_entries.description is a single column.",
 "setRate writes no audit row. listContacts/listItems return inactive rows too; callers filter on `active`.",
 "createBankAccount without account_code assumes numeric chart codes when it looks for the next free one.",
 "No independent review of this money-touching code was done, and nothing was committed.",
 "npx tsc --noEmit reports 7 errors, all in src/web/lib/api.test.ts (not my file)."
]

===== v2:14c4ee581e2b5cf62b2fdc1f6a6f18caf983f32ccd85e0d98ba51ce54e2a5278 | tests: {"command":"npx vitest run src/web","passed":18,"failed":0}
CONTRACT: []
OPEN: [
 "No browser check was done (this stage may not start a server). Verified only by typecheck, build, generated CSS and server-side rendering. Unseen in a real browser: dialog/drawer layout, WhyPopover placement, sticky table header and pinned column, phone tab bar and Meer sheet, sidebar collapse.",
 "The command trigger and Ctrl+K do nothing until src/web/features/command/index.tsx exists with a default-exported palette (props: open, onClose).",
 "Toasts render underneath an open modal dialog (native top layer). Close the dialog before toasting.",
 "WhyPopover is positioned once when it opens and does not follow its button while the page scrolls.",
 "QtyInput: \"1.234\" is read as 1.234, not 1234 (behaviour of parseQty in shared/money.ts). The field itself shows ungrouped text, so the round trip is exact.",
 "DateInput is the native picker: it follows the browser's date format, not the app language.",
 "Table has no totals/footer row, no pagination and no virtualisation; columns without `value` are not sortable and export empty CSV cells.",
 "Counts.drafts and Counts.checked are not shown in the nav (drafts mixes sales and purchases); they are left for the Overzicht page.",
 "t() keys are plain strings: a typo renders the key itself on screen. Only nl/en key parity of the 13 dictionary files is tested.",
 "The AI pill is hidden while /api/settings/meta is unavailable (currently 404), because the status is unknown; on a phone it shows only \"AI\" with the full text as tooltip.",
 "dist/ produced by the verification build was deleted again (it did not exist before).",
 "Two test expectations for en-GB locale output were wrong guesses and were corrected to the real Intl output (\"€1.5m\", \"Monday, 16 November 2026\"); no code change was involved."
]

===== v2:2f8a64f7dc33f9148cd71e609643281f196c57e33f2f31464ad2c916856cef34 | tests: {"command":"npx vitest run src/shared/forecast","passed":41,"failed":0}
CONTRACT: []
OPEN: [
 "Property 'more growth never lowers cash' is not universally true in this model and is tested in two forms: (a) unconditional: cumulative sales inflow never falls with more growth; (b) every weekly/monthly closing and the minimum balance never fall, only when gross margin >= 10%, DSO <= 28 days, DPO >= DSO, VAT on costs <= VAT on sales, no price lever, no delay levers and nothing booked month-to-date. Outside those conditions growth can lower near-term cash (verified: DSO 45 / DPO 14, +20% volume lowers weeks 3-11) because purchases and VAT are paid before customers pay. This is intended working-capital behaviour; the UI should not promise that growth always raises cash.",
 "Levers deviate from the research table: no purchase-cost lever, no loan with the investment, hire cost is >= 0 only (no staff reduction), growth and lose-largest-customer apply from today (no start month). Investment is taken excluding VAT (code comment marks the shortcut).",
 "Payment timing uses one lag (DSO / DPO) instead of the research's weekly lag histogram (shortcut comment in cash.ts).",
 "VAT due date is hard-coded as the last day of the month after a calendar-aligned period (Dutch rule) inside src/shared; a projected refund lands on that date, not 30 days later. A second jurisdiction needs due dates passed in.",
 "The engine cannot verify that history ends with the month before today's month (MonthFigures carries no month key); a misaligned history shifts the seasonal shape silently. The caller must guarantee it.",
 "The band varies revenue (and open-receivable timing when receivables_late_days / receivables_early_days are supplied); operating costs and payables are not varied. With no forecast revenue and those two params absent, lower = upper = closing.",
 "Not implemented from research section 3: buffer, red/amber status, low-case zero date as a separate field, and the 'cash / average burn' runway fallback for under 6 months of history (the engine uses the mean forecast instead). Status can be derived from weeks[].lower_cents.",
 "Recurring-cost de-duplication against open payables matches on exact contact string and due date only (amount is ignored); a renamed or differently spelled supplier is counted twice.",
 "For 24+ months the series uses SES x full seasonal shape rather than a literal seasonal-naive; the repeat-after-12-months exemption from outlier damping is my addition, not in the research.",
 "Estimated tax payments are counted in projected_cents, not known_cents.",
 "Only synthetic inputs were tested. Nothing was run against the seed company or a real ledger, in a browser, or through a route; the server-side builder of CashForecastInput (DSO, DPO, VAT shares, expected dates) does not exist yet."
]

===== v2:2995e9350cc6d5447709ee9577ac618665a55d86d032554634129013a35aa00a | tests: {"command":"npx vitest run","passed":256,"failed":0}
CONTRACT: [
 "No change made to schema.sql, shared/types.ts or any other contract file.",
 "docs/ARCHITECTURE.md 4.2 needs updating (not written by me): the base-conversion rule `allocate(gross_cents - sum tax_cents, line nets)` is applied only to lines with the sign of the document; lines against it (a discount line with negative quantity) are converted one by one with toBase() and the remaining lines get allocate() of what is left. allocate() uses absolute weights, so the rule as written gives a negative line a positive amount. For documents whose lines all have one sign the result is identical to the documented rule.",
 "docs/ARCHITECTURE.md 4.2: reverse-charge self-assessed tax is `taxOn(sum of the base-currency line amounts of that tax code, rate)`; the doc says `taxOn(base, rate)` without naming the currency.",
 "docs/ARCHITECTURE.md 4.2: postInvoice throws the first blocking pack issue under its own code (e.g. CUSTOMER_VAT_ID_REQUIRED) with all issues in `details`, not a generic code.",
 "docs/ARCHITECTURE.md 4.2: getInvoice also returns `open_fc`, `credit_of` and `credit_notes`, and its lines carry `sku` and `unit`; signatures gained an optional origin: updateInvoice(db, id, input, origin?), deleteInvoice(db, id, origin?), creditInvoice(db, id, date?, origin?).",
 "docs/ARCHITECTURE.md 4.2: a credit note is booked at the original invoice's exchange rate and takes the next number of the same sequence (sale:YYYY / purchase:YYYY); a purchase line for a stock item is always booked on item.inventory_account_id, whatever account_id the input gives.",
 "docs/ARCHITECTURE.md 4.3: a negative stock line on a sale is accepted only on a credit note made by creditInvoice (else STOCK_RETURN_NEEDS_INVOICE); adjustStock returns the Item; an increase without unit cost while nothing is on hand throws UNIT_COST_REQUIRED.",
 "docs/ARCHITECTURE.md 4.4: new exports planSettlement, writePayment, setOff, debit (payments.ts) and stockPlan (inventory.ts). PaymentInput.amount_cents is read with the same sign as amount_fc and must equal amount_fc for a base-currency invoice (the comment in shared/types.ts does not state the sign).",
 "Entry source ids now in use (for entryDetail in stage 4): source_type 'invoice' -> invoice id; 'payment' -> payments.id; 'stock' -> items.id.",
 "Suggestion, not done: `debit()` (signed amount -> debit or credit line) belongs in core/ledger.ts; it lives in payments.ts because ledger.ts is not my file."
]
OPEN: [
 "No independent review of this money-touching code was done (I have no way to start a reviewer agent) and nothing was committed.",
 "planSettlement handles one settlement per invoice per entry: two allocations to the same invoice in one bank reconcile must be merged or rejected by the bank module, otherwise the second plan uses a stale paid amount (the paid_fc CHECK is the only backstop).",
 "There is no undo for a recorded payment in payments.ts; stage 3's unreconcile must write the opposite-sign payment rows itself (copy -amount_fc and -amount_cents of the original row). planSettlement refuses amounts against the sign of the open amount, so it cannot be used for that.",
 "A document whose gross is 0 (lines cancel out) or a stock adjustment worth 0.00 fails with LEDGER_EMPTY ('an entry needs at least two lines'), which is a confusing message for a user.",
 "A backdated document or adjustment is valued at the moving average of the moment it is posted, not of its date (shortcut comment in inventory.ts).",
 "A purchase stock line silently ignores a given account_id (forced to the item's inventory account); no error is raised.",
 "Crediting a bill requires the goods to be on hand (INSUFFICIENT_STOCK otherwise); there is no way to credit a bill for goods already sold other than a manual entry.",
 "A credit note is checked against the pack's invoice rules again: if the customer's VAT id or the company details were removed after the original was posted, creditInvoice is blocked.",
 "Linked PO: status becomes 'received' for any PO that is not cancelled, also from 'draft'; partial deliveries are not modelled.",
 "Not checked on posting: `active` flag of contact, item and tax code; payment date before invoice date; a sale to a contact of kind 'supplier' (and the reverse).",
 "updateInvoice replaces the whole draft and can change its kind; there is no partial patch.",
 "listInvoices has no paging; `text` uses SQLite LIKE (case-insensitive for ASCII only, % and _ in the search text act as wildcards).",
 "Foreign-currency payments so small that the base amount rounds to 0 are refused with PAYMENT_AMOUNT_INVALID.",
 "invoices.posted_at uses the wall clock (new Date().toISOString()), like journal_entries.posted_at in stage 1; it is an audit stamp, not a business date.",
 "System-written entry descriptions are single mixed strings ('<number> <contact>', 'Betaling / payment ...', 'Voorraadcorrectie / stock adjustment <sku>') because journal_entries.description is one column.",
 "audit_log.actor is the origin string, as in stage 1.",
 "Mutation testing was not run: I did not verify by breaking the code that each test fails when it should; the deterministic tests assert exact cents per line.",
 "Stage-1 open issue still stands and matters more now: postManualEntry does not block manual lines on AR, AP, inventory or bank accounts, which would break the sub-ledger tie-outs these modules maintain."
]

===== v2:cfe815df73ccf79eb0f2b64431502a050f05e1589b0699f3ac1defdc7390f24e | tests: {"command":"npx vitest run src/shared/forecast","passed":99,"failed":0}
CONTRACT: []
OPEN: [
 "replenishment input differs from the task text: `on_order: { date: ISODate | null; qty_milli }[]` instead of `on_order_milli`, and demand is passed as one object (`demand: Pick<DemandForecast, ...>`) instead of separate daily demand / variability fields. Reason: the research's stockout simulation needs arrival dates, and the intermittent-item floor needs the history series and class.",
 "order_by_date follows the research formula (stockout date minus lead time), which uses up the safety stock: it can lie a few days ahead of today while suggested_qty_milli is already above 0. `alert` can be true with suggested_qty_milli = 0 when an open order arrives after the stockout.",
 "Position is on hand + on order; reserved quantity is not subtracted (the schema has no sales orders). Cover is fixed at 28 and 56 days (constants, not inputs).",
 "ABC classing by margin (98/95/90% service level) is not implemented; the caller chooses service_level_bp. Seasonal-naive for items with 104+ weeks is not implemented.",
 "Outlier exclusion in forecastDemand works on period totals, not on individual orders, and only upward. Two rules are my own additions, not from the research: when most sales are the same size (MAD 0) only more than 3x the usual size counts, and nothing is excluded when more than a tenth of the sales is above the fence (otherwise a lasting level shift was reported as a row of one-offs).",
 "Monthly buckets: minimum 6 months is my choice; the candidate windows stay in periods (MA(13) = 13 months). With method 'mean' the variability is the in-sample deviation, which is 0 for a single period, so safety stock is understated for items with almost no history (confidence is 'low' there).",
 "forecastDemand returns daily demand rounded to whole thousandths per day; for items selling under about 1 unit per 20 days this rounding is up to a few percent.",
 "stockStatus: the age guard on 'slow' (item older than 90 days) is my addition. Value at cost is left to the caller.",
 "detectRecurring takes `today` as a second argument (needed for `active`). The 13-month window is not enforced inside; the caller filters. 'Probably yearly' proposals for items seen once are not implemented.",
 "A series stops being `active` (forecast) at half a period overdue, while missingRecurring keeps reporting it until max(5 days, a quarter period) + one period overdue; the two research rules were implemented literally and overlap this way.",
 "detectRecurring: expected amount is the median of the last three for fixed series too (research states it only for variable ones). The usual day of the month is a plain median and is wrong for a series whose dates straddle a month boundary (30th / 1st).",
 "duplicateInvoices: the 'high' tier also fires on consecutive invoice numbers with the same amount within 7 days (research rule; `recurring` only suppresses the 'medium' tier). Number clean-up strips zeros in front of any digit run after a letter (INV-00123 = INV123), which goes slightly beyond the research text. It compares every pair of one supplier's bills (shortcut comment in code).",
 "Not implemented from research section 6: same IBAN across supplier records, the per product/customer margin variant (5 pp, EUR 2k, 5 lines), and fatigue control (cooldown, ranking, max 5, 'this is expected' x1.5). The margin rule's third condition (impact >= 1% of monthly revenue) is not coded because it follows from the other two.",
 "priceIncreases fires from one earlier purchase (research gives no minimum) and takes the last 365 days' quantity as the yearly volume, which understates impact for items bought for less than a year (shortcut comment in code).",
 "With absurdly large sums, mulDiv in marginShift / priceIncreases / slowPayerDrift throws RangeError rather than DomainError.",
 "Only synthetic inputs were tested. Nothing was run against the seed company or a real ledger, through a route or in a browser; the server-side builders of these inputs (weekly item history, purchase lines, days-late lists, recurring transactions) do not exist yet."
]

===== v2:5216f6e750e2e0d60cdda1a693a27b8dc6486d4a5cfd1773f7256f5c1f7b49f3 | tests: {"command":"npx vitest run src/web","passed":29,"failed":0}
CONTRACT: []
OPEN: [
 "The API did not come up under `npm run dev` (preview 'helder') during the check: port 4680 refused connections and the api process printed nothing, so /api/settings/meta and /api/insights/counts answered 502 through the Vite proxy. Cause not investigated (server code is not mine). Consequence: drill-down was verified in the browser only against mocked fetch responses (lines, load more, entry, 404) plus the real 502 error state, and by server-side render tests; never against the live ledger endpoints (src/server/routes/ledger.ts was a 7-line stub when checked).",
 "The 1440x900 desktop check was a scaled-down emulation (the browser pane is about 800 px wide); fine detail was judged at the pane's own 1024x768 and by DOM measurements (overflow, element sizes), not pixel-level at full desktop width.",
 "Charts have no visible table-view toggle for mouse users: the table twin is for screen readers and appears only on keyboard focus. Palette slots 3, 4 and 5 are under 3:1 contrast on white and rely on the legend, tooltip and that table.",
 "TrendArea has no click/drill-down (not requested). In a stacked BarSeries only the segment itself is clickable, and only the last series gets the rounded end, so a stack whose last series is 0 ends square.",
 "ForecastBand uses a category axis: points are evenly spaced whatever the date gaps, and the 'Vandaag' marker snaps to the last point on or before today rather than the exact day.",
 "X-axis labels thin out evenly when space is short (e.g. every other month on a half-width line chart); the bar chart at the same width shows all twelve.",
 "Still under 40 px on a phone: table sort headers (16 px text buttons), inline Drillable figures and the WhyPopover link (inline text targets), the checkbox in ConfirmStep (its label is clickable).",
 "Toasts still render underneath an open modal dialog or drawer (stage-1 issue, unchanged): visible but dimmed.",
 "LinesView loses its scroll position when returning from an entry (data stays cached). An entry's `reverses_id` is shown nowhere. The drawer title of an entry is the generic 'Boeking'; the number is in the heading below it.",
 "Command palette is static: no recent items, no server search yet. A query can match through synonyms only (e.g. 'fact' also lists 'Inkoop').",
 "Dev only: AppShell.tsx, Sparkline.tsx and ForecastBand.tsx export non-component values, so Vite falls back from Fast Refresh to a module reload when they are edited.",
 "Recharts (about 420 kB raw / 120 kB gzip) currently sits in the lazy /_kitchen chunk; it moves into the main bundle as soon as a real page imports a chart.",
 "English texts of the kitchen page are not provided: it is a developer page with hard-coded Dutch demo data."
]

===== v2:7dc9435548a3cecea70b2d4f18ab53167415f63f8b7cfb9606232b6c51722e5d | tests: {"command":"npx vitest run","passed":521,"failed":0}
CONTRACT: [
 "No contract file was changed.",
 "Need (src/shared/types.ts ExtractedInvoice, or src/server/einvoice/ubl.ts): a line has no discount field and unit_price_cents is whole cents. A UBL line with a line-level AllowanceCharge (Helder's own UBL export writes one for every discounted line) therefore fails the quantity x price check and ends as 'unsure'. Either add a per-line discount to ExtractedInvoice, or let parseUbl return the net unit price for such lines.",
 "Observation (src/shared/types.ts DocumentRow.kind / schema.sql documents.kind): the values are unknown | purchase_invoice | customer_order | other, while ExtractedInvoice.doc_type also has credit_note. Stage 3 must map credit_note to purchase_invoice, or the column needs the value.",
 "docs/ARCHITECTURE.md section 10 (doc sync, not edited): quantity x price is checked within 1 cent plus half a cent per unit, not a flat 1 cent.",
 "docs/ARCHITECTURE.md section 10 (doc sync, not edited): the quantity repair also requires that the read quantity is a number printed in the line's description.",
 "docs/ARCHITECTURE.md section 10 (doc sync, not edited): order e-mails use their own prompt with numPredict 400 and a 45 s timeout; the document type is decided by rules before any model call.",
 "docs/ARCHITECTURE.md section 10 (doc sync, not edited): an identifier from the model that is not printed in the document is replaced by the rules' reading."
]
OPEN: [
 "Supplier versus own company: extractInvoice has no company context. When the supplier is named only in the footer under the customer's address, the rules return the customer (the user's own company) as party, and the checks can still say 'sure'. Stage 3 should compare party name, VAT id, KvK and IBAN with the company profile before making a proposal.",
 "Deviation from the task text: quantity x price passes within 1 cent plus half a cent per unit of quantity. Errors smaller than that on large quantities are not reported.",
 "Deviation from the task text: the quantity repair is narrower than 'whenever the division is exact'. A decimal slip such as 25 for 2,5 is reported as check_failed, not repaired.",
 "Lines with a sub-cent unit price pass the check but cannot be rebuilt exactly: 250 x 0.40 gives 100.00 in the core against 99.75 on the document. Stage 3 must handle this when it builds InvoiceLineInput.",
 "Discount lines keep a negative unit price (1 x -20,00) as printed; InvoiceLineInput requires unit_price_fc >= 0, so stage 3 must turn that into quantity -1 x 20,00.",
 "Credit notes are returned with positive amounts (as parseUbl does); stage 3 must negate quantities for the core.",
 "A line-level discount (a discount column on paper, a UBL line allowance) fails the quantity x price check and gives 'unsure'.",
 "Currency: the rules return null when no currency sign or code is printed (common on Dutch invoices), which gives a warning and certainty 'check'. The model must pick EUR, USD or GBP (required enum in the research schema), so it guesses there. Stage 3 could fill a null currency from the supplier contact before calling checkExtraction.",
 "Classification is keyword-based and gates the model: a document classified 'other' is never sent to the model. An invoice without a total-like label and amount on one line becomes 'other'. A credit note is any text with totals that contains creditnota/credit note. A supplier's order confirmation is excluded only by the word bevestiging/confirmation.",
 "Foreign addresses are not read (Dutch postcodes only), and the model is not asked for an address because the research schema is used verbatim. Street, postal code and city are null for foreign suppliers in both paths.",
 "Rules limits: a quantity inside the text ('3,5 uur à € 75,00') is not read; with four or more numeric columns the rightmost three are taken as quantity, price, total; the first number after factuur/invoice/creditnota is taken as the document number, so a credit note that names the original invoice first gets the wrong number.",
 "Order e-mails by rules: only list-style lines are read; an order written as a sentence gives no lines without the model.",
 "Model path, due date: when the model returns a payment term, the due date is issue date + term even if a different due date is printed.",
 "vat_cents is set to 0 by derivation when no VAT row is printed and net equals gross (reverse charge, exempt).",
 "Rules accuracy (253/259) is measured on fixtures written together with the rules. Only three other layouts were probed by hand; no real-world invoice PDF with a proportional font was tested.",
 "Live test: GPU only, one model (llama3.1), 8 documents. Invoice latency varied between runs (3.7-4.7 s and 4.7-8.1 s; other agents may have shared the daemon). CPU-only timing was not measured.",
 "The live test asserts under 10% missed fields and that the arithmetic-error fixture is never 'sure'; it does not pin the exact misses.",
 "extractInvoice takes text only: images and scanned PDFs (readDocument kind 'image') are not handled here and no vision path was built in this stage.",
 "extractInvoice does not cap the text; it relies on readDocument's 12,000-character cap.",
 "The supported-currency list in checks.ts is fixed (EUR USD GBP CHF SEK NOK DKK PLN CZK); whether an FX rate exists is a database question for stage 3.",
 "Nothing was verified in a browser: these modules have no route or UI yet. No dev server was started."
]

===== v2:048ae8777e71c6e6fade11478e7526f58edf036737d3801a0e0f2f7ee80f7c46 | tests: {"command":"npx vitest run","passed":522,"failed":0}
CONTRACT: [
 "No change made to schema.sql, shared/types.ts or any other contract file.",
 "docs/ARCHITECTURE.md 4.4 needs updating (not written by me): signatures are importBankTransactions(db, rows, origin?), unreconcile(db, bankTxId, origin?), linkToManual(db, importedTxId, manualTxId, origin?); new exports getBankTransaction, listBankTransactions(db, filter), BankTxFilter.",
 "docs/ARCHITECTURE.md 4.4: reconcile and unreconcile never fail on a closed period: the entry (and its payment rows) is dated the bank date / original entry date, or lock_date + 1 day when that date is locked.",
 "docs/ARCHITECTURE.md 4.4: an account allocation is refused (CONTROL_ACCOUNT) on role ar/ap/inventory, bank ledger accounts, item inventory accounts and tax accounts; transfers between own bank accounts go through 2300 Kruisposten.",
 "docs/ARCHITECTURE.md 4.4: tax-inclusive split = mulDiv(amount, rate, 10000 + rate); a reverse-charge purchase code on an account allocation self-assesses taxOn(net, rate) on tax_account ('deduct') and rc_account ('tax').",
 "docs/ARCHITECTURE.md 4.4: linkToManual keeps the manual row (id survives, manual becomes 0, takes the bank's date/text/external_id) and deletes the imported row; an undone manual payment leaves a row with manual = 1 and status 'open' that is not a bank line to explain. Everyone counting open bank lines in SQL (insights/counts.ts, Counts.bank_open) must use status = 'open' AND manual = 0.",
 "docs/ARCHITECTURE.md 4.7 / section 3: purchasing.ts is not described in the document; API as in this report (statuses draft -> ordered | cancelled, ordered -> received | cancelled; number at 'ordered'; one bill per order).",
 "docs/ARCHITECTURE.md 4.7: createProposal refuses unknown payload keys (UNKNOWN_FIELD) and a bill/invoice kind mismatch; stores the parsed payload; supersede(db, dedupePrefix) exists and frees the dedupe_key; result_type values are 'invoice', 'bank_transaction', 'purchase_order', 'journal_entry', 'contact', 'reminder'; audit actor of proposal.create is 'ai:<engine>', of approve/reject 'user', of supersede 'system'.",
 "shared/types.ts comment on BankAllocation.amount_fc says 'default = the whole open amount' for foreign invoices; for a base-currency invoice the kernel defaults it to amount_cents and refuses any other value (comment could say so). Not changed.",
 "Suggestion, not done: the mirror-lines mapping (swap debit/credit, negate amount_fc) is now duplicated in ledger.ts reverseEntry and bank.ts unreconcile; it could be one exported helper in ledger.ts (not my file)."
]
OPEN: [
 "No independent review of this money-touching code was done (I cannot start a reviewer agent) and nothing was committed. Compensation: 40 hand-picked mutants all killed and a seeded fuzz; neither is exhaustive.",
 "Decision needed: a bank line dated in a closed period is booked on lock_date + 1 day instead of throwing PERIOD_LOCKED (otherwise late bank lines can never be reconciled after a btw return is filed). Tax on an account allocation of such a line lands in the next period.",
 "BankReconcileInput allows only positive allocations that add up to the bank amount, so (a) an underpayment cannot be written off in the same step (the invoice stays open for the difference; a customer paying too much can be booked to an account), and (b) a bill cannot be netted against a sales invoice on one bank line. Role payment_difference is not used by any kernel code.",
 "An undone manual payment leaves its bank_transactions row behind forever (payments reference it and are immutable): manual = 1, status 'open'. listBankTransactions hides it and reconcile refuses it (BANK_LINE_VOID), but a raw SQL count on status = 'open' would include it.",
 "linkToManual needs exactly the same amount and bank account; the merged line shows the bank's date while its entry keeps the date of the manual payment. The imported row's id disappears: a UI holding that id must refetch.",
 "Import dedupe by content hash: a line imported once with and once without a bank reference is inserted twice; a second real payment with identical content on the same date that arrives in a later, non-overlapping file is taken for a duplicate. Counterparty IBANs are stored unvalidated.",
 "Reconciling a bank line by hand does not withdraw a pending bank_match proposal for it; approving that proposal later fails with ALREADY_RECONCILED and it stays pending. The AI layer should call supersede() for the line's key prefix (or reject it).",
 "Unknown ids inside a proposal payload are detected only at approval (NOT_FOUND / CONSTRAINT, nothing written, proposal stays pending); at creation only the schema, unknown keys, kind mismatch and the document/bank-line references are checked.",
 "approveProposal does not check that an edited bank_match payload still points at the proposal's bank_tx_id; an edited bill/invoice payload may point at any contact.",
 "A proposal with the dedupe_key of an approved or rejected one is never made again (existing row returned). Only supersede() frees a key.",
 "reminder approval sends nothing (no mail connection); it only writes the audit row.",
 "Purchase orders: default line description is items.name_nl whatever the pack locale; default price is the item's base-currency purchase price even for a foreign-currency supplier (shortcut comment in the code); one bill per order, partial deliveries not modelled; supplier kind and active flags are not checked.",
 "billFromPurchaseOrder takes the item's own purchase tax code first, also when the supplier is foreign (an NL-P-9 item ordered from a German supplier gets NL-P-9, not NL-P-EU-G9); the draft bill is meant to be reviewed before posting.",
 "Stage-2 behaviour still in place: postInvoice marks a linked order 'received' from any non-cancelled status, so a draft order billed some other way ends up received without a number.",
 "Account allocations accept a tax code of either direction for money in or out and do not check the tax code's or contact's active flag.",
 "Stage-2 limit seen by reasoning only, not reproduced: pro-rata carrying amounts of very many tiny foreign partial payments can add up to more than gross_cents, so the closing payment gets a negative remainder (AR still ends at zero).",
 "listBankTransactions, listPurchaseOrders and listProposals have no paging; text search uses SQLite LIKE (% and _ act as wildcards).",
 "System-written entry descriptions are single mixed strings ('<counterparty> - <description>', 'Tegenboeking / reversal N: ...'), as in stages 1-2.",
 "The stage-1 open issue stands: postManualEntry (and therefore an approved 'journal' proposal) can still book straight to AR, AP, inventory and bank accounts, which breaks the tie-outs; only bank account-allocations are guarded.",
 "Routes for bank, purchasing and AI proposals are still stubs (not my files); nothing here was exercised through HTTP or in the browser."
]

===== v2:af8189993fb8aa27cb4ac2a91b5234a7b8108ab6c0e86ae8db71cfe89f7fcc4b | tests: {"command":"npx vitest run src/server/ai","passed":285,"failed":0}
CONTRACT: [
 "No contract file was changed.",
 "src/server/ai/engine.ts (stage 1 file, not edited): generateJson neither sends `logprobs` nor returns token probabilities, so the task's \"certainty from logprobs when present\" could not be built. The change would be a `logprobs?: boolean` request field and a `logprobs` field on Generated. My measurement says it is not worth adding for llama3.1 (see open_issues).",
 "Intent.metric has one value beyond the research schema: 'margin' (the task's rules list asks for \"marge\"). The semantic query layer must handle it.",
 "Intent.levers uses the task's names with unit suffixes, not the names of shared/forecast Levers. Mapping for the caller: growth_bp -> revenue_growth_bp, payment_delay_days -> customer_delay_days, hire_monthly_cents and hire_start_month unchanged, one_off_cents -> investment_cents, one_off_month -> investment_month. Month fields already use the forecast convention (0 = this month, max 11).",
 "docs/ARCHITECTURE.md section 6 (doc sync, not edited): the exported functions of this stage are parseCommand, resolvePeriod, suggestAccount and writeBrief, with the signatures in the api field.",
 "src/server/jurisdictions AccountSeed has no hint field, so NL accounts reach suggestAccount without hints; the built-in cost-type words are used instead. No change needed unless per-company hints are wanted."
]
OPEN: [
 "Nothing calls these functions yet: src/server/routes/ai.ts is still a stub. No dev server was started and nothing was verified in a browser.",
 "Certainty from logprobs is not implemented. Scratch measurement with logprobs:true on the 22 live transactions: wrong picks had probability 0.69 and 0.70, right picks ranged from 0.08 to 0.98 (13 of 16 below 0.8). A threshold would mark most correct picks 'unsure'. The measurement script is outside the project, in the session scratchpad.",
 "Model account picks: 16/22 on transactions that no keyword catches. Two wrong picks carried 'check': Gulf fuel receipt -> utilities, Exact Online -> bank charges. The other four misses were the fallback account with 'unsure'. The test set is small and was written by me.",
 "A second categorisation prompt (\"pick the closest account, use the fallback only when unrelated\") was tried live and reverted: still 16/22, but 5 of the 6 misses became wrong picks at 'check'.",
 "`amountCents` is put in the model prompt but was not part of any live case, so its effect on accuracy is unmeasured.",
 "Rules path without a model does not understand record_expense, record_payment, create_contact or adjust_stock; these are 'unknown'. The task's rules list did not include them.",
 "No period token for a named month (\"omzet in maart\"): the research enum has none. The rules ignore the month; the model must pick another token.",
 "Rules: the customer name of an invoice ends at the first digit (\"Studio 54\" is cut). An invoice line needs a leading quantity; \"factuur Jansen website €500\" gives the contact and no lines.",
 "Rules what_if: the first plain number is taken as the amount, so \"3 medewerkers voor 4.000\" reads 3. One amount per sentence (hire or one-off, not both). A percentage is read as revenue growth unless the sentence mentions prices; a payment delay is ignored when it mentions suppliers. A month more than 11 months ahead wraps to the same month name within the year.",
 "Model intents are not cross-checked against the text for names, quantities or prices; only the year is. A human sees the draft. Number words (\"twee uur\") made a strict check impractical.",
 "The NL chart has no fuel account, so fuel and parking keywords suggest 4200 Leasekosten auto's ('check'). It has no packaging account, so packaging falls to the fallback.",
 "The word \"abonnement\"/\"subscription\" suggests the software account, also for non-software subscriptions.",
 "Briefing: the guard checks digits only. Figures written as words, a wrong language and wrong wording are not caught.",
 "Briefing: the model can leave out a highlight. Seen live: the Dutch text dropped the second highlight in two of three runs. A check that the numbers of the first highlights are present would catch this; it is not built.",
 "Briefing: the four-sentence cut treats an abbreviation followed by a space (\"B.V. Jansen\") as a sentence end.",
 "The Dutch briefing text differed between live runs despite temperature 0 and seed 42 (the first run had other test files using the daemon at the same time).",
 "Latency was measured warm on GPU only. Intent parsing averaged 1.86 s against 1.36 s in the research; the six extra what_if fields and the page field lengthen the output. CPU-only timing was not measured.",
 "Live tests assert loose floors (intent >= 85%, account picks >= 60%, more than half answered by the model) so they do not flake; the measured values are in the summary.",
 "No mutation runs were done for the new guards; each has a direct test (invented, rounded, converted and calculated numbers, changed date, unwritten year, what_if without levers).",
 "The fake-daemon setup is repeated in the three new test files (about 15 lines each), as stages 1-2 did; there is no shared test helper I own."
]

===== v2:e1d808175f8459ef27612d52d060c057894258213472ee008953cd05edee7839 | tests: {"command":"npx vitest run","passed":674,"failed":0}
CONTRACT: [
 "No change made to schema.sql, shared/types.ts or any other contract file.",
 "New file outside the list in my task: src/server/core/scenario.fixture.ts (test support shared by taxreturn/reports/integrity tests; imported by no production code).",
 "docs/ARCHITECTURE.md 4.5 needs updating (not written by me): computeTaxReturn returns per box a line COUNT (`lines`), not drill-down ids; the lines come from glLines({ box, from, to }). It also returns raw (exact) and filed figures side by side and `unmapped_lines`.",
 "docs/ARCHITECTURE.md 4.5: fileTaxReturn(db, from, to, origin?) returns the filed return plus `warnings`; new error codes INVALID_PERIOD, TAX_PERIOD_NOT_CONTIGUOUS, TAX_LINES_UNMAPPED; a first return may not start after the earliest tagged tax line; filing before the period is over is allowed with warning PERIOD_NOT_ELAPSED; lock_date is only ever raised.",
 "docs/ARCHITECTURE.md 4.5: new exports upcomingTaxObligations, taxReturnHash, checkPeriod, BOX_SQL and the types TaxPeriod, TaxReturnBox, TaxReturn, FiledTaxReturn, TaxObligation, EcSalesRow.",
 "schema.sql comment on tax_returns.boxes ('JSON snapshot exactly as filed') could say what it holds: `{ boxes: TaxReturnBox[], raw_payable_cents, sha256 }`. Not changed; read it through listTaxReturns only.",
 "docs/ARCHITECTURE.md 4.6: `accountLedger` does not exist; it is glLines(db, GlQuery). verifyBooks has two checks beyond the listed ones: `invoice_numbers` and `tax_returns`. `detail` of a check is a string of ids/codes/amounts, not L10n.",
 "docs/ARCHITECTURE.md 4.6 / section 5: a pack must supply accounts with roles retained_earnings, vat_settlement and rounding (balanceSheet, verifyBooks and fileTaxReturn throw ACCOUNT_ROLE_MISSING otherwise).",
 "Entry source ids (continues the stage 2/3 lists): source_type 'tax_return' -> tax_returns.id.",
 "Report and tax-return result types live in src/server/core/*.ts, not shared/types.ts; the web can only use them through type-only imports from the server folder. If that is not wanted they must be moved to shared/types.ts (additive)."
]
OPEN: [
 "No independent review of this money-touching code was done (I cannot start a reviewer agent) and nothing was committed. Compensation: hand-computed figures to the cent and 110 mutants; neither is exhaustive.",
 "Mutation check: 2 of 110 mutants survived: the neutral control (expected) and removing `status = 'posted'` from agedItems, which is equivalent because drafts carry gross_cents 0 and cannot have payments.",
 "cli/verify.ts has no automated test; it was run by hand against a scratch database (exit 0, 1 after `UPDATE invoices SET paid_fc`, 2 for a missing file). In WAL mode SQLite may create -shm/-wal side files next to the database on a read-only open; the database file itself was byte-identical before and after.",
 "verifyBooks allows an opening balance only on bank accounts (entries with source_type 'opening'). An opening entry on receivables, payables, inventory or a tax account makes `ar`, `ap`, `inventory` or `tax_accounts` fail: the seed and any opening-balance import must bring those in as invoices, stock movements and tagged lines.",
 "Stage-1 issue still open and now visible: postManualEntry (and an approved 'journal' proposal) can book on AR, AP, inventory and bank accounts; verifyBooks then reports `ar`/`ap`/`inventory`/`bank` as failed (proved in integrity.test.ts) and there is no way to repair it other than a reversal.",
 "fileTaxReturn accepts any contiguous date range; it does not check that from..to is a period of the company's filing frequency (the caller should use taxPeriod).",
 "Filing a return before its period is over locks the rest of that period: documents dated in it are refused (PERIOD_LOCKED) and bank lines are booked on the first open day (stage-3 behaviour).",
 "TAX_LINES_UNMAPPED blocks filing until the wrongly tagged line is corrected with a manual entry in the same period; there is no guided fix.",
 "upcomingTaxObligations: payments are not linked to a return. The oldest return is taken to be settled first; any debit on the settlement account outside settlement entries counts as paid and any credit as refund received (also manual corrections). An opening balance on the settlement account is not shown as an obligation.",
 "upcomingTaxObligations runs computeTaxReturn once per unfiled period; with years of unfiled monthly periods that is one query per month.",
 "ecSalesList is decided by tax code (sale, reverse_charge), contact country different from the company's, and e-invoice category K for goods. It does not check EU membership, leaves out lines without a contact, and does not model the exceptions in research/dutch.md (new means of transport, excluded services, ICP period different from the return period). It equals box 3b in the test scenario only.",
 "Tax point is the entry date (documented shortcut in ARCHITECTURE section 8); services by performance period are not modelled.",
 "Reports: the financial year is the calendar year (shortcut comment in reports.ts). trialBalance lists only accounts with postings. An account whose group belongs to the other statement is shown under opex/revenue or other_assets/other_liabilities/equity by its type.",
 "agedItems is in base currency at carrying amounts (so it ties to the ledger); a foreign-currency invoice is not shown in its own currency. Buckets use the due date; an unsettled credit note is a negative amount in its bucket.",
 "glLines and the other read functions do not validate query values; routes must pass numbers as numbers and ISO dates (profitAndLoss, computeTaxReturn, ecSalesList, taxPeriod do throw INVALID_PERIOD). listTaxReturns has no paging.",
 "entryDetail: a payment entry links to its invoice, not to its bank line; prepared_by for a bank entry relies on the entry's origin being 'ai_approved'.",
 "verifyBooks compares AR/AP in total, not per contact; it throws instead of returning a failed check when a required role is missing or a stored return snapshot is not valid JSON.",
 "The core still writes a few fixed strings a non-Dutch pack would inherit: purchase numbers 'INK-YYYY-NNNN' (documents.ts), entry descriptions 'Aangifte / tax return ...' and 'Betaling / payment ...'. The XX pack flow passes regardless.",
 "The due date of a return over a non-standard range is still computed with the company's filing frequency.",
 "Routes for tax and ledger are still stubs (not my files); nothing here was exercised through HTTP or in the browser."
]

===== v2:befba17467af1b5ca334d2fc39a4f7a18f9074f86c3658c70efa7380fb9f42d3 | tests: {"command":"npx vitest run","passed":745,"failed":0}
CONTRACT: [
 "No contract file was changed.",
 "docs/ARCHITECTURE.md 4.1 needs: postManualEntry refuses lines on receivables, payables, bank ledger accounts and stock accounts (CONTROL_ACCOUNT); new exports controlOf, controlAccountError, exact.",
 "docs/ARCHITECTURE.md 4.2 needs: invoice lines cannot be on control accounts (CONTROL_ACCOUNT); line accounts are settled again at posting; AMOUNT_TOO_LARGE; po_id only on a bill of the order's own supplier (PO_LINK_INVALID).",
 "docs/ARCHITECTURE.md 4.3 / 4.7 needs: item revenue, cost and stock accounts are checked (CONTROL_ACCOUNT); item kind is locked once the item is on a posted invoice; createBankAccount refuses a ledger account that already has postings.",
 "docs/ARCHITECTURE.md 4.5 needs: fileTaxReturn refuses a period ending after the running period (TAX_PERIOD_IN_FUTURE).",
 "docs/ARCHITECTURE.md 4.6 needs: agedItems ties to the control account at every as-of date; payments dated before the invoice count from their own date.",
 "Consequence for the seed and any opening-balance import: a manual entry can no longer book on bank, receivables, payables or stock accounts. Bank balances come in through postEntry with source_type 'opening' or a bank line reconciled to an account; receivables and payables as invoices; stock as adjustStock or bills.",
 "Consequence for the AI layer and the UI: account pick-lists for bill lines, invoice lines, bank allocations and journal proposals should leave out accounts where controlOf(db, id) is not null; otherwise approval fails with CONTROL_ACCOUNT.",
 "Needed in src/shared/types.ts (not changed): MAX_QTY_MILLI (1e9) x MAX_PRICE (1e10) / 1000 = 1e16 is above 2^53, and `cents` on JournalLineInput, BankTxInput, PaymentInput and BankAllocation has no upper bound. Suggest capping `cents` at 1e12 and lowering MAX_PRICE so one line always fits; the kernel now refuses such amounts on documents, stock and orders, but cannot cap ledger-wide totals.",
 "Suggested in src/shared/errors.ts (not changed): let toDomainError map RangeError to AMOUNT_TOO_LARGE, so `exact()` is not needed per module and routes never answer 500 for an oversized amount."
]
OPEN: [
 "FIXED, major — an invoice or bill line could be booked on receivables, payables, a bank ledger account, the stock account or a tax account (also through a contact's default account or an item's revenue account); verifyBooks then failed on ar/ap/bank/inventory/tax_accounts. Fix: controlOf check in documents.ts computeTotals and again at posting. Test: adversarial 'control accounts > %s takes no invoice line and no loose bank amount' (6 accounts); fuzz refusal 'controlLine'.",
 "FIXED, major (open since stage 1) — postManualEntry, and so an approved journal proposal, could book on receivables, payables, bank and stock accounts and break the tie-outs. Fix: CONTROL_ACCOUNT in ledger.ts. Tests: adversarial 'control accounts > take no manual entry, except a tagged line on a tax account' and 'proposals > checks an edited or tampered payload again'; fuzz refusal 'controlJournal'. Side effect: one fixture line changed in ledger.test.ts (`bank` = account 1000 instead of 1100); no assertion changed.",
 "FIXED, major — fileTaxReturn accepted any future end date; filing to 9999-12-31 set lock_date there and closed the books for good, with no API to undo it. Fix: TAX_PERIOD_IN_FUTURE in taxreturn.ts. Test: adversarial 'tax return > refuses a period that has not begun'.",
 "FIXED, major — a draft bill went stale when its item changed before posting: a service turned into a stock item, or a stock item given another stock account, received stock while the old account was debited, so the inventory check failed. Fix: line accounts are settled again in documents.ts at posting. Test: adversarial 'control accounts > cannot be reached through a contact default, an item, a new bank account or a draft that went stale'.",
 "FIXED, major — createItem/updateItem accepted any account as revenue, cost-of-sales or stock account (e.g. stock account = receivables, cost account = stock account, or a stock account that already had postings). Fix: checks in masterdata.ts checkedItem. Test: same adversarial test as the stale draft.",
 "FIXED, minor — createBankAccount could link a cash-group ledger account that already had postings; the bank check then failed at once. Fix: one extra condition in company.ts. Test: same adversarial test, last assertion.",
 "FIXED, major — a service item that was already on a posted bill could be turned into a stock item; crediting that bill then took goods out of stock that the bill never brought in and booked the difference as a price gain (verifyBooks still passed). A posted sale of such an item could no longer be credited at all. Fix: ITEM_LOCKED in masterdata.ts updateItem when kind changes after posted use. Test: adversarial 'inventory > does not let a service that was already invoiced become a stock item'.",
 "FIXED, minor — maximum quantity x maximum price (1e16 cents) threw a raw RangeError from createInvoice, adjustStock and createPurchaseOrder (a 500 over HTTP); two large receipts could push an item's stock value above 2^53, after which the item could not be read. Fix: exact() and checked sums in documents.ts, inventory.ts, purchasing.ts. Test: adversarial 'rounding > books the largest amounts exactly or refuses them'.",
 "FIXED, minor — agedItems left out an invoice not yet issued at the as-of date together with payments already booked on it, so the ageing did not equal the control account between an early payment and the invoice date. Fix: reports.ts. Test: adversarial 'reports > tie the ageing to receivables and payables on every date'; the fuzz checks it at three dates per batch.",
 "FIXED, minor — a sales invoice could carry a po_id (posting it marked the order received and blocked billing it), and a bill could name another supplier's order. Fix: PO_LINK_INVALID in documents.ts. Test: adversarial 'numbering > numbers purchase orders only when they are placed'.",
 "NOT FIXED, minor — amounts are capped per line by the input schemas, not in total: two manual entries of 9e15 cents on one account push its total past 2^53; node:sqlite then throws on every SUM, so trialBalance, balanceSheet and verifyBooks throw until one entry is reversed. Needs a cap in shared/types.ts. Test: adversarial it.fails 'rounding > keeps the books readable when account totals pass 2^53'.",
 "NOT FIXED, minor — the hash chain has no anchor outside itself: in a copy with the triggers dropped, deleting the newest entries leaves a shorter chain that verifyChain and verifyBooks accept. Any other tampering is detected (10 cases, plus a re-hashed entry). An anchor could be the audit_log 'journal.post' rows or a stored head hash. Test: adversarial it.fails 'hash chain > detects that the newest entry was cut off'.",
 "NOT FIXED, minor, no test — approveProposal does not check that an edited bank_match payload still points at the proposal's own bank line (reported by stage 3; confirmed by reading the code).",
 "NOT FIXED, minor, no test — journal_entries.source_id is not in the hash; an entry whose source_id is still NULL can be given one once without detection. This is by design in the schema.",
 "NOT FIXED, minor, no test — a credit note is validated like a new document, so creditInvoice fails with CONTROL_ACCOUNT if a line account of the original has since become a control account. The new guards make that reachable only for documents posted before this change.",
 "NOT FIXED, minor, no test — unknown foreign-key ids (account, document, tax code on a contact or item) surface as a raw SQLite error from the core; toDomainError turns it into CONSTRAINT 409, which the routes do. The tests accept that, as the existing ledger tests do.",
 "Verified, not a bug — when rounded pro-rata amounts of many tiny foreign-currency payments exceed the receivable, the closing payment relieves a negative remainder and AR ends at exactly 0, tied out after every step. Test: adversarial 'foreign currency > stays tied out when rounded pro-rata amounts overshoot the receivable'.",
 "Verified, not a bug — a sales document whose lines cancel out on separate lines (gross 0) posts with a two-line entry; only a document whose every line is zero is refused with LEDGER_EMPTY. Stage 2's note on this was too broad.",
 "Limit of the fuzz — it checks structure and tie-outs, not tax semantics such as which box an amount lands in or whether included tax is computed correctly; those are covered to the cent by adversarial.test.ts and the stage 4 tests. Proposals are not in the fuzz, only in adversarial.test.ts.",
 "Limit of the mutation check — 10 hand-picked mutants only (ageing date filter, closing payment, payment undo rows and their sign, settlement scope, both control-account guards, sale-return cost, reverse-charge tag, lock on filing). All were killed; it is not exhaustive.",
 "Not verified — nothing was exercised through HTTP or the browser (routes are still stubs); the seed generator, routes and AI modules that will call the kernel do not exist yet, so the new refusals were not tested against them.",
 "Nothing was committed (no git commands allowed). Under the house rule for money-touching changes, my kernel fixes in ledger.ts, documents.ts, masterdata.ts, company.ts, inventory.ts, purchasing.ts, taxreturn.ts, reports.ts and bank.ts have themselves not been reviewed by a second agent."
]
api bytes 126559
