# Foundation API reference (as reported by the build agents; the source is the truth)


# v2:e16503705a1d79bcd1e73e64e83015cfd90741c991353ae58eb9985ac5b0d926

src/server/einvoice/ubl.ts is finished (535 lines, pure, no DB): the 500-line draft from the interrupted run was reviewed against research/dutch.md section 9 + VERIFICATION and ARCHITECTURE section 8, kept, and corrected in three places.
- buildUbl writes a UBL 2.1 Invoice (380) or a separate CreditNote document (381, positive amounts, BillingReference, CreditedQuantity, no header DueDate) with Peppol BIS 3.0 or NLCIUS CustomizationID; only that identifier differs between profiles.
- Fixes made this run: (1) credit notes now also carry PaymentTerms/Note, because BR-CO-25 looks for cbc:DueDate or PaymentTerms/Note and a CreditNote only has PaymentMeans/PaymentDueDate; (2) validateUbl checks BR-CO-25 accordingly and no longer exempts credit notes from NL-R-007; (3) parseUbl returns document-level AllowanceCharge (freight, discounts) as extra lines so lines add up to the net total.
- Category handling: one TaxSubtotal per category+rate (tax codes sharing both are merged), exemption reason code/text for AE/K/G/E/O, category O strips both VAT ids and all Percent elements and refuses mixing, K adds Delivery (date + country). Tax amounts are the TaxLine values given, never recomputed.
- buildUbl throws EINVOICE_INVALID listing every missing item at once (bilingual), and runs validateUbl on its own output as a backstop for totals that do not tie.
- parseUbl reads Invoice and CreditNote with any prefix layout via fast-xml-parser (also legacy Invoice with type 381, BaseQuantity prices, 4-decimal prices, numeric character references, dates with time zone).
- validateUbl is a structural + arithmetic self-check, commented as NOT the official Schematron.
- Tests: 36 passing (11 build->validate->parse round trips incl. domestic 21%+9%, K, AE, G, credit notes, Z, E, O; missing-data cases; escaping; profile switch; third-party fixture; tamper detection). tsc reports 0 errors in src/server/einvoice. No callers exist yet in src/.

Import from `src/server/einvoice/ubl` (pure functions, no db argument).

```ts
type UblProfile = 'peppol' | 'nlcius'

interface UblDocument {
  invoice: Invoice                       // posted sales invoice; credit_of_id set = credit note (stored negative)
  lines: (InvoiceLine & { unit?: 'pc'|'hr'|'kg'|'box'|'day'|'mo' | null; item_name?: string | null })[]
  taxLines: TaxLine[]                    // written as given, never recomputed
  taxCodes: TaxCode[]                    // must contain every tax code used on the lines
  seller: CompanyProfile
  buyer: Contact                         // endpoint = einvoice_id 'scheme:value'; Dutch buyer without one -> 0106:<KVK>
  seller_endpoint?: string | null        // 'scheme:value'; Dutch company without one -> 0106:<KVK>
  buyer_reference?: string | null        // default: the invoice number
  credit_of?: { number: string; issue_date: string } | null   // required when invoice.credit_of_id is set
}

const UNIT_CODES: Record<'pc'|'hr'|'kg'|'box'|'day'|'mo', string>   // C62, HUR, KGM, XBX, DAY, MON

function buildUbl(doc: UblDocument, profile: UblProfile = 'peppol'): string
function parseUbl(xml: string): ExtractedInvoice
function validateUbl(xml: string): string[]
```

- `buildUbl`: returns one XML string (UTF-8 declaration, no whitespace between elements). `invoice`, `lines`, `taxLines`, `buyer` are what core `getInvoice` returns; the caller adds `unit`/`item_name` per line from `items`, `taxCodes`, `seller` (settings 'company'), and `credit_of` (number + issue_date of the invoice `credit_of_id` points to). Amounts are taken from `*_fc` fields in `invoice.currency`. Line discount is written as a line AllowanceCharge (reason code 95). Exemption reason text = tax code `note_nl` (buyer country NL) / `note_en` (otherwise), else a built-in English default.
  - Throws `DomainError('EINVOICE_INVALID', {nl,en}, 422, details)`. For missing data `details` is `L10n[]`, one entry per problem, all problems reported at once: not a sales invoice; no number (draft); credit note without `credit_of.number`; seller name / address / company_no / VAT id with country prefix (not needed for category O) / valid IBAN / endpoint; buyer name / address (street, city, country; postal code when NL) / endpoint; buyer VAT id missing for AE or K, or present without country prefix; no lines; tax code missing from `taxCodes` or without `einvoice_category` in S,Z,AE,K,G,E,O; category O mixed with another category.
  - Also throws `EINVOICE_INVALID` with `details: string[]` (English validateUbl messages) when the totals do not tie (e.g. `invoice.tax_fc` != sum of taxLines, line nets != invoice net, empty taxLines).
- `parseUbl`: Invoice -> `doc_type 'purchase_invoice'`; CreditNote root or Invoice with InvoiceTypeCode 381 -> `'credit_note'`. Amounts are returned as written (a CreditNote states positive amounts; the caller applies the sign). `party` = supplier: name (RegistrationName, else PartyName), vat_id (PartyTaxScheme with scheme VAT), company_no (PartyLegalEntity/CompanyID), iban (normalised, no spaces), email, street, postal_code, city, country. `lines`: description (Item/Name, else Item/Description), qty_milli, unit_price_cents (per 1 unit, BaseQuantity applied, rounded to cents), net_cents, vat_rate_bp (null when the line has no tax category). Document-level AllowanceCharge elements are appended as lines (charge: qty 1000; allowance: qty -1000 with positive price and negative net) so lines sum to `net_cents`. `net_cents` = TaxExclusiveAmount, `vat_cents` = TaxTotal/TaxAmount, `gross_cents` = TaxInclusiveAmount. `due_date` = DueDate, else PaymentMeans/PaymentDueDate.
  - Throws `DomainError('UBL_UNREADABLE', {nl,en}, 422)` when the text is not well-formed XML or the root is not Invoice/CreditNote.
- `validateUbl`: returns English problem strings, `[]` when clean; never throws for bad input (unreadable file -> one message). Checks mandatory elements (CustomizationID one of the two profiles, ProfileID, ID, IssueDate, type code 380/381, BuyerReference or OrderReference, BillingReference on credit notes, EndpointID + schemeID, address parts, RegistrationName, KVK/OIN scheme for NL legal ids, VAT id rules per category, Delivery for K, PaymentMeans/IBAN, DueDate or PaymentTerms/Note) and arithmetic (R120 per line, line sums per category = TaxSubtotal, BR-CO-10/13/14/15/16/17, max 2 decimals, currencyID). It only understands what buildUbl writes: files with document-level charges, BaseQuantity, prepaid or rounding amounts are reported as errors. Not the official Schematron.


# v2:5ddd49ede7e6c19a117140846385edad9f9a7032a05dd4174aee7d79386c6407

Stage 1 of the AI engine is complete in src/server/ai: engine.ts (reviewed and finished from the interrupted run), read.ts and textpdf.ts (new), each with tests. All three are DB-free and import nothing from core.
- engine.ts: aiStatus and generateJson use the single request shape of ARCHITECTURE section 10. Every listed guard returns null without throwing, and requests go through one in-process FIFO queue whose timeout starts only when the request is sent. I removed the unspecified `logprobs` option and the nullable `settings` left by the earlier run.
- read.ts: readDocument handles PDF (the research's layout-preserving extractor), .eml, text, UBL detection, images and garbage, and never throws on bad input. Text is capped at 12,000 characters with a bilingual note when cut; UBL XML is returned whole.
- textpdf.ts: writeTextPdf writes a pure-ASCII, multi-page Courier PDF that readDocument reads back line for line with identical columns.
- Tests: 45 passed, 1 skipped (the live test), 0 failed; `npx tsc --noEmit` reports no errors in src/server/ai.
- Live test, run once with HELDER_OLLAMA_TEST=1: passed. aiStatus found llama3.1:latest and generateJson returned schema-valid data in 665 ms (warm model, 100% GPU, context 8192). A cold first call in a manual probe took 2.6 s.
- Measured here: pdf.js detaches the Uint8Array it is given (caller's bytes.length became 0), so readDocument passes a copy; a test covers it.
- Measured here: prompt_eval_count includes cached tokens (259 reported with 258 cached), so the truncation guard is safe with prefix caching.
- Measured here: column padding costs about one token per run (4.25 chars/token raw, 2.25 collapsed), so the guard counts each whitespace run as one character.

## src/server/ai/engine.ts
No function here throws; there are no DomainError codes.

```ts
interface AiModel { name: string; size: number; vision: boolean }
interface AiStatus { available: boolean; engine: 'ollama' | 'rules'; model: string | null; models: AiModel[] }
function aiStatus(settings: AiSettings): Promise<AiStatus>
```
- Calls GET {base_url}/api/tags with a 1.5 s timeout; a trailing slash on base_url is tolerated.
- `settings.enabled === false`: makes no request and returns `{ available:false, engine:'rules', model:null, models:[] }`. Daemon down, timeout or HTTP error returns the same.
- `models` lists installed generative models (embedding-only ones are dropped); `vision` is true when capabilities contains 'vision'.
- `model` is the selected text model:
  - `settings.model` when installed (exact name or name + ':latest'); it wins even over the RAM rule.
  - Otherwise the first match in the research preference list among models with `size <= 0.6 * os.totalmem()`. An entry without a tag matches every size of that family; an entry with a tag also matches 'tag-suffix'.
  - Otherwise the largest model that fits.
  - If nothing qualifies: available false, engine 'rules', and `models` still listed.
- Whether a vision model exists: `status.models.some(m => m.vision)`.

```ts
interface GenerateRequest<T> {
  settings: AiSettings
  system: string        // keep byte-identical per task (prefix cache)
  prompt: string        // variable text goes here
  schema: object        // JSON Schema sent as `format`
  parse: z.ZodType<T>   // validates the output; its result is returned
  images?: string[]     // raw base64, no data: prefix; routes to a vision model
  numPredict: number    // research values: 64 / 400 / 1500
  timeoutMs: number     // research values: 20_000 / 45_000 / 180_000
}
interface Generated<T> { data: T; engine: string; ms: number }
function generateJson<T>(req: GenerateRequest<T>): Promise<Generated<T> | null>
```
- Request: POST {base_url}/api/chat with `stream:false, think:false, format:schema, keep_alive:'30m'`, messages [system, user(+images)], `options:{ temperature:0, seed:42, num_ctx:8192, num_predict }`. Never sends num_gpu.
- `engine` is `'ollama:<model name>'`, e.g. 'ollama:llama3.1:latest'. `ms` is wall time including the /api/tags lookup, excluding queue wait.
- Returns null (caller uses its rule-based fallback) on:
  - `settings.enabled` false (no request made)
  - daemon down
  - timeout (the fetch is aborted)
  - HTTP status not 2xx
  - a 200 response carrying an `{error}` body
  - `done_reason: 'length'`
  - truncated prompt: `prompt_eval_count < chars/5` (chars = system + prompt with each whitespace run counted as one), or a missing count
  - invalid or empty JSON content
  - zod failure
  - no usable model
  - `images` given but no vision model installed (no chat request made)
- Vision model for images: `settings.model` if it has vision, else the first match in the order qwen3-vl, gemma4, qwen3.5, ministral-3, mistral-small3.2, granite3.2-vision, llama3.2-vision, else the largest vision model that fits.
- Queue: all calls in the process run strictly one at a time in call order. `timeoutMs` starts when the request is sent, not when it is queued. A failed request does not block the next.
- `settings.timeout_ms` is not read; pass `timeoutMs`.

## src/server/ai/read.ts
```ts
interface ReadResult {
  kind: 'pdf' | 'text' | 'email' | 'ubl' | 'image' | 'unsupported'
  text: string
  pages?: number
  note?: L10n
}
const MAX_TEXT_CHARS = 12_000
function readDocument(bytes: Uint8Array, filename: string, mime?: string): Promise<ReadResult>
```
Never throws and leaves `bytes` intact. Decision order:
1. PDF (extension .pdf, mime application/pdf, or content starting with `%PDF-`):
   - Text PDF: kind 'pdf', `pages` = page count, text = layout-preserving lines with columns kept, pages joined with '\n'. Blank lines are not reproduced.
   - No text layer on any page: `{ kind:'image', text:'', pages, note }`; the note says a local vision model is needed and to upload the page as PNG/JPG.
   - Damaged or password-protected: `{ kind:'unsupported', text:'', note }`.
2. Image (mime image/* or extension png, jpg, jpeg, gif, webp, bmp, tif, tiff, heic): `{ kind:'image', text:'', note }` with no `pages`. The content is not inspected.
3. Binary or empty (NUL or other control bytes, or only whitespace): `{ kind:'unsupported', text:'', note }`. This includes UTF-16 text files.
4. E-mail (extension .eml or mime message/rfc822): kind 'email'.
   - text = `From:`, `Subject:`, `Date:` lines (those present, RFC 2047 encoded words decoded), a blank line, then the body.
   - Body = first non-empty text/plain part, else the first text/html part stripped to text.
   - Handles nested multipart, quoted-printable, base64 and per-part charset. Attachments are skipped.
5. UBL (XML whose root element is `Invoice` or `CreditNote`, any prefix, in the UBL 2 namespace): `{ kind:'ubl', text }` where text is the complete XML, not capped.
6. Anything else that decodes as text (.txt, .md, other XML, CSV, …): kind 'text', UTF-8 else Windows-1252, CRLF normalised to LF.

'pdf', 'text' and 'email' text is cut to 12,000 characters; when cut, `note` says only the first 12,000 characters were read. `pages` is present only for PDFs, so `kind === 'image' && pages !== undefined` means a scanned PDF (bytes are still a PDF, not an image).

## src/server/ai/textpdf.ts
```ts
function writeTextPdf(lines: string[]): Uint8Array
```
- One string per line; Courier 9 pt on A4. 96 characters fit per line (longer lines are not wrapped), 66 lines per page, then a new page. `[]` gives one empty page.
- '€' is written as 'EUR' (the line gets 2 characters longer). Any other character outside printable Latin-1 (U+0020–007E, U+00A0–00FF), including tab, becomes '?'.
- `readDocument(writeTextPdf(lines), 'x.pdf')` returns `{ kind:'pdf', text: lines.join('\n'), pages }` exactly, provided there are no blank lines, no trailing spaces, and at least one line per page starts in column 0 (indentation common to a whole page is dropped by the extractor).
- Does not throw.


# v2:bb2b36a8e0edf5cf998c2a8432942fea430bab395030be0872bff81a81e216ec

Kernel stage 1 is written from scratch (owned folders were empty) and passes: 60 tests in 4 files; own files are clean under `npx tsc --noEmit`; the full suite (14 files, 181 passed, 1 skipped) also passes.
- NL pack: 64 accounts (every ACCOUNT_ROLES role exactly once; output VAT 1500/1510, self-assessed 1520, input 1530, settlement 1590), the 17 section-8 tax codes with exact code strings, return boxes + finalize() with the verified per-box rounding, dueDate(), BTW-id (11-proef OR mod-97) and KVK validators, invoiceIssues(), suggestTaxCode(), Peppol ids, corporateTax().
- company.ts: initCompany (accounts, tax codes, settings `company` and `ai`), getCompany, packOf, createBankAccount (links/creates a cash-group ledger account).
- ledger.ts: postEntry (building -> posted, entry_no = max+1, sha256 chain computed from the stored rows), postManualEntry, reverseEntry, accountByRole, nextNumber, verifyChain, accountBalance. Trigger errors surface as DomainError codes.
- masterdata.ts, fx.ts, audit.ts as specified; testing.ts gives testDb() with the documented fixture.
- No contract file was changed. Two additive fields were put on the JurisdictionPack interface (see contract_changes).
- Verified by probe: 2000 posts plus verifyChain run in under 1 s; bound JS numbers end up as INTEGER in the STRICT columns.
- Not done: no independent review of this money-touching code (nothing was committed); V.O.F. chart overlay; guard against manual entries on control accounts.

## src/server/jurisdictions (index.ts re-exports all types)
- `registerPack(pack: JurisdictionPack): void` — adds/replaces by `pack.code`. NL is registered on import.
- `getPack(code: string): JurisdictionPack` — throws `UNKNOWN_JURISDICTION`.
- `AccountSeed { code; name: L10n; type; grp; role?; ref_code? }`
- `TaxCodeSeed { code; direction; name: L10n; rate_bp; treatment; tax_account?; rc_account?; box_base?; box_tax?; box_deduct?; einvoice_category?; einvoice_reason?; note?: L10n }` — accounts by chart code.
- `BoxAmounts = Record<string, { base_cents: number; tax_cents: number }>` — sales/tax due credit-positive, purchases/deductions debit-positive. Deductible tax goes in `raw['5b'].tax_cents`.
- `ReturnBox { code; label: L10n; section: L10n; hasBase; hasTax }`
- `InvoiceIssue { severity: 'error'|'warning'; code; text: L10n }`
- `InvoiceIssueDoc { kind: 'sale'|'purchase'; company: CompanyProfile; contact: Pick<Contact,'country'|'vat_id'>; taxCodes: Pick<TaxCode,'code'|'treatment'|'rate_bp'>[] }`
- `TaxCodeContext { direction: 'sale'|'purchase'; country; hasVatId; goods; rate_bp? }`
- `JurisdictionPack { code; name; baseCurrency; locale; legalForms; accounts; bankAccountCode; taxCodes; taxReturn: { boxes; finalize(raw: BoxAmounts): { boxes: BoxAmounts; payable_cents }; dueDate(periodEnd, period?): ISODate; period }; validate: { vatId(s); companyNo(s) }; invoiceIssues(doc): InvoiceIssue[]; suggestTaxCode(ctx): string; einvoice: { customizationId; profileId; companyScheme; vatScheme }; corporateTax?(profitCents, legalForm): number }`

## NL pack (`import { nl } from 'jurisdictions/nl'`, or `getPack('NL')`)
- code 'NL', EUR, locale 'nl-NL', legal forms `bv`, `vof`, `bankAccountCode: '1100'`, `taxReturn.period: 'quarter'`.
- Role -> account: ar 1300, ap 1600, vat_settlement 1590, inventory 3000, cogs 7000, revenue_default 8000, expense_default 4599, price_variance 7310, stock_adjustment 7300, fx_result 9020, rounding 4595, payment_difference 4590, retained_earnings 0840, suspense 2350.
- Tax accounts: 1500 (out 21%), 1510 (out 9%), 1520 (self-assessed, `rc_account`), 1530 (input, `tax_account` of every purchase code with a rate). Zero-rate codes have no tax account.
- Box codes in order: 1a 1b 1c 1d 1e 2a 3a 3b 3c 4a 4b 5a 5b total (1c, 1d, 3c always 0).
- `finalize(raw)` — returns every box code; amounts in cents as multiples of 100. Per box: tax floored to euros, 5b ceiled, bases to nearest; then 5a = sum of rounded tax, total = 5a - 5b = `payable_cents`. Tax in a base-only box is dropped.
- `dueDate(periodEnd, period = 'quarter')` — last day of the following month; `'year'` -> 31 March next year.
- `validate.vatId` (spaces/dots/case ignored), `validate.companyNo` (8 digits).
- `invoiceIssues(doc)` — sale only: error `SELLER_INCOMPLETE` (name/street/postal_code/city empty, or invalid btw-id/KVK); error `CUSTOMER_VAT_ID_REQUIRED` (any `reverse_charge` code and no customer VAT id); warning `EU_CUSTOMER_DOMESTIC_RATE` (non-NL EU customer WITH VAT id and a standard code with rate > 0). Purchase -> [].
- `suggestTaxCode(ctx)` — sale: NL or EU-without-VAT-id -> NL-S-21/9/0 by `rate_bp`; EU with VAT id -> NL-S-EU-G / NL-S-EU-S; else NL-S-EXP / NL-S-OOS. Purchase: NL -> NL-P-21/9/0; EU with VAT id -> NL-P-EU-G / NL-P-EU-G9 / NL-P-EU-S; non-EU services -> NL-P-NEU-S; otherwise NL-P-0. 'XI' is EU for goods only.
- `corporateTax(profitCents, legalForm)` — 19% to 200,000.00, 25.8% above; 0 unless `'bv'` and profit > 0.

## core/company.ts
- `initCompany(db, profile: CompanyProfile): void` — inserts chart + tax codes, settings `company` and `ai`, one audit row. Throws `UNKNOWN_JURISDICTION`, `INVALID_COMPANY` (currency != pack currency or unknown legal form), `COMPANY_EXISTS` (409). Plain Error if a pack tax code names a missing account.
- `getCompany(db): CompanyProfile` — throws `NO_COMPANY` (409).
- `packOf(db): JurisdictionPack`
- `createBankAccount(db, { name, iban, account_code? }): BankAccount` — base currency. No code: pack bank account, else next free numeric code (1101, ...), created in group cash. Given code: links an existing free cash account or creates it. Throws `INVALID_INPUT` (400, empty name), `INVALID_IBAN`, `IBAN_EXISTS` (409), `ACCOUNT_NOT_AVAILABLE` (409).

## core/audit.ts
- `audit(db, actor: string, action: string, entity: string, entityId: number | null, detail?: unknown): void` — detail stored as JSON. Call inside the action's tx.

## core/fx.ts
- `rateOn(db, currency, date): number` — rate_micro, latest on or before date; base currency -> 1_000_000. Throws `FX_RATE_MISSING`.
- `setRate(db, currency, date, rateMicro): void` — upsert. Throws `INVALID_FX_RATE` (bad code, base currency, bad date, non-positive or non-integer rate). No audit row.

## core/masterdata.ts (inputs are parsed with the zod schema inside; schema violations throw ZodError)
- `createContact(db, input, origin = 'user'): Contact` — normalises IBAN and VAT id. Throws `INVALID_IBAN`; for contacts in the company's country also `INVALID_VAT_ID`, `INVALID_COMPANY_NO`.
- `updateContact(db, id, patch: Partial<ContactInput> & { active?: boolean }, origin = 'user'): Contact` — same checks on the merged row; `NOT_FOUND`.
- `getContact(db, id): Contact` — `NOT_FOUND`.
- `listContacts(db, kind?: 'customer' | 'supplier'): Contact[]` — by name, inactive included; kind also returns `both`.
- `createItem(db, input, origin = 'user'): Item` — revenue account defaults to role revenue_default; stock items: cogs and inventory roles; service items keep null. Throws `SKU_EXISTS` (409), `ACCOUNT_ROLE_MISSING`.
- `updateItem(db, id, patch: Partial<ItemInput> & { active?: boolean }, origin = 'user'): Item` — `NOT_FOUND`, `SKU_EXISTS`, `ITEM_LOCKED` (409: kind or inventory account change once stock_moves exist). Never writes on_hand/stock_value.
- `getItem(db, id): Item` — `NOT_FOUND`. `listItems(db, kind?: 'stock' | 'service'): Item[]` — by sku, inactive included.
- `listAccounts(db): Account[]` (by code), `listTaxCodes(db): TaxCode[]` (pack order).

## core/ledger.ts
- `EntryLine { account_id; debit_cents; credit_cents; contact_id?; item_id?; tax_code_id?; tax_kind?; memo?; currency?; amount_fc? }`
- `EntryInput { date; description; source_type: 'manual'|'invoice'|'payment'|'bank'|'stock'|'tax_return'|'opening'|'reversal'; source_id?; origin?; reverses_id?; lines: EntryLine[] }`
- `postEntry(db, input: EntryInput): number` — entry id. Drops zero lines; own nested tx (call inside the caller's tx). No audit row. Throws `LEDGER_LINE_INVALID` (negative, non-integer, or debit and credit both > 0), `LEDGER_EMPTY`, `LEDGER_UNBALANCED`, `INVALID_DATE` (400), `PERIOD_LOCKED` (409, date <= settings.lock_date), `NOT_FOUND` (account), `ACCOUNT_INACTIVE`; trigger/constraint failures come out as DomainError (`LEDGER_*`, `CONSTRAINT`).
- `postManualEntry(db, input: JournalInput, origin = 'user'): number` — source_type 'manual', audit `journal.post`. Throws `TAX_CODE_REQUIRED` (line on an account that is some tax code's tax/rc account, without tax code), `TAX_KIND_INVALID` (code without kind or the reverse; 'tax'/'deduct' off a tax account; 'base' on one) + postEntry codes.
- `reverseEntry(db, entryId, date = today()): number` — mirror entry, source_type 'reversal', `reverses_id` set, tax tags kept, audit `journal.reverse`. Throws `NOT_FOUND`, `NOT_REVERSIBLE` (409, source_type != 'manual'), `ALREADY_REVERSED` (409) + postEntry codes.
- `accountByRole(db, role: AccountRole): Account` — throws `ACCOUNT_ROLE_MISSING` (409).
- `nextNumber(db, name: string, year?: number): number` — sequence row `name` or `name:year`, starts at 1; the caller formats it. Gapless only when called inside the posting tx.
- `verifyChain(db): { ok: boolean; entries: number; broken: number[] }` — `broken` = ids of posted entries whose number, prev_hash or hash is wrong.
- `accountBalance(db, accountId, asOf?): number` — debit-positive, posted lines, date <= asOf.
- Hash = sha256(prev_hash + JSON [entry_no, date, description, source_type, reverses_id, origin, posted_at, lines[line_no, account_id, debit, credit, currency, amount_fc, contact_id, item_id, tax_code_id, tax_kind, memo]]). `source_id` is not hashed.

## src/server/testing.ts
- `testDb(): { db, bank, customerNl, customerEu, supplierNl, supplierEu, espresso, decaf, grinder, training }` — all but `db` are ids, identical in every fixture database. Empty ledger, no stock, no lock date, today() not pinned. Details in the file header.
- `TEST_COMPANY: CompanyProfile`, `taxCodeId(db, code): number`, `accountId(db, code): number`.


# v2:14c4ee581e2b5cf62b2fdc1f6a6f18caf983f32ccd85e0d98ba51ce54e2a5278

src/web was empty (nothing survived the interrupted run); stage 1 is now complete and written from scratch.
- Shell: main.tsx, App.tsx (QueryClient, LanguageProvider, ToastProvider, BrowserRouter, CommandProvider with Ctrl+K, all 19 routes + 404), AppShell (dark collapsible sidebar with lucide icons and count badges, slim top bar with command trigger, AI pill, NL/EN switch; phone: top bar + bottom tabs Overzicht/Inbox/Facturen/Bank/Meer, Meer opens a full-screen sheet).
- index.css: Tailwind 4 `@theme static` tokens (default palette removed, so only tokens exist): surfaces, ink, nav, brand, ok/warn/danger/info (+ -soft), chart-1..8 (+ grid/axis/band/muted), radius, shadows. System font stack, no remote asset. Chart palette was run through a colour-blind validator on white: passes; series 3/4/5 are under 3:1 contrast and need labels.
- lib: api (typed fetch, ApiFailure), i18n (nl default, en, localStorage), format (money, compact, qty, percent, date, relative days, exact decimalText), meta (useMeta/useCounts), command (CommandContext), cx.
- components/ui: all requested components, one barrel import. Table choice on phones: horizontal scroll with the first column pinned (not stacked rows).
- 13 dictionaries (common + 12 areas), 25 page/tab stub files, _kitchen placeholder (lazy route).
- Verified: `npx tsc --noEmit` = 0 errors in the whole project; `npx vite build` succeeds (JS 327 kB / 103 kB gzip, CSS 28 kB); 18 tests pass, including a server-side render of every route and every component (with and without meta/counts, nl and en, no leaked text keys).
- Not verified: nothing was looked at in a browser (no server allowed in this stage).

Imports: `import { Button, Table, … } from '../../components/ui'` (one barrel); libs from `../../lib/<name>`.

### lib/api.ts
- `api.get<T>(path, query?)`, `api.post<T>(path, body?)`, `api.put<T>(path, body?)`, `api.del<T>(path)`, `api.upload<T>(path, FormData)`. `path` is relative to `/api` (`api.get<Meta>('/settings/meta')`). `query` = flat object; null/undefined/'' values are skipped. Always sends `X-Helder: 1`; JSON bodies get `Content-Type: application/json` (post/put without body send `{}`).
- `class ApiFailure extends Error { status: number; body: ApiError; get code(): string }` thrown for every non-2xx. Network failure: status 0, code `NETWORK`. Non-JSON error body: code `HTTP_<status>`.
- `errorMessage(e: unknown): L10n` — the bilingual text of an ApiFailure, else a generic one. Use `tl(errorMessage(e))`.

### lib/i18n.tsx
- `useI18n(): { lang: 'nl'|'en'; setLang(lang); t(key, vars?): string; tl(text: L10n|null|undefined): string }`.
- `t('<area>.<key>', { name })` — area = file name in src/web/i18n (common, overview, inbox, sales, purchases, inventory, bank, forecast, books, tax, contacts, settings, command); `{name}` placeholders. Missing key falls back to nl, then renders the key itself. Keys are plain strings (not type-checked).
- Each i18n file: `export default { nl: {...}, en: {...} } satisfies Dict` (flat keys, same keys in both — a test enforces it). Add keys only to your own area file.
- common.ts already has: save, cancel, close, back, retry, undo, add, edit, delete, search, all, approve, check, link, choose, empty, status.draft/sent/overdue/paid, receivable, payable, certainty.*, why, nav.*.
- `translate(lang, key, vars?)` pure version; types `Lang`, `Dict`, `Vars`, `I18n`; `LanguageProvider` (already mounted). Language persists in localStorage `helder.lang`.

### lib/format.ts
- `useFmt()` → `{ money(cents, currency?), moneyCompact(cents, currency?), qty(milli), percent(bp, digits=0), date(iso|null, 'short'|'long'='short'), relDays(iso) }`, bound to the language, the company base currency (EUR until meta loads) and Meta.today (machine date until meta loads).
- Pure: `money(cents, lang, currency='EUR')`, `moneyCompact(...)`, `qty(milli, lang)`, `percent(bp, lang, digits=0)`, `date(iso, lang, style)` (null → "—", accepts timestamps), `relDays(iso, today, lang)` ("vandaag", "over 5 dagen", "3 dagen geleden"), `decimalText(n, digits, lang)` (exact, ungrouped: "1234,56"), `qtyText(milli, lang)` ("1,5"), `LOCALE` (nl-NL / en-GB).

### lib/meta.ts
- `useMeta()`: `UseQueryResult<Meta, ApiFailure>`, query key `['meta']`, never stale (invalidate it after changing settings).
- `useCounts()`: `UseQueryResult<Counts, ApiFailure>`, key `['counts']`, refetch every 30 s (invalidate it after any mutation that changes a queue).
- QueryClient default: no retry on an error answer; up to 2 retries only when the server is unreachable.

### lib/command.ts + palette registration
- `useCommand().open()` opens the palette (Ctrl+K / Cmd+K does the same).
- Stage 2 registers the palette by creating `src/web/features/command/index.tsx` with a default export of type `CommandPalette = ComponentType<{ open: boolean; onClose: () => void }>`. App.tsx picks it up through `import.meta.glob`; no edit to App.tsx needed. It renders inside the router and all providers.
- `lib/cx.ts`: `cx(...classes)` joins truthy class names.

### components/ui
- `Button` — native button props + `variant?: 'primary'|'secondary'|'ghost'|'danger'` (secondary), `size?: 'sm'|'md'`, `icon?: LucideIcon`, `loading?`, `wrap?` (long label may wrap). `type` defaults to button.
- `IconButton` — `icon`, `label` (aria-label + tooltip), `size?`, native props.
- `Card` — `title?`, `action?` (right of title), `flush?` (no padding, for tables), `className?`, `children`.
- `Badge` — `tone?: 'neutral'|'ok'|'warn'|'danger'|'info'|'brand'`, `icon?`, `title?`, `children`. This is also the reason chip.
- `CertaintyBadge` — `level: 'zeker'|'controleer'|'onzeker'` (type `Certainty`). `AutoBadge` — no props.
- `Table<T>` — `columns: Column<T>[]`, `rows: T[]`, `rowKey(row)`, `onRowClick?(row)`, `csvName?` (shows CSV button; file name without .csv), `maxHeight?` (default '70dvh', 'none' to let the page scroll), `empty?`.
  `Column<T>`: `key`, `header`, `value?(row): string|number|null` (enables sorting + CSV), `format?: 'money'|'qty'|'percent'|'date'` (cents / thousandths / bp / ISO; default cell + right-aligned tabular figures + CSV scaling), `cell?(row): ReactNode`, `align?`, `className?`.
  Sorting: click a header (asc/desc), empty values last. Sticky header. Phone: sideways scroll, first column pinned — put the identifying column first. Buttons inside a clickable row must call `e.stopPropagation()`.
  CSV: nl = `;` + decimal comma, en = `,` + point; BOM; formula-injection guard on text. Also exported: `toCsv(columns, rows, lang)`, `downloadCsv(name, csv)`.
- `Tabs` — `tabs: { id; label; count? }[]`, `active: string`, `onChange(id)`. Controlled; see pages/purchases/index.tsx for the `?tab=` pattern.
- `Dialog` — `open`, `onClose` (Esc, close button, backdrop), `title`, `children` (mounted only while open), `footer?`, `size?: 'sm'|'md'|'lg'`.
- `Drawer` — same props, `wide?` (48rem instead of 30rem). Right panel on desktop, full-screen sheet on phone.
- `Field` — `label`, `hint?`, `error?` (replaces hint), `required?`, `className?`, `children` (exactly one control; wraps it in a label).
- `TextInput` — native input props. `inputClass` — the shared control style (use for a textarea). Set `aria-invalid` for the error border.
- `Select<V extends string|number>` — `options: { value: V; label; disabled? }[]`, `value: V|null`, `onChange(value: V)`, `placeholder?` ("Kies…"), native select props. For an optional choice add an explicit "none" option.
- `MoneyInput` — `value: number|null` (cents), `onChange(cents|null)`, `currency?` ('EUR'), native input props. Parses with parseAmount; null = empty or invalid (invalid text sets aria-invalid itself).
- `QtyInput` — `value: number|null` (thousandths), `onChange`, `unit?` (suffix).
- `DateInput` — `value: string|null` (ISO), `onChange(iso|null)`.
- `Toggle` — `checked`, `onChange(checked)`, `label`, `hint?`, `disabled?`.
- `Segmented<V extends string>` — `options: { value: V; label; count? }[]`, `value`, `onChange(value)`, `label?` (aria).
- `EmptyState` — `icon?`, `title`, `text?`, `action?`. `Skeleton` — `className?` (size it: "h-24 w-full"). `ErrorState` — `error: unknown`, `onRetry?`.
- `useToast()` → `toast(message: string, { tone?: 'ok'|'danger'|'info', undo?: () => void })`. 5 s, 8 s with undo, max 3 shown.
- `WhyPopover` — `formula: string`, `terms: { label; value: string; op?: '+'|'−'|'×'|'÷'|'=' }[]` ('=' = outcome row), `note?`, `children?` (e.g. drill link), `label?` ("Waarom?"). Phrasing content only, so it may sit in a p, heading or td.
- `ConfirmStep` — `summary: ReactNode`, `issues?: { severity: 'error'|'warning'; text: L10n; code? }[]` (type `Issue`), `confirmLabel: string`, `onConfirm()`, `onCancel?()`, `busy?`, `error?: unknown`. Errors disable the button; warnings need the tick; the tick resets when the set of warnings changes.
- `KpiTile` — `label`, `value: ReactNode`, `delta?: { bp: number; goodWhen?: 'up'|'down'; label? }`, `sparkline?: ReactNode` (96×36 box), `to?: string` (whole tile is a link), `children?` (extra bottom row that stays clickable, e.g. a WhyPopover).
- `PageHeader` — `title: string`, `subtitle?`, `back?: string` (route; shows "Terug"), `actions?`, `children?` (tabs/filters). Sets document.title.
- `DropZone` — `onFiles(files: File[])`, `accept?`, `multiple?` (true), `busy?`, `title?`, `hint?`.

### Shell and routes
- `AppShell` (components/layout) renders pages in an Outlet; pages need no wrapper and get full width (padding 12 px phone / 24 px desktop).
- `AppRoutes` (exported from App.tsx) = all routes; `App` default export adds the providers.
- Nav badges: Inbox = counts.proposals, Facturen = overdue_receivables, Voorraad = reorder, Bank = bank_open.
- Design tokens (Tailwind classes): bg-canvas / surface / sunken, border-line / line-strong, text-ink / ink-2 / ink-3, brand / brand-hover / brand-soft / on-brand, ok / warn / danger / info (+ `-soft`), nav*, rounded-sm/md/lg/xl, shadow-xs/sm/md/lg. Charts: `var(--color-chart-1)` … `-8` in fixed order, plus `--color-chart-grid`, `-axis`, `-band`, `-muted`. The default Tailwind palette is removed: `bg-red-500` etc. produce nothing.
- lucide-react is 1.x: names changed (CircleExclamationPoint, TriangleExclamationPoint, CircleQuestionMark, Trash; no CircleAlert / TriangleAlert / CircleHelp / Trash2).


# v2:2f8a64f7dc33f9148cd71e609643281f196c57e33f2f31464ad2c916856cef34

Forecast engine stage 1 is complete in src/shared/forecast (pure TS, imports only ../dates, ../errors, ../money; no Node/DOM APIs). tsc --noEmit is clean for the whole project (0 errors) and all 41 tests in the folder pass.
- stats.ts (kept from the interrupted run, now tested): sum, mean, quantile, median, mad, modifiedZ, linearTrend (Theil-Sen), wape, mase, rmsse, t90.
- series.ts (kept, two fixes): forecastMonthly picks the research default for the history length (none / mean <6 / SES 6-8 / SES x damped growth 9-11 / x seasonal shape from 12, half-shrunk until 24) and falls back to plain SES when that predicted the past better in a rolling 1-step backtest. Outlier damping at median +/- 5.19 MAD; added: a peak that repeats 12 months apart is kept as season; horizon is floored/sanitised. Bands from backtest errors (sigma clamped 0.08-0.60, t-multiplier), widening with horizon; never negative; integers out.
- cash.ts (new): buildCashForecast generates one list of dated cash events (open AR/AP, recurring costs, tax payments, projected sales/purchases/other costs spread over working days with DSO/DPO lag, projected VAT per period, lever effects) and buckets it into 13 ISO weeks and 12 months, so both views reconcile. Three runs (expected/low/high revenue path) give the band as an envelope. Returns runwayMonths, minBalance, zeroDate, backtest, explain (runway, minBalance, drivers as Formula).
- Levers (9 fields, 7 levers) are an overlay; input is never mutated (tested with a deep-frozen input); neutral levers equal the base exactly.
- scenarios.ts: SCENARIOS basis/groei/tegenwind and compareScenarios with deltas vs base. index.ts re-exports everything with a header comment.
- Measured: about 1.3 ms per buildCashForecast on this machine (after replacing per-event date arithmetic with day indices).
- Property tests were mutation-checked: removing the band envelope and breaking the delay ordering each made the matching property test fail.

Import from `src/shared/forecast` (index.ts re-exports all of the below). All money is integer cents.

### stats.ts (never NaN: empty list -> 0, undefined statistic -> null)
- `sum(xs)`, `mean(xs)`, `median(xs)`, `quantile(xs, p)` (linear interpolation, p clamped 0..1), `mad(xs)` (unscaled)
- `modifiedZ(x, xs): number | null` — 0.6745 (x - median) / MAD; null when MAD = 0
- `linearTrend(ys): { slope, intercept, signShare }` — Theil-Sen over x = 0..n-1
- `wape(actual, forecast): number | null`, `mase(actual, forecast, insample): number | null`, `rmsse(actual, forecast, insample): number | null`
- `t90(df): number` — one-sided 0.90 Student-t quantile (80% interval multiplier)

### series.ts
- `forecastMonthly(history: number[], horizon: number, opts?: { keepOutliers?: boolean }): MonthlyForecast`
  - history = complete months, oldest first. Never throws; non-finite values count as 0; horizon floored, <= 0 gives empty arrays.
  - `MonthlyForecast { method: 'none'|'mean'|'ses'|'ses_trend'|'seasonal'; forecast: number[]; lower: number[]; upper: number[]; lowPath: number[]; highPath: number[]; backtest: { wape: number | null; n: number }; sigma: number; damped: number[] }`
  - forecast/lower/upper are whole numbers >= 0, lower <= forecast <= upper (80% band per month). lowPath/highPath are the paths whose running totals bound cumulative revenue (feed these into cash). wape is a fraction (0.12 = 12%). damped = indices of history months clamped as one-off.
- `cumulativeSpread(h): number` — SES cumulative-sum spread, cumulativeSpread(12) = 9.86

### explain.ts
- `Unit = 'cents'|'bp'|'days'|'months'|'count'|'milli'|'milli_per_day'|'factor'`
- `Term { key; label: L10n; value: number; unit: Unit }`, `Formula { key; title: L10n; expression: string; terms: Term[]; result: Term; date?: ISODate }`
- `term(key, nl, en, value, unit): Term`

### cash.ts — input
- `MonthFigures { revenue_cents; cost_of_sales_cents; operating_costs_cents }` (net of VAT)
- `OpenItem { contact: string; amount_cents (open gross, >= 0); due_date; expected_date }` — expected_date = due + usual lateness, computed by the caller; past dates become today + 7
- `RecurringInterval = 'weekly'|'biweekly'|'fourweekly'|'monthly'|'quarterly'|'halfyearly'|'yearly'`
- `RecurringCost { contact: string | null; amount_cents (gross); next_date; interval }` — an occurrence is skipped when an open payable with the same contact string is due within 10 days (3 for weekly rhythms)
- `TaxPayment { date; amount_cents (+ pay, - refund); certainty: 'known'|'estimated' }` — tax on everything already booked; the engine adds VAT on forecast flows itself
- `CashParams { dso_days; dpo_days; vat_on_sales_bp; vat_on_costs_bp; vat_period_months: 1|3|12; gross_margin_bp; largest_customer_share_bp; receivables_late_days?; receivables_early_days? }`
- `CashForecastInput { today; opening_cash_cents; history: MonthFigures[]; month_to_date: MonthFigures; receivables: OpenItem[]; payables: OpenItem[]; recurring: RecurringCost[]; taxes: TaxPayment[]; params: CashParams }`
  - history: complete months, oldest first, no gaps, last = month before today's month (may be empty). month_to_date: what is booked in the current month (subtracted from that month's forecast).

### cash.ts — levers
- `Levers { revenue_growth_bp; price_change_bp; customer_delay_days; supplier_delay_days; hire_monthly_cents; hire_start_month; investment_cents; investment_month; lose_largest_customer: boolean }`
- `NEUTRAL_LEVERS: Levers` (all 0 / false)
- `LEVER_RANGES: Record<numeric lever, { min; max; step }>` — growth -5000..5000 bp, price -1000..2000 bp, customer delay -15..60 d, supplier delay -15..30 d, hire 0..5,000,000 cents/month, start/investment month 0..11 (0 = this month), investment 0..100,000,000 cents
- `LEVER_LABELS: Record<keyof Levers, L10n>`

### cash.ts — result
- `buildCashForecast(input: CashForecastInput, levers?: Partial<Levers>): CashForecast`
  - Missing lever keys are neutral. Does not mutate input. Throws `DomainError` `FORECAST_INPUT` (422: invalid date, non-integer/non-finite/out-of-range number, unknown interval or VAT period) or `FORECAST_LEVER` (422: lever not a whole number inside LEVER_RANGES, or non-boolean toggle).
- `CashForecast { weeks: CashBucket[13]; months: CashBucket[12]; runwayMonths: number | null; minBalance: { cents; date }; zeroDate: ISODate | null; backtest: { method; wape: number | null; n }; explain: { runway: Formula; minBalance: Formula; drivers: Formula } }`
  - weeks[0] = today..Sunday then 12 full ISO weeks; months[0] = today..month end then 11 full months. runwayMonths = days to zeroDate / 30.44, one decimal; null = no shortfall in the 12 months. zeroDate = first day the end-of-day balance is < 0. backtest is that of the revenue series.
  - explain.runway = balance formula (opening + inflows - outflows) on zeroDate, or on the last day when there is no shortfall; explain.minBalance = same on minBalance.date; explain.drivers = closing balance from opening and every non-zero category over 12 months, largest first.
- `CashBucket { label ('YYYY-Www' | 'YYYY-MM'); from; to; inflows: Record<InflowCategory, Split>; outflows: Record<OutflowCategory, Split>; inflow_cents; outflow_cents; closing_cents; lower_cents; upper_cents }` — closing[n] = closing[n-1] + inflow - outflow, starting from opening_cash_cents; lower <= closing <= upper
- `Split { known_cents; projected_cents }` — known = open items, recurring costs, known taxes; projected = forecast flows, estimated/forecast tax, lever effects
- `INFLOWS = ['receivables','sales','tax_refund']`, `OUTFLOWS = ['payables','cost_of_sales','operating_costs','tax','hire','investment']`, types `InflowCategory`, `OutflowCategory`, `CATEGORY_LABELS: Record<category, L10n>`

### scenarios.ts
- `Scenario { key: string; label: L10n; levers: Levers }`
- `SCENARIOS: Scenario[]` — basis (neutral), groei (+15% volume, hire 450,000 cents/month from month 1), tegenwind (-15% volume, customers 14 days later)
- `compareScenarios(input: CashForecastInput, list: Scenario[] = SCENARIOS): ScenarioResult[]` — throws what buildCashForecast throws
- `ScenarioResult extends Scenario { runwayMonths: number | null; minBalance: { cents; date }; zeroDate: ISODate | null; delta: { minBalance_cents: number; zeroDate_days: number | null } }` — delta = scenario minus the neutral-lever forecast; zeroDate_days is null when either side has no shortfall


# v2:2995e9350cc6d5447709ee9577ac618665a55d86d032554634129013a35aa00a

Kernel stage 2 is written from scratch (the three owned files did not exist) and passes: 40 tests in 3 files; `npx tsc --noEmit` exits 0 with no errors anywhere; full suite 22 files, 256 passed, 1 skipped.
- inventory.ts (104 lines): `stockPlan` values the movements of one posting before its entry exists (running balance per item), receipts at own cost, issues at moving average with exact depletion, INSUFFICIENT_STOCK; `adjustStock` against role stock_adjustment; `stockMoves`.
- documents.ts (332 lines): computeTotals (tax per code on the summed base), create/update/delete drafts, getInvoice, listInvoices (all 8 filters), invoiceIssues, postInvoice (numbering, base conversion, entry exactly per the 4.2 table, stock moves, linked PO -> received), creditInvoice (full credit at the original rate + set-off).
- payments.ts (105 lines): recordPayment (reconciled manual bank line + entry + payment row), pro-rata carrying amount with the closing payment taking the remainder, realised FX to role fx_result, credit-note set-off without ledger effect, and `planSettlement` / `writePayment` / `debit` for the bank module (proved by a test that settles two invoices in one bank entry).
- Every test case named in the task is covered to the cent, plus a seeded fuzz (150 random documents, payments, credit notes, refunds in EUR and USD) asserting AR/AP = open items after every document.
- No contract file was changed (schema.sql and shared/types.ts untouched).
- Not done: no independent review of this money-touching code (no reviewer agent available to me; nothing was committed). Three behaviours go beyond the letter of ARCHITECTURE 4.2-4.4 and need a doc update (see contract_changes).

All functions take `db` first and run in their own `tx()` (nesting is fine). Inputs are parsed with the zod schema inside (schema violations throw ZodError). `origin` defaults to `'user'`.

## core/documents.ts
- `ResolvedLine = Omit<InvoiceLine, 'id' | 'invoice_id'>`; `Totals { lines: ResolvedLine[]; taxLines: TaxLine[]; net_fc; tax_fc; gross_fc }`
- `InvoiceRef { id; number: string; issue_date }`
- `InvoiceDetail { invoice: Invoice; lines: (InvoiceLine & { sku: string | null; unit: Item['unit'] | null })[]; taxLines: TaxLine[]; payments: Payment[]; contact: Contact; open_fc: number; credit_of: InvoiceRef | null; credit_notes: InvoiceRef[] }` — `open_fc = gross_fc - paid_fc` (negative on an unsettled credit note).
- `InvoiceFilter { kind?; status?; open?: boolean; overdue?: boolean; contact_id?; text?; from?; to? }`; `InvoiceListRow = Invoice & { contact_name: string; open_fc: number }`
- `computeTotals(db, input: InvoiceInput): Totals` — writes nothing. Line net = `lineNet`; tax per tax code = `taxOn(sum of nets, rate)` for `standard`, else 0. Account: sale -> line.account_id ?? item.revenue_account_id ?? role revenue_default; purchase of a stock item -> ALWAYS item.inventory_account_id (a given account_id is ignored); other purchase -> line.account_id ?? contact.default_account_id ?? role expense_default. Throws `NOT_FOUND` (contact, item, tax code), `TAX_CODE_MISMATCH` (tax code direction != kind), `ACCOUNT_ROLE_MISSING`.
- `createInvoice(db, input, origin?): InvoiceDetail` — draft. Defaults: currency = contact currency, due_date = issue_date + payment terms, fx = `rateOn(currency, issue_date)`; base currency is always stored with rate 1_000_000. Audit `invoice.create`. Throws computeTotals' codes, `INVALID_DUE_DATE`, `DUPLICATE_SUPPLIER_REF` (409, purchase external_ref already used for that supplier), `FX_RATE_MISSING`.
- `updateInvoice(db, id, input, origin?): InvoiceDetail` — replaces a draft completely (header + lines). Throws `NOT_FOUND`, `DOCUMENT_IMMUTABLE` (409, posted) + createInvoice's codes.
- `deleteInvoice(db, id, origin?): void` — drafts only. `NOT_FOUND`, `DOCUMENT_IMMUTABLE`.
- `getInvoice(db, id): InvoiceDetail` — `NOT_FOUND`.
- `listInvoices(db, filter = {}): InvoiceListRow[]` — newest first (issue_date DESC, id DESC), filters ANDed. `open` = posted and gross_fc <> paid_fc; `overdue` = posted, gross_fc > paid_fc, due_date < today() (sales and bills alike; combine with `kind`); `text` = LIKE on number, external_ref, contact name; `from`/`to` on issue_date, inclusive.
- `invoiceIssues(db, id): InvoiceIssue[]` — the pack's rules for this document (works on drafts and posted).
- `postInvoice(db, id, origin?): InvoiceDetail` — number `2026-0001` (sequence `sale:YYYY`) / `INK-2026-0001` (`purchase:YYYY`), year of issue_date; entry dated issue_date, `source_type 'invoice'`, `source_id` = invoice id, description `<number> <contact name>`; stock moves; `purchase_orders.status = 'received'` for a linked PO that is not cancelled; audit `invoice.post`. Throws `NOT_FOUND`, `DOCUMENT_IMMUTABLE` (already posted), THE CODE OF THE FIRST BLOCKING PACK ISSUE (e.g. `CUSTOMER_VAT_ID_REQUIRED`, `SELLER_INCOMPLETE`; status 422, `details` = all issues), `INSUFFICIENT_STOCK` (409), `STOCK_RETURN_NEEDS_INVOICE` (negative stock line on a sale that is not a credit note), + postEntry's codes (`PERIOD_LOCKED`, ...). A failed post leaves the draft, the sequence, the ledger and the stock untouched.
- `creditInvoice(db, id, date = today(), origin?): InvoiceDetail` — returns the posted credit note (`credit_of_id` set, negated quantities, the ORIGINAL's fx rate, next number of the same sequence), set off against the original's open amount. Audit `invoice.credit` (one row). Throws `NOT_FOUND`, `NOT_CREDITABLE` (409: draft or itself a credit note), `ALREADY_CREDITED` (409) + postInvoice's codes (a credited bill needs its goods on hand: `INSUFFICIENT_STOCK`).
- Entry layout (what stage 4 reads): line 1 AR/AP (contact, `currency`/`amount_fc` when foreign); one line per invoice line on its account (contact, item, tax_code, `'base'`, memo = line description); per tax code: standard -> tax_account (`'tax'` sale / `'deduct'` purchase); purchase reverse charge -> Dr tax_account `'deduct'` / Cr rc_account `'tax'`; then per stock line: sale -> cogs/inventory pair; purchase credit -> inventory/price_variance pair (item_id set, no tax tags).

## core/inventory.ts
- `stockPlan(db)` -> `{ receive(itemId, qtyMilli, valueCents, reason, invoiceLineId?): void; issue(itemId, qtyMilli, reason, invoiceLineId?): number; write(date, entryId): void }` — quantities and values positive. `issue` returns the value leaving at the moving average (`qty == on_hand ? value : mulDiv(qty, value, on_hand)`) and throws `INSUFFICIENT_STOCK` (409, details `{ item_id, on_hand_milli, needed_milli }`); both throw `NOT_STOCK_ITEM` / `NOT_FOUND`. Nothing is written until `write()`, which must run in the same tx after the entry is posted.
- `adjustStock(db, input: StockAdjustmentInput, origin?): Item` — returns the item with its new stock. Increase at `unit_cost_cents`, else at the current average; decrease at the average. Entry `source_type 'stock'`, `source_id` = item id, inventory account against role stock_adjustment; move reason `'adjustment'`; audit `stock.adjust`. Throws `NOT_FOUND`, `NOT_STOCK_ITEM`, `UNIT_COST_REQUIRED` (increase without cost while nothing is on hand), `INSUFFICIENT_STOCK`, + postEntry's codes (`LEDGER_EMPTY` when the movement is worth 0.00).
- `stockMoves(db, itemId): StockMove[]` — in insertion order (id).

## core/payments.ts
- `debit(account_id, cents, rest?): EntryLine` — signed amount: positive = debit line, negative = credit line.
- `Settlement { invoice: Invoice; amount_fc; carrying_cents; bank_cents; lines: EntryLine[] }` — `amount_fc` and `carrying_cents` signed like the invoice gross; `bank_cents` + = money in, - = money out; `lines` = AR/AP line (contact, fc amount when foreign) and, when cash != carrying amount, the fx_result line. The caller adds `debit(bankLedgerAccountId, bank_cents)`.
- `planSettlement(db, invoiceId, amountFc, cashCents?): Settlement` — writes nothing. `amountFc` in invoice currency with the sign of the invoice gross (negative for a credit note); `cashCents` = base money that moved, SAME SIGN as amountFc, default converted at the invoice rate; for a base-currency invoice it must equal amountFc. Carrying amount = `mulDiv(amountFc, gross_cents, gross_fc)`, or `gross_cents - sum(payments.amount_cents)` when this settlement closes the invoice. Throws `NOT_FOUND`, `PAYMENT_GUARD` (409, not posted), `OVERPAYMENT` (more than open, wrong sign, or nothing open; details `{ open_fc }`), `PAYMENT_AMOUNT_INVALID`.
- `writePayment(db, s: Settlement, date, bankTxId, entryId): number` — inserts the `method 'bank'` payment row (the trigger updates `paid_fc`); returns the payment id. Call in the same tx after the entry and the bank line exist.
- Bank module recipe: for each invoice allocation `s = planSettlement(db, id, sign * amount_fc, sign * amount_cents)` with `sign = Math.sign(gross_fc)`; check `sum(s.bank_cents)` + account allocations == bank amount (this also enforces direction); one `postEntry` with the bank line + all `s.lines`; set the bank line reconciled; `writePayment` per plan. Plan and write one settlement per invoice per entry: a second plan for the same invoice made before the first is written does not see it (merge or reject duplicates).
- `recordPayment(db, input: PaymentInput, origin?): Payment` — entry `source_type 'payment'`, `source_id` = payment id (linked after posting), description `Betaling / payment <number> <contact>`; bank line `manual = 1`, `status 'reconciled'`, amount = bank_cents, counterparty = contact name/IBAN, description = invoice number; audit `payment.record`. A refund of a credit note = negative `amount_fc`. Throws planSettlement's codes, `NOT_FOUND` (bank account), + postEntry's codes.
- `setOff(db, invoiceId, creditNoteId, date): void` — two `method 'credit_note'` rows (`journal_entry_id` NULL): `+open` on the invoice with its remaining carrying amount, the exact mirror on the credit note; no entry. Used by creditInvoice.


# v2:cfe815df73ccf79eb0f2b64431502a050f05e1589b0699f3ac1defdc7390f24e

Forecast engine stage 2 is complete in src/shared/forecast (pure TS; imports only ../dates, ../errors, ../money and sibling forecast files; no Node/DOM APIs). `npx tsc --noEmit` reports 0 errors for the whole project and all 99 tests in the folder pass (41 from stage 1, 58 new).
- demand.ts: forecastDemand classifies an item by ADI/CV2 (smooth, erratic, intermittent, lumpy), picks the class default (SES 0.2 / SES 0.1 / SBA) and lets a challenger (other SES alphas, MA(4), MA(13), TSB) win only when it beats the default by 5% RMSE in a rolling 1-step backtest over the last 13 periods. Under 13 weeks (6 months) or under 4 sales: mean of all, confidence low. One-off orders are clamped to a fence and listed in `outliers`; `keepOutliers` switches that off.
- replenishment returns safety stock, reorder point, suggested and "comfortable" quantity (28 and 56 days of cover, rounded up to a multiple of the minimum order quantity), days of cover, stockout date (open orders arriving on their dates), order-by date, a 7-day alert flag, and four filled-in Formula objects. stockStatus is the dead/slow rule.
- recurring.ts: detectRecurring groups by key and sign, sums same-day amounts, and returns cadence, expected amount, next date, regularity, active flag and confidence per the research tolerances. Cadence names equal cash.ts RecurringInterval, so a series maps straight onto RecurringCost.
- anomaly.ts: seven detectors (unusual amount, duplicate invoice, unit-price increase, recurring-cost step, margin shift, slow-payer drift, missing recurring bill) plus materiality(); every finding has a `kind` and the numbers behind it.
- Mutation check: 10 deliberate breaks (MOQ rounding, reorder-point formula, arrival handling, the 5% challenger rule, price threshold, duplicate tier, materiality floor, missing-bill window, recurring spread and regularity gates) each made at least one test fail; files were restored byte-identical afterwards.
- A defect found and fixed during testing: a lasting level shift was being reported as a row of one-off orders; outliers are now only excluded when at most a tenth of the sales is above the fence.
- Deviation from the task text: replenishment takes `on_order: { date, qty_milli }[]` instead of `on_order_milli`, because the research's stockout simulation needs arrival dates.
- Skipped: ABC service-level classing, shared-IBAN check, per product/customer margin variant, "probably yearly" proposals, fatigue control. Not checked: anything against the seed company, a real ledger, a route or a browser.

Import from `src/shared/forecast` (index.ts re-exports everything). Quantities are thousandths (`_milli`), money integer cents, rates basis points. Malformed input throws `DomainError('FORECAST_INPUT', {nl,en}, 422)` unless stated otherwise.

### demand.ts
- `forecastDemand(history: { period: string; qty_milli: number }[], opts?: { bucket?: 'week' | 'month'; keepOutliers?: boolean }): DemandForecast`
  - history = consecutive periods, oldest first, one row per period (0 when nothing sold). Default bucket 'week'. Never throws: negative / non-finite quantity counts as 0, above 1e12 as 1e12. Periods before the first sale are ignored.
- `DemandForecast { class: 'none'|'smooth'|'erratic'|'intermittent'|'lumpy'; method: 'none'|'mean'|'ses_10'|'ses_20'|'ses_30'|'ma_4'|'ma_13'|'sba'|'tsb'; confidence: 'low'|'normal'; per_period_milli; daily_milli; daily_sd_milli; adi: number|null; cv2: number|null; backtest: { rmsse: number|null; n }; outliers: { period; qty_milli; used_milli }[]; series: number[]; period_days }`
  - per_period_milli / daily_milli / daily_sd_milli are whole numbers >= 0; the forecast is flat. `confidence` is 'low' exactly when method is 'mean' or 'none' (under 13 weeks / 6 months of history, or under 4 periods with a sale).
  - `outliers` = periods counted as `used_milli` instead of `qty_milli` (one-off orders); empty with `keepOutliers`. `series` = the quantities fitted on. `period_days` = 7 or 30.44.
- `replenishment(input: ReplenishmentInput): Replenishment`
- `ReplenishmentInput { today: ISODate; on_hand_milli; on_order: { date: ISODate | null; qty_milli }[]; demand: Pick<DemandForecast, 'class'|'daily_milli'|'daily_sd_milli'|'series'|'period_days'>; lead_time_days; lead_time_sd_days?; min_order_qty_milli; service_level_bp: 9000|9500|9800|9900 }`
  - `demand` accepts the forecastDemand result as is. on_order date null = a full lead time from today; a past date = today. lead_time_sd_days defaults to 20% of the lead time. Limits: quantities whole, 0..1e12; lead time whole, 0..365; minimum order quantity >= 1.
- `Replenishment { safety_stock_milli; reorder_point_milli; suggested_qty_milli; comfortable_qty_milli; days_of_cover: number|null; stockout_date: ISODate|null; order_by_date: ISODate|null; alert: boolean; explain: { safety_stock: Formula; reorder_point: Formula; suggested: Formula; comfortable: Formula } }`
  - safety stock = z x sqrt(lead x sd^2 + demand^2 x lead_sd^2); reorder point = demand x lead + safety stock; for intermittent/lumpy items never below the service-level percentile of the history's lead-time-long sums.
  - suggested/comfortable = 0 while on hand + on order is above the reorder point; otherwise reorder point + 28 / 56 days of demand minus position, rounded up to a multiple of min_order_qty_milli.
  - days_of_cover = floor(on hand / daily demand), null without demand. stockout_date = first day stock reaches 0 with open orders arriving on their dates; null without demand or beyond 730 days. order_by_date = stockout minus lead time, never before today. alert = order_by_date within 7 days.
  - explain.suggested / explain.comfortable hold the order formula, or (when no order is needed) the formula `on_hand + on_order - reorder_point` with result key 'headroom'. Term units: 'milli', 'milli_per_day', 'days', 'factor'.
- `stockStatus(i: { today; on_hand_milli; first_receipt_date: ISODate; last_sale_date: ISODate | null; days_of_cover: number | null }): { status: 'dead'|'slow'|'ok'; days_since_sale: number|null; days_since_receipt: number }`
  - dead = in stock, first receipt and last sale both more than 180 days ago (never sold counts from first receipt). slow = same with 90 days, or days_of_cover > 180. Nothing on hand = ok.
- `SERVICE_Z` (9000: 1.28, 9500: 1.645, 9800: 2.05, 9900: 2.33), `type ServiceLevelBp`, `COVER_DAYS = 28`, `COMFORT_COVER_DAYS = 56`

### recurring.ts
- `detectRecurring(transactions: { date: ISODate; amount_cents: number; key: string }[], today: ISODate): RecurringSeries[]`
  - `key` = what makes amounts the same kind of thing (supplier or IBAN + ledger account; wage accounts for payroll). Positive and negative amounts under one key are separate series; amounts on one day are summed into one occurrence; zero amounts are ignored. Needs 3 occurrences. Pass the last 13 months; a longer window also finds half-yearly and yearly items. Output order = first appearance in the input.
- `RecurringSeries { key; cadence: RecurringInterval; n; amount_cents; fixed: boolean; regularity: number; last_date; next_date; active: boolean; confidence: 'high'|'medium'; amounts_cents: number[] }`
  - cadence is one of weekly, biweekly, fourweekly, monthly, quarterly, halfyearly, yearly (the cash.ts RecurringInterval). amount_cents = median of the last three occurrences, input sign. fixed = amount spread up to 5% (series with more than 30% are not returned). regularity = share of gaps fitting the rhythm, 0.75..1.
  - next_date = the occurrence after last_date; it is in the past when that one is overdue. Monthly and longer: usual day of the month, clamped to month end, weekend moved to Monday. active = last occurrence at most 1.5 periods before today. confidence high = fixed, regularity >= 0.9 and n >= 6 (quarterly and longer: 4).
  - To feed cash.ts: `{ contact, amount_cents: Math.abs(s.amount_cents), next_date: s.next_date, interval: s.cadence }` for active series.
- `CADENCES: Record<RecurringInterval, { days; tolerance; months }>`

### anomaly.ts
- `type Id = string | number`; `type Finding` = union of the finding types below, discriminated by `kind`
- `materiality(avg_monthly_revenue_cents: number): number` — max(25,000 cents, 0.5% of the argument); never throws.
- `Bill { id: Id; supplier: Id; date: ISODate; number: string; gross_cents: number; recurring?: boolean }`
- `unusualAmounts(bills: Bill[], materiality_cents: number): AmountFinding[]`
  - Each bill is tested against the same supplier's earlier bills (at least 8): modified z-score on log amounts beyond 3.5 (or, when the earlier bills are all but identical, a difference over 20%) AND a difference of at least materiality_cents. Credit notes (gross <= 0) are skipped. Returns findings for all dates; filter on `date` for recent ones.
  - `AmountFinding { kind: 'unusual_amount'; id; supplier; date; amount_cents; usual_cents; difference_cents; z: number|null; n }`
- `duplicateInvoices(bills: Bill[]): DuplicateFinding[]`
  - One finding per suspect bill, pointing at its strongest earlier match of the same supplier. block = same number after clean-up (case, punctuation, leading zeros); high = same gross within 7 days and number edit distance <= 2; medium = same gross within 30 days, skipped when either bill has `recurring: true`.
  - `DuplicateFinding { kind: 'duplicate_invoice'; tier: 'block'|'high'|'medium'; id; duplicate_of; supplier; gross_cents; days_apart; number_distance }`
- `PurchaseLine { supplier: Id; item: Id; date: ISODate; unit_price_cents: number; qty_milli: number }` (net unit price after discount, base currency)
- `priceIncreases(lines: PurchaseLine[]): PriceFinding[]`
  - Per supplier + item: latest purchase against the median of the previous 1..5; increase >= max(5%, 3 x 1.4826 x MAD / median) AND increase x quantity bought in the last 365 days >= 25,000 cents. Lines with quantity <= 0 are ignored.
  - `PriceFinding { kind: 'price_increase'; supplier; item; date; unit_price_cents; usual_price_cents; increase_bp; threshold_bp; yearly_qty_milli; impact_cents; n }`
- `recurringIncrease(series: RecurringSeries): StepFinding | null`
  - Last two amounts against the median of the (up to 5) before them: both more than 5% higher, or the last more than 15% higher. Never throws.
  - `StepFinding { kind: 'recurring_increase'; key; usual_cents; amount_cents; increase_bp; periods: 1 | 2 }` (amounts as absolute values)
- `marginShift(months: { revenue_cents: number; cost_cents: number }[]): MarginFinding | null`
  - Closed months, oldest first; the last one against the three before it (revenue-weighted). Fires at a shift of 300 bp or more when the month's revenue is at least half the average of those three. Needs 4 months.
  - `MarginFinding { kind: 'margin_shift'; margin_bp; usual_margin_bp; shift_bp; revenue_cents; impact_cents }` (shift and impact negative = margin fell)
- `slowPayerDrift(days_late: number[], open_cents: number, receivables_cents: number): SlowPayerFinding | null`
  - One customer: days between due date and payment per paid invoice, oldest first (negative = early). Median of the last 3 against the median of the 3..9 before: at least 10 days and 50% later, and open_cents >= max(100,000, 2% of receivables_cents). Needs 6 paid invoices.
  - `SlowPayerFinding { kind: 'slow_payer'; recent_days; before_days; drift_days; open_cents; n }`
- `missingRecurring(series: RecurringSeries[], today: ISODate): MissingFinding[]`
  - A series whose next_date is overdue by more than max(5 days, a quarter of the period). Once a second occurrence would also be overdue the series counts as ended and is no longer reported.
  - `MissingFinding { kind: 'missing_recurring'; key; cadence; expected_date; days_late; amount_cents }`


# v2:5216f6e750e2e0d60cdda1a693a27b8dc6486d4a5cfd1773f7256f5c1f7b49f3

Stage 2 is complete; the owned folders were empty except the _kitchen placeholder, so everything was written new.
- Charts (src/web/components/charts): Sparkline (plain SVG), TrendArea, BarSeries (grouped/stacked, onBarClick), ForecastBand (history solid, forecast dashed + band, scenario lines, "Vandaag" marker, zero line), AgingBars (CSS bars), Legend. One theme on the stage-1 tokens; the dataviz skill was followed and its validator run on the palette (passes on white; slots 3/4/5 under 3:1, so every multi-series chart shows a legend, tooltip and a table twin). Money-aware round axis ticks (own niceTicks), one tooltip for all series, keyboard access (arrow keys move the tooltip).
- Drill-down (src/web/features/drill): DrillProvider mounted in App.tsx, useDrill(), Drillable, LinesView (50 per page, load more, count, server total, CSV, sticky header) and EntryView (balanced totals, prepared-by badge, source link, hash). 404 gives an empty state, other errors a retry.
- Command palette (src/web/features/command): Ctrl+K/Cmd+K, Esc, arrows, Enter, tap; 11 pages + Nieuwe factuur + Nieuwe inkoopfactuur; searches both languages and owner synonyms; input, list and row renderer are separate exports.
- /_kitchen: gallery of every ui component and chart with Dutch demo numbers.
- Verified: `npx tsc --noEmit` 0 errors in the whole project, `npx vite build` passes (main JS 362 kB / 114 kB gzip; Recharts sits in the lazy _kitchen chunk, 419 kB / 120 kB gzip), 29 web tests pass. Browser check done on /_kitchen, /, /books, /sales/new at 1440x900, 1024x768 and 375x812: no page overflow, console clean apart from API 502s.
- Defects found by the browser check and fixed in stage-1 files: (1) AppShell effect returned scrollTo()'s promise, which crashed the whole app to a blank page in the current browser; (2) hidden absolute inputs stretched the document so the page had a second scrollbar (main is now `relative`); (3) phone tap targets under 40 px: Button, IconButton, inputs/select, Segmented, Tabs, top-bar search trigger are now 40 px below md, unchanged from md up; (4) Table date cells no longer wrap.
- Other stage-1 edits: App.tsx mounts DrillProvider; AppShell exports NAV and NavItem (the palette reuses the menu list); i18n/common.ts got chart.* and drill.* keys, i18n/command.ts the palette keys.
- Not verified: the API never came up under `npm run dev` during the check (port 4680 refused, no api output), so drill-down was exercised in the browser against mocked fetch responses (success, load more, 404) and the real 502 path, not against live endpoints.

## Charts — `import { … } from '../../components/charts'`
All values are integers in one unit: `Unit = 'money' | 'qty' | 'count'` (cents / thousandths / plain), default `'money'`. Axis ticks are round (1, 2, 5 × 10ⁿ, always including 0) and compact for money (`€ 20K`); tooltips and the table twin show exact amounts. Every chart is a `<figure aria-label={label}>` that fills its parent's width; `height` is the plot height in px. Charts with 2+ series render their own legend. Nothing throws.

- `Sparkline({ values: number[]; label: string })` — oldest first; fills its parent box (KpiTile's `sparkline` slot, 96×36). Fewer than 2 values renders nothing. No hover.
- `TrendArea({ data: TrendPoint[]; label: string; compareLabel?: string; unit?: Unit; height?: number = 240 })`
  - `TrendPoint = { x: string; value: number; compare?: number | null }` — `x` is the already formatted axis label ("jan", "wk 46"), oldest first.
  - `label` names the series ("Omzet"). `compare` is drawn as a muted line only when `compareLabel` is given ("Vorig jaar"). A zero line appears when a value is negative.
- `BarSeries<T extends { x: string }>({ data: T[]; series: { key: keyof T & string; label: string; slot?: number }[]; label: string; stacked?: boolean; unit?: Unit; height?: number = 240; onBarClick?: (row: T, seriesKey: keyof T & string) => void })`
  - One row per group; `x` = formatted axis label; rows may carry extra fields (e.g. `from`/`to`) that come back in `onBarClick`.
  - `slot` = palette slot 1–8 (default: position in `series`); keep a series on the same slot on every screen.
  - Grouped (default): the whole column above a bar is clickable. Stacked: only the segment itself. The same drill is reachable by keyboard through the table twin (appears on Tab).
- `ForecastBand({ data: ForecastPoint[]; label: string; today: string; scenarios?: { key: string; label: string; slot?: number }[]; unit?: Unit; height?: number = 280 })`
  - `ForecastPoint = { date: string /* ISO */; actual?: number | null; forecast?: number | null; low?: number | null; high?: number | null; scenarios?: Record<string, number | null> }` — history and forecast in one list, oldest first.
  - Give the last history point both `actual` and `forecast` so the lines join. `actual` = solid line, `forecast` = dashed line, `low`/`high` = band (drawn where both are set), scenario lines read `scenarios[key]` (default slots 2, 3, …).
  - `today` (use `Meta.today`): the "Vandaag" marker sits on the last point with `date <= today`. Zero line always drawn. Points are spaced evenly, not by date distance.
  - Legend texts come from the dictionary: Werkelijk / Verwacht / Onzekerheid (Actual / Expected / Uncertainty).
- `forecastRows(data: ForecastPoint[])` — the flattened rows ForecastBand feeds to Recharts (`band: [low, high] | null`, `'s:<key>'` per scenario); exported for tests.
- `AgingBars({ buckets: AgingBucket[]; label: string; onBucketClick?: (bucket: AgingBucket) => void })`
  - `AgingBucket = { key: string; label: string; cents: number; tone?: 'neutral' | 'warn' | 'danger' }` — youngest first; bar width is the share of the largest bucket; every amount is printed. With `onBucketClick` each row is a button (40 px high).
- `Legend({ items: LegendItem[] })`, `LegendItem = { label: string; color: string; kind?: 'line' | 'dash' | 'rect' }` — only needed for custom layouts.
- `slotColor(slot: number): string` — `var(--color-chart-N)` for 1–8, the muted grey for anything else (never cycles: fold a 9th series into "Overig").
- `sparkPoints(values)` — pure helper behind Sparkline (points in a 100×100 box).
- Not in the barrel, importable from `components/charts/theme`: `niceTicks(values)`, `yScale(values)`, `useChartFmt(unit)`, axis/grid constants; from `components/charts/frame`: `ChartFrame`, `ChartTooltip` — use these to build another chart in the same look.

## Drill-down — `import { useDrill, Drillable } from '../../features/drill'`
- `useDrill(): { openLines(title: string, query: GlQuery): void; openEntry(id: number): void }`
  - `openLines` opens the drawer on `GET /api/ledger/lines` with `query` (the caller's `limit`/`offset` are replaced: 50 per page, "Meer laden" fetches the next page). Shows date, entry no., description (+ contact/memo), account, debit, credit; footer "N van M regels" and the server's `total_cents` (debit − credit over all matching lines); CSV export. A row opens its entry.
  - `openEntry(id)` opens `GET /api/ledger/entries/:id` (`journal_entries.id`): entry no. + description, long date, badge "Opgesteld door Helder (engine) · goedgekeurd door jou op …" when `prepared_by` is set (else the origin), balanced / not balanced badge, lines with totals, link to `source.href` (closes the drawer), hash. Opened from a lines view it shows a back button to those lines.
  - Without a `DrillProvider` (tests, isolated renders) both are no-ops. The provider is mounted in App.tsx inside the router and QueryClient.
  - Errors: 404 → empty state ("Deze uitsplitsing is nog niet beschikbaar" / "Deze boeking is niet gevonden"); anything else → ErrorState with retry. Nothing is thrown to the caller.
  - Query keys: `['ledger', 'lines', query]` (infinite) and `['ledger', 'entry', id]` — invalidate `['ledger']` after posting.
- `<Drillable query={GlQuery} title="Omzet oktober 2026" className?>{fmt.money(x)}</Drillable>` — renders the figure as a text-styled button (dotted underline) that calls `openLines(title, query)`; stops click propagation, so it works inside a clickable table row. In a KpiTile with `to`, put it in the tile's `children` row (the tile link covers `value`).
- `LinesView({ query })`, `EntryView({ id, onNavigate? })` — the two drawer bodies, exported for embedding in a page (e.g. the journal tab).

## Command palette — `src/web/features/command`
- `index.tsx` default-exports `CommandBar({ open, onClose })`; App.tsx picks it up through `import.meta.glob`. `useCommand().open()` and Ctrl+K / Cmd+K open it; Esc, a tap outside or the close button (phone) close it; ↑/↓ move (wrapping), Enter or a click runs the result = `navigate(result.to)`.
- `CommandResult = { id: string; title: string; hint: string; icon: LucideIcon; to: string; keywords: string }`.
- `staticCommands(lang: Lang): CommandResult[]` — "Nieuwe factuur" (/sales/new), "Nieuwe inkoopfactuur" (/purchases/new), then every item of the shell's `NAV`. A page added to `NAV` appears automatically; its owner words go in `SYNONYMS` in commands.ts.
- `searchCommands(all: CommandResult[], query: string): CommandResult[]` — every query word must occur in title or keywords (case and accents ignored); order: title starts with the query, title contains it, keyword-only; empty query returns `all`.
- Extension points for the later "ask or do" mode (no rewrite needed):
  - `CommandInput({ value, onChange, onKeyDown, listId, activeId? })` — the combobox input only.
  - `ResultList({ id, results, active, onActive, onPick, empty })` — listbox, highlight, scroll-into-view, click; knows nothing about where results come from.
  - `ResultRow({ result })` — how one result looks; add a branch here for a new kind (e.g. a server result card).
  - In `CommandBar.tsx` the `Palette` component owns `query`, `results` and `run(result)`: merge server results into `results` (marked with a comment) and branch in `run` for results that are not routes. Commitments (post, pay, file) must not be run from here (ARCHITECTURE §9.3).
- Texts: `i18n/command.ts` (placeholder, results, group.actions, group.pages, newInvoice, newBill, empty, hint).

## Stage-1 changes other engineers may notice
- `AppShell.tsx` now exports `NAV` and `NavItem`.
- Below md (phones) Button (both sizes), IconButton, TextInput/Select/Money/Qty/Date inputs, Segmented options, Tabs and the top-bar search trigger are 40 px high; from md up nothing changed.
- `Table`: cells of `format: 'date'` columns never wrap.
- `<main>` in the shell is `position: relative`.
- `i18n/common.ts` gained `chart.today|actual|forecast|band|period` and `drill.*` keys.


# v2:7dc9435548a3cecea70b2d4f18ab53167415f63f8b7cfb9606232b6c51722e5d

Stage 2 of the AI engine is complete in src/server/ai: extract.ts, checks.ts, rules/invoice.ts and fixtures/index.ts, each with tests. All are DB-free and import nothing from core.
- Tests: `npx vitest run src/server/ai` gives 181 passed, 2 skipped (live), 0 failed; the whole suite gives 521 passed, 2 skipped, 0 failed. `npx tsc --noEmit` exits 0.
- Live run (llama3.1, GPU, HELDER_OLLAMA_TEST=1) over all 8 fixtures: 253/259 fields (97.7%), every document read by the model. Invoices took 3.7-8.1 s over two runs, order e-mails 1.0-1.4 s.
- Rules only: also 253/259 (97.7%). In both paths the 6 misses are street, postal code and city of the two foreign suppliers; every other field is 8/8. The fixtures were written alongside the rules, so treat this as an upper bound.
- Measured live: llama3.1 slipped a digit in an IBAN (DE89 3704... became DE89 1704...), deterministic at temperature 0. An identifier the model gives that is not printed in the document is now replaced by the rules' reading.
- The checks catch the arithmetic error (3 x 45,00 against 145,00, both numbers quoted, nothing changed), a bad IBAN and a future date. Certainty and score come only from the checks.
- Deviation 1 from the task text: quantity x price passes within 1 cent plus half a cent per unit. The project's own UBL fixture (250 at 39.90 per 100) arrives as 250 x 0.40 with total 99.75 and failed the plain 1-cent rule.
- Deviation 2: the quantity repair fires only when the read quantity is a number in the line's description ("250 st.", "1kg") and total / price divides exactly. The plain rule changed that UBL line to 249.375 and would turn a 10% line discount into quantity 9.
- Mutation checks: 12 mutations of the key rules were each caught by at least one test.
- Three unseen layouts were probed by hand. Two problems were fixed and pinned in tests (customer taken for the supplier when the supplier block is in a right-hand column; an unbalanced bracket eaten from a description). One remains: a quantity inside the text ("3,5 uur à € 75,00") is not read by the rules.

## src/server/ai/extract.ts
```ts
interface Extraction { extracted: ExtractedInvoice; engine: string }
function extractInvoice(text: string, settings: AiSettings | null): Promise<Extraction>
```
- Never throws; no DomainError codes. `engine` is `'ollama:<model>'` or `'rules'`. The result is unchecked: pass it to `checkExtraction`.
- `text` is layout text from `readDocument` (kinds pdf, text, email). It is not capped here. UBL goes to `parseUbl`, not here.
- `doc_type` always comes from the rules (`classify`). `'other'` returns an empty extraction with engine 'rules' and makes no model call.
- `settings` null, AI off, daemon down or any `generateJson` null: the rules' reading, engine 'rules'.
- Invoice and credit note with a model: research system prompt and schema verbatim (byte-identical, checked against research/ai.md), user message `Invoice text:\n"""\n{text}\n"""`, numPredict 1500, timeout 180 s.
- Order e-mail with a model: own small prompt, schema `{ customer_name, lines[{description, quantity}] }`, numPredict 400, timeout 45 s.
- Done in code on the model's answer:
  - decimals to cents and thousandths, percent to basis points, non-ISO dates parsed;
  - an identifier (invoice number, VAT id, KvK, IBAN) that is not printed in the text is replaced by the rules' reading (null if the rules found none); a null from the model stays null;
  - KvK is kept only when 8 digits and not part of the VAT id;
  - with a payment term the due date is issue date + term, and the model's own due date is ignored;
  - e-mail, street, postal code, city and country come from the rules (not in the model's schema);
  - for an order: sender address, date and postal address come from the rules; the From name stands in when the model returns no customer.

## src/server/ai/rules/invoice.ts
```ts
function parseByRules(text: string): ExtractedInvoice
function classify(text: string): 'purchase_invoice' | 'credit_note' | 'customer_order' | 'other'
function parseDate(text: string): ISODate | null
interface RawInvoice { party; number; issue_date; due_date; term_days; currency; lines; vat_rows: { rate_bp: number | null; cents: number }[]; net_cents; gross_cents }
function finish(doc_type, raw: RawInvoice): ExtractedInvoice
```
- `parseByRules`: the no-model reader. Never throws. What is not found stays null; `'other'` comes back empty.
- `classify`:
  - invoice or credit note needs a total-like label with an amount on one line (totaal, total, bedrag, amount, te betalen, te voldoen, due) plus the word factuur/invoice, or creditnota/credit note/creditfactuur/credit memo for a credit;
  - order needs "bestel..." or "order" (not "order to") and no "bevestiging"/"confirmation";
  - anything else is 'other'.
- `parseDate`: first date in the text. Formats: yyyy-mm-dd, dd-mm-yyyy (day first, also / and .), "3 november 2026", "3 Nov 2026". Two-digit years and "Nov 3, 2026" are not read.
- `finish` holds the derivations shared by rules and model:
  - `vat_cents` = sum of the VAT rows; 0 when there is no VAT row and net = gross; else null;
  - `due_date` = printed due date, else issue date + term;
  - a line without a rate gets the rate of the single VAT row;
  - country from the VAT id prefix (EL becomes GR), else from a Dutch postcode;
  - a credit note with negative totals is turned positive (quantity changes sign, or the price when the price is negative), matching `parseUbl`.
- Invoice fields the rules read: supplier name, KvK, VAT id (lines about the customer are skipped), IBAN (first valid one; else the first printed one, so the check can report it), e-mail, Dutch address, invoice number, issue date, due date or term, currency (EUR/GBP/USD by sign or code, else null), net, VAT rows, gross, line items.
- Line items: rows between the column header and the first totals row that end in an amount. Columns are taken from the right (total, price, quantity); a "Pos" column is dropped; a header starting with Aantal/Qty means quantity first.
- Order e-mails: only list lines ("20 x product", "- 2,5 kg product"). Name = legal-form line in the signature, else the From name.

## src/server/ai/checks.ts
```ts
type Certainty = 'sure' | 'check' | 'unsure'
interface Checked { extracted: ExtractedInvoice; evidence: Evidence[]; certainty: Certainty; score: number }
function checkExtraction(input: ExtractedInvoice, ctx: { today: ISODate; knownIbans?: string[] }): Checked
```
- Does not throw, also on absurd numbers. Does not mutate `input`. Use it for model, rules and UBL results alike.
- `extracted` is normalised: IBAN without spaces in upper case, VAT id without spaces and dots in upper case, currency in upper case.
- Evidence kinds: `check_ok`, `check_failed` (both numbers quoted, nothing changed), `warning` (could not be verified, or needs a look), `info` (not counted). Texts are { nl, en }; Dutch amounts contain a no-break space after the currency sign.
- `score` = round(100 x check_ok / counted items), counted = everything except info. Several failing lines each count.
- `certainty`: 'unsure' when any check_failed or nothing was counted; 'check' when any warning; else 'sure'.
- Checks for purchase_invoice and credit_note (field in brackets):
  - number present [number]; supplier name present [party.name];
  - dates: issue date present and not after `today` [issue_date], due date not before issue date [due_date]; no due date is fine;
  - currency [currency]: one of EUR USD GBP CHF SEK NOK DKK PLN CZK; missing is a warning, any other code a failure;
  - IBAN [party.iban]: absent is info; mod-97 failure is check_failed; valid but not in a non-empty `knownIbans` is a warning; else ok;
  - quantity x price = line total [lines.N.net_cents; ok on 'lines']: within 1 cent plus half a cent per unit; lines missing one of the three values are skipped; implausibly large values fail on lines.N.qty_milli;
  - lines add up to net, exact [net_cents]; no lines or a missing value is a warning;
  - net + VAT = gross, exact [gross_cents]; a missing value is a warning;
  - VAT per rate [vat_cents]: sum of taxOn(base per rate) within 1 cent per rate; lines without rates are ok when VAT is 0, else a warning.
- The one repair [lines.N.qty_milli, kind warning]: when quantity x price does not match, the read quantity equals a number in the line's description, price and total are not 0, and total / price divides exactly in thousandths, the quantity becomes total / price. Certainty is then 'check'.
- customer_order: customer name present [party.name]; at least one line, each with a positive quantity [lines] (a line without quantity is a warning).
- other: one info item, certainty 'unsure', score 0.

## src/server/ai/fixtures/index.ts (test support)
```ts
interface Fixture { name: string; text: string; truth: ExtractedInvoice }
const INVOICES: Fixture[]  // 6
const ORDERS: Fixture[]    // 2
const FIXTURES: Fixture[]  // all 8
function score(got: ExtractedInvoice, truth: ExtractedInvoice): { fields: number; misses: string[] }
```
- Invoices: nl_mixed_rates, nl_services_term_discount, en_gbp, eu_reverse_charge, nl_arithmetic_error, nl_credit_note. Orders: nl_order_email, en_order_email.
- `truth` is what a perfect reader returns under the conventions above (credit note positive, derived due date and line rates).
- `score` compares field by field (text case- and space-insensitive); misses look like 'party.iban' or 'lines.1.qty_milli'.
- Demo data only; IBANs are the banks' public example numbers.


# v2:048ae8777e71c6e6fade11478e7526f58edf036737d3801a0e0f2f7ee80f7c46

Kernel stage 3 is written from scratch (bank.ts, purchasing.ts, proposals.ts did not exist) and passes: 68 tests in 3 files (bank 34, purchasing 14, proposals 20); `npx tsc --noEmit` exits 0; full suite 32 files, 522 passed, 2 skipped, 0 failed.
- bank.ts (214 lines): importBankTransactions (dedupe on bank reference, else content hash with an occurrence counter so two identical lines in one file both get in and a re-import still recognises each), listBankTransactions, reconcile (ONE entry: bank line + planSettlement lines per invoice incl. realised FX + account allocations with tax-inclusive split and base/tax/deduct tags; reverse-charge codes self-assessed), unreconcile (mirror entry, opposite-sign payment rows, line back to open; also undoes a manual recordPayment), linkToManual (imported row merged into the manual placeholder, no second entry).
- purchasing.ts (142 lines): draft PO, update (draft only), status machine with number PO-YYYY-NNNN given out at 'ordered', list/get, billFromPurchaseOrder (draft bill linked by po_id), onOrder.
- proposals.ts (174 lines): createProposal (zod per kind + refusal of unknown keys + dedupe), list/get, approveProposal dispatching per kind with origin 'ai_approved' (documents stay DRAFT), rejectProposal, decided-once guard, supersede.
- Every test case named in the task is covered to the cent, plus a seeded fuzz (150 steps: random EUR/USD invoices, partial payments at random rates, account allocations with tax, random undo) asserting after every step that GL sums to 0, the hash chain holds, bank ledger = reconciled bank lines, AR/AP = open items; at the end everything is unreconciled and all touched balances are exactly 0.
- Mutation check run: 40 hand-picked mutants in the three files (direction check, sum check, sign of undo rows, tax split, tags, dedupe, status guards, origin, ...) all killed; a neutral control mutant survived, so the harness is valid. Files verified restored by diff.
- No contract file was changed (schema.sql, shared/types.ts untouched). Stage 1-2 files were not edited.
- Three behaviours go beyond the letter of ARCHITECTURE 4.4/4.7 and need a decision or doc update: (1) a bank line dated in a closed period is booked on the first open day instead of failing with PERIOD_LOCKED; (2) account allocations on control accounts (AR, AP, inventory, bank ledger, tax accounts) are refused; (3) supersede frees the dedupe_key.
- Not done: no independent review of this money-touching code (no reviewer agent available to me); nothing was committed.

All functions take `db` first and run in their own `tx()` (nesting is fine). Inputs are parsed with the zod schema inside (violations throw ZodError -> 400 INVALID_INPUT in app.ts). `origin` defaults to `'user'`.

## core/bank.ts
- `BankTxFilter { bank_account_id?; status?: 'open'|'reconciled'; from?; to?; text? }`
- `getBankTransaction(db, id): BankTransaction` — `NOT_FOUND`.
- `importBankTransactions(db, rows: BankTxInput[], origin?): { inserted: number; duplicates: number }` — atomic (one bad row refuses the file). Duplicate = same `(bank_account_id, external_id)`; without `external_id` a hash `h:<sha256>` of [account, date, amount, iban, name, description, nth occurrence in this file] is stored as external_id. Counterparty IBAN is normalised, not validated. One audit row `bank.import` when anything was inserted. Throws `NOT_FOUND` (bank account).
- `listBankTransactions(db, filter = {}): BankTransaction[]` — newest first (date DESC, id DESC), filters ANDed, `text` = LIKE on counterparty name, IBAN, description. NEVER returns rows with `manual = 1 AND status = 'open'` (an undone manual payment, see unreconcile).
- `reconcile(db, input: BankReconcileInput, origin?): BankTransaction` — returns the line (`status 'reconciled'`, `journal_entry_id`). One entry: `source_type 'bank'`, `source_id` = bank tx id, description `<counterparty> - <description>`, dated the bank date (or the first open day if that date is <= lock_date). Line 1 = bank ledger account; then per allocation in input order:
  - invoice: `planSettlement` lines (AR/AP with contact, `currency`/`amount_fc` when foreign, + fx_result line) and a `method 'bank'` payment row dated like the entry. `amount_cents` = base money moved; `amount_fc` default: the whole open amount for a foreign invoice, `amount_cents` for a base-currency one (a different value -> `PAYMENT_AMOUNT_INVALID`). Money in <-> sales invoice or purchase credit note; money out <-> bill or sales credit note.
  - account: no tax code -> one untagged line (contact, memo). Tax code `standard`: tax = `mulDiv(amount, rate, 10000 + rate)`, net = amount - tax; net on the account tagged `'base'`, tax on `tax_account` tagged `'tax'` (sale code) / `'deduct'` (purchase code). `reverse_charge` purchase code: amount is net; adds `tax_account` `'deduct'` and `rc_account` `'tax'` for `taxOn(net, rate)`. Other treatments: base tag only. Sides follow the direction of the money, so a supplier refund (money in + purchase code) lowers cost and deductible tax. Any tax code direction is accepted in either direction.
  - Throws `NOT_FOUND` (bank line, invoice, tax code, contact, account), `ALREADY_RECONCILED` (409), `BANK_LINE_VOID` (409, undone manual line), `ALLOCATION_MISMATCH` (422, details `{ bank_cents, allocated_cents }`; checked first), `WRONG_DIRECTION`, `DUPLICATE_ALLOCATION` (same invoice twice), `CONTROL_ACCOUNT` (account allocation on role ar/ap/inventory, a bank ledger account, an item's inventory account or a tax code's tax/rc account), `PAYMENT_GUARD` (draft), `OVERPAYMENT`, `PAYMENT_AMOUNT_INVALID`, + postEntry's codes. Audit `bank.reconcile`. A refusal writes nothing.
- `unreconcile(db, bankTxId, origin?): BankTransaction` — works on imported lines and on manual `recordPayment` lines. Posts a mirror entry (`source_type 'reversal'`, `reverses_id`, tax tags kept, `amount_fc` negated) on the original entry's date or the first open day; inserts for every payment of that entry a `method 'bank'` row with `-amount_fc`, `-amount_cents` (same `bank_tx_id`, `journal_entry_id` = the reversal); sets the line `open`, `journal_entry_id NULL`. An imported line can be reconciled again; a manual line stays behind as `manual = 1, status 'open'` and is inert. Audit `bank.unreconcile`. Throws `NOT_FOUND`, `NOT_RECONCILED` (409) + postEntry's codes.
- `linkToManual(db, importedTxId, manualTxId, origin?): BankTransaction` — THE MANUAL ROW SURVIVES (returned, id = manualTxId) and takes the imported row's date, counterparty, description and external_id, `manual = 0`; THE IMPORTED ROW IS DELETED. No entry, no payment row. Proposals pointing at the imported row are repointed; pending ones become `superseded`. Requires: imported open and not manual, manual reconciled and manual, same bank account, same amount. Audit `bank.link`. Throws `NOT_FOUND`, `LINK_MISMATCH` (409).
- "Bank lines still to explain" = `status = 'open' AND manual = 0` (or `listBankTransactions(db, { status: 'open' })`).

## core/purchasing.ts
- `PurchaseOrderDetail { order: PurchaseOrder; lines: (PurchaseOrderLine & { sku; unit })[]; supplier: Contact; total_fc: number /* excl. tax */; bills: { id; number; status }[] }`
- `PurchaseOrderRow = PurchaseOrder & { supplier_name: string; total_fc: number }`; `PurchaseOrderFilter { status?; supplier_id? }`
- `createPurchaseOrder(db, input: PurchaseOrderInput, origin?): PurchaseOrderDetail` — draft, `number` null, currency = supplier's. Defaults: line description = `item.name_nl`, price = `item.purchase_price_cents`, `expected_date` = order_date + longest `lead_time_days` of its items. Audit `purchase_order.create`. Throws `NOT_FOUND` (supplier, item), `INVALID_EXPECTED_DATE`.
- `updatePurchaseOrder(db, id, input, origin?): PurchaseOrderDetail` — replaces a draft completely. Throws `NOT_FOUND`, `PO_NOT_DRAFT` (409) + create's codes.
- `setPurchaseOrderStatus(db, id, status: 'ordered'|'received'|'cancelled', origin?): PurchaseOrderDetail` — allowed: draft -> ordered | cancelled; ordered -> received | cancelled. `ordered` assigns `PO-2026-0001` (sequence `po:YYYY`, year of order_date); a cancelled draft never takes a number. Audit `purchase_order.<status>`. Throws `NOT_FOUND`, `PO_STATUS_INVALID` (409).
- `getPurchaseOrder(db, id): PurchaseOrderDetail` — `NOT_FOUND`.
- `listPurchaseOrders(db, filter = {}): PurchaseOrderRow[]` — newest first (order_date DESC, id DESC).
- `billFromPurchaseOrder(db, poId, origin?): InvoiceDetail` — draft purchase invoice: supplier, `issue_date = today()`, order currency, `po_id`, lines copied (item, description, qty, price); tax code per line = item.purchase_tax_code_id ?? supplier.default_tax_code_id ?? pack.suggestTaxCode. Posting it (postInvoice) marks the order received. Throws `NOT_FOUND`, `PO_STATUS_INVALID` (not `ordered`), `PO_ALREADY_BILLED` (409, any invoice with this po_id exists; details `{ invoice_id }`) + createInvoice's codes.
- `onOrder(db): Record<number, number>` — item id -> qty_milli on orders with status `ordered`; items with nothing on order are absent (`onOrder(db)[id] ?? 0`).

## core/proposals.ts
- `ProposalInput` (zod schema + type): `{ kind: ProposalKind; title: L10n; payload: unknown; evidence?: Evidence[]; confidence?: 0..100; engine: string; dedupe_key?: string|null; document_id?: number|null; bank_tx_id?: number|null }`
- `Proposal = Omit<ProposalRow, 'payload'|'evidence'> & { payload: unknown; evidence: Evidence[] }` (JSON columns parsed; `title_nl`/`title_en` as in the row).
- `ProposalFilter { status?; kind?; document_id?; bank_tx_id? }`
- `createProposal(db, input: ProposalInput): Proposal` — payload validated with `PROPOSAL_PAYLOADS[kind]`; the PARSED payload (defaults filled in) is stored. Keys the schema does not know are refused, not stripped: `UNKNOWN_FIELD` (400, details = paths such as `invoice.gross_fc`, `invoice.lines[1].net_fc`). `bill` must carry `invoice.kind 'purchase'`, `invoice` `'sale'`: `PROPOSAL_KIND_MISMATCH` (400). A dedupe_key that exists returns that row unchanged, whatever its status (also rejected/approved). `bank_match`: `bank_tx_id` defaults to `payload.bank_tx_id`. Unknown document or bank line -> `CONSTRAINT` (409). Audit `proposal.create` with actor `ai:<engine>`.
- `getProposal(db, id): Proposal` — `NOT_FOUND`. `listProposals(db, filter = {}): Proposal[]` — newest first (id DESC); only the four known filter keys reach the SQL.
- `approveProposal(db, id, editedPayload?): Proposal` — pending only; validates `editedPayload ?? stored payload` exactly like createProposal, calls the core with origin `'ai_approved'`, stores the approved payload, `status 'approved'`, `result_type`, `result_id`, `decided_at`. Audit: the core function's own row (actor `ai_approved`) + `proposal.approve` (actor `user`, detail `{ kind, result_type, result_id, edited }`). If the core refuses, everything rolls back and the proposal stays pending. Per kind:
  - `bill` / `invoice` -> `createInvoice` DRAFT (never posted); contact = `invoice.contact_id`, else `createContact(new_contact)`; neither -> `CONTACT_REQUIRED`. When both are given the existing contact is used and no contact is created. `document_id` defaults to the proposal's. result `'invoice'`.
  - `bank_match` -> `reconcile`; result `'bank_transaction'` (id = bank tx id).
  - `purchase_order` -> `createPurchaseOrder` (draft); result `'purchase_order'`.
  - `journal` -> `postManualEntry` (posted); result `'journal_entry'`.
  - `contact` -> `createContact`; result `'contact'`.
  - `reminder` -> contact must exist and every invoice must be a posted sales invoice of that contact (`NOT_FOUND`); writes only audit `reminder.sent` (entity contact, detail `{ invoice_ids, subject }`); result `'reminder'`, `result_id` null.
  - Throws `NOT_FOUND`, `PROPOSAL_DECIDED` (409: approved, rejected or superseded), `UNKNOWN_FIELD`, `PROPOSAL_KIND_MISMATCH`, `CONTACT_REQUIRED`, ZodError + the core function's codes.
- `rejectProposal(db, id): Proposal` — pending only; `status 'rejected'`, `decided_at`; audit `proposal.reject` (actor `user`). Throws `NOT_FOUND`, `PROPOSAL_DECIDED`.
- `supersede(db, dedupePrefix: string): number` — pending proposals whose dedupe_key starts with the prefix (literal text, no wildcards) become `superseded` AND LOSE THEIR dedupe_key, so the same key can be proposed again; returns the count; one audit row `proposal.supersede` (actor `system`) when > 0. Decided proposals and proposals without a key are untouched. Empty prefix throws RangeError.

## For stage 4 (entryDetail, verifyBooks)
- Entry source ids: `'bank'` -> bank_transactions.id; a bank/payment undo is `source_type 'reversal'` with `reverses_id` set and `source_id` NULL.
- prepared_by lookup: proposals.result_type/result_id = `'invoice'`/invoice id, `'bank_transaction'`/bank tx id (its current `journal_entry_id`), `'journal_entry'`/entry id, `'purchase_order'`, `'contact'`, `'reminder'`/NULL.
- Bank tie-out that holds after every operation here: balance of a bank ledger account = SUM(amount_cents) of its bank_transactions with `status = 'reconciled'`. AR/AP = SUM(gross_cents - SUM(payments.amount_cents)) over posted invoices.
- A payment row and its undo row both have `method 'bank'`; the undo has the opposite sign and points at the reversal entry.


# v2:af8189993fb8aa27cb4ac2a91b5234a7b8108ab6c0e86ae8db71cfe89f7fcc4b

Stage 3 of the AI engine is complete in src/server/ai: intent.ts, categorize.ts, narrate.ts, rules/intent.ts and rules/categorize.ts, with tests. All are DB-free, import nothing from core, and never throw. No earlier files existed for this stage; everything was written new.
- parseCommand: the model path uses the research prompt and flat schema, extended with navigate, what_if, a margin metric and a product slot. The rules path covers every form listed in the task, in Dutch and English. resolvePeriod is deterministic.
- suggestAccount: history, then keywords (an account's own hint first, then 14 built-in cost types that find their account by name or hint, no account numbers), then the model limited to the enum of codes, then fallbackCode.
- writeBrief: the model's text is used only if every number in it occurs in the given facts and highlights; it is cut to four sentences. Otherwise a template answers.
- Tests: `npx vitest run src/server/ai` gives 285 passed, 5 skipped (live), 0 failed; `npx tsc --noEmit` is clean for the whole project.
- Live run (HELDER_OLLAMA_TEST=1, llama3.1 8B, warm, 100% GPU, one file at a time):
  - Intents: 28/28 intent and 28/28 slots on 28 commands; 27 answered by the model, 1 by the rules after a guard. Latency avg 1.86 s (1.66 to 2.30).
  - Account picks: 16/22 on transactions chosen so that no keyword catches them. Of the 6 misses, 4 were the fallback account marked 'unsure' and 2 were wrong picks marked 'check'. Latency avg 230 ms (213 to 468).
  - Briefing: Dutch 1.17 s, English 1.14 s; both came from the model and passed the number guard.
- Certainty from logprobs is not implemented. engine.ts does not return them, and a scratch measurement on the same 22 transactions showed they do not separate right from wrong picks (wrong 0.69 and 0.70; right 0.08 to 0.98). A model pick is therefore always 'check'.
- Three guards were added after live misses: a year the command does not contain is dropped; a what_if without levers or a navigate without a page goes to the rules; briefings are capped at four sentences.

No function below throws; there are no DomainError codes. `engine` is always `'rules'` or `'ollama:<model name>'`.

## src/server/ai/intent.ts
```ts
type Period = 'none'|'today'|'this_week'|'this_month'|'last_month'|'this_quarter'|'last_quarter'|'this_year'|'last_year'|'q1'|'q2'|'q3'|'q4'|'full_year'
const Intent: z.ZodObject   // and: type Intent = z.infer<typeof Intent>
interface Intent {
  intent: 'create_sales_invoice'|'create_purchase_order'|'record_expense'|'record_payment'|'create_contact'|'adjust_stock'|'query'|'navigate'|'what_if'|'unknown'
  contact_name: string | null            // as typed, not resolved
  lines: { description: string; qty_milli: number; unit_price_cents: number | null }[]
  amount_cents: number | null            // record_expense, record_payment
  invoice_number: string | null
  sku: string | null                     // product code or name as typed: adjust_stock, and a question about one product
  metric: 'none'|'revenue'|'expenses'|'profit'|'margin'|'cash_balance'|'cash_runway'|'vat_due'|'receivables'|'payables'|'stock_level'
  group_by: 'none'|'customer'|'supplier'|'product'|'account'|'month'
  period: Period
  year: number | null
  page: 'overview'|'inbox'|'sales'|'purchases'|'inventory'|'bank'|'forecast'|'books'|'tax'|'contacts'|'settings' | null
  levers: { growth_bp, payment_delay_days, hire_monthly_cents, hire_start_month, one_off_cents, one_off_month } | null   // each number | null
}
function parseCommand(text: string, settings: AiSettings | null, ctx: { today: ISODate }): Promise<{ intent: Intent; engine: string }>
function resolvePeriod(period: Period, year: number | null, today: ISODate): { from: ISODate; to: ISODate }
```
parseCommand
- Every field is always present. Unmentioned values are null, `[]` or `'none'`. `page` is non-null only for navigate; `levers` is non-null only for what_if (a lever that was not mentioned is null).
- Units: cents, thousandths, basis points. `payment_delay_days` is negative for "earlier". `hire_start_month` and `one_off_month` are months from the current month, 0-11 (0 = this month), computed from `ctx.today`; this is the same convention as shared/forecast Levers.
- adjust_stock: `sku` plus one line holding the new quantity (may be 0, description may be '').
- With settings: one model call (numPredict 400, timeout 45 s). The rules answer instead when:
  - the model returns nothing (AI off, daemon down, timeout, invalid output);
  - the model says 'unknown' and the rules recognise the text;
  - the model says navigate without a page, or what_if without any lever.
- If both the model and the rules say 'unknown', the model's answer is returned with its engine name.
- A `year` from the model that does not occur in the text is set to null.
- settings null or blank text: rules only, no request.
- The rules do not produce record_expense, record_payment, create_contact or adjust_stock; without a model those commands are 'unknown'.
- Rules forms:
  - "factuur|factureer|maak een factuur voor|invoice|bill <name> <n> [x] <what> [à|a|at|@|voor|for <price>]", several lines joined by "en|and|,|;" followed by a number;
  - "bestel|order <lines> bij|from <supplier>";
  - metric words, with "per|by klant|leverancier|product|rekening|maand" and a period (dit/vorig kwartaal, deze/vorige maand, deze week, vandaag, dit/vorig jaar, Q1-Q4, "derde kwartaal", a bare 20xx year = full_year);
  - "ga naar|open|toon|go to|show <page word>";
  - "wat als|stel dat|what if|suppose ...".

resolvePeriod
- Returns whole periods (from the first to the last day), not to-date.
- this_week runs Monday to Sunday.
- q1-q4 use `year`, else today's year.
- full_year and none both give the whole of `year`, else of today's year.
- this_year and last_year ignore `year`.

## src/server/ai/rules/intent.ts
```ts
function commandByRules(text: string, today: ISODate): Intent   // the pattern parser alone; 'unknown' when nothing matches
const blankIntent: (intent: Intent['intent']) => Intent          // an Intent with every slot empty
const monthsAhead: (month: number, today: ISODate) => number     // calendar month 1-12 -> months from the current month, 0-11
```

## src/server/ai/categorize.ts
```ts
interface AccountOption { code: string; name_nl: string; name_en: string; hint?: string }   // hint: comma-separated suppliers/keywords
interface CategorizeInput {
  description: string
  counterparty?: string | null
  amountCents?: number | null
  accounts: AccountOption[]                       // the accounts to choose from
  history?: { code: string; count: number }[]     // how often this counterparty was booked on each account
  fallbackCode: string
}
interface Suggestion { code: string; certainty: 'sure' | 'check' | 'unsure'; reason: L10n; engine: string }
function suggestAccount(input: CategorizeInput, settings: AiSettings | null): Promise<Suggestion>
```
Order of decision:
1. History: the code with the highest count among codes present in `accounts` (ties: first given).
   - 'sure' when count >= 3 and at least 80% of all history counts, including counts on codes outside `accounts`; else 'check'.
   - Reason: "4 van de 5 eerdere boekingen van <counterparty> staan op 4400 Marketing en reclame".
2. Keywords, always 'check', engine 'rules'. Reason: '"shell" hoort meestal bij 4200 Leasekosten auto\'s'.
   - First a term from an account's own `hint` found as a whole word in counterparty + description.
   - Then the built-in cost types: bank fees, fuel/vehicle, telecom, travel, software/subscriptions, rent, energy, insurance, office supplies, marketing, packaging, transport/shipping, wages, accountancy.
   - A cost type applies only if `accounts` has an account whose name_nl, name_en or hint matches that type. Accounts named afschrijving/depreciation are never chosen.
3. Model, only when settings is given and steps 1-2 found nothing (numPredict 64, timeout 20 s; output limited to the enum of codes).
   - A pick is 'check'; a pick equal to fallbackCode is 'unsure'. Never 'sure'.
   - The system prompt lists each account with its hint, or with the built-in words of its cost type when it has no hint.
   - `amountCents` is used only here, as "amount 45.90" in the prompt.
4. Otherwise `{ code: fallbackCode, certainty: 'unsure', engine: 'rules' }`.

## src/server/ai/rules/categorize.ts
```ts
function byHistory(input: CategorizeInput): Suggestion | null
function byKeyword(input: CategorizeInput): Suggestion | null
const hintFor: (a: AccountOption) => string   // a.hint, else the built-in words of the account's cost type, else ''
```

## src/server/ai/narrate.ts
```ts
interface BriefInput { facts: { label: string; value: string }[]; highlights: L10n[]; lang: 'nl' | 'en' }
function writeBrief(input: BriefInput, settings: AiSettings | null): Promise<{ text: string; engine: string }>
```
- Template (engine 'rules'): highlights in `lang`, then facts as "label: value", at most four sentences, each ended with a period. Empty input gives text ''.
- With settings and at least one point: one model call (numPredict 400, timeout 45 s).
- The model's text is cut to its first four sentences. It is used only when it is non-empty and every number token in it (digits with . and , inside) occurs verbatim in the given highlights and facts. Otherwise the template is returned.
- `facts[].value` must already be formatted for the reader in `lang`; the guard compares number strings exactly ("1.250,00" does not match "1250").


# v2:e1d808175f8459ef27612d52d060c057894258213472ee008953cd05edee7839

Kernel stage 4 is written from scratch (none of the owned files existed) and passes: 48 tests in 4 files; `npx tsc --noEmit` prints no errors; full suite 39 files, 674 passed, 5 skipped, 0 failed.
- taxreturn.ts (187 lines): taxPeriod, computeTaxReturn (per box: exact and pack-finalised base/tax + line count; exact and filed payable; unmapped tax lines), fileTaxReturn (contiguity, settlement entry on period end to role vat_settlement, rounding to role rounding, lock_date, snapshot with sha256, audit, PERIOD_NOT_ELAPSED warning), listTaxReturns, ecSalesList, upcomingTaxObligations.
- reports.ts (254 lines): trialBalance, profitAndLoss (total + per month), balanceSheet (derived current-year result and retained earnings), agedItems, glLines (all GlQuery filters incl. box), entryDetail (source + href, prepared_by).
- integrity.ts (95 lines): verifyBooks with 14 checks (the 12 of section 4.6 plus invoice numbering and filed-return hashes). cli/verify.ts opens the live file read-only; run by hand on a scratch database: exit 0 sound, 1 after a raw desync, 2 when the file is missing; sha256 of the database file identical before and after.
- jurisdictions/pack.test.ts: fictitious pack XX (letter-coded chart, currency XXD with EUR as foreign currency, one 10% tax, one box rounded to 5 cents, monthly) runs bill -> sales -> payments with FX gain -> return -> tax payment -> verifyBooks/reports with no core change needed.
- NL quarter test: boxes 1a, 1b, 1e, 3a, 3b, 4b, 5a, 5b, total hand-computed (reverse charge, credit note, USD export, tax-inclusive bank line) and matched to the cent; tax accounts zero after filing, 1590 holds the rounded amount, period locked, bank payment clears it.
- Mutation check in an isolated copy: 110 hand-picked mutants in the three source files, 108 killed; survivors are the neutral control and one equivalent mutant (see open_issues). The copy was removed afterwards; live files were never mutated.
- No contract file was changed. One extra non-test support file was added: src/server/core/scenario.fixture.ts (shared worked example for my three test files).
- Not done: no independent review of this money-touching code (no reviewer agent available to me); nothing was committed.

All functions take `db` first. Only `fileTaxReturn` writes (own `tx()`); everything else is read-only. Money in integer cents. Types are exported from the module named (not in shared/types.ts).

## core/taxreturn.ts
- `TaxPeriod { from; to; due_date }`
- `TaxReturnBox extends ReturnBox { base_cents; tax_cents /* as filed, finalised by the pack */; raw_base_cents; raw_tax_cents /* exact ledger sums, 0 for boxes the pack computes */; lines /* journal lines behind the box */ }`
- `TaxReturn extends TaxPeriod { jurisdiction; boxes: TaxReturnBox[] /* every pack box, form order */; payable_cents /* as filed, + pay, - receive */; raw_payable_cents /* exact */ }`
- `FiledTaxReturn extends TaxReturn { id; journal_entry_id: number | null; filed_at; sha256 }`
- `TaxObligation extends TaxPeriod { amount_cents; status: 'filed' | 'open' | 'current' }`
- `EcSalesRow { vat_id: string | null; name; country; goods_cents; services_cents }`
- `BOX_SQL` — SQL expression: return box of a tagged gl line (alias `g`) under its tax code (alias `t`).
- `checkPeriod(from, to): void` — throws `INVALID_PERIOD` (400) unless both are real dates and from <= to.
- `taxPeriod(db, date): TaxPeriod` — month / quarter / calendar year by `company.vat_period`; due date from `pack.taxReturn.dueDate(to, vat_period)`. Throws `INVALID_PERIOD`, `NO_COMPANY`.
- `computeTaxReturn(db, from, to): TaxReturn & { unmapped_lines: number }` — any date range, filed or not. Sums gl lines by `tax_kind` and `tax_codes.box_*`: base of sale codes and `'tax'` lines credit-positive, base of purchase codes and `'deduct'` lines debit-positive (deductible tax lands in `tax_cents` of the box named by `box_deduct`). `unmapped_lines` = `'tax'`/`'deduct'` lines whose code has no box for that kind (their tax is in `raw_payable_cents` but in no box). Throws `INVALID_PERIOD`.
- `fileTaxReturn(db, from, to, origin = 'user'): FiledTaxReturn & { warnings: InvoiceIssue[] }` — requires `from` = day after the last return's end; a FIRST return may start anywhere up to the date of the earliest tagged line. Posts one entry dated `to` (`source_type 'tax_return'`, `source_id` = return id, description `Aangifte / tax return <from> - <to>`): per account the net of the period's `'tax'`/`'deduct'` lines reversed (untagged), role `vat_settlement` credited with `payable_cents`, role `rounding` debited with `payable_cents - raw_payable_cents`. No entry when every amount is 0 (`journal_entry_id` null). Sets `lock_date = to` unless it is already later. Audit `tax_return.file` (detail `{ from, to, payable_cents, sha256 }`). Warning `PERIOD_NOT_ELAPSED` when `to >= today()`. Throws `INVALID_PERIOD`, `TAX_PERIOD_NOT_CONTIGUOUS` (409, details `{ expected_from }`), `TAX_LINES_UNMAPPED` (422, details `{ lines }`), `ACCOUNT_ROLE_MISSING`, + postEntry's codes (`PERIOD_LOCKED` when lock_date >= `to` and there is something to settle). A refusal writes nothing.
- `listTaxReturns(db): FiledTaxReturn[]` — newest first.
- `taxReturnHash(r: TaxReturn): string` — sha256 of JSON `[jurisdiction, from, to, due_date, payable_cents, raw_payable_cents, boxes]`.
- `ecSalesList(db, from, to): { rows: EcSalesRow[]; goods_cents; services_cents }` — `'base'` lines of sale codes with treatment `reverse_charge` whose contact's country differs from the company's, grouped by VAT id (contacts without one: per contact), ordered by name; goods = e-invoice category `K`, else services. Lines without a contact are left out. Throws `INVALID_PERIOD`.
- `upcomingTaxObligations(db): TaxObligation[]` — oldest first: (1) `'filed'` returns not fully settled, amount = what is still open; settled = debits (payments) / credits (refunds received) on the `vat_settlement` account outside settlement entries and outside reversed entries and their reversals, applied to the oldest return first; (2) every period from the day after the last return (no return yet: the period of the earliest tagged line, else the running period) up to the one containing `today()`: `'open'` when `to < today()`, else `'current'`; amount = `computeTaxReturn(...).payable_cents` now.

## core/reports.ts
- `AccountAmount = Pick<Account, 'id'|'code'|'name_nl'|'name_en'|'type'|'grp'> & { amount_cents }`
- `TrialBalanceRow` = account fields + `{ opening_cents; debit_cents; credit_cents; closing_cents }` (balances debit-positive)
- `PnlFigures { groups: Record<'revenue'|'cogs'|'personnel'|'opex'|'depreciation'|'financial'|'tax', number>; revenue_cents; cost_of_sales_cents; gross_margin_cents; operating_costs_cents; operating_result_cents; net_result_cents }` — revenue credit-positive, every other group debit-positive (a cost is a positive number; an exchange gain is a negative `financial`).
- `ProfitAndLoss extends PnlFigures { from; to; accounts: AccountAmount[]; months: ({ month: 'YYYY-MM' } & PnlFigures)[] }`
- `BalanceSheet { as_of; accounts: AccountAmount[]; groups: Record<balance-sheet group, number>; retained_earnings_cents; current_result_cents; assets_cents; liabilities_cents; equity_cents }`
- `AgedBuckets { current_cents; days_1_30_cents; days_31_60_cents; days_61_90_cents; days_90_plus_cents; total_cents }`
- `AgedItems { kind; as_of; contacts: ({ contact_id; contact_name } & AgedBuckets)[]; total: AgedBuckets }`
- `trialBalance(db, { from?, to }): { rows: TrialBalanceRow[]; debit_cents; credit_cents }` — accounts with postings up to `to`, by code; opening = balance before `from` (0 without `from`), debit/credit = movements from..to inclusive.
- `profitAndLoss(db, from, to): ProfitAndLoss` — accounts of type revenue/expense, dates inclusive; gross margin = revenue - cogs; operating costs = personnel + opex + depreciation; net = operating result - financial - tax. `months` has every month from..to (empty ones as zeros) and adds up to the total. Throws `INVALID_PERIOD`.
- `balanceSheet(db, asOf): BalanceSheet` — assets debit-positive, liabilities/equity credit-positive, zero balances left out. The account with role `retained_earnings` carries its booked balance PLUS the result of earlier calendar years (`retained_earnings_cents`); `current_result_cents` (1 Jan of asOf's year .. asOf) is in `equity_cents` but in no account/group. `assets_cents === liabilities_cents + equity_cents` whenever the ledger sums to zero. Throws `ACCOUNT_ROLE_MISSING`.
- `agedItems(db, kind: 'sale' | 'purchase', asOf): AgedItems` — posted invoices with `issue_date <= asOf`, open = `gross_cents - SUM(payments.amount_cents with date <= asOf)` (base currency, carrying amounts), bucket by days past `due_date` (<= 0 current). Positive = owed to us (sale) / by us (purchase); an unsettled credit note is negative. `total.total_cents` = balance of role `ar` (sale) / minus balance of role `ap` (purchase) at `asOf`. Contacts by name.
- `glLines(db, q: GlQuery = {}): GlResult` — posted lines, filters ANDed, `from`/`to` inclusive, `tax_code` = code string, `box` = lines for which `BOX_SQL` = box (base lines via box_base, tax via box_tax, deduct via box_deduct). Order: date DESC, entry_no DESC, line_no. `limit` default 200, clamped 0..1000; `offset` default 0. `count` and `total_cents` cover all matches.
- `entryDetail(db, id): EntryDetail` — throws `NOT_FOUND`. `source`: reversal (`reverses_id` set) -> `{ type: 'reversal', id: reversed entry id, label 'Tegenboeking van boeking N', href: null }`; `'invoice'` -> id = invoice id, label `Verkoopfactuur|Inkoopfactuur|Creditnota <number>`, href `/sales/{id}` or `/purchases/{id}`; `'payment'` -> id = payments.id, label `Betaling <invoice number>`, href of that invoice; `'bank'` -> `/bank?tx={id}`; `'stock'` -> id = item id, label with sku, href null; `'tax_return'` -> `/tax`; manual/opening -> null. `prepared_by` = `{ engine, decided_at }` of the proposal with result `('invoice', invoice id)` for invoice entries (whoever posted), `('bank_transaction', bank tx id)` for bank entries with origin `ai_approved`, `('journal_entry', entry id)` for manual entries; else null.

## core/integrity.ts
- `IntegrityCheck { key; label: L10n; ok; detail: string }` — `detail` is '' when ok, else up to 10 findings as language-neutral data: `#<entry id>`, sku, invoice number, period, or `<account code>: <ledger> <> <sub-ledger>` in units with 2 decimals.
- `verifyBooks(db): { ok: boolean; checks: IntegrityCheck[] }` — keys in order: `entries_balance`, `trial_balance`, `balance_sheet`, `chain` (verifyChain), `no_building`, `invoice_numbers` (per `sale:YYYY` / `purchase:YYYY` sequence: numbers given out = invoices carrying one), `ar`, `ap` (control account = agedItems total), `stock_moves` (items.on_hand/stock_value = sum of moves), `inventory` (role inventory + every item inventory account = sum of items.stock_value_cents on it), `invoices` (net_fc = sum of lines, paid_fc = sum of payments; drafts included), `bank` (ledger balance excluding `source_type 'opening'` = sum of reconciled bank lines), `tax_accounts` (balance of every tax/rc account = its tagged tax dated outside every filed period), `tax_returns` (stored sha256 = recomputed). Throws (instead of a failed check) `ACCOUNT_ROLE_MISSING` when role ar/ap/retained_earnings is absent.

## cli/verify.ts (`npm run verify`)
- Prints the database path, one line per check (`OK` / `FAIL`, nl / en label, detail) and a verdict. Opens `DB_PATH` (env `HELDER_DB`) read-only. Exit 0 sound, 1 a check failed, 2 file missing or the report could not be made.

## core/scenario.fixture.ts (test support only)
- `quarterScenario()` — `testDb()` plus the worked example in the file header (June-September 2026, nothing filed); returns the fixture ids + `customerUs, p0, p1, p2, s0..s4, c0` (invoice ids).
- `bankLine(db, bankAccountId, date, amount_cents, allocations): number` — imports one bank line, reconciles it, returns its id.


# v2:befba17467af1b5ca334d2fc39a4f7a18f9074f86c3658c70efa7380fb9f42d3

Independent review of the kernel is done; two new test files exist and pass, and the review found and fixed 9 ways to corrupt or lock the books through the public core API.
- `fuzz.test.ts`: 24 seeds x 120 operations (about 12 s), seeded mulberry32. Covers every operation the task lists, plus refused operations that must leave every table row unchanged. After every 10 operations it asserts verifyBooks ok, trial balance 0, balance sheet balanced, ageing = AR/AP at three dates, P&L = balance-sheet result, settled invoices leave no remainder, credit notes undo stock, tax tags on the right accounts, and filed periods unchanged. A last test checks that every operation and refusal kind was actually reached.
- `adversarial.test.ts`: 47 tests with hand-computed cents, covering every bullet of task item 2.
- Mutation check: 10 hand-made kernel mutants, all killed; the no-change control passed. Each kernel file was restored and hash-checked after its mutant.
- Kernel fixes (each proven by a test): control accounts closed for invoice lines, manual entries, item accounts, new bank accounts and stale drafts; huge amounts give `AMOUNT_TOO_LARGE` instead of a RangeError; a return for a period that has not begun is refused; ageing ties at every date; a purchase-order link is checked; item kind is locked after posted use.
- Line-by-line sweep found no SQL arithmetic on bound parameters, no money through floats, no missing tx(), no totals taken from input, and no ledger writes outside postEntry (only the allowed one-time `source_id` link).
- I changed one line in another engineer's test: the `bank` fixture in `ledger.test.ts` now points at 1000 (cash) instead of 1100, because manual entries on a bank ledger account are now refused. No assertion changed.
- No contract file was changed. Two findings are not fixed and are recorded as `it.fails` tests. Nothing was committed.
- Full suite: 41 files, 745 passed, 2 expected-fail, 5 skipped, 0 failed; `npx tsc --noEmit` exits 0.

## New exports in `src/server/core/ledger.ts`
- `controlOf(db, accountId): 'ar' | 'ap' | 'bank' | 'inventory' | 'tax' | null` — the sub-ledger that proves an account. `ar`/`ap` by role; `bank` = linked in `bank_accounts`; `inventory` = role inventory or any item's `inventory_account_id`; `tax` = a tax code's `tax_account_id` or `rc_account_id`. Returns null for free accounts and unknown ids. Use it to keep control accounts out of account pick-lists (UI, AI categorisation).
- `controlAccountError(): DomainError` — code `CONTROL_ACCOUNT`, status 422.
- `exact<T>(fn: () => T): T` — runs `fn`; turns a RangeError (money.ts overflow, or node:sqlite refusing an integer above 2^53) into `DomainError('AMOUNT_TOO_LARGE')`, status 422.

## Changed behaviour of existing functions (signatures unchanged)
- `postManualEntry(db, JournalInput, origin?)` — also throws `CONTROL_ACCOUNT` for a line on receivables, payables, a bank ledger account or a stock account. Tax accounts are still allowed with a tax code and kind `tax`/`deduct`. An approved `journal` proposal goes through the same check.
- `computeTotals` / `createInvoice` / `updateInvoice` — throw `CONTROL_ACCOUNT` when a line's resolved account (given, item revenue account, contact default, role default) is a control account. Exception: a purchase line for a stock item, which is forced to the item's stock account.
- `computeTotals` / `createInvoice` / `updateInvoice` — throw `AMOUNT_TOO_LARGE` when a line, the document total or net + tax leaves the exact integer range.
- `createInvoice` / `updateInvoice` — throw `PO_LINK_INVALID` when `po_id` is given on a sale, names an unknown order, or names another supplier's order.
- `postInvoice` / `creditInvoice` — settle the line accounts again at posting: a purchase stock line takes the item's current stock account (and `invoice_lines.account_id` is updated); any other line now on a control account throws `CONTROL_ACCOUNT`. Base conversion or stock value out of range throws `AMOUNT_TOO_LARGE`.
- `createItem` / `updateItem` — throw `CONTROL_ACCOUNT` when the revenue or cost-of-sales account is a control account, or when the stock account is AR/AP/bank/tax, or is not yet a stock account and already has postings.
- `updateItem` — `ITEM_LOCKED` now also when `kind` changes on an item that is on a posted invoice line (before: only with stock movements).
- `createBankAccount` — `ACCOUNT_NOT_AVAILABLE` also when the chosen cash-group ledger account already has journal lines.
- `adjustStock` — throws `AMOUNT_TOO_LARGE` when quantity x unit cost, or the item's accumulated stock value, leaves the exact range.
- `createPurchaseOrder` / `updatePurchaseOrder` — throw `AMOUNT_TOO_LARGE` when a line total leaves the exact range.
- `fileTaxReturn(db, from, to, origin?)` — throws `TAX_PERIOD_IN_FUTURE` (422) when `to` is after the end of the period that contains `today()` for the company's filing frequency. Filing the running period early is still allowed, with warning `PERIOD_NOT_ELAPSED`.
- `agedItems(db, kind, asOf)` — a payment dated before its invoice's issue date now counts from the payment date, as a negative open amount until the invoice date. The total equals the AR/AP ledger balance at every `asOf`, not only at 9999-12-31.
- `bank.reconcile` — account allocations use `controlOf`; rule, code (`CONTROL_ACCOUNT`) and message are unchanged.

## New error codes
`CONTROL_ACCOUNT` (now also from documents, manual entries, items), `AMOUNT_TOO_LARGE`, `TAX_PERIOD_IN_FUTURE`, `PO_LINK_INVALID`. All are DomainError with nl + en text, status 422.

## How the tests classify a refusal (convention already used by the kernel tests)
Accepted: a DomainError (including one that `toDomainError` makes from a trigger or constraint message, e.g. `CONSTRAINT` for an unknown foreign key) or a ZodError. Every table must be row-for-row unchanged afterwards. A raw RangeError, TypeError or anything else counts as a bug.
