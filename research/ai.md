# Local AI + runtime stack (tested on this machine)

# Helder local AI + runtime stack — verified 2026-11-16

Test machine: Win10, Node 26.12.0, Ollama 0.40.16, llama3.1:8b Q4_K_M. NB: it has an RTX 3070 Ti 8 GB and Ollama ran 100% GPU; CPU figures come from `options.num_gpu: 0`. All scripts: `C:\Users\floyd\AppData\Local\Temp\claude\844c2ab12840dd85\5d859964-9587-4246-8424-e5795d771fa5\scratchpad\ai-research` (`lib.mjs`, `extract2.mjs`, `nlu.mjs`, `more.mjs`, `misc.mjs`, `sqlite-test.mjs`, `pdf-layout.ts`, `e2e2.ts`).

## A. Ollama API (docs + observed)

`POST /api/chat` request:
```json
{"model":"llama3.1:latest","stream":false,"think":false,"keep_alive":"30m",
 "format":{"type":"object","properties":{},"required":[]},
 "messages":[{"role":"system","content":"..."},{"role":"user","content":"...","images":["<raw base64, no data: prefix>"]}],
 "options":{"temperature":0,"seed":42,"num_ctx":8192,"num_predict":1500},
 "logprobs":true,"top_logprobs":3}
```
Response (`stream:false`):
```json
{"model":"...","created_at":"...","message":{"role":"assistant","content":"<JSON string>","thinking":"...","tool_calls":[]},
 "done":true,"done_reason":"stop|length|load|unload","total_duration":0,"load_duration":0,
 "prompt_eval_count":760,"prompt_eval_cached_count":5,"prompt_eval_duration":0,"eval_count":379,"eval_duration":0,
 "logprobs":[{"token":"441","logprob":-0.69,"top_logprobs":[{"token":"440","logprob":-1.2}]}]}
```
Durations are ns; tok/s = `eval_count/eval_duration*1e9`. `total_duration` includes queue wait.

`POST /api/generate`: `{model,prompt,system?,images?,format?,options?,think?,keep_alive?,stream?,raw?,suffix?,template?}` -> same metrics, text in `response` (thinking in `thinking`).

- `format`: `"json"` or a JSON Schema object; `"type":["string","null"]` and `enum` work. Output is pretty-printed (costs tokens).
- `think`: `true|false|"low|medium|high"|null`. `think:false` on a non-thinking model -> 200 (safe to always send); `think:true` -> 400 `"llama3.1" does not support thinking`.
- `keep_alive`: `"24h"`, seconds, `-1` forever, `0` unload. Default 5m (this daemon is configured for 24h). Preload: `{"model":m,"messages":[]}` -> `done_reason:"load"`.
- `GET /api/version` -> `{"version":"0.40.16"}`; `GET /` -> `Ollama is running`.
- `GET /api/tags` -> `{models:[{name,model,size,digest,modified_at,details:{family,parameter_size,quantization_level,context_length},capabilities:["completion","tools"]}]}`; capabilities are already here, no `/api/show` needed. `GET /api/ps` adds `size_vram,context_length,expires_at` (`size_vram==0` means CPU).
- `POST /api/show {"model":m}` -> `{capabilities,details,model_info,parameters,template,modelfile,license,modified_at}`.
- Errors are always `{"error":"..."}`: 404 `model 'x' not found`; 400 `model is required` / bad JSON / images sent to a non-vision model; 500 for an invalid `format` string; 503 when the queue is full. Mid-stream errors arrive as an NDJSON line `{"error":...}` with status 200.
- Daemon down: `fetch` rejects with `TypeError: fetch failed`, `e.cause.code === 'ECONNREFUSED'` (3 ms). `AbortSignal.timeout` -> `e.name === 'TimeoutError'`. Aborting the fetch cancels generation server-side (verified).
- Requests are serialised (parallel 3 = 318/657/980 ms).

Failure modes to guard in code:
1. Prompt longer than `num_ctx` is silently truncated: HTTP 200, `done_reason:"stop"`, and the model invented invoice number, dates and IBAN (16/25). Only sign: `prompt_eval_count` 258 instead of 760. Guard: reject when `prompt_eval_count < promptChars/5`; cap document text at ~12k chars.
2. `done_reason:"length"` means truncated, unparseable JSON.
3. Changing `num_ctx` between calls reloads the model (3.2-3.5 s). Use one value everywhere. 8192 costs 5.82 GB vs 5.28 GB at 4096.
4. A request without `num_gpu` does not move a CPU-loaded model back to GPU; never send `num_gpu`.

## B. Measured on llama3.1:8b (temperature 0)

| Task | prompt / output tokens | GPU warm | CPU-only |
|---|---|---|---|
| Invoice extraction | 760 / 346-379 | 4.3-5.7 s (66-90 tok/s) | 63-78 s (6.1-6.7 tok/s) |
| Intent parse | ~570 / avg 87 | avg 1.36 s (0.9-2.2) | 30 s first, 11 s with cached system prefix |
| Account pick | ~350 / 19 | 0.25-0.45 s | 10.8 s first, 3.4 s cached |
| Model load (file in OS cache) | | 2.6-3.5 s | 4.4 s |

CPU prompt evaluation is ~45 tok/s; the cached system prefix made a 562-token prompt evaluate in 0.6 s, so keep the system prompt byte-identical and put variable text last.

Timeouts: health check 1.5 s; account pick 20 s; intent 45 s; extraction 180 s; add 60 s when the model is not in `/api/ps`. `num_predict`: 64 / 400 / 1500.

Accuracy:
- Extraction (schema below): NL 25/25 and EN 25/25 fields; identical output over 3 seeds at temp 0; 25/25 over 5 seeds at temp 0.7.
- Amount format: decimal JSON numbers won. Integer cents failed: x10 errors on the English invoice (£250.00 -> 250000) and a digit slip (190904 for 190604). Verbatim strings tied but need a locale parser. Convert with `Math.round(n*100)` in code.
- A single `total_vat` field was wrong with mixed 9%/21% (model copied the first VAT row). Use a `vat_breakdown` array and sum in code.
- Tricky V.O.F. invoice (no KvK, "14 dagen", discount line, "2,5"): 23/25. It invented a KvK from the VAT digits and computed a due date despite the rule. Validate KvK as `^\d{8}$`; derive the due date in code from `payment_term_days`.
- Real PDF path: whitespace-collapsed text gave 23/25 (quantity read from "1kg" and "250 st."); layout-preserving text gave 25/25. Adding an explicit quantity rule made it worse (22-23/25).
- `format:"json"` plus schema in the prompt scored the same as schema-constrained; schema in the prompt added 295 tokens for no gain. A "compact JSON" instruction cut output 14% at the same score.
- Intents: 18/18 intent and 18/18 slots at temp 0 (17/18 at temp 0.4).
- Account pick: 16/20 with names only, 19/20 with keyword hints, 18/20 with a reason-first field. Self-reported confidence was "high" on 4/4 misses. Token probability from `logprobs` separates better: wrong picks 0.50 and 0.67, a correct pick 0.94 (4 samples only).

Mandatory post-checks (see `e2e.mjs`): lines sum = total excl; qty x price = line total within 1 cent (else repair qty = total / price); excl + VAT rows = incl; VAT per rate within 1 cent; IBAN mod-97; `^NL\d{9}B\d{2}$`; ISO dates. Any failure means human review.

Extraction schema (all required): `supplier_name:string; supplier_company_number|supplier_vat_id|supplier_iban:string|null; invoice_number:string; invoice_date:string; due_date:string|null; payment_term_days:integer|null; currency:enum[EUR,USD,GBP]; lines[]:{description:string, quantity:number, unit_price:number, vat_rate_percent:number|null, line_total_excl_vat:number}; vat_breakdown[]:{vat_rate_percent:number, vat_amount:number}; total_excl_vat:number; total_incl_vat:number`. User message: `Invoice text:\n"""\n{layoutText}\n"""`.

Extraction system prompt (verbatim):
```
You are a data-extraction engine for supplier invoices written in Dutch or English.
Rules:
- Copy values from the document. Never calculate, correct, guess or invent a value. If a field is not printed in the document, use null.
- Dates: output as YYYY-MM-DD. Dutch and British dates are day-month-year: "03-11-2026" is 2026-11-03.
- due_date: only when a due date (Dutch: vervaldatum) is printed; otherwise null. payment_term_days: the printed payment term in days, otherwise null.
- Money: a decimal number with a dot as decimal separator and no thousands separator. Dutch "€ 1.500,00" is 1500.00 and "€ 12,50" is 12.50; English "£1,149.00" is 1149.00. Keep minus signs.
- quantity: a number; a Dutch decimal comma becomes a dot ("2,5" is 2.5).
- supplier_company_number: the chamber-of-commerce / company registration number (Dutch: KvK), digits only; null when not printed.
- supplier_vat_id: the supplier VAT number (Dutch: BTW-nummer, for example NL001234567B01), without spaces.
- supplier_iban: the IBAN without spaces.
- lines: one entry per invoice line, in document order, including discount lines. Subtotals, VAT rows and totals are not lines.
- vat_rate_percent: the VAT percentage printed for the line (9, 21, 0); null when no rate is printed on the line.
- vat_breakdown: one entry per VAT row in the totals block (Dutch: "BTW 9%", "BTW 21%"), with the VAT amount of that row.
- The supplier is the company that sent the invoice, not the customer it is addressed to.
Return only JSON.
```

Intent schema (all required): `intent:enum[create_sales_invoice,create_purchase_order,record_expense,record_payment,create_contact,adjust_stock,query,unknown]; contact_name:string|null; lines[]:{description,quantity:number,unit_price:number|null}; amount:number|null; invoice_number:string|null; sku:string|null; metric:enum[none,revenue,expenses,profit,cash_balance,cash_runway,vat_due,receivables,payables,stock_level]; group_by:enum[none,customer,supplier,product,account,month]; period:enum[none,today,this_week,this_month,last_month,this_quarter,last_quarter,this_year,last_year,q1..q4,full_year]; year:integer|null`. The model emits relative period tokens; code resolves dates. User message is the raw command.

Intent system prompt (verbatim):
```
You convert one command typed by a user of a bookkeeping/ERP app into JSON. The command is in Dutch or English.
intent:
- create_sales_invoice: bill a customer (factuur maken, factureer, invoice X for ...)
- create_purchase_order: order goods from a supplier (bestel ... bij, order ... from)
- record_expense: the user paid for something (bon, uitgave, getankt, gekocht, I spent)
- record_payment: money received or paid on an existing invoice (betaling boeken, payment received on invoice)
- create_contact: add a customer or supplier
- adjust_stock: correct the stock quantity of a product (voorraad corrigeren)
- query: any question about figures or lists (omzet, revenue, BTW, cash, voorraad, openstaande facturen, how much, which, show)
- unknown: anything else
Rules:
- Use only what the command says. Never invent names, numbers or prices. Fields that are not mentioned are null, lines is [], metric/group_by/period are "none".
- contact_name: the company or person name exactly as written.
- lines: one entry per product or service, for invoices and purchase orders only. quantity and unit_price are numbers with a dot as decimal separator: "2,5 uur à €80" is quantity 2.5, unit_price 80; "à", "at", "each", "per stuk" introduce the unit price.
- amount: a single money amount for record_expense and record_payment: "€1.250,00" is 1250.00, "€45,90" is 45.90.
- adjust_stock: sku is the product code, lines has one entry with the new quantity.
- query: metric is what is asked (omzet=revenue, kosten=expenses, winst=profit, banksaldo=cash_balance, runway/hoe lang kunnen we nog vooruit=cash_runway, BTW/VAT to pay=vat_due, openstaande facturen van klanten/debiteuren=receivables, te betalen aan leveranciers/crediteuren=payables, voorraad/stock/reorder=stock_level). group_by is the "per ..."/"by ..." dimension. period: "Q3"/"derde kwartaal" is q3, "dit kwartaal" is this_quarter, "vorige maand" is last_month, a bare year such as "2025" is full_year with year 2025. year is null unless a year is written.
Return only JSON.
```

Account-pick prompt (verbatim, 19/20; schema `{account_code: enum[codes]}`; user `Transaction: {description}`):
```
You are a Dutch bookkeeper. Pick the single best expense account for a bank transaction or receipt of a Dutch coffee wholesaler/coffee bar.
Accounts (code, name, typical suppliers/keywords):
4400 Autokosten en brandstof / Vehicle costs & fuel (tankstation, Shell, BP, Esso, parkeren, garage, wegenbelasting, lease)
...one line per account, same pattern...
Rules: choose only from this list. Use 7000 only for goods bought to resell (coffee, cups, ingredients). Use 4900 with confidence "low" when nothing fits. confidence is "high" only when the supplier or description clearly matches one account.
Return only JSON.
```
Replace the business description per company. Run deterministic counterparty-history rules first; the LLM is the fallback.

## C. Models (ollama.com/library, Nov 2026; only llama3.1 was run here, so the ordering is judgement)

- 8 GB RAM: `qwen3.5:4b` (3.3-4.0 GB, vision+tools+thinking, 201 languages), `gemma3:4b` (3.4 GB, vision, 140+ languages), `granite4.2:3b` (2.2 GB, Dutch listed), `ministral-3:3b` (3.0 GB, Dutch listed, vision), `qwen3:4b` (2.5 GB).
- 16 GB: `gemma4:12b` (7.7-8.0 GB, vision+tools+thinking), `qwen3.5:9b` (6.6-7.6 GB), `granite4.2:8b` (5.3 GB, Apache-2.0, Dutch listed, JSON output), `ministral-3:8b` (6.0 GB, Dutch listed), `llama3.1:8b` (4.9 GB, measured above).
- 32 GB: `mistral-small3.2:24b` (15 GB, vision+tools), `gemma4:26b` (16-19 GB), `qwen3.5:27b` (17-20 GB). Expect ~2 tok/s on CPU; background extraction only.
- Vision for photos/scans: `qwen3-vl:8b|4b|2b` (6.2/3.3/1.9 GB, OCR in 32 languages, needs Ollama >= 0.12.7), then `gemma4`, `qwen3.5`, `ministral-3`, `mistral-small3.2`, `granite3.2-vision:2b` (2.4 GB), `llama3.2-vision:11b`. OCR-only first stage: `glm-ocr` (0.9B, 1.8-2.7 GB, prompt `Text Recognition:`), `deepseek-ocr:3b` (6.7 GB, 8K context, `<|grounding|>Convert the document to markdown.`).
- Auto-select: read `/api/tags`; keep models with `size <= 0.6 * os.totalmem()`; text order `mistral-small3.2, gemma4:26b, qwen3.5:27b, gemma4:12b, qwen3.5:9b, granite4.2:8b, ministral-3:8b, llama3.1, qwen3:8b, qwen3.5:4b, gemma3:4b, granite4.2:3b, ministral-3:3b, qwen3:4b, llama3.2`, else the largest that fits. Vision = first with `capabilities` containing `vision` in the order above. Always send `think:false`.

## D. node:sqlite on Node 26.12.0 (SQLite 3.54.0)

- Docs: Stability 1.2 Release candidate (since v25.7.0). No flag, no warning printed. Exports `Database` and `DatabaseSync` (same class; docs call `DatabaseSync` a deprecated alias, DEP0210; no runtime warning even with `--pending-deprecation`). `@types/node@26.6.6` types only `DatabaseSync`/`StatementSync`, so import `DatabaseSync`.
- Defaults: `foreign_keys=1`, `journal_mode=delete`, `synchronous=2`, busy `timeout` 0, `defensive` true. WAL works on Windows (`PRAGMA journal_mode=WAL` -> `wal`; `-wal`/`-shm` removed on close). Second connection reads during a write transaction; a blocked writer throws `errcode 5 "database is locked"` after the timeout.
- `run()` -> `{changes, lastInsertRowid}` (numbers); `get()` -> null-prototype object or `undefined`; `all()`, `iterate()`, `columns()`, `setReturnArrays`.
- Named params: `:p`, `$p`, `@p` all accept bare keys. Unknown key throws `ERR_INVALID_STATE`. A missing named param, too few positional params, `undefined` and `NaN` all bind NULL silently. A `Date` argument is treated as a named-params object and binds NULL silently; pass ISO strings.
- JS `number` is always bound as REAL: `typeof(?)` with `3` is `real`, `?/2` is 1.5; with `3n` it is `integer` and 1. A STRICT INTEGER column converts integral reals to INTEGER on storage and rejects 12.5 (`errcode 3091`). Bind money as BigInt or `CAST(? AS INTEGER)` when a parameter is used in SQL arithmetic.
- Integer beyond 2^53: read throws `RangeError ERR_OUT_OF_RANGE` unless `setReadBigInts(true)` or `{readBigInts:true}` (then every INTEGER is a bigint). BigInt beyond int64 throws `ERR_INVALID_ARG_VALUE`.
- Errors: `code:'ERR_SQLITE_ERROR'` plus `errcode`/`errstr`/`message`. `RAISE(ABORT,'entry not balanced')` -> `errcode 1811`, `message 'entry not balanced'`. UNIQUE 2067, NOT NULL 1299, CHECK 275, FK 787.
- A failed statement inside `BEGIN` leaves the transaction open; roll back yourself. No `db.transaction()`; nested `BEGIN` throws; SAVEPOINT works. `prepare()` silently ignores everything after the first statement.
- `db.function(name,{deterministic:true},fn)` and `db.aggregate` work; a JS throw inside a function propagates as the original error.
```ts
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(file, { timeout: 5000 });
db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;');
export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { if (db.isTransaction) db.exec('ROLLBACK'); throw e; }
}
```

## E. PDF text, tsx, vitest (all run on Node 26.12.0)

| Package | Result | Native deps |
|---|---|---|
| unpdf 2.2.1 | works, 69-87 ms, 3.4 MB, 1 package | none (pdfjs-dist and @napi-rs/canvas are optional peers) |
| pdfjs-dist 6.5.438 (`legacy/build/pdf.mjs`) | works, 268 ms, 75 MB | optional `@napi-rs/canvas` gets installed |
| pdf-parse 2.4.5 (`new PDFParse({data}).getText()`) | works, 352 ms | hard dependency on `@napi-rs/canvas` + pdfjs-dist 5.4.296 |

Use unpdf, but not `extractText` (it collapses columns). Working layout-preserving extractor, verified with `node pdf-layout.ts` and `npx tsx pdf-layout.ts`:
```ts
import { getDocumentProxy } from 'unpdf';
type Item = { str: string; x: number; y: number; w: number };
export async function pdfToLayoutText(data: Uint8Array): Promise<string[]> {
  const pdf = await getDocumentProxy(data);
  const pages: string[] = [];
  for (let n = 1; n <= pdf.numPages; n++) {
    const content = await (await pdf.getPage(n)).getTextContent();
    const items: Item[] = (content.items as any[]).filter((it) => typeof it.str === 'string' && it.str.trim() !== '')
      .map((it) => ({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width }));
    if (!items.length) { pages.push(''); continue; } // no text layer: scanned, use a vision model
    const charW = items.reduce((a, it) => a + it.w, 0) / items.reduce((a, it) => a + it.str.length, 0) || 5;
    const minX = Math.min(...items.map((it) => it.x));
    const rows = new Map<number, Item[]>();
    for (const it of items) {
      const key = [...rows.keys()].find((y) => Math.abs(y - it.y) < 3) ?? it.y;
      rows.set(key, [...(rows.get(key) ?? []), it]);
    }
    pages.push([...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, row]) => {
      let line = '';
      for (const it of row.sort((a, b) => a.x - b.x)) {
        const col = Math.round((it.x - minX) / charW);
        line = (line.length && col <= line.length ? line + ' ' : line.padEnd(col)) + it.str;
      }
      return line.trimEnd();
    }).join('\n'));
  }
  return pages;
}
```
An invalid file throws `InvalidPDFException: Invalid PDF structure.`

- tsx 4.23.15 runs ESM TypeScript with `node:sqlite` and unpdf. Plain `node file.ts` also works on Node 26 (type stripping, no flag), so tsx is optional.
- vitest 5.1.0: a test importing `node:sqlite` passed, including `toThrowError(expect.objectContaining({code:'ERR_SQLITE_ERROR',errcode:1811}))`.
- typescript 7.0.2 `tsc --noEmit` (`module: NodeNext`, `types:["node"]`) passed. npm 11.20 warns that esbuild's postinstall is not approved; tsx and vitest work without approving it.

## Not checked / risks

- No vision or OCR model was run (none installed, pulls forbidden); the model ordering in C comes from library pages only. Scanned-PDF rasterisation was not tested and needs `@napi-rs/canvas` or an image upload instead.
- Samples are small (3 invoices, 18 commands, 20 transactions, monospace test PDF). Other agents may have shared the daemon during timing (one 5.9 s outlier). I unloaded/reloaded the model for the cold, CPU and `num_ctx` tests and left it as found: 100% GPU, context 4096, 24h keep-alive.

## Key facts
- [high] Ollama 0.40.16 /api/chat with stream:false returns {model, created_at, message:{role,content}, done, done_reason, total_duration, load_duration, prompt_eval_count, prompt_eval_cached_count, prompt_eval_duration, eval_count, eval_duration}; durations are nanoseconds. (measured locally; https://docs.ollama.com/api/chat)
- [high] Ollama errors are JSON {"error": string}: missing model gives HTTP 404 "model 'x' not found"; missing model field 400 "model is required"; an invalid format string gives HTTP 500; images sent to a non-vision model give 400. (measured locally; https://docs.ollama.com/api/errors)
- [high] With the daemon down, Node fetch rejects in about 3 ms with TypeError 'fetch failed' and e.cause.code === 'ECONNREFUSED'; AbortSignal.timeout rejects with e.name === 'TimeoutError'. (measured locally)
- [high] think:false is accepted (HTTP 200) by llama3.1, which has no thinking capability, while think:true returns HTTP 400 '"llama3.1" does not support thinking'; so think:false can always be sent. (measured locally)
- [high] When the prompt exceeds num_ctx, Ollama silently truncates it: HTTP 200, done_reason 'stop', prompt_eval_count 258 instead of 760, and llama3.1 invented invoice number, dates and IBAN (16/25 fields correct). (measured locally)
- [high] Changing options.num_ctx between requests reloads the model (3.2-3.5 s load_duration on this machine); llama3.1:8b uses 5.28 GB at num_ctx 4096 and 5.82 GB at 8192. (measured locally)
- [high] Ollama's default context length is 4k tokens under 24 GiB VRAM, 32k for 24-48 GiB and 256k for 48 GiB or more. (https://docs.ollama.com/context-length)
- [high] /api/tags on Ollama 0.40.16 already includes a capabilities array per model (e.g. ["completion","tools"]), so model auto-selection does not need /api/show. (measured locally)
- [high] logprobs:true with top_logprobs:N works on /api/chat together with a JSON-schema format and returns a top-level logprobs array of {token, logprob, top_logprobs}. (measured locally; https://docs.ollama.com/api/chat)
- [medium] llama3.1's self-reported confidence field was 'high' on 4 of 4 wrong account picks; the token probability of the chosen code was 0.50 and 0.67 for two wrong picks and 0.94 for a correct one (4 samples). (measured locally)
- [high] On the RTX 3070 Ti (100% GPU) llama3.1:8b Q4_K_M generated 66-90 tok/s: invoice extraction (760 prompt, ~380 output tokens) took 4.3-5.7 s warm, intent parsing averaged 1.36 s, account picking 0.25-0.45 s; model load took 2.6-3.5 s with the file in OS cache. (measured locally)
- [high] CPU-only (options.num_gpu:0, 12 logical CPUs) llama3.1:8b generated 6.1-7.0 tok/s and evaluated prompts at about 45 tok/s: extraction 63-78 s, intent 11-30 s, account pick 3.4-10.8 s. (measured locally)
- [medium] Asking for amounts as decimal JSON numbers gave 25/25 fields on both the Dutch and English invoice; integer cents produced x10 errors on the English invoice and a digit slip on the Dutch total. (measured locally)
- [medium] A single total_vat field was wrong on a mixed 9%/21% invoice (model returned the first VAT row, 135.00 instead of 182.04); a vat_breakdown array per rate was extracted correctly. (measured locally)
- [high] At temperature 0 extraction output was byte-identical across 3 seeds; at temperature 0.7 the two main invoices still scored 25/25 over 5 seeds. (measured locally)
- [high] On an invoice without KvK and with only a payment term, llama3.1 invented a company number from the VAT digits and computed a due date despite an explicit 'never calculate' rule (23/25). (measured locally)
- [medium] Whitespace-collapsed PDF text (unpdf extractText) made llama3.1 take quantities from '1kg' and '250 st.' (23/25); layout-preserving text rebuilt from pdf.js x/y positions restored 25/25; an added explicit quantity rule made results worse. (measured locally)
- [medium] The bilingual intent prompt with a flat enum schema scored 18/18 intents and 18/18 full slot matches at temperature 0 on 18 Dutch/English commands (17/18 at temperature 0.4). (measured locally)
- [medium] Account picking from 15 codes scored 16/20 with account names only and 19/20 when each account line carried typical supplier keywords. (measured locally)
- [high] Ollama serialises concurrent requests to one model by default (3 parallel requests finished at 318/657/980 ms) and aborting the client fetch cancels generation server-side. (measured locally; https://docs.ollama.com/faq)
- [high] keep_alive defaults to 5 minutes and accepts duration strings, seconds, a negative number for forever and 0 to unload; an empty messages array preloads the model (done_reason 'load'). (https://docs.ollama.com/faq)
- [high] Library sizes: qwen3.5:4b 3.3-4.0 GB and qwen3.5:9b 6.6-7.6 GB (vision, tools, thinking, 201 languages and dialects); gemma4:12b 7.7-8.0 GB (vision, tools, thinking, 256K context). (https://ollama.com/library/qwen3.5 ; https://ollama.com/library/gemma4)
- [high] granite4.2 (3b 2.2 GB, 8b 5.3 GB, Apache 2.0) and ministral-3 (3b 3.0 GB, 8b 6.0 GB, Apache 2.0, vision) both list Dutch explicitly among supported languages. (https://ollama.com/library/granite4.2 ; https://ollama.com/library/ministral-3)
- [high] qwen3-vl (2b 1.9 GB, 4b 3.3 GB, 8b 6.2 GB) claims OCR in 32 languages and requires Ollama 0.12.7; glm-ocr is a 0.9B OCR model (1.8-2.7 GB) with prompts 'Text Recognition:' and 'Table Recognition:'. (https://ollama.com/library/qwen3-vl ; https://ollama.com/library/glm-ocr)
- [high] node:sqlite is Stability 1.2 Release candidate (since v25.7.0); on Node 26.12.0 it needs no flag and prints no warning; bundled SQLite is 3.54.0. (https://nodejs.org/api/sqlite.html ; measured locally)
- [high] On Node 26.12.0 Database === DatabaseSync; docs call DatabaseSync a deprecated alias (DEP0210) but no runtime warning appears, and @types/node 26.6.6 only declares DatabaseSync/StatementSync. (measured locally; https://nodejs.org/api/sqlite.html)
- [high] node:sqlite binds every JS number as REAL (typeof(?) with 3 is 'real', ?/2 gives 1.5) and BigInt as INTEGER; STRICT INTEGER columns convert integral reals to INTEGER and reject 12.5 with errcode 3091. (measured locally)
- [high] Reading an INTEGER beyond 2^53 throws RangeError ERR_OUT_OF_RANGE unless setReadBigInts(true) or the readBigInts option is used; binding a BigInt beyond int64 throws ERR_INVALID_ARG_VALUE. (measured locally)
- [high] A trigger RAISE(ABORT,'msg') surfaces as Error with code 'ERR_SQLITE_ERROR', errcode 1811, errstr 'constraint failed' and message 'msg'; the surrounding transaction stays open and must be rolled back by the caller. (measured locally)
- [high] node:sqlite defaults: foreign_keys ON, journal_mode delete, synchronous FULL, busy timeout 0, defensive on; WAL mode works on Windows; missing named parameters, undefined, NaN and Date objects bind NULL without an error. (measured locally)
- [high] unpdf 2.2.1 installs as a single package with no native dependency and extracted a 2-page PDF in 69-87 ms under Node 26.12.0, both with tsx 4.23.15 and plain node (type stripping); pdfjs-dist 6.5.438 and pdf-parse 2.4.5 also work but pull in @napi-rs/canvas. (measured locally)
- [high] vitest 5.1.0 runs a test importing node:sqlite on Node 26.12.0, and typescript 7.0.2 tsc --noEmit passes with module NodeNext and @types/node 26.6.6. (measured locally)