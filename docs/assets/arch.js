/* Helder docs — data and visuals for architecture.html (the blueprint). A classic script (module scripts do
   not load from file://), loaded after site.js and arch-ledger.js. Registers Helder.viz['arch-…'].
   Every diagram is drawn with D3 from the data structures in the first half of this file; the 3D chain uses
   Three.js through Helder.three. The mount element's own children are the fallback: they stay when a
   library is missing or a visual fails. Every name and number in the demos is made up. */
(function () {
  'use strict';

  var H = window.Helder;
  if (!H) return;
  H.viz = H.viz || {};
  var M = window.Motion;
  var eur = H.fmt.eur;

  // ================================================================ data and pure maths (no DOM; checked in node)

  // ---------------------------------------------------------------- 1. the system on one page
  // Sources: docs/ARCHITECTURE.md sections 1-3 and 7, src/server/app.ts, src/server/core/company.ts (Ollama URL).

  var SYSTEM = {
    nodes: [
      { id: 'web', title: 'Browser app', sub: 'React screens',
        does: 'Shows the screens, asks the API for data and sends back what the user decides. It is designed to run the what-if sliders of the cash forecast itself, with the shared forecast code, so a slider needs no server call.',
        never: 'Open the database file, call the language model, or work out a total that ends up in the books. Totals always come from the kernel.',
        code: 'src/web/',
        status: 'The shell, the design system, the charts, the command bar and drill-down are built and tested. The screens themselves are not started.' },
      { id: 'api', title: 'Local API', sub: 'Hono, 127.0.0.1:4680',
        does: 'Receives the requests of the browser, checks their shape with zod (a library that compares data with a declared form), calls one kernel function and returns its result unchanged.',
        never: 'Answer another computer. It listens on 127.0.0.1 only (the address that means "this machine"), refuses a request with a foreign Host or Origin header, and refuses any change that lacks the X-Helder header. It holds no bookkeeping rules of its own.',
        code: 'src/server/app.ts, src/server/routes/',
        status: 'The shell with these guards and the error handling is built. The routes per area are being written now.' },
      { id: 'ai', title: 'AI layer', sub: 'readers, checks, rules',
        does: 'Reads documents (PDF text, e-mail, plain text, UBL e-invoices), pulls out the invoice fields, understands typed commands, suggests a cost account and words the briefing. Every reading goes through checks written in ordinary code.',
        never: 'Write to the books. AI modules do not import a kernel function that writes; they return data, and the kernel stores it as a proposal. The model itself has no tools: it can only fill in a form.',
        code: 'src/server/ai/',
        status: 'The engine, the document readers, invoice extraction, command parsing, categorisation and the briefing text are built and tested. The pipeline that turns an upload into a proposal is being written now.' },
      { id: 'ollama', title: 'Ollama', sub: 'optional local model',
        does: 'A separate program that runs an open language model on this computer. Helder sends it a prompt and a form (a JSON schema) over HTTP on 127.0.0.1:11434 and gets one JSON object back.',
        never: 'Be required. When it is off, too slow or wrong, rule-based readers take over and every feature keeps working. It never sees the database and cannot call anything.',
        code: 'Not part of the repository. The client is src/server/ai/engine.ts; the address is a setting.',
        status: 'Measured on the development machine with one model (llama3.1, 8 billion parameters). See the local AI section.' },
      { id: 'core', title: 'Financial kernel', sub: 'writes the books',
        does: 'The only code that writes the books: journal entries, invoices and credit notes, stock movements, payments, bank reconciliation, purchase orders, the tax return, reports and the integrity report. It works out every total and tax amount itself, in whole cents.',
        never: 'Trust a total it was given, change a posted entry, or work around the database. Every action runs in one transaction (all of it happens or none of it), and the database triggers judge the result once more.',
        code: 'src/server/core/',
        status: 'Built and tested, including an adversarial review of the kernel by a second pass.' },
      { id: 'pack', title: 'Country pack', sub: 'the Dutch rules',
        does: 'Supplies everything that is Dutch: the chart of accounts, the VAT codes, the boxes of the VAT return and how they are rounded, the checks on a VAT id and a KVK number, the invoice rules and the e-invoice identifiers.',
        never: 'Post anything. The kernel asks the pack questions; the pack never writes. The kernel itself does not know what BTW, KVK or box 1a mean.',
        code: 'src/server/jurisdictions/nl/ (the interface is in jurisdictions/types.ts)',
        status: 'Built and tested. A made-up second country runs from invoice to tax return in a test.' },
      { id: 'db', title: 'SQLite file', sub: 'data/helder.db',
        does: 'Holds everything in one file: 22 tables. 24 triggers (rules stored in the database that run on every write) and the column checks refuse a write that would break the books. 2 more triggers keep the paid amount of an invoice and the stock of an item up to date.',
        never: 'Accept an unbalanced entry, a change to posted history, a gap in the numbering, a broken hash link, an over-payment or negative stock. That holds for every writer: the screens, the AI, the demo data and any bug.',
        code: 'src/server/schema.sql, src/server/db.ts',
        status: 'Built and tested.' },
      { id: 'shared', title: 'Shared TypeScript', sub: 'money, dates, input forms and forecast maths: the same code in the browser and on the server',
        subNarrow: ['money, dates, forms, forecast maths:', 'same code in browser and on server'],
        does: 'Exact money maths in whole cents, dates, the input forms (zod schemas) and the forecast and anomaly maths. It is plain TypeScript without side effects, so the same file runs in the browser and on the server.',
        never: 'Use a feature that exists only in Node or only in a browser, or touch the database or the network.',
        code: 'src/shared/',
        status: 'Built and tested.' },
      { id: 'net', title: 'The internet', sub: 'nothing sent, nothing fetched',
        does: 'Nothing in Helder. The app needs no account and no connection.',
        never: 'Receive a document, a figure or usage data. There are no fonts or scripts from a content network, no telemetry and no call to a cloud AI service.',
        code: 'Rule 5 in docs/ARCHITECTURE.md: no network call leaves the machine except to the local Ollama program.',
        status: 'A design rule today. Checking it against the running app belongs to the final review, which has not started.' }
    ],
    // [from, to, what goes over the line]
    links: [
      ['web', 'api', 'JSON over HTTP, on this machine only'],
      ['api', 'core', 'one function call per request'],
      ['api', 'ai', 'hands over uploads and typed commands'],
      ['ai', 'ollama', 'a prompt and a form in, one JSON object out (optional)'],
      ['ai', 'core', 'proposals only, never a booking'],
      ['core', 'pack', 'asks for tax codes, boxes and rules'],
      ['core', 'db', 'reads and writes, inside transactions']
    ],
    wide: { web: [0, 0], api: [1, 0], ai: [2, 0], ollama: [3, 0], core: [1, 1], pack: [2, 1], db: [1, 2] },
    narrow: { web: [0, 0], api: [0, 1], ai: [1, 1], core: [0, 2], ollama: [1, 2], db: [0, 3], pack: [1, 3] }
  };

  function systemLayout(W) {
    var wide = W >= 720, pos = wide ? SYSTEM.wide : SYSTEM.narrow;
    var cols = wide ? 4 : 2, rows = wide ? 3 : 4;
    var pad = wide ? 18 : 10, gapX = wide ? 30 : 18, gapY = wide ? 30 : 26, top = 32;
    var bw = (W - 2 * pad - gapX * (cols - 1)) / cols, bh = wide ? 62 : 58;
    var boxes = {};
    Object.keys(pos).forEach(function (id) {
      boxes[id] = { x: pad + pos[id][0] * (bw + gapX), y: top + pos[id][1] * (bh + gapY), w: bw, h: bh };
    });
    boxes.shared = { x: pad, y: top + rows * (bh + gapY) - gapY + 18, w: W - 2 * pad, h: wide ? 46 : 62 };
    var frame = { x: 1, y: 6, w: W - 2, h: boxes.shared.y + boxes.shared.h + 12 - 6 };
    var nw = Math.min(280, W - 2 * pad);
    boxes.net = { x: (W - nw) / 2, y: frame.y + frame.h + 48, w: nw, h: 54 };
    return { wide: wide, boxes: boxes, frame: frame, height: boxes.net.y + boxes.net.h + 3 };
  }

  /** The two end points of a link: edge to edge for neighbours in a row or column, corner to corner otherwise. */
  function linkEnds(a, b) {
    var ax = a.x + a.w / 2, ay = a.y + a.h / 2, bx = b.x + b.w / 2, by = b.y + b.h / 2;
    if (Math.abs(ay - by) < 1) return [[ax < bx ? a.x + a.w : a.x, ay], [ax < bx ? b.x : b.x + b.w, by]];
    if (Math.abs(ax - bx) < 1) return [[ax, ay < by ? a.y + a.h : a.y], [bx, ay < by ? b.y : b.y + b.h]];
    return [[ax < bx ? a.x + a.w : a.x, ay < by ? a.y + a.h : a.y], [ax < bx ? b.x : b.x + b.w, ay < by ? b.y : b.y + b.h]];
  }

  // ---------------------------------------------------------------- 3. the life of a proposal
  // Sources: ARCHITECTURE.md principle 1, sections 6, 9 (decisions 2-4) and 10; src/server/ai/checks.ts;
  // src/server/core/proposals.ts (approval makes a draft; posting is a separate step by a person).

  var FLOW = {
    fence: 4, // the AI side ends after this many steps: with the stored proposal
    steps: ['Document or command', 'Reader', 'Fixed form', 'Checks and certainty', 'A person decides', 'Kernel function', 'Journal entry'],
    common: [
      'A supplier bill arrives as a PDF. Its text is taken out with the layout kept, capped at 12,000 characters, and treated as untrusted input: it may say anything.',
      null,
      'The answer must fit a fixed form (a JSON schema, checked again with zod). Amounts are turned into whole cents by code. The model is never asked to calculate.',
      null,
      'A person sees the proposal next to the document, with the checks as reasons. They approve, edit or reject it. Nothing has touched the books so far.',
      'On approval the content is checked against its form again and handed to createInvoice, the function the invoice screen is built on. It works out every total from the lines itself. The result is a draft bill marked ai_approved.',
      'Posting the draft is a separate click by a person. Then the kernel writes one entry: debits equal credits, it gets the next number, and it is chained to the entry before it by a hash (a fingerprint). The database triggers check all of that once more.'
    ],
    scenarios: [
      { id: 'on', label: 'Model on',
        status: ['PDF bill', 'local model', 'fits the form', 'sure', 'approved', 'draft bill', 'posted'],
        tone: [0, 0, 0, 1, 0, 0, 0],
        text: {
          1: 'The local model gets the text and one instruction: fill in this form. It has no tools, so a sentence hidden in the document cannot make it do anything else.',
          3: 'Ordinary code checks the reading: the lines add up to the total, quantity times price equals each line, net plus VAT equals gross, the VAT fits each rate, the IBAN checksum is right. Everything passes, so the certainty is "sure". The reading is stored as a proposal, with the checks as evidence and the name of the engine that made it.'
        },
        end: 'Model on: the model read the bill, the checks passed, a person approved, the kernel posted.' },
      { id: 'off', label: 'Model off',
        status: ['PDF bill', 'rules', 'fits the form', 'check', 'approved', 'draft bill', 'posted'],
        tone: [0, 0, 0, 2, 0, 0, 0],
        text: {
          1: 'Ollama is not running. The engine notices at once and the rule-based reader takes over: patterns and keywords for Dutch and English invoices. A UBL e-invoice needs no model at all, because it is parsed exactly.',
          3: 'The same checks run, whoever did the reading. In this case the currency is not printed on the bill, which the rules cannot guess. That is a warning, so the certainty is "check" and the person is asked to look. The proposal records "rules" as its engine.'
        },
        end: 'Model off: the rules read the bill, one thing could not be verified, a person looked and approved, the kernel posted.' },
      { id: 'bad', label: 'Model gives no usable answer',
        status: ['PDF bill', 'no answer: rules', 'fits the form', 'check', 'approved', 'draft bill', 'posted'],
        tone: [0, 2, 0, 2, 0, 0, 0],
        text: {
          1: 'The model runs out of time, breaks off its answer, was given a cut-off prompt, or returns something that does not fit the form. Each of these counts as no answer at all. The rule-based reader takes over without anyone having to act.',
          3: 'The same checks run on what the rules read. The currency is not printed, so the certainty is "check". The proposal records "rules" as its engine, so it is clear afterwards that the model was not used.'
        },
        end: 'No usable answer: the model was dropped, the rules read the bill, a person looked and approved, the kernel posted.' },
      { id: 'wrong', label: 'Model misreads a number',
        status: ['PDF bill', 'local model', 'fits the form', 'unsure', 'corrected', 'draft bill', 'posted'],
        tone: [0, 0, 0, 3, 0, 0, 0],
        text: {
          1: 'The model reads a total of € 1.240,00 where the bill says € 1.420,00. Two digits swapped. The answer is still a valid form, so the form check cannot see it.',
          3: 'The checks see it: the lines add up to € 1.420,00, not € 1.240,00. One failed check makes the certainty "unsure". Both numbers are quoted in the evidence; nothing is corrected silently. What the model thinks of its own answer plays no part.',
          4: 'The person sees a proposal marked "unsure" with the failed check on top, next to the document. They correct it or reject it. Nothing has touched the books so far.',
          5: 'Even if it were approved unchanged, the wrong total could not be booked: the form of a proposal has no fields for totals, and createInvoice works them out from the lines. The result is a draft bill marked ai_approved.',
          6: 'What can still slip through is a line that is wrong but consistent with everything else on the page. That is why a person approves, and why a posted entry is corrected with a credit note or a reversal and never by editing it.'
        },
        end: 'Misread number: the checks caught the contradiction, the proposal was marked unsure, a person corrected it, the kernel posted.' }
    ]
  };
  var TONES = ['', 'good', 'warn', 'bad'];

  /** The text of step i (0-based) in a scenario. */
  function flowText(sc, i) { return sc.text[i] || FLOW.common[i]; }

  /** Where the pulse is (0..1 along the track) at time u (0..1): it eases from stop to stop and rests on each. */
  function pulseAt(u, stops) {
    var n = stops.length - 1, x = Math.min(Math.max(u, 0), 1) * n, k = Math.min(Math.floor(x), n - 1), v = x - k;
    var e = v < 0.5 ? 2 * v * v : 1 - 2 * (1 - v) * (1 - v);
    return stops[k] + (stops[k + 1] - stops[k]) * e;
  }

  /** Break a title into two balanced lines for the narrow boxes of the wide layout. */
  function splitTitle(s) {
    var mid = s.length / 2, best = -1;
    for (var i = 0; i < s.length; i++) {
      if (s[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
    }
    return best < 0 ? [s] : [s.slice(0, best), s.slice(best + 1)];
  }

  // ---------------------------------------------------------------- 5. the data model
  // TABLES is generated from src/server/schema.sql (snapshot of 16 Nov 2026): every table with its columns,
  // links to other tables (fk), allowed values (vals), CHECK rules (c, checks), unique rules and triggers with
  // the message each raises. When schema.sql changes this block must be generated again.

  var TABLES = /*SCHEMA*/[
    {"name":"settings","area":"settings","cols":[{"n":"key","t":"text","pk":true},{"n":"value","t":"text","req":true,"note":"JSON or plain string; see docs/ARCHITECTURE.md for keys"}]},
    {"name":"sequences","area":"settings","cols":[{"n":"name","t":"text","pk":true,"note":"'journal', 'sale:2026', 'purchase:2026', 'po:2026'"},{"n":"next","t":"int","req":true}]},
    {"name":"accounts","area":"master","cols":[{"n":"id","t":"int","pk":true},{"n":"code","t":"text","req":true,"uq":true},{"n":"name_nl","t":"text","req":true},{"n":"name_en","t":"text","req":true},{"n":"type","t":"text","req":true,"vals":["asset","liability","equity","revenue","expense"]},{"n":"grp","t":"text","req":true,"note":"reporting group, see shared/types.ts ACCOUNT_GROUPS"},{"n":"role","t":"text","uq":true,"note":"system role (ar, ap, vat_settlement, ...) or NULL"},{"n":"ref_code","t":"text","note":"jurisdiction reference code (NL: RGS)"},{"n":"active","t":"int","req":true,"vals":["0","1"]}]},
    {"name":"tax_codes","area":"master","cols":[{"n":"id","t":"int","pk":true},{"n":"code","t":"text","req":true,"uq":true,"note":"'NL-S-21'"},{"n":"jurisdiction","t":"text","req":true},{"n":"direction","t":"text","req":true,"vals":["sale","purchase"]},{"n":"name_nl","t":"text","req":true},{"n":"name_en","t":"text","req":true},{"n":"rate_bp","t":"int","req":true,"c":"rate_bp BETWEEN 0 AND 10000"},{"n":"treatment","t":"text","req":true,"vals":["standard","reverse_charge","exempt","out_of_scope"]},{"n":"tax_account_id","t":"int","fk":"accounts","note":"output tax (sale) / deductible input tax (purchase)"},{"n":"rc_account_id","t":"int","fk":"accounts","note":"reverse charge: self-assessed tax payable"},{"n":"box_base","t":"text","note":"return box receiving the base amount"},{"n":"box_tax","t":"text","note":"return box receiving tax due"},{"n":"box_deduct","t":"text","note":"return box receiving deductible tax"},{"n":"einvoice_category","t":"text","note":"UNCL5305: S, Z, AE, K, G, E, O"},{"n":"einvoice_reason","t":"text","note":"VATEX exemption reason code"},{"n":"note_nl","t":"text","note":"mandatory invoice wording, e.g. 'Btw verlegd'"},{"n":"note_en","t":"text"},{"n":"active","t":"int","req":true,"vals":["0","1"]}],"checks":["treatment = 'standard' OR direction = 'purchase' OR rate_bp = 0"],"notes":["standard: tax is charged on the document and is part of its total.","reverse_charge: purchase -> buyer self-assesses rate_bp (booked payable AND deductible, not on the document);","sale -> nothing charged, rate_bp must be 0.","exempt / out_of_scope: no tax, rate_bp must be 0."]},
    {"name":"contacts","area":"master","cols":[{"n":"id","t":"int","pk":true},{"n":"kind","t":"text","req":true,"vals":["customer","supplier","both"]},{"n":"name","t":"text","req":true},{"n":"company_no","t":"text","note":"NL: KVK"},{"n":"vat_id","t":"text"},{"n":"iban","t":"text"},{"n":"email","t":"text"},{"n":"phone","t":"text"},{"n":"street","t":"text"},{"n":"postal_code","t":"text"},{"n":"city","t":"text"},{"n":"country","t":"text","req":true,"c":"length(country) = 2"},{"n":"payment_terms_days","t":"int","req":true,"c":"payment_terms_days BETWEEN 0 AND 365"},{"n":"currency","t":"text","req":true,"c":"length(currency) = 3"},{"n":"default_tax_code_id","t":"int","fk":"tax_codes"},{"n":"default_account_id","t":"int","fk":"accounts","note":"usual expense account for a supplier"},{"n":"einvoice_id","t":"text","note":"Peppol participant id, e.g. '0106:12345678'"},{"n":"notes","t":"text"},{"n":"active","t":"int","req":true,"vals":["0","1"]},{"n":"created_at","t":"text","req":true}]},
    {"name":"items","area":"master","cols":[{"n":"id","t":"int","pk":true},{"n":"sku","t":"text","req":true,"uq":true},{"n":"name_nl","t":"text","req":true},{"n":"name_en","t":"text","req":true},{"n":"kind","t":"text","req":true,"vals":["stock","service"]},{"n":"category","t":"text","req":true},{"n":"unit","t":"text","req":true,"vals":["pc","hr","kg","box","day","mo"]},{"n":"sales_price_cents","t":"int","req":true,"c":"sales_price_cents >= 0"},{"n":"purchase_price_cents","t":"int","req":true,"c":"purchase_price_cents >= 0","note":"planning only, never valuation"},{"n":"sales_tax_code_id","t":"int","fk":"tax_codes"},{"n":"purchase_tax_code_id","t":"int","fk":"tax_codes"},{"n":"revenue_account_id","t":"int","fk":"accounts","req":true},{"n":"cogs_account_id","t":"int","fk":"accounts"},{"n":"inventory_account_id","t":"int","fk":"accounts"},{"n":"supplier_id","t":"int","fk":"contacts"},{"n":"lead_time_days","t":"int","req":true,"c":"lead_time_days BETWEEN 0 AND 365"},{"n":"min_order_qty_milli","t":"int","req":true,"c":"min_order_qty_milli > 0"},{"n":"on_hand_milli","t":"int","req":true,"c":"on_hand_milli >= 0"},{"n":"stock_value_cents","t":"int","req":true,"c":"stock_value_cents >= 0"},{"n":"active","t":"int","req":true,"vals":["0","1"]}],"checks":["kind = 'service' OR (cogs_account_id IS NOT NULL AND inventory_account_id IS NOT NULL)","on_hand_milli > 0 OR stock_value_cents = 0"],"notes":["perpetual inventory state: maintained ONLY by the stock_moves trigger below"]},
    {"name":"fx_rates","area":"master","cols":[{"n":"currency","t":"text","req":true,"c":"length(currency) = 3","pk":true},{"n":"date","t":"text","req":true,"pk":true},{"n":"rate_micro","t":"int","req":true,"c":"rate_micro > 0"}]},
    {"name":"journal_entries","area":"ledger","cols":[{"n":"id","t":"int","pk":true},{"n":"entry_no","t":"int","uq":true,"note":"gapless, assigned at posting"},{"n":"date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"description","t":"text","req":true},{"n":"source_type","t":"text","req":true,"vals":["manual","invoice","payment","bank","stock","tax_return","opening","reversal"]},{"n":"source_id","t":"int"},{"n":"reverses_id","t":"int","fk":"journal_entries"},{"n":"origin","t":"text","req":true,"vals":["user","ai_approved","system","seed"]},{"n":"status","t":"text","req":true,"vals":["building","posted"]},{"n":"posted_at","t":"text"},{"n":"prev_hash","t":"text"},{"n":"hash","t":"text"}],"uniques":["reverses_id (only where reverses_id IS NOT NULL)"],"triggers":[{"name":"je_insert_guard","on":"before insert","msgs":["LEDGER_GUARD: entries must be created through the posting engine"],"note":"An entry is born 'building', gets its lines, and is flipped to 'posted' in the same transaction."},{"name":"je_post_guard","on":"before update","msgs":["LEDGER_UNBALANCED: debits must equal credits","LEDGER_EMPTY: an entry needs at least two lines","PERIOD_LOCKED: this date is in a closed period","LEDGER_INCOMPLETE: entry_no, hash and posted_at are required","LEDGER_SEQUENCE: entry numbers must be gapless","LEDGER_CHAIN: prev_hash must equal the hash of the previous entry","LEDGER_GUARD: only posting fields may change when posting"]},{"name":"je_building_guard","on":"before update","msgs":["LEDGER_GUARD: entry_no and hash are set only when posting"]},{"name":"je_immutable_update","on":"before update","msgs":["LEDGER_IMMUTABLE: posted entries cannot be changed; post a reversal"],"note":"source_id may be linked once after posting (document id is known only then); nothing else may change."},{"name":"je_immutable_delete","on":"before delete","msgs":["LEDGER_IMMUTABLE: posted entries cannot be deleted; post a reversal"]}]},
    {"name":"journal_lines","area":"ledger","cols":[{"n":"id","t":"int","pk":true},{"n":"entry_id","t":"int","fk":"journal_entries","req":true},{"n":"line_no","t":"int","req":true},{"n":"account_id","t":"int","fk":"accounts","req":true},{"n":"debit_cents","t":"int","req":true,"c":"debit_cents >= 0"},{"n":"credit_cents","t":"int","req":true,"c":"credit_cents >= 0"},{"n":"currency","t":"text","note":"only when the line originates in a foreign currency"},{"n":"amount_fc","t":"int","note":"signed foreign amount, debit positive"},{"n":"contact_id","t":"int","fk":"contacts"},{"n":"item_id","t":"int","fk":"items"},{"n":"tax_code_id","t":"int","fk":"tax_codes"},{"n":"tax_kind","t":"text","vals":["base","tax","deduct"]},{"n":"memo","t":"text"}],"checks":["(debit_cents > 0 AND credit_cents = 0) OR (credit_cents > 0 AND debit_cents = 0)","(tax_code_id IS NULL) = (tax_kind IS NULL)","(currency IS NULL) = (amount_fc IS NULL)"],"uniques":["entry_id, line_no"],"triggers":[{"name":"jl_immutable_insert","on":"before insert","msgs":["LEDGER_IMMUTABLE: cannot add lines to a posted entry"]},{"name":"jl_immutable_update","on":"before update","msgs":["LEDGER_IMMUTABLE: journal lines cannot be changed"]},{"name":"jl_immutable_delete","on":"before delete","msgs":["LEDGER_IMMUTABLE: journal lines cannot be deleted"]}]},
    {"name":"documents","area":"ai","cols":[{"n":"id","t":"int","pk":true},{"n":"filename","t":"text","req":true},{"n":"mime","t":"text","req":true},{"n":"size","t":"int","req":true},{"n":"sha256","t":"text","req":true,"uq":true,"note":"the same file is never processed twice"},{"n":"path","t":"text","note":"relative to data/uploads"},{"n":"text","t":"text","note":"extracted plain text"},{"n":"kind","t":"text","req":true,"vals":["unknown","purchase_invoice","customer_order","other"]},{"n":"status","t":"text","req":true,"vals":["new","processed","failed"]},{"n":"error","t":"text"},{"n":"received_at","t":"text","req":true}]},
    {"name":"purchase_orders","area":"purchasing","cols":[{"n":"id","t":"int","pk":true},{"n":"number","t":"text","uq":true},{"n":"supplier_id","t":"int","fk":"contacts","req":true},{"n":"status","t":"text","req":true,"vals":["draft","ordered","received","cancelled"]},{"n":"order_date","t":"text","req":true},{"n":"expected_date","t":"text"},{"n":"currency","t":"text","req":true},{"n":"notes","t":"text"},{"n":"origin","t":"text","req":true,"vals":["user","ai_approved","system","seed"]},{"n":"created_at","t":"text","req":true}]},
    {"name":"purchase_order_lines","area":"purchasing","cols":[{"n":"id","t":"int","pk":true},{"n":"po_id","t":"int","fk":"purchase_orders","req":true},{"n":"line_no","t":"int","req":true},{"n":"item_id","t":"int","fk":"items","req":true},{"n":"description","t":"text","req":true},{"n":"qty_milli","t":"int","req":true,"c":"qty_milli > 0"},{"n":"unit_price_fc","t":"int","req":true,"c":"unit_price_fc >= 0"}],"uniques":["po_id, line_no"]},
    {"name":"invoices","area":"invoices","cols":[{"n":"id","t":"int","pk":true},{"n":"kind","t":"text","req":true,"vals":["sale","purchase"]},{"n":"status","t":"text","req":true,"vals":["draft","posted"]},{"n":"number","t":"text","note":"gapless per kind+year, assigned at posting"},{"n":"external_ref","t":"text","note":"purchase: supplier's invoice number; sale: customer reference"},{"n":"contact_id","t":"int","fk":"contacts","req":true},{"n":"issue_date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"due_date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"currency","t":"text","req":true,"c":"length(currency) = 3"},{"n":"fx_rate_micro","t":"int","req":true,"c":"fx_rate_micro > 0"},{"n":"credit_of_id","t":"int","fk":"invoices","note":"set on credit notes (which carry negative quantities)"},{"n":"net_fc","t":"int","req":true},{"n":"tax_fc","t":"int","req":true},{"n":"gross_fc","t":"int","req":true},{"n":"net_cents","t":"int","req":true,"note":"base-currency values, fixed at posting"},{"n":"tax_cents","t":"int","req":true},{"n":"gross_cents","t":"int","req":true},{"n":"paid_fc","t":"int","req":true,"note":"maintained ONLY by the payments trigger"},{"n":"journal_entry_id","t":"int","fk":"journal_entries"},{"n":"document_id","t":"int","fk":"documents"},{"n":"po_id","t":"int","fk":"purchase_orders"},{"n":"notes","t":"text"},{"n":"origin","t":"text","req":true,"vals":["user","ai_approved","system","seed"]},{"n":"created_at","t":"text","req":true},{"n":"posted_at","t":"text"}],"checks":["gross_fc = net_fc + tax_fc","gross_cents = net_cents + tax_cents","(gross_fc >= 0 AND paid_fc >= 0 AND paid_fc <= gross_fc) OR (gross_fc < 0 AND paid_fc <= 0 AND paid_fc >= gross_fc)","due_date >= issue_date"],"notes":["totals are computed by core/documents.ts only; never trusted from clients or AI"],"uniques":["kind, number (only where number IS NOT NULL)","contact_id, external_ref (only where kind = 'purchase' AND external_ref IS NOT NULL)"],"triggers":[{"name":"invoices_post_guard","on":"before update","msgs":["DOCUMENT_INCOMPLETE: number, posted_at and a posted journal entry are required","DOCUMENT_EMPTY: a document needs at least one line","DOCUMENT_TOTALS: net must equal the sum of the lines"]},{"name":"invoices_immutable_update","on":"before update","msgs":["DOCUMENT_IMMUTABLE: posted documents cannot be changed; create a credit note"]},{"name":"invoices_immutable_delete","on":"before delete","msgs":["DOCUMENT_IMMUTABLE: posted documents cannot be deleted; create a credit note"]}]},
    {"name":"invoice_lines","area":"invoices","cols":[{"n":"id","t":"int","pk":true},{"n":"invoice_id","t":"int","fk":"invoices","req":true},{"n":"line_no","t":"int","req":true},{"n":"item_id","t":"int","fk":"items"},{"n":"description","t":"text","req":true},{"n":"qty_milli","t":"int","req":true,"c":"qty_milli <> 0","note":"negative on credit notes"},{"n":"unit_price_fc","t":"int","req":true,"c":"unit_price_fc >= 0","note":"excl. tax"},{"n":"discount_bp","t":"int","req":true,"c":"discount_bp BETWEEN 0 AND 10000"},{"n":"tax_code_id","t":"int","fk":"tax_codes","req":true},{"n":"account_id","t":"int","fk":"accounts","req":true,"note":"revenue (sale) / expense or inventory (purchase)"},{"n":"net_fc","t":"int","req":true,"note":"computed by core"}],"uniques":["invoice_id, line_no"],"triggers":[{"name":"invoice_lines_immutable_insert","on":"before insert","msgs":["DOCUMENT_IMMUTABLE: cannot add lines to a posted document"]},{"name":"invoice_lines_immutable_update","on":"before update","msgs":["DOCUMENT_IMMUTABLE: lines of a posted document cannot be changed"]},{"name":"invoice_lines_immutable_delete","on":"before delete","msgs":["DOCUMENT_IMMUTABLE: lines of a posted document cannot be deleted"]}]},
    {"name":"bank_accounts","area":"bank","cols":[{"n":"id","t":"int","pk":true},{"n":"name","t":"text","req":true},{"n":"iban","t":"text","req":true,"uq":true},{"n":"currency","t":"text","req":true,"c":"length(currency) = 3"},{"n":"account_id","t":"int","fk":"accounts","req":true,"uq":true,"note":"its ledger account"}]},
    {"name":"bank_transactions","area":"bank","cols":[{"n":"id","t":"int","pk":true},{"n":"bank_account_id","t":"int","fk":"bank_accounts","req":true},{"n":"date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"amount_cents","t":"int","req":true,"c":"amount_cents <> 0","note":"+ money in, - money out"},{"n":"counterparty_name","t":"text"},{"n":"counterparty_iban","t":"text"},{"n":"description","t":"text","req":true},{"n":"external_id","t":"text","note":"bank reference or import hash (de-duplication)"},{"n":"status","t":"text","req":true,"vals":["open","reconciled"]},{"n":"journal_entry_id","t":"int","fk":"journal_entries"},{"n":"manual","t":"int","req":true,"vals":["0","1"],"note":"created by 'record payment', not imported"},{"n":"created_at","t":"text","req":true}],"checks":["(status = 'reconciled') = (journal_entry_id IS NOT NULL)"],"uniques":["bank_account_id, external_id (only where external_id IS NOT NULL)"]},
    {"name":"payments","area":"bank","cols":[{"n":"id","t":"int","pk":true},{"n":"invoice_id","t":"int","fk":"invoices","req":true},{"n":"date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"amount_fc","t":"int","req":true,"c":"amount_fc <> 0","note":"invoice currency"},{"n":"amount_cents","t":"int","req":true,"note":"carrying amount relieved from AR/AP (base currency)"},{"n":"method","t":"text","req":true,"vals":["bank","credit_note"]},{"n":"bank_tx_id","t":"int","fk":"bank_transactions"},{"n":"journal_entry_id","t":"int","fk":"journal_entries","note":"NULL for credit_note set-off (no ledger effect)"},{"n":"created_at","t":"text","req":true}],"notes":["A payment settles (part of) one posted invoice. amount_fc has the sign of the invoice's gross (negative for credit notes); a row with the opposite sign undoes an earlier payment."],"triggers":[{"name":"payments_insert_guard","on":"before insert","msgs":["PAYMENT_GUARD: only posted documents can be paid"]},{"name":"payments_apply","on":"after insert","msgs":[],"note":"The CHECK on invoices.paid_fc makes over-payment impossible."},{"name":"payments_immutable_update","on":"before update","msgs":["PAYMENT_IMMUTABLE: payments cannot be changed; undo and re-enter"]},{"name":"payments_immutable_delete","on":"before delete","msgs":["PAYMENT_IMMUTABLE: payments cannot be deleted; undo and re-enter"]}]},
    {"name":"stock_moves","area":"stock","cols":[{"n":"id","t":"int","pk":true},{"n":"item_id","t":"int","fk":"items","req":true},{"n":"date","t":"text","req":true,"c":"written as YYYY-MM-DD"},{"n":"qty_milli","t":"int","req":true,"c":"qty_milli <> 0","note":"+ in, - out"},{"n":"value_cents","t":"int","req":true,"note":"signed like qty (moving-average valuation)"},{"n":"reason","t":"text","req":true,"vals":["purchase","sale","sale_return","purchase_return","adjustment","opening"]},{"n":"invoice_line_id","t":"int","fk":"invoice_lines"},{"n":"journal_entry_id","t":"int","fk":"journal_entries","req":true}],"checks":["(qty_milli > 0 AND value_cents >= 0) OR (qty_milli < 0 AND value_cents <= 0)"],"triggers":[{"name":"stock_moves_insert_guard","on":"before insert","msgs":["STOCK_GUARD: only stock items can have stock movements"]},{"name":"stock_moves_apply","on":"after insert","msgs":[],"note":"The CHECKs on items make negative stock and negative stock value impossible."},{"name":"stock_moves_immutable_update","on":"before update","msgs":["STOCK_IMMUTABLE: stock movements cannot be changed"]},{"name":"stock_moves_immutable_delete","on":"before delete","msgs":["STOCK_IMMUTABLE: stock movements cannot be deleted"]}]},
    {"name":"tax_returns","area":"tax","cols":[{"n":"id","t":"int","pk":true},{"n":"jurisdiction","t":"text","req":true},{"n":"period_start","t":"text","req":true},{"n":"period_end","t":"text","req":true},{"n":"boxes","t":"text","req":true,"note":"JSON snapshot exactly as filed"},{"n":"payable_cents","t":"int","req":true,"note":"+ to pay, - to receive"},{"n":"due_date","t":"text","req":true},{"n":"journal_entry_id","t":"int","fk":"journal_entries","note":"settlement entry (NULL when nothing to settle)"},{"n":"filed_at","t":"text","req":true}],"checks":["period_end >= period_start"],"uniques":["jurisdiction, period_start"],"triggers":[{"name":"tax_returns_immutable_update","on":"before update","msgs":["TAX_RETURN_IMMUTABLE: a filed return cannot be changed"]},{"name":"tax_returns_immutable_delete","on":"before delete","msgs":["TAX_RETURN_IMMUTABLE: a filed return cannot be deleted"]}]},
    {"name":"proposals","area":"ai","cols":[{"n":"id","t":"int","pk":true},{"n":"kind","t":"text","req":true,"vals":["bill","invoice","bank_match","purchase_order","journal","contact","reminder"]},{"n":"status","t":"text","req":true,"vals":["pending","approved","rejected","superseded"]},{"n":"title_nl","t":"text","req":true},{"n":"title_en","t":"text","req":true},{"n":"payload","t":"text","req":true,"note":"JSON, schema per kind in shared/types.ts"},{"n":"evidence","t":"text","req":true,"note":"JSON: Evidence[] (why, checks passed/failed, field confidence)"},{"n":"confidence","t":"int","req":true,"c":"confidence BETWEEN 0 AND 100"},{"n":"engine","t":"text","req":true,"note":"'rules' | 'ollama:<model>' | 'autopilot'"},{"n":"dedupe_key","t":"text","uq":true,"note":"the same suggestion is never made twice"},{"n":"document_id","t":"int","fk":"documents"},{"n":"bank_tx_id","t":"int","fk":"bank_transactions"},{"n":"result_type","t":"text","note":"what approval created: 'invoice' | 'purchase_order' | ..."},{"n":"result_id","t":"int"},{"n":"created_at","t":"text","req":true},{"n":"decided_at","t":"text"}],"notes":["The ONLY thing AI code may write. Approval hands `payload` to the deterministic core."]},
    {"name":"insight_state","area":"ai","cols":[{"n":"key","t":"text","pk":true,"note":"stable insight key, e.g. 'stockout:ESP-1KG'"},{"n":"dismissed_until","t":"text","req":true,"note":"date; '9999-12-31' = permanently"}]},
    {"name":"audit_log","area":"ai","cols":[{"n":"id","t":"int","pk":true},{"n":"at","t":"text","req":true},{"n":"actor","t":"text","req":true,"note":"'user' | 'ai:<engine>' | 'system' | 'seed'"},{"n":"action","t":"text","req":true,"note":"'invoice.post', 'proposal.approve', ..."},{"n":"entity","t":"text","req":true},{"n":"entity_id","t":"int"},{"n":"detail","t":"text","note":"JSON"}],"triggers":[{"name":"audit_log_immutable_update","on":"before update","msgs":["AUDIT_IMMUTABLE: the audit log is append-only"]},{"name":"audit_log_immutable_delete","on":"before delete","msgs":["AUDIT_IMMUTABLE: the audit log is append-only"]}]}
  ]/*END SCHEMA*/;

  var AREAS = [
    { id: 'ledger', title: 'General ledger' },
    { id: 'invoices', title: 'Invoices' },
    { id: 'bank', title: 'Bank and payments' },
    { id: 'master', title: 'Master data' },
    { id: 'stock', title: 'Stock' },
    { id: 'purchasing', title: 'Purchasing' },
    { id: 'tax', title: 'Tax returns' },
    { id: 'ai', title: 'AI inbox and audit' },
    { id: 'settings', title: 'Settings, numbering' }
  ];

  var TABLE_TEXT = {
    settings: 'The company profile and switches such as the lock date, each stored as a key with a value.',
    sequences: 'The next free number of every numbered series: journal entries, sales invoices, bills and purchase orders.',
    accounts: 'The chart of accounts: every ledger account with its type, its reporting group and, for some, a system role such as "receivables".',
    tax_codes: 'The VAT situations: the rate, the treatment, the accounts the tax goes to and the return boxes it feeds.',
    contacts: 'Customers and suppliers.',
    items: 'Products and services. For a stock item also the quantity on hand and its value, which only a trigger may change.',
    fx_rates: 'Exchange rates per currency and day.',
    journal_entries: 'The header of every booking: number, date, description, where it came from and the hash that chains it to the entry before.',
    journal_lines: 'The debit and credit lines of an entry in whole cents, with the tax tag that feeds the VAT return.',
    documents: 'Files dropped into the inbox, with a fingerprint so the same file is never processed twice.',
    purchase_orders: 'Orders placed with suppliers. An order has no effect on the ledger.',
    purchase_order_lines: 'The items, quantities and prices on an order.',
    invoices: 'Sales invoices, purchase bills and credit notes: draft or posted, with the totals the kernel computed.',
    invoice_lines: 'The lines of an invoice: quantity, price, discount, tax code and ledger account.',
    bank_accounts: 'The bank accounts of the company, each tied to one ledger account.',
    bank_transactions: 'Bank lines, open or reconciled (matched to a journal entry).',
    payments: 'Which amount settled which invoice. Adding one raises the paid amount of the invoice through a trigger.',
    stock_moves: 'Every movement of stock in or out, with its value. Adding one updates the item through a trigger.',
    tax_returns: 'Filed VAT returns: a snapshot of the boxes exactly as filed.',
    proposals: 'Suggestions from the AI or from rules, waiting for a person. The only table AI code may write.',
    insight_state: 'Which insights the user has dismissed, and until when.',
    audit_log: 'An append-only record of who did what.'
  };

  function tableByName(name) { return TABLES.filter(function (t) { return t.name === name; })[0]; }
  /** Names of the other tables this table points to, and of the tables that point to it. Self-links are left out. */
  function relations(name) {
    var out = [], inc = [];
    var t = tableByName(name);
    t.cols.forEach(function (c) { if (c.fk && c.fk !== name && out.indexOf(c.fk) < 0) out.push(c.fk); });
    TABLES.forEach(function (o) {
      if (o.name !== name && o.cols.some(function (c) { return c.fk === name; })) inc.push(o.name);
    });
    return { out: out, inc: inc };
  }
  function schemaStats() {
    var s = { tables: TABLES.length, cols: 0, links: 0, triggers: 0, refusing: 0 };
    TABLES.forEach(function (t) {
      s.cols += t.cols.length;
      s.links += t.cols.filter(function (c) { return c.fk; }).length;
      (t.triggers || []).forEach(function (tr) { s.triggers++; if (tr.msgs.length) s.refusing++; });
    });
    return s;
  }

  /** Area groups as columns of table boxes; each group goes into the shortest column so far. */
  function erdLayout(W) {
    var cols = Math.max(2, Math.min(5, Math.floor(W / 176)));
    var gap = 12, colW = (W - gap * (cols - 1)) / cols, bh = 40, bgap = 6, head = 26, inset = 6; // 40: a table box is a touch target
    var heights = [], boxes = {}, groups = [];
    for (var i = 0; i < cols; i++) heights.push(0);
    AREAS.forEach(function (a) {
      var ts = TABLES.filter(function (t) { return t.area === a.id; });
      var c = heights.indexOf(Math.min.apply(null, heights));
      var x = c * (colW + gap), y = heights[c], gh = head + ts.length * (bh + bgap) + inset - bgap + 2;
      groups.push({ id: a.id, title: a.title, x: x, y: y, w: colW, h: gh });
      ts.forEach(function (t, k) { boxes[t.name] = { x: x + inset, y: y + head + k * (bh + bgap), w: colW - 2 * inset, h: bh, col: c }; });
      heights[c] += gh + gap;
    });
    return { boxes: boxes, groups: groups, height: Math.max.apply(null, heights) - gap + 1 };
  }

  /** A curve between two table boxes: side to side across columns, a bulge to the right within one column. */
  function erdCurve(a, b) {
    var y1 = a.y + a.h / 2, y2 = b.y + b.h / 2, x1, x2, c1, c2;
    if (a.col === b.col) { x1 = a.x + a.w; x2 = b.x + b.w; c1 = x1 + 22; c2 = x2 + 22; }
    else if (a.x < b.x) { x1 = a.x + a.w; x2 = b.x; c1 = c2 = (x1 + x2) / 2; }
    else { x1 = a.x; x2 = b.x + b.w; c1 = c2 = (x1 + x2) / 2; }
    return { d: 'M' + x1 + ',' + y1 + 'C' + c1 + ',' + y1 + ' ' + c2 + ',' + y2 + ' ' + x2 + ',' + y2, x1: x1, y1: y1, x2: x2, y2: y2 };
  }

  // ---------------------------------------------------------------- 6. money without floats
  // Ports of the rules in src/shared/money.ts; Helder.money (site.js) does the exact arithmetic.

  /** "2,5" with digits 3 -> 2500. Null when the text is not a plain number with at most `digits` decimals. */
  function parseScaled(text, digits) {
    var m = /^(-?)(\d{1,7})(?:[.,](\d+))?$/.exec(String(text).replace(/[\s€]/g, ''));
    if (!m || (m[3] || '').length > digits) return null;
    var n = Number(m[2]) * Math.pow(10, digits) + Number(((m[3] || '') + '0000000').slice(0, digits) || 0);
    return m[1] ? -n : n;
  }

  /** n / 10^pow as exact text plus the pieces a number line needs. n is a BigInt. */
  function exactOver(n, pow) {
    var d = BigInt(10) ** BigInt(pow), neg = n < 0n, abs = neg ? -n : n;
    var whole = abs / d, rem = abs % d;
    var digits = (String(d).slice(1) + String(rem)).slice(-pow).replace(/0+$/, '');
    return { neg: neg, whole: Number(whole), frac: Number(rem) / Number(d), exact: rem === 0n,
      text: (neg ? '-' : '') + String(whole) + (digits ? ',' + digits : '') };
  }

  /**
   * One invoice line the way the kernel computes it, next to two ways it does not.
   * qty in thousandths, price in cents, discount and rate in basis points.
   */
  function roundingCase(qty, price, discBp, rateBp) {
    var net = H.money.lineNet(qty, price, discBp), tax = H.money.taxOn(net, rateBp);
    var stepwise = H.money.mulDiv(H.money.mulDiv(qty, price, 1000), 10000 - discBp, 10000); // rounding after every step
    return {
      net: net, tax: tax, stepwise: stepwise,
      netExact: exactOver(BigInt(qty) * BigInt(10000 - discBp) * BigInt(price), 7),
      taxExact: exactOver(BigInt(net) * BigInt(rateBp), 4),
      float: (qty / 1000) * (price / 100) * (1 - discBp / 10000) // what floating point makes of the same line, in euros
    };
  }

  // ---------------------------------------------------------------- 7. the VAT return from tagged lines
  // Sources: src/server/jurisdictions/nl/taxcodes.ts and taxreturn.ts, ARCHITECTURE.md sections 4.5 and 8.

  var VAT = {
    // posted journal lines of one made-up quarter; `part` says which half of the box the line feeds
    lines: [
      { id: 'a', doc: 'Sales invoices at 21%', account: '8000 Goods revenue Netherlands', code: 'NL-S-21', kind: 'base', box: '1a', part: 'base', cents: 123456 },
      { id: 'b', doc: 'Sales invoices at 21%', account: '1500 Output VAT 21%', code: 'NL-S-21', kind: 'tax', box: '1a', part: 'tax', cents: 25926 },
      { id: 'c', doc: 'Sales invoices at 9%', account: '8000 Goods revenue Netherlands', code: 'NL-S-9', kind: 'base', box: '1b', part: 'base', cents: 43000 },
      { id: 'd', doc: 'Sales invoices at 9%', account: '1510 Output VAT 9%', code: 'NL-S-9', kind: 'tax', box: '1b', part: 'tax', cents: 3870 },
      { id: 'e', doc: 'Goods sold to a business in Belgium', account: '8010 Goods revenue EU', code: 'NL-S-EU-G', kind: 'base', box: '3b', part: 'base', cents: 80000 },
      { id: 'f', doc: 'Service bought from a business in Germany', account: '4535 Software and IT', code: 'NL-P-EU-S', kind: 'base', box: '4b', part: 'base', cents: 50000 },
      { id: 'g', doc: 'Service bought from a business in Germany', account: '1520 Self-assessed VAT', code: 'NL-P-EU-S', kind: 'tax', box: '4b', part: 'tax', cents: 10500 },
      { id: 'h', doc: 'Service bought from a business in Germany', account: '1530 Input VAT', code: 'NL-P-EU-S', kind: 'deduct', box: '5b', part: 'tax', cents: 10500 },
      { id: 'i', doc: 'Purchase bills at 21%', account: '1530 Input VAT', code: 'NL-P-21', kind: 'deduct', box: '5b', part: 'tax', cents: 10542 },
      { id: 'j', doc: 'Purchase bills at 9%', account: '1530 Input VAT', code: 'NL-P-9', kind: 'deduct', box: '5b', part: 'tax', cents: 10800 }
    ],
    boxes: [
      { code: '1a', label: 'Supplies taxed at the standard rate', due: true },
      { code: '1b', label: 'Supplies taxed at the reduced rate', due: true },
      { code: '3b', label: 'Supplies to or services in EU countries', due: true },
      { code: '4b', label: 'Supplies and services from EU countries', due: true },
      { code: '5b', label: 'Input VAT', due: false }
    ]
  };

  function floorEuro(cents) { return cents - (((cents % 100) + 100) % 100); }
  function ceilEuro(cents) { return -floorEuro(-cents); }

  /**
   * The Dutch rounding order (finalize in jurisdictions/nl/taxreturn.ts): add the exact cents per box, round every
   * box on its own in the taxpayer's favour (tax due down, input tax up, turnover to the nearest euro), and only
   * then add up 5a and the total.
   */
  function vatReturn(lines) {
    var raw = {}, rows = [], due = 0, rawDue = 0;
    VAT.boxes.forEach(function (b) { raw[b.code] = { base: 0, tax: 0 }; });
    lines.forEach(function (l) { raw[l.box][l.part] += l.cents; });
    VAT.boxes.forEach(function (b) {
      if (!b.due) return;
      var r = raw[b.code], f = { base: H.money.mulDiv(r.base, 1, 100) * 100, tax: floorEuro(r.tax) };
      due += f.tax; rawDue += r.tax;
      rows.push({ code: b.code, label: b.label, raw: r, filed: f });
    });
    var deduct = ceilEuro(raw['5b'].tax);
    return {
      rows: rows, raw: raw,
      due: due, deduct: deduct, payable: due - deduct,
      rawDeduct: raw['5b'].tax, rawPayable: rawDue - raw['5b'].tax,
      rounding: (rawDue - raw['5b'].tax) - (due - deduct) // the cents that go to the rounding account at settlement
    };
  }

  // ---------------------------------------------------------------- 9. forecasting
  // A drawing of the method in src/shared/forecast/cash.ts with hand-set, made-up weekly amounts in euros.
  // known = open invoices and bills, recurring costs, known tax; projected = forecast sales and costs, estimated tax.

  var CASH = {
    opening: 18500,
    bandShare: 0.22, // toy: the band is this share of the forecast sales received so far (see the caption)
    weeks: [
      ['W47', 6200, 4100, 0, 300], ['W48', 5400, 6900, 300, 500], ['W49', 3800, 2300, 900, 900], ['W50', 2600, 2100, 1900, 1400],
      ['W51', 1400, 1900, 2800, 1800], ['W52', 600, 7100, 3300, 2100], ['W53', 300, 900, 3600, 2300], ['W01', 0, 800, 4000, 2500],
      ['W02', 0, 700, 4100, 2600], ['W03', 0, 700, 4200, 2600], ['W04', 0, 7200, 4200, 9800], ['W05', 0, 600, 4300, 2700],
      ['W06', 0, 600, 4400, 2800]
    ]
  };

  /** Chain the balance through the weeks, once with every flow and once with the known flows only. */
  function cashSeries() {
    var bal = CASH.opening, known = CASH.opening, cum = 0;
    return CASH.weeks.map(function (w, i) {
      bal += w[1] - w[2] + w[3] - w[4];
      known += w[1] - w[2];
      cum += w[3];
      var half = Math.round(CASH.bandShare * cum);
      return { i: i, label: w[0], kin: w[1], kout: w[2], pin: w[3], pout: w[4], closing: bal, knownOnly: known, lower: bal - half, upper: bal + half };
    });
  }

  var SERVICE_Z = { 90: 1.28, 95: 1.645, 98: 2.05, 99: 2.33 }; // as SERVICE_Z in src/shared/forecast/demand.ts
  var COVER_DAYS = 28, MIN_ORDER = 50;

  /**
   * Reorder advice in whole units, with the arithmetic of replenishment() in src/shared/forecast/demand.ts for an
   * item with steady demand and no open orders. Lead-time variation is taken as 20% of the lead time, as the
   * product does when fewer than three deliveries have been measured.
   */
  function reorder(i) {
    var leadSd = 0.2 * i.lead, z = SERVICE_Z[i.service];
    var safety = Math.round(z * Math.sqrt(i.lead * i.sd * i.sd + i.demand * i.demand * leadSd * leadSd));
    var point = i.demand * i.lead + safety, qty = 0;
    if (i.stock <= point) {
      var need = point + i.demand * COVER_DAYS - i.stock, rest = need % MIN_ORDER;
      qty = rest ? need - rest + MIN_ORDER : need;
    }
    var stockout = Math.ceil(i.stock / i.demand), orderBy = Math.max(0, stockout - i.lead);
    return { safety: safety, point: point, qty: qty, stockout: stockout, orderBy: orderBy, alert: orderBy <= 7,
      cover: Math.floor(i.stock / i.demand), z: z, leadSd: leadSd };
  }

  // The pure parts, for the node check and for anyone who wants to poke at them in the console.
  H.arch = { SYSTEM: SYSTEM, FLOW: FLOW, TABLES: TABLES, AREAS: AREAS, TABLE_TEXT: TABLE_TEXT, VAT: VAT, CASH: CASH,
    systemLayout: systemLayout, linkEnds: linkEnds, flowText: flowText, pulseAt: pulseAt, relations: relations,
    schemaStats: schemaStats, erdLayout: erdLayout, erdCurve: erdCurve, parseScaled: parseScaled, exactOver: exactOver,
    roundingCase: roundingCase, vatReturn: vatReturn, cashSeries: cashSeries, reorder: reorder };

  if (typeof document === 'undefined') return;

  // ================================================================ DOM helpers

  /** h('div', { class, text, onclick, ... }, children) -> element. Falsy children are skipped. */
  function h(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      var v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'text') el.textContent = v;
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    [].concat(kids || []).forEach(function (kid) { if (kid) el.append(kid); });
    return el;
  }
  function canAnimate() { return !!(M && M.animate) && !H.reduced(); }
  function seg(label, options, onPick) {
    var el = h('div', { class: 'seg', role: 'group', 'aria-label': label });
    var api = {
      el: el,
      set: function (value) {
        Array.prototype.forEach.call(el.children, function (b) { b.setAttribute('aria-pressed', String(b.value === String(value))); });
      }
    };
    options.forEach(function (o) {
      el.append(h('button', { type: 'button', value: o.value, text: o.label, onclick: function () { api.set(o.value); onPick(o.value); } }));
    });
    return api;
  }
  /** Make SVG groups act as buttons for mouse, touch and keyboard. */
  function pressable(sel, onPress) {
    sel.attr('tabindex', 0).attr('role', 'button')
      .on('click', function (ev, d) { onPress(d, ev); })
      .on('keydown', function (ev, d) {
        if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onPress(d, ev); }
      });
  }
  function dl(pairs) {
    return h('dl', {}, pairs.filter(Boolean).map(function (p) { return h('div', {}, [h('dt', { text: p[0] }), h('dd', {}, p[1])]); }));
  }
  function fold(summary, body) {
    return h('details', { class: 'fold' }, [h('summary', { text: summary }), h('div', { class: 'fold-body' }, body)]);
  }
  function table(head, rows, numericFrom) {
    function cell(tag, v, i) { return h(tag, { class: numericFrom != null && i >= numericFrom ? 'num' : null, text: v }); }
    return h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, [
      h('thead', {}, h('tr', {}, head.map(function (v, i) { return cell('th', v, i); }))),
      h('tbody', {}, rows.map(function (r) { return h('tr', {}, r.map(function (v, i) { return cell('td', v, i); })); }))
    ]));
  }

  /**
   * Register a visual. build(root) fills a detached element and may return a function that runs once the
   * element is in the page (for anything that needs a width). The fallback children of the mount stay until
   * build() has finished without an error.
   */
  function register(name, needsD3, build) {
    H.viz[name] = function (el) {
      if (needsD3 && typeof d3 === 'undefined') return;
      var root = h('div', { class: 'arch-viz' });
      var ready = build(root);
      el.replaceChildren(root);
      if (ready) ready();
    };
  }

  // ================================================================ 1. system diagram

  function buildSystem(root) {
    var byId = {}, sel = 'core', geo = null;
    SYSTEM.nodes.forEach(function (n) { byId[n.id] = n; });
    var host = h('div');
    var panel = h('div', { class: 'arch-panel', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'group')
      .attr('aria-label', 'System diagram. Inside the frame "this computer": the browser app, the local API, the AI layer, the optional Ollama program, the financial kernel, the country pack, the SQLite file and the shared TypeScript code. Outside the frame: the internet, with no connection to it. Choose a part to read what it does.');
    var defs = svg.append('defs');
    ['', ' on'].forEach(function (cls, i) {
      defs.append('marker').attr('id', 'arch-arrow' + i).attr('viewBox', '0 0 10 10').attr('refX', 9).attr('refY', 5)
        .attr('markerWidth', 7).attr('markerHeight', 7).attr('orient', 'auto-start-reverse')
        .append('path').attr('d', 'M0,0L10,5L0,10z').attr('class', 'arch-arrow' + cls);
    });

    function talks(id) {
      var out = [];
      SYSTEM.links.forEach(function (l) {
        if (l[0] === id) out.push(h('div', { text: 'To ' + byId[l[1]].title + ': ' + l[2] + '.' }));
        if (l[1] === id) out.push(h('div', { text: 'From ' + byId[l[0]].title + ': ' + l[2] + '.' }));
      });
      return out;
    }
    function showPanel() {
      var n = byId[sel], t = talks(sel);
      panel.replaceChildren(h('h4', { text: n.title }), dl([
        ['What it does', n.does],
        ['What it may never do', n.never],
        t.length ? ['Connections', t] : null,
        ['Where it lives', n.code],
        ['Status on 16 Nov 2026', n.status]
      ]));
    }
    function paint() {
      if (!geo) return;
      geo.node.classed('on', function (d) { return d.id === sel; }).attr('aria-pressed', function (d) { return String(d.id === sel); });
      geo.link.classed('on', function (l) { return l[0] === sel || l[1] === sel; })
        .attr('marker-end', function (l) { return 'url(#arch-arrow' + (l[0] === sel || l[1] === sel ? 1 : 0) + ')'; });
    }
    function select(id) { sel = id; paint(); showPanel(); }

    function draw(W) {
      var lay = systemLayout(W), B = lay.boxes;
      svg.attr('viewBox', '0 0 ' + W + ' ' + lay.height);
      svg.selectAll('g.arch-layer').remove();
      var g = svg.append('g').attr('class', 'arch-layer');
      g.append('rect').attr('class', 'arch-frame').attr('rx', 16)
        .attr('x', lay.frame.x).attr('y', lay.frame.y).attr('width', lay.frame.w).attr('height', lay.frame.h);
      g.append('text').attr('class', 'arch-cap').attr('x', lay.frame.x + 14).attr('y', lay.frame.y + 18).text('THIS COMPUTER');

      // the cut line to the internet
      var cx = W / 2, y1 = lay.frame.y + lay.frame.h, y2 = B.net.y, my = (y1 + y2) / 2;
      g.append('line').attr('class', 'arch-cut').attr('x1', cx).attr('x2', cx).attr('y1', y1).attr('y2', my - 9);
      g.append('line').attr('class', 'arch-cut').attr('x1', cx).attr('x2', cx).attr('y1', my + 9).attr('y2', y2);
      g.append('path').attr('class', 'arch-cross').attr('d', 'M' + (cx - 6) + ',' + (my - 6) + 'l12,12M' + (cx + 6) + ',' + (my - 6) + 'l-12,12');
      g.append('text').attr('class', 'arch-sub').attr('x', cx + 14).attr('y', my + 4).text('no connection');

      var link = g.selectAll('line.arch-link').data(SYSTEM.links).join('line').attr('class', 'edge arch-link')
        .each(function (l) {
          var e = linkEnds(B[l[0]], B[l[1]]);
          d3.select(this).attr('x1', e[0][0]).attr('y1', e[0][1]).attr('x2', e[1][0]).attr('y2', e[1][1]);
        });

      var node = g.selectAll('g.arch-node').data(SYSTEM.nodes).join('g').attr('class', function (d) { return 'arch-node arch-node-' + d.id; })
        .attr('transform', function (d) { return 'translate(' + B[d.id].x + ',' + B[d.id].y + ')'; })
        .attr('aria-label', function (d) { return d.title + ': ' + d.sub; });
      node.append('rect').attr('rx', 10).attr('width', function (d) { return B[d.id].w; }).attr('height', function (d) { return B[d.id].h; });
      node.each(function (d) {
        var b = B[d.id], me = d3.select(this), subs = !lay.wide && d.subNarrow ? d.subNarrow : [d.sub];
        var y0 = b.h / 2 - (subs.length * 15) / 2 + 2;
        me.append('text').attr('class', 'lbl').attr('text-anchor', 'middle').attr('x', b.w / 2).attr('y', y0).text(d.title);
        subs.forEach(function (s, k) {
          me.append('text').attr('class', 'arch-sub').attr('text-anchor', 'middle').attr('x', b.w / 2).attr('y', y0 + 17 + k * 14).text(s);
        });
      });
      pressable(node, function (d) { select(d.id); });
      geo = { node: node, link: link };
      paint();
    }

    root.append(
      h('div', { class: 'arch-two' }, [host, panel]),
      fold('The same diagram as a list', SYSTEM.nodes.map(function (n) {
        return h('p', {}, [h('strong', { text: n.title + '. ' }), n.does + ' It may never: ' + n.never.charAt(0).toLowerCase() + n.never.slice(1) + ' Where: ' + n.code]);
      }))
    );
    showPanel();
    return function () { H.onResize(host, draw); };
  }

  // ================================================================ 3. the life of a proposal

  function buildFlow(root) {
    var N = FLOW.steps.length, state = { sc: 0, u: 0 }, anim = null, geo = null;
    var host = h('div');
    var live = h('p', { class: 'sr-only', 'aria-live': 'polite' });
    var list = h('ol', { class: 'arch-steps' });
    var svg = d3.select(host).append('svg').attr('role', 'img');
    var items = [];

    function scenario() { return FLOW.scenarios[state.sc]; }
    function fill() {
      var sc = scenario();
      items = FLOW.steps.map(function (title, i) {
        var tone = TONES[sc.tone[i]];
        return h('li', {}, [
          h('strong', {}, [title + ' ', h('span', { class: 'status' + (tone === 'good' ? ' good' : tone === 'bad' ? ' bad' : tone === 'warn' ? ' warn' : ''), text: sc.status[i] })]),
          flowText(sc, i)
        ]);
      });
      list.replaceChildren.apply(list, items);
      svg.attr('aria-label', 'Seven stops on one line for the case "' + sc.label + '": ' +
        FLOW.steps.map(function (t, i) { return t + ' (' + sc.status[i] + ')'; }).join(', ') +
        '. A dashed boundary after stop ' + FLOW.fence + ' marks where the AI side ends.');
    }

    function draw(W) {
      var wide = W >= 860, pts, box, height, sc = scenario();
      if (wide) {
        var gap = 20, bw = Math.min(180, (W - gap * (N - 1)) / N), x0 = (W - bw * N - gap * (N - 1)) / 2;
        pts = FLOW.steps.map(function (_, i) { return { x: x0 + bw / 2 + i * (bw + gap), y: 140 }; });
        box = function (p) { return { x: p.x - bw / 2, y: 30, w: bw, h: 80 }; };
        height = 160;
      } else {
        pts = FLOW.steps.map(function (_, i) { return { x: 16, y: 28 + i * 64 + (i >= FLOW.fence ? 46 : 0) }; });
        box = function (p) { return { x: 40, y: p.y - 24, w: W - 41, h: 48 }; };
        height = pts[N - 1].y + 30;
      }
      var a = pts[0], z = pts[N - 1], len = Math.hypot(z.x - a.x, z.y - a.y);
      var track = 'M' + a.x + ',' + a.y + 'L' + z.x + ',' + z.y;
      var fx = (pts[FLOW.fence - 1].x + pts[FLOW.fence].x) / 2, fy = (pts[FLOW.fence - 1].y + pts[FLOW.fence].y) / 2;

      svg.attr('viewBox', '0 0 ' + W + ' ' + height).selectAll('*').remove();
      svg.append('line').attr('class', 'arch-fence')
        .attr('x1', wide ? fx : 0).attr('x2', wide ? fx : W).attr('y1', wide ? 2 : fy).attr('y2', wide ? height - 2 : fy);
      svg.append('text').attr('class', 'arch-side').attr('text-anchor', wide ? 'end' : 'start')
        .attr('x', wide ? fx - 10 : 40).attr('y', wide ? 16 : fy - 8).text('AI side: can only write a proposal');
      svg.append('text').attr('class', 'arch-side')
        .attr('x', wide ? fx + 10 : 40).attr('y', wide ? 16 : fy + 18).text('Books side: only the kernel writes');

      svg.append('path').attr('class', 'edge').attr('d', track);
      var on = svg.append('path').attr('class', 'edge on').attr('d', track).attr('stroke-dasharray', len);
      var pulse = svg.append('circle').attr('class', 'arch-pulse').attr('r', 6);

      var step = svg.selectAll('g.arch-stop').data(pts).join('g').attr('class', 'arch-stop');
      step.append('line').attr('class', 'edge')
        .attr('x1', function (p) { return p.x; }).attr('y1', function (p) { return p.y; })
        .attr('x2', function (p) { return wide ? p.x : box(p).x; }).attr('y2', function (p) { return wide ? box(p).y + box(p).h : p.y; });
      step.append('rect').attr('class', 'node-box').attr('rx', 10)
        .attr('x', function (p) { return box(p).x; }).attr('y', function (p) { return box(p).y; })
        .attr('width', function (p) { return box(p).w; }).attr('height', function (p) { return box(p).h; });
      step.each(function (p, i) {
        var b = box(p), g = d3.select(this), lines = wide ? splitTitle(FLOW.steps[i]) : [FLOW.steps[i]];
        lines.forEach(function (text, k) {
          g.append('text').attr('class', 'lbl').attr('text-anchor', wide ? 'middle' : 'start')
            .attr('x', wide ? p.x : b.x + 14).attr('y', wide ? b.y + 21 + k * 16 : b.y + 20).text(text);
        });
        g.append('text').attr('class', 'arch-status').attr('text-anchor', wide ? 'middle' : 'start')
          .attr('x', wide ? p.x : b.x + 14).attr('y', wide ? b.y + b.h - 12 : b.y + 38);
      });
      step.append('circle').attr('class', 'arch-dot').attr('r', 12)
        .attr('cx', function (p) { return p.x; }).attr('cy', function (p) { return p.y; });
      step.append('text').attr('class', 'arch-dot-n').attr('text-anchor', 'middle')
        .attr('x', function (p) { return p.x; }).attr('y', function (p) { return p.y + 4; }).text(function (_, i) { return i + 1; });

      geo = { a: a, z: z, len: len, on: on, pulse: pulse, step: step,
        stops: pts.map(function (p) { return Math.hypot(p.x - a.x, p.y - a.y) / len; }) };
      labels(sc);
      apply(state.u);
    }

    function labels(sc) {
      if (!geo) return;
      geo.step.select('text.arch-status').text(function (_, i) { return sc.status[i]; })
        .attr('class', function (_, i) { return 'arch-status ' + TONES[sc.tone[i]]; });
    }
    function apply(v) {
      state.u = v;
      if (!geo) return;
      var p = pulseAt(v, geo.stops);
      function lit(i) { return v > 0 && v * (N - 1) >= i - 1e-9; }
      geo.on.attr('stroke-dashoffset', geo.len * (1 - p));
      geo.pulse.attr('cx', geo.a.x + (geo.z.x - geo.a.x) * p).attr('cy', geo.a.y + (geo.z.y - geo.a.y) * p)
        .style('opacity', v > 0 && v < 1 ? 1 : 0);
      geo.step.classed('on', function (_, i) { return lit(i); });
      items.forEach(function (li, i) { li.classList.toggle('on', lit(i)); });
    }
    function finish() { apply(1); live.textContent = scenario().end; }
    function play() {
      if (anim) anim.stop();
      live.textContent = '';
      if (!canAnimate()) { finish(); return; }
      anim = M.animate(0, 1, { duration: 7.5, ease: 'linear', onUpdate: apply, onComplete: finish });
    }

    var pick = seg('Case', FLOW.scenarios.map(function (s, i) { return { value: i, label: s.label }; }), function (v) {
      state.sc = Number(v);
      fill();
      labels(scenario());
      play();
    });
    root.append(
      h('div', { class: 'spread' }, [pick.el, h('button', { class: 'btn', type: 'button', text: 'Play again', onclick: play })]),
      host, live, list
    );
    pick.set(0);
    fill();
    return function () {
      if (!canAnimate()) state.u = 1; // reduced motion: the finished picture, no pulse
      H.onResize(host, draw);
      if (canAnimate() && M.inView) M.inView(host, function () { play(); }, { amount: 0.4 });
    };
  }

  // ================================================================ 5. data model

  function buildErd(root) {
    var sel = 'invoices', geo = null, stats = schemaStats();
    var host = h('div');
    var panel = h('div', { class: 'arch-panel', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'group')
      .attr('aria-label', 'Data model: ' + stats.tables + ' tables grouped by area. Choose a table to see its columns, its rules and the tables it is linked to.');
    var chooser = h('select', { 'aria-label': 'Table', onchange: function () { select(chooser.value); } },
      AREAS.map(function (a) {
        return h('optgroup', { label: a.title }, TABLES.filter(function (t) { return t.area === a.id; })
          .map(function (t) { return h('option', { value: t.name, text: t.name }); }));
      }));

    function colLine(c) {
      var tags = [h('span', { class: 'tag', text: c.t === 'int' ? 'whole number' : 'text' })];
      if (c.pk) tags.push(h('span', { class: 'tag must', text: 'key' }));
      if (c.fk) tags.push(h('button', { class: 'tag arch-jump', type: 'button', text: 'points to ' + c.fk, onclick: function () { select(c.fk); } }));
      if (c.req) tags.push(h('span', { class: 'tag', text: 'required' }));
      if (c.uq) tags.push(h('span', { class: 'tag', text: 'unique' }));
      var notes = [];
      if (c.vals) notes.push('One of: ' + c.vals.join(', ') + '.');
      if (c.c) notes.push('Rule: ' + c.c + '.');
      if (c.note) notes.push(c.note.charAt(0).toUpperCase() + c.note.slice(1) + '.');
      return h('li', {}, [h('div', { class: 'row' }, [h('code', { text: c.n })].concat(tags)), notes.length ? h('div', { class: 'small muted', text: notes.join(' ') }) : null]);
    }
    function rules(t) {
      var out = [];
      (t.checks || []).forEach(function (c) { out.push(h('li', {}, ['Check on every row: ', h('code', { text: c })])); });
      (t.uniques || []).forEach(function (u) { out.push(h('li', {}, ['No two rows with the same: ', h('code', { text: u })])); });
      (t.triggers || []).forEach(function (tr) {
        out.push(h('li', {}, [
          'Trigger ', h('code', { text: tr.name }), ' (' + tr.on + ')',
          tr.msgs.length ? ' refuses with: ' : ' changes nothing in this table: it keeps a running total elsewhere. ',
          tr.msgs.length ? h('ul', {}, tr.msgs.map(function (m) { return h('li', {}, h('code', { text: m })); })) : null,
          tr.note ? h('div', { class: 'small muted', text: tr.note }) : null
        ]));
      });
      (t.notes || []).forEach(function (n) { out.push(h('li', { class: 'small muted', text: 'Note in schema.sql: ' + n })); });
      return out;
    }
    function showPanel() {
      var t = tableByName(sel), rel = relations(sel), r = rules(t);
      var area = AREAS.filter(function (a) { return a.id === t.area; })[0];
      panel.replaceChildren(
        h('h4', {}, h('code', { text: t.name })),
        h('p', { text: TABLE_TEXT[t.name] }),
        dl([
          ['Area', area.title],
          rel.out.length ? ['Points to', rel.out.join(', ')] : null,
          rel.inc.length ? ['Pointed to by', rel.inc.join(', ')] : null
        ]),
        h('h4', { class: 'arch-h', text: t.cols.length + ' columns' }),
        h('ul', { class: 'arch-cols' }, t.cols.map(colLine)),
        r.length ? h('h4', { class: 'arch-h', text: 'Rules the database enforces here' }) : null,
        r.length ? h('ul', { class: 'arch-rules' }, r) : null
      );
    }
    function paint() {
      if (!geo) return;
      var rel = relations(sel), B = geo.boxes;
      geo.box.attr('class', function (t) {
        return 'arch-tbl' + (t.name === sel ? ' on' : rel.out.indexOf(t.name) >= 0 ? ' out' : rel.inc.indexOf(t.name) >= 0 ? ' inc' : ' dim');
      }).attr('aria-pressed', function (t) { return String(t.name === sel); });
      var edges = rel.out.map(function (n) { return { to: n, kind: 'out', c: erdCurve(B[sel], B[n]) }; })
        .concat(rel.inc.map(function (n) { return { to: n, kind: 'inc', c: erdCurve(B[n], B[sel]) }; }));
      geo.edges.selectAll('path').data(edges).join('path').attr('class', function (e) { return 'arch-rel ' + e.kind; }).attr('d', function (e) { return e.c.d; });
      geo.edges.selectAll('circle').data(edges).join('circle').attr('class', function (e) { return 'arch-rel-dot ' + e.kind; }).attr('r', 3.5)
        .attr('cx', function (e) { return e.c.x2; }).attr('cy', function (e) { return e.c.y2; });
    }
    function select(name) { sel = name; chooser.value = name; paint(); showPanel(); }

    function draw(W) {
      var lay = erdLayout(W);
      svg.attr('viewBox', '0 0 ' + W + ' ' + lay.height).selectAll('*').remove();
      var grp = svg.selectAll('g.arch-area').data(lay.groups).join('g').attr('class', 'arch-area');
      grp.append('rect').attr('rx', 10).attr('x', function (g) { return g.x; }).attr('y', function (g) { return g.y; })
        .attr('width', function (g) { return g.w; }).attr('height', function (g) { return g.h; });
      grp.append('text').attr('class', 'arch-area-cap').attr('x', function (g) { return g.x + 8; }).attr('y', function (g) { return g.y + 17; })
        .text(function (g) { return g.title; }); // not in capitals: the longest title must fit a 135 px column on a phone
      var box = svg.selectAll('g.arch-tbl').data(TABLES).join('g')
        .attr('transform', function (t) { return 'translate(' + lay.boxes[t.name].x + ',' + lay.boxes[t.name].y + ')'; })
        .attr('aria-label', function (t) { return 'Table ' + t.name; });
      box.append('rect').attr('rx', 7).attr('width', function (t) { return lay.boxes[t.name].w; }).attr('height', function (t) { return lay.boxes[t.name].h; });
      box.append('text').attr('class', 'arch-tbl-name').attr('x', 9).attr('y', function (t) { return lay.boxes[t.name].h / 2 + 4; })
        .text(function (t) { return t.name; });
      pressable(box, function (t) { select(t.name); });
      geo = { box: box, boxes: lay.boxes, edges: svg.append('g').attr('class', 'arch-rels') }; // links on top, so they stay visible across groups
      paint();
    }

    root.append(
      h('div', { class: 'spread' }, [
        h('label', { class: 'field arch-chooser' }, [h('span', { text: 'Table' }), chooser]),
        h('div', { class: 'legend' }, [
          h('span', {}, [h('i', { class: 'line', style: 'background:var(--accent)' }), 'points to']),
          h('span', {}, [h('i', { class: 'line arch-dash' }), 'is pointed to by'])
        ])
      ]),
      h('div', { class: 'arch-two' }, [host, panel]),
      h('p', { class: 'small muted', text: stats.tables + ' tables, ' + stats.cols + ' columns, ' + stats.links + ' links between tables, ' + stats.triggers +
        ' triggers (' + stats.refusing + ' refuse a write, ' + (stats.triggers - stats.refusing) + ' keep running totals). Counted from the table data on this page.' }),
      fold('All ' + stats.tables + ' tables as a list', AREAS.map(function (a) {
        return h('div', {}, [h('h4', { class: 'arch-h', text: a.title }), h('ul', {}, TABLES.filter(function (t) { return t.area === a.id; }).map(function (t) {
          var rel = relations(t.name);
          return h('li', {}, [h('code', { text: t.name }), ': ' + TABLE_TEXT[t.name] + (rel.out.length ? ' Points to ' + rel.out.join(', ') + '.' : '')]);
        }))]);
      }))
    );
    chooser.value = sel;
    showPanel();
    return function () { H.onResize(host, draw); };
  }

  // ================================================================ 6. rounding

  var ROUND_PRESETS = [
    { label: 'Half a kilo, 10% off', qty: '0,5', price: '1,45', disc: 10, rate: 900 },
    { label: 'Exactly half a cent', qty: '2,5', price: '0,25', disc: 0, rate: 2100 },
    { label: 'The same as a credit note', qty: '-2,5', price: '0,25', disc: 0, rate: 2100 }
  ];

  function buildRounding(root) {
    var state = { qty: 500, price: 145, disc: 1000, rate: 900 }, width = 320;
    var qtyIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    var priceIn = h('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off' });
    var discIn = h('input', { type: 'range', min: 0, max: 50, step: 5 });
    var discOut = h('output', {});
    var rateSeg = seg('VAT rate', [{ value: 2100, label: '21%' }, { value: 900, label: '9%' }, { value: 0, label: '0%' }], function (v) { state.rate = Number(v); render(); });
    var host = h('div');
    var out = h('div', { class: 'arch-readout', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'img');

    function cents(n) { return n + (Math.abs(n) === 1 ? ' cent' : ' cents'); }
    function numberLine(g, y, title, ex, result) {
      var x0 = 8, x1 = width - 8, lo = ex.neg ? -(ex.whole + 1) : ex.whole, hi = lo + 1;
      var p = ex.neg ? 1 - ex.frac : ex.frac;            // position between lo (left) and hi (right)
      if (ex.exact) p = ex.neg ? 1 : 0;
      var px = x0 + (x1 - x0) * p, target = result === hi ? x1 : x0;
      g.append('text').attr('class', 'lbl').attr('x', x0).attr('y', y - 26).text(title);
      g.append('line').attr('class', 'baseline').attr('x1', x0).attr('x2', x1).attr('y1', y).attr('y2', y);
      [[x0, eur(lo), 'start'], [(x0 + x1) / 2, 'half', 'middle'], [x1, eur(hi), 'end']].forEach(function (t) {
        g.append('line').attr('class', 'baseline').attr('x1', t[0]).attr('x2', t[0]).attr('y1', y - 5).attr('y2', y + 5);
        g.append('text').attr('class', 'tick').attr('text-anchor', t[2]).attr('x', t[0]).attr('y', y + 19).text(t[1]);
      });
      if (!ex.exact) g.append('line').attr('class', 'edge on').attr('x1', px).attr('x2', target + (target > px ? -9 : 9)).attr('y1', y - 10).attr('y2', y - 10)
        .attr('marker-end', 'url(#arch-arrow1)');
      g.append('circle').attr('class', 'arch-exact').attr('r', 5).attr('cx', px).attr('cy', y);
      g.append('circle').attr('class', 'arch-rounded').attr('r', 7).attr('cx', result === hi ? x1 : x0).attr('cy', y);
    }
    function draw() {
      var r = roundingCase(state.qty, state.price, state.disc, state.rate);
      svg.attr('viewBox', '0 0 ' + width + ' 150').selectAll('*').remove();
      var g = svg.append('g');
      numberLine(g, 44, 'Line amount: ' + r.netExact.text + ' cents exactly', r.netExact, r.net);
      numberLine(g, 118, 'VAT on it: ' + r.taxExact.text + ' cents exactly', r.taxExact, r.tax);
      svg.attr('aria-label', 'Two number lines. The exact line amount of ' + r.netExact.text + ' cents is rounded to ' + cents(r.net) +
        '. The exact VAT of ' + r.taxExact.text + ' cents is rounded to ' + cents(r.tax) + '.');
      return r;
    }
    function render() {
      var r = draw(), pct = state.disc / 100, parts = H.money.allocate(10000, [1, 1, 1]);
      discOut.textContent = pct + '%';
      out.replaceChildren(
        h('p', {}, [h('strong', { text: 'The kernel: ' }), 'quantity ' + state.qty + ' thousandths × price ' + cents(state.price) + ' × ' + (10000 - state.disc) +
          ' ten-thousandths ÷ 10.000.000 = ' + r.netExact.text + ' cents. ' + (r.netExact.exact ? 'Nothing to round: ' : 'Rounded once, half away from zero: ') + eur(r.net) + '.']),
        h('p', {}, [h('strong', { text: 'Rounding after every step: ' }), 'quantity times price first, then the discount, gives ' + eur(r.stepwise) + '. ' +
          (r.stepwise === r.net ? 'The same here, but not for every line.' : 'One cent off. That is why the kernel rounds once, at the end.')]),
        h('p', {}, [h('strong', { text: 'Floating point: ' }), 'the same line as decimal fractions gives ', h('code', { text: String(r.float) }), ' euros, and ',
          h('code', { text: '0.1 + 0.2' }), ' gives ', h('code', { text: String(0.1 + 0.2) }), '. In whole cents, 10 + 20 is 30.']),
        h('p', {}, [h('strong', { text: 'Splitting: ' }), eur(10000) + ' over three equal parts becomes ' + parts.map(eur).join(' + ') +
          '. The parts always add up to the whole, because the left-over cent is handed out instead of dropped.'])
      );
    }
    function typed() {
      var q = parseScaled(qtyIn.value, 3), p = parseScaled(priceIn.value, 2);
      var qOk = q !== null && q !== 0 && Math.abs(q) <= 1000000, pOk = p !== null && p >= 0 && p <= 10000000;
      if (qOk) qtyIn.removeAttribute('aria-invalid'); else qtyIn.setAttribute('aria-invalid', 'true');
      if (pOk) priceIn.removeAttribute('aria-invalid'); else priceIn.setAttribute('aria-invalid', 'true');
      if (!qOk || !pOk) return;
      state.qty = q; state.price = p; state.disc = Number(discIn.value) * 100;
      render();
    }
    function load(p) {
      qtyIn.value = p.qty; priceIn.value = p.price; discIn.value = p.disc; state.rate = p.rate; rateSeg.set(p.rate);
      typed();
    }

    [qtyIn, priceIn, discIn].forEach(function (el) { el.addEventListener('input', typed); });
    root.append(
      h('div', { class: 'row', role: 'group', 'aria-label': 'Load an example' }, ROUND_PRESETS.map(function (p) {
        return h('button', { class: 'btn', type: 'button', text: p.label, onclick: function () { load(p); } });
      })),
      h('div', { class: 'fig-controls' }, [
        h('label', { class: 'field' }, [h('span', { text: 'Quantity (up to 3 decimals)' }), qtyIn]),
        h('label', { class: 'field' }, [h('span', { text: 'Unit price in euros' }), priceIn]),
        h('label', { class: 'field' }, [h('span', {}, ['Discount', discOut]), discIn]),
        h('div', { class: 'field' }, [h('span', { text: 'VAT rate' }), rateSeg.el])
      ]),
      host, out
    );
    return function () {
      H.onResize(host, function (W) { width = W; draw(); });
      load(ROUND_PRESETS[0]);
    };
  }

  // ================================================================ 7. VAT return boxes

  function buildVat(root) {
    var sel = { type: 'box', id: '5b' }, geo = null, ret = vatReturn(VAT.lines);
    var host = h('div');
    var note = h('p', { class: 'arch-readout', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'group')
      .attr('aria-label', 'Ten tagged journal lines on the left feed five boxes of the VAT return on the right. Choose a line or a box to trace the link.');

    function lineOn(l) { return sel.type === 'box' ? l.box === sel.id : l.id === sel.id; }
    function boxOn(b) { return sel.type === 'box' ? b.code === sel.id : VAT.lines.some(function (l) { return l.id === sel.id && l.box === b.code; }); }
    function boxText(b) {
      var r = ret.raw[b.code], parts = [];
      if (r.base) parts.push('base ' + eur(r.base));
      if (r.tax) parts.push((b.due ? 'tax ' : 'deduct ') + eur(r.tax));
      return parts;
    }
    function tell() {
      if (sel.type === 'box') {
        var b = VAT.boxes.filter(function (x) { return x.code === sel.id; })[0], ls = VAT.lines.filter(function (l) { return l.box === sel.id; });
        note.textContent = 'Box ' + b.code + ' (' + b.label + ') adds up ' + ls.length + (ls.length === 1 ? ' line: ' : ' lines: ') +
          ls.map(function (l) { return l.code + ' ' + l.kind + ' ' + eur(l.cents); }).join(', ') + '. Exact sum: ' + boxText(b).join(', ') + '.';
      } else {
        var l = VAT.lines.filter(function (x) { return x.id === sel.id; })[0];
        note.textContent = l.doc + ': a line on account ' + l.account + ' of ' + eur(l.cents) + ', tagged with tax code ' + l.code + ' and kind "' + l.kind +
          '". The tax code says where it goes: box ' + l.box + ', ' + (l.part === 'base' ? 'as turnover.' : l.kind === 'deduct' ? 'as VAT to claim back.' : 'as VAT owed.');
      }
    }
    function paint() {
      if (!geo) return;
      geo.line.classed('on', lineOn).attr('aria-pressed', function (l) { return String(sel.type === 'line' && sel.id === l.id); });
      geo.box.classed('on', boxOn).attr('aria-pressed', function (b) { return String(sel.type === 'box' && sel.id === b.code); });
      geo.link.classed('on', lineOn);
    }
    function select(type, id) { sel = { type: type, id: id }; paint(); tell(); }

    function draw(W) {
      var top = 22, boxW = Math.min(190, Math.max(96, W * 0.3)), linkW = W < 480 ? 26 : 70, lw = W - boxW - linkW;
      var two = lw < 230, rowH = two ? 44 : 40, pitch = rowH + 6; // narrow: the kind moves to a second line so it cannot run into the amount
      var height = top + VAT.lines.length * pitch + 2, boxH = 58; // a box holds its name and up to two amounts, one per line
      var ly = {}, by = {};
      VAT.lines.forEach(function (l, i) { ly[l.id] = top + i * pitch; });
      VAT.boxes.forEach(function (b) {
        var ys = VAT.lines.filter(function (l) { return l.box === b.code; }).map(function (l) { return ly[l.id] + rowH / 2; });
        by[b.code] = (Math.min.apply(null, ys) + Math.max.apply(null, ys)) / 2 - boxH / 2;
      });
      svg.attr('viewBox', '0 0 ' + W + ' ' + height).selectAll('*').remove();
      svg.append('text').attr('class', 'arch-cap').attr('x', 0).attr('y', 11).text('TAGGED JOURNAL LINES');
      svg.append('text').attr('class', 'arch-cap').attr('x', W - boxW).attr('y', 11).text('RETURN BOXES');

      var link = svg.selectAll('path.arch-feed').data(VAT.lines).join('path').attr('class', 'arch-feed')
        .attr('d', function (l) {
          var x1 = lw, y1 = ly[l.id] + rowH / 2, x2 = W - boxW, y2 = by[l.box] + boxH / 2, mx = (x1 + x2) / 2;
          return 'M' + x1 + ',' + y1 + 'C' + mx + ',' + y1 + ' ' + mx + ',' + y2 + ' ' + x2 + ',' + y2;
        });
      var line = svg.selectAll('g.arch-jl').data(VAT.lines).join('g').attr('class', 'arch-jl')
        .attr('transform', function (l) { return 'translate(0,' + ly[l.id] + ')'; })
        .attr('aria-label', function (l) { return l.doc + ', ' + l.code + ' ' + l.kind + ', ' + eur(l.cents) + ', feeds box ' + l.box; });
      line.append('rect').attr('rx', 6).attr('width', lw).attr('height', rowH);
      var ty = two ? 18 : rowH / 2 + 4;
      line.append('text').attr('class', 'lbl').attr('x', 8).attr('y', ty).text(function (l) { return l.code; });
      line.append('text').attr('class', 'arch-sub').attr('x', two ? 8 : 8 + 76).attr('y', two ? 35 : ty).text(function (l) { return l.kind; });
      line.append('text').attr('class', 'tick arch-amt').attr('text-anchor', 'end').attr('x', lw - 8).attr('y', ty).text(function (l) { return eur(l.cents); });
      pressable(line, function (l) { select('line', l.id); });

      var box = svg.selectAll('g.arch-box').data(VAT.boxes).join('g').attr('class', 'arch-box')
        .attr('transform', function (b) { return 'translate(' + (W - boxW) + ',' + by[b.code] + ')'; })
        .attr('aria-label', function (b) { return 'Box ' + b.code + ', ' + b.label + ': ' + boxText(b).join(', '); });
      box.append('rect').attr('rx', 8).attr('width', boxW).attr('height', boxH);
      box.append('text').attr('class', 'lbl').attr('x', 10).attr('y', 19).text(function (b) { return 'Box ' + b.code; });
      box.each(function (b) {
        var g = d3.select(this);
        boxText(b).forEach(function (t, k) { g.append('text').attr('class', 'arch-sub').attr('x', 10).attr('y', 35 + k * 15).text(t); });
      });
      pressable(box, function (b) { select('box', b.code); });
      geo = { line: line, box: box, link: link };
      paint();
    }

    var filed = ret.rows.map(function (r) {
      return ['Box ' + r.code, r.raw.base ? eur(r.raw.base) : '', r.raw.base ? eur(r.filed.base) : '', r.raw.tax ? eur(r.raw.tax) : '', r.raw.tax ? eur(r.filed.tax) : ''];
    }).concat([
      ['5a: VAT due (the sum of the rounded boxes above)', '', '', eur(ret.due + (ret.rawPayable + ret.rawDeduct - ret.due)), eur(ret.due)],
      ['5b: Input VAT', '', '', eur(ret.rawDeduct), eur(ret.deduct)],
      ['Total to pay (5a less 5b)', '', '', eur(ret.rawPayable), eur(ret.payable)]
    ]);
    root.append(
      h('div', { class: 'arch-two' }, [
        h('div', { class: 'stack' }, [host, note]),
        h('div', { class: 'stack' }, [
          table(['Box', 'Turnover, exact', 'As filed', 'VAT, exact', 'As filed'], filed, 1),
          h('p', { class: 'small muted', text: 'Turnover goes to the nearest euro, VAT due is rounded down and input VAT up, each box on its own. Only then are 5a and the total added up. ' +
            'Adding the exact cents first would give ' + eur(ret.rawPayable) + ' to pay; the return as filed says ' + eur(ret.payable) + '. The difference of ' + eur(ret.rounding) +
            ' is booked on the rounding account when the return is filed, so the ledger and the return stay equal.' })
        ])
      ]),
      fold('The ten journal lines as a table', table(['Where it comes from', 'Ledger account', 'Tax code', 'Kind', 'Box', 'Amount'],
        VAT.lines.map(function (l) { return [l.doc, l.account, l.code, l.kind, l.box, eur(l.cents)]; }), 5))
    );
    tell();
    return function () { H.onResize(host, draw); };
  }

  // ================================================================ 9a. cash forecast, layer by layer

  function buildCash(root) {
    var data = cashSeries(), layer = 3, active = 10, geo = null;
    var host = h('div');
    var readout = h('p', { class: 'arch-readout', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'group').attr('tabindex', 0);
    var low = data.reduce(function (m, d) { return d.closing < m.closing ? d : m; }, data[0]);
    function k(euros) { return H.fmt.eur0(euros * 100); }

    function tell() {
      var d = data[active];
      readout.textContent = d.label + ': known in ' + k(d.kin) + ', known out ' + k(d.kout) +
        (layer > 1 ? ', projected in ' + k(d.pin) + ', projected out ' + k(d.pout) : '') +
        '. Balance at the end of the week: ' + k(layer > 1 ? d.closing : d.knownOnly) + (layer > 1 ? '' : ' (known flows only)') +
        (layer > 2 ? ', in about 4 out of 5 cases between ' + k(d.lower) + ' and ' + k(d.upper) + '.' : '.');
    }
    function draw(W) {
      var m = { l: 46, r: 6 }, hA = 132, gapAB = 30, hB = 150, top = 22, height = top + hA + gapAB + hB + 22;
      var x = d3.scaleBand().domain(data.map(function (d) { return d.label; })).range([m.l, W - m.r]).paddingInner(0.3).paddingOuter(0.15);
      var maxIn = d3.max(data, function (d) { return d.kin + d.pin; }), maxOut = d3.max(data, function (d) { return d.kout + d.pout; });
      var yA = d3.scaleLinear().domain([-maxOut, maxIn]).range([top + hA, top]);
      var b0 = top + hA + gapAB, yB = d3.scaleLinear().domain([0, 26000]).range([b0 + hB, b0]);
      var bw = x.bandwidth(), every = W < 520 ? 2 : 1;
      svg.attr('viewBox', '0 0 ' + W + ' ' + height).selectAll('*').remove();

      var cursor = svg.append('rect').attr('class', 'arch-cursor').attr('y', top).attr('height', hA + gapAB + hB).attr('width', x.step());
      [-10000, 0, 5000].forEach(function (v) {
        svg.append('line').attr('class', v ? 'gridline' : 'baseline').attr('x1', m.l).attr('x2', W - m.r).attr('y1', yA(v)).attr('y2', yA(v));
        svg.append('text').attr('class', 'tick').attr('text-anchor', 'end').attr('x', m.l - 6).attr('y', yA(v) + 4).text(H.fmt.eurK(v * 100));
      });
      [0, 10000, 20000].forEach(function (v) {
        svg.append('line').attr('class', v ? 'gridline' : 'baseline').attr('x1', m.l).attr('x2', W - m.r).attr('y1', yB(v)).attr('y2', yB(v));
        svg.append('text').attr('class', 'tick').attr('text-anchor', 'end').attr('x', m.l - 6).attr('y', yB(v) + 4).text(H.fmt.eurK(v * 100));
      });
      svg.append('text').attr('class', 'arch-cap').attr('x', m.l).attr('y', top - 10).text('MONEY IN AND OUT PER WEEK'); // above the plot: the tallest bar reaches its top
      svg.append('text').attr('class', 'arch-cap').attr('x', m.l).attr('y', b0 - 8).text('BALANCE AT THE END OF THE WEEK');

      var wk = svg.selectAll('g.arch-week').data(data).join('g').attr('class', 'arch-week')
        .attr('transform', function (d) { return 'translate(' + x(d.label) + ',0)'; });
      function bar(cls, y1, y2) {
        wk.append('rect').attr('class', cls).attr('width', bw)
          .attr('y', function (d) { return Math.min(yA(y1(d)), yA(y2(d))); })
          .attr('height', function (d) { return Math.abs(yA(y1(d)) - yA(y2(d))); });
      }
      bar('arch-kin', function () { return 0; }, function (d) { return d.kin; });
      bar('arch-kout', function () { return 0; }, function (d) { return -d.kout; });
      if (layer > 1) {
        bar('arch-pin', function (d) { return d.kin; }, function (d) { return d.kin + d.pin; });
        bar('arch-pout', function (d) { return -d.kout; }, function (d) { return -d.kout - d.pout; });
      }
      wk.filter(function (d) { return d.i % every === 0; }).append('text').attr('class', 'tick').attr('text-anchor', 'middle')
        .attr('x', bw / 2).attr('y', b0 + hB + 16).text(function (d) { return d.label; });

      var cx = function (d) { return x(d.label) + bw / 2; };
      if (layer > 2) {
        svg.append('path').attr('class', 'arch-band')
          .attr('d', d3.area().x(cx).y0(function (d) { return yB(d.lower); }).y1(function (d) { return yB(d.upper); })(data));
      }
      svg.append('path').attr('class', 'arch-bal' + (layer > 1 ? ' ghost' : ''))
        .attr('d', d3.line().x(cx).y(function (d) { return yB(d.knownOnly); })(data));
      if (layer > 1) svg.append('path').attr('class', 'arch-bal').attr('d', d3.line().x(cx).y(function (d) { return yB(d.closing); })(data));
      if (layer > 2) {
        svg.append('circle').attr('class', 'arch-low').attr('r', 5).attr('cx', cx(low)).attr('cy', yB(low.closing));
        svg.append('text').attr('class', 'lbl').attr('text-anchor', 'end').attr('x', cx(low) - 9).attr('y', yB(low.closing) + 4)
          .text('lowest: ' + k(low.closing));
      }
      svg.attr('aria-label', 'Cash forecast for 13 weeks, drawn in layers. Bars: money in and out per week, known and projected. Line: the bank balance, lowest ' +
        k(low.closing) + ' in ' + low.label + '. Use the left and right arrow keys to read a week.');

      geo = { x: x, cursor: cursor, W: W, m: m };
      place();
    }
    function place() { if (geo) geo.cursor.attr('x', geo.x(data[active].label) - (geo.x.step() - geo.x.bandwidth()) / 2); }
    function setActive(i) { active = Math.max(0, Math.min(data.length - 1, i)); place(); tell(); }
    function fromPointer(ev) {
      if (!geo) return;
      var r = host.getBoundingClientRect(), px = (ev.clientX - r.left) / r.width * geo.W;
      setActive(Math.floor((px - geo.m.l) / geo.x.step()));
    }

    var steps = seg('Layer', [{ value: 1, label: '1 Known' }, { value: 2, label: '2 Add projected' }, { value: 3, label: '3 Add uncertainty' }], function (v) {
      layer = Number(v);
      if (geo) draw(geo.W);
      tell();
    });
    host.addEventListener('pointermove', function (ev) { if (ev.pointerType === 'mouse') fromPointer(ev); });
    host.addEventListener('click', fromPointer);
    svg.on('keydown', function (ev) {
      var move = { ArrowLeft: active - 1, ArrowRight: active + 1, Home: 0, End: data.length - 1 }[ev.key];
      if (move == null) return;
      ev.preventDefault();
      setActive(move);
    });
    root.append(
      h('div', { class: 'spread' }, [steps.el, h('div', { class: 'legend' }, [
        h('span', {}, [h('i', { class: 'arch-sw-kin' }), 'known in']), h('span', {}, [h('i', { class: 'arch-sw-pin' }), 'projected in']),
        h('span', {}, [h('i', { class: 'arch-sw-kout' }), 'known out']), h('span', {}, [h('i', { class: 'arch-sw-pout' }), 'projected out'])
      ])]),
      host, readout,
      fold('The 13 weeks as a table (euros)', table(['Week', 'Known in', 'Known out', 'Projected in', 'Projected out', 'Balance', 'Low case', 'High case'],
        data.map(function (d) { return [d.label, k(d.kin), k(d.kout), k(d.pin), k(d.pout), k(d.closing), k(d.lower), k(d.upper)]; }), 1))
    );
    steps.set(3);
    tell();
    return function () { H.onResize(host, draw); };
  }

  // ================================================================ 9b. reorder advice

  function buildReorder(root) {
    var state = { demand: 6, lead: 10, stock: 80, sd: 3, service: 95 }, width = 320;
    var host = h('div');
    var out = h('div', { class: 'arch-readout', 'aria-live': 'polite' });
    var svg = d3.select(host).append('svg').attr('role', 'img');

    function count(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }
    function slider(key, label, min, max, unit) {
      var o = h('output', {}), input = h('input', { type: 'range', min: min, max: max, step: 1, value: state[key] });
      function show() { o.textContent = unit === 'a day' ? state[key] + ' a day' : count(state[key], unit); }
      input.addEventListener('input', function () { state[key] = Number(input.value); show(); render(); });
      show();
      return h('label', { class: 'field' }, [h('span', {}, [label, o]), input]);
    }
    function draw() {
      var r = reorder(state), W = width, m = { l: 40, r: 10, t: 14, b: 26 }, height = 250;
      var arrive = r.orderBy + state.lead, startAfter = Math.max(0, state.stock - state.demand * arrive) + r.qty;
      var days = Math.max(45, Math.min(120, r.stockout + state.lead + 12));
      var yMax = Math.max(state.stock, r.point, r.qty ? startAfter : 0) * 1.15 + 5;
      var x = d3.scaleLinear().domain([0, days]).range([m.l, W - m.r]), y = d3.scaleLinear().domain([0, yMax]).range([height - m.b, m.t]);
      svg.attr('viewBox', '0 0 ' + W + ' ' + height).selectAll('*').remove();

      svg.append('line').attr('class', 'baseline').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(0)).attr('y2', y(0));
      x.ticks(W < 480 ? 4 : 8).forEach(function (t) {
        svg.append('text').attr('class', 'tick').attr('text-anchor', 'middle').attr('x', x(t)).attr('y', height - 8).text(t ? 'day ' + t : 'today');
      });
      y.ticks(4).forEach(function (t) {
        if (t) svg.append('line').attr('class', 'gridline').attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(t)).attr('y2', y(t));
        svg.append('text').attr('class', 'tick').attr('text-anchor', 'end').attr('x', m.l - 6).attr('y', y(t) + 4).text(t);
      });
      // reorder point and safety stock
      [[r.point, 'arch-rop', 'reorder point ' + r.point], [r.safety, 'arch-ss', 'safety stock ' + r.safety]].forEach(function (l) {
        svg.append('line').attr('class', l[1]).attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(l[0])).attr('y2', y(l[0]));
        svg.append('text').attr('class', 'arch-sub').attr('text-anchor', 'end').attr('x', W - m.r - 2).attr('y', y(l[0]) - 4).text(l[2]);
      });
      // stock running down at the expected demand
      var end = Math.min(days, r.stockout);
      svg.append('path').attr('class', 'arch-bal')
        .attr('d', 'M' + x(0) + ',' + y(state.stock) + 'L' + x(Math.min(days, state.stock / state.demand)) + ',' + y(Math.max(0, state.stock - state.demand * days)));
      if (r.qty && arrive <= days) { // what happens when the suggested order is placed on the order-by day
        var before = Math.max(0, state.stock - state.demand * arrive), last = Math.min(days, arrive + startAfter / state.demand);
        svg.append('path').attr('class', 'arch-bal ghost')
          .attr('d', 'M' + x(arrive) + ',' + y(before) + 'L' + x(arrive) + ',' + y(startAfter) + 'L' + x(last) + ',' + y(Math.max(0, startAfter - state.demand * (last - arrive))));
      }
      // order-by day, lead time, stockout
      if (r.stockout <= days) {
        var yb = y(0) - 8;
        svg.append('line').attr('class', 'arch-mark').attr('x1', x(r.orderBy)).attr('x2', x(r.orderBy)).attr('y1', m.t).attr('y2', y(0));
        svg.append('text').attr('class', 'lbl').attr('text-anchor', x(r.orderBy) > W / 2 ? 'end' : 'start')
          .attr('x', x(r.orderBy) + (x(r.orderBy) > W / 2 ? -6 : 6)).attr('y', m.t + 10).text(r.orderBy ? 'order by day ' + r.orderBy : 'order today');
        svg.append('line').attr('class', 'edge on').attr('x1', x(r.orderBy)).attr('x2', x(end)).attr('y1', yb).attr('y2', yb);
        svg.append('text').attr('class', 'arch-sub').attr('text-anchor', 'middle').attr('x', (x(r.orderBy) + x(end)) / 2).attr('y', yb - 5)
          .text('lead time ' + count(state.lead, 'day'));
        svg.append('circle').attr('class', 'arch-low').attr('r', 5).attr('cx', x(end)).attr('cy', y(0));
      }
      svg.attr('aria-label', 'Stock over time. It starts at ' + state.stock + ' units and falls by ' + state.demand + ' a day, reaching zero on day ' + r.stockout +
        '. The reorder point is ' + r.point + ' units, of which ' + r.safety + ' are safety stock. ' +
        (r.qty ? 'Suggested order: ' + r.qty + ' units, to be placed by day ' + r.orderBy + '.' : 'No order is needed yet.'));
      return r;
    }
    function render() {
      var r = draw();
      out.replaceChildren(
        h('p', {}, [h('strong', { text: 'Safety stock ' }), '= ' + String(r.z).replace('.', ',') + ' × √(' + state.lead + ' × ' + state.sd + '² + ' + state.demand + '² × ' +
          String(r.leadSd).replace('.', ',') + '²) = ' + r.safety + ' units. The first factor follows from the service level; the lead time is assumed to vary by 20%.']),
        h('p', {}, [h('strong', { text: 'Reorder point ' }), '= ' + state.demand + ' a day × ' + count(state.lead, 'day') + ' + ' + r.safety + ' = ' + r.point + ' units.']),
        h('p', {}, [h('strong', { text: r.qty ? 'Suggested order ' : 'No order yet. ' }), r.qty
          ? '= ' + r.point + ' + ' + state.demand + ' × ' + COVER_DAYS + ' days − ' + state.stock + ' in stock = ' + (r.point + state.demand * COVER_DAYS - state.stock) +
            ', rounded up to a multiple of ' + MIN_ORDER + ' (the minimum order): ' + r.qty + ' units.'
          : 'Stock is ' + (state.stock - r.point) + ' units above the reorder point.']),
        h('p', {}, [h('span', { class: 'status ' + (r.alert ? 'bad' : 'good'), text: r.alert ? 'Alert' : 'No alert' }),
          ' The stock lasts ' + count(r.cover, 'whole day') + ' and is empty ' + (r.stockout ? 'on day ' + r.stockout : 'today') + '. ' +
          (r.stockout < state.lead // even an order placed today comes too late
            ? 'An order placed today arrives on day ' + state.lead + ', after the stock has run out.'
            : 'An order placed ' + (r.orderBy ? 'by day ' + r.orderBy : 'today') + ' still arrives in time.') +
          ' An alert is raised when the last day to order is within a week.'])
      );
    }

    var service = seg('Service level', [90, 95, 98, 99].map(function (v) { return { value: v, label: v + '%' }; }), function (v) { state.service = Number(v); render(); });
    root.append(
      h('div', { class: 'fig-controls' }, [
        slider('demand', 'Expected demand', 1, 20, 'a day'),
        slider('sd', 'How much a day varies', 0, 8, 'unit'),
        slider('lead', 'Lead time', 1, 30, 'day'),
        slider('stock', 'In stock now', 0, 400, 'unit'),
        h('div', { class: 'field' }, [h('span', { text: 'In stock in … of the order cycles' }), service.el])
      ]),
      host, out
    );
    service.set(state.service);
    return function () {
      H.onResize(host, function (W) { width = W; render(); });
    };
  }

  // ================================================================ 4. the hash chain in 3D
  // A view on the demo ledger of arch-ledger.js: one block per entry, joined by links. It shows the verdict of
  // the last "Check the chain". Nothing moves on its own; with reduced motion a change is drawn in one step.

  function chainScene(ctx, store, stage) {
    var T = ctx.THREE, PITCH = 2.5, BW = 1.6, GAP = PITCH - BW;
    var group = new T.Group();
    group.rotation.set(0.32, -0.3, 0);
    var sun = new T.DirectionalLight(0xffffff, 1.5);
    sun.position.set(-3, 5, 8);
    ctx.scene.add(group, new T.AmbientLight(0xffffff, 1.9), sun);
    var boxGeo = new T.BoxGeometry(BW, 1.05, 0.6), linkGeo = new T.BoxGeometry(1, 0.16, 0.16);
    var blocks = [], labels = [], colors = {};

    function paint() {
      ['--surface-3', '--good', '--critical', '--axis', '--text-muted'].forEach(function (c) { colors[c] = ctx.color(c); });
      blocks.forEach(tint);
    }
    function tint(b) {
      var token = b.state === 'ok' ? '--good' : b.state === 'fail' ? '--critical' : b.state === 'untrusted' ? '--axis' : '--text-muted'; // unchecked: mid grey, visible on the stage in both themes
      b.mesh.material.color.copy(colors[token]);
      b.stubs.forEach(function (s) { s.material.color.copy(colors[b.loose ? '--critical' : '--text-muted']); });
    }
    function build() {
      blocks.forEach(function (b) { group.remove(b.mesh); b.stubs.forEach(function (s) { group.remove(s); }); b.mesh.material.dispose(); });
      labels.forEach(function (l) { stage.removeChild(l); });
      var n = store.entries.length;
      blocks = store.entries.map(function (e, i) {
        var mesh = new T.Mesh(boxGeo, new T.MeshLambertMaterial());
        mesh.position.x = (i - (n - 1) / 2) * PITCH;
        group.add(mesh);
        // the link to the previous block is two stubs that meet in the middle; a broken link pulls them apart
        var stubs = i ? [-1, 1].map(function (side) {
          var s = new T.Mesh(linkGeo, new T.MeshLambertMaterial());
          s.userData.side = side;
          group.add(s);
          return s;
        }) : [];
        return { i: i, mesh: mesh, stubs: stubs, state: null, loose: false, lift: 0, tilt: 0, open: 0, tLift: 0, tTilt: 0, tOpen: 0 };
      });
      labels = store.entries.map(function (e) {
        return stage.appendChild(h('div', { class: 'arch-chain-n', 'aria-hidden': 'true', text: String(e.entry_no) }));
      });
      paint();
    }
    function pose(b) {
      var x = (b.i - (blocks.length - 1) / 2) * PITCH;
      b.mesh.position.y = b.lift;
      b.mesh.rotation.z = b.tilt;
      b.stubs.forEach(function (s) {
        var len = (GAP / 2) * (1 - 0.7 * b.open), mid = x - BW / 2 - GAP / 2; // middle of the gap to the previous block
        s.scale.x = len;
        s.position.set(s.userData.side < 0 ? mid - GAP / 2 + len / 2 : mid + GAP / 2 - len / 2, s.userData.side < 0 ? 0 : b.lift, 0);
      });
    }
    /** Take over the entries and the verdicts of the last check. */
    function sync() {
      if (blocks.length !== store.entries.length) { build(); if (size.w) resize(size.w, size.h); }
      var broken = false;
      blocks.forEach(function (b) {
        b.state = store.marks[b.i] || null;
        b.loose = broken;                                   // the link to a block that can no longer be vouched for
        if (b.state === 'fail' || b.state === 'untrusted') broken = true;
        b.tLift = b.state === 'fail' ? 0.45 : b.state === 'untrusted' ? -0.3 : 0;
        b.tTilt = b.state === 'fail' ? 0.16 : b.state === 'untrusted' ? -0.07 : 0;
        b.tOpen = b.loose ? 1 : 0;
        tint(b);
      });
      ctx.invalidate();
    }
    function update(t, dt) {
      var kk = ctx.reduced ? 1 : 1 - Math.exp(-9 * dt);
      blocks.forEach(function (b) {
        b.lift += (b.tLift - b.lift) * kk; b.tilt += (b.tTilt - b.tilt) * kk; b.open += (b.tOpen - b.open) * kk;
        pose(b);
      });
    }
    var size = { w: 0, h: 0 }, probe = new T.Vector3();
    function resize(w, h2) {
      size = { w: w, h: h2 };
      var cam = ctx.camera, tan = Math.tan(cam.fov * Math.PI / 360), rowW = blocks.length * PITCH;
      cam.position.set(0, 0, 1.12 * Math.max(2.4 / tan, (rowW / 2) / (tan * (w / h2))) + 1);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld();
      group.updateMatrixWorld();
      blocks.forEach(function (b, i) {
        probe.set((b.i - (blocks.length - 1) / 2) * PITCH, -1.15, 0.3);
        group.localToWorld(probe).project(cam);
        labels[i].style.left = ((probe.x + 1) / 2 * w) + 'px';
        labels[i].style.top = ((1 - probe.y) / 2 * h2) + 'px';
      });
    }
    build();
    sync();
    return { update: update, resize: resize, theme: paint, sync: sync };
  }

  function chainLabel(store) {
    var fail = store.marks.indexOf('fail') + 1, checked = store.marks.length === store.entries.length;
    return 'The demo ledger as ' + store.entries.length + ' blocks in a row, each linked to the block before it. ' +
      (fail ? 'Block ' + fail + ' failed the last check: it is lifted out of line and every link after it is pulled apart.'
        : checked ? 'The last check found every block and every link intact.' : 'The chain has not been checked since the last change.');
  }

  /** The same chain as a flat D3 drawing: what the reader gets when WebGL or Three.js is not available. */
  function chain2d(el, store) {
    var host = h('div', { class: 'arch-chain2d' }), width = 320;
    var svg = d3.select(host).append('svg').attr('role', 'img');
    function draw() {
      var n = store.entries.length, gap = Math.max(10, Math.min(36, width * 0.05)), bw = (width - gap * (n - 1)) / n;
      var bh = 48, y0 = 26, ym = y0 + bh / 2, broken = false;
      svg.attr('viewBox', '0 0 ' + width + ' ' + (y0 + bh + 26)).attr('aria-label', chainLabel(store)).selectAll('*').remove();
      store.entries.forEach(function (e, i) {
        var state = store.marks[i] || '', loose = broken, x = i * (bw + gap);
        if (state === 'fail' || state === 'untrusted') broken = true;
        if (i) { // an intact link is one line; a loose one is two stubs that no longer meet
          (loose ? [[x - gap, x - gap * 0.68], [x - gap * 0.32, x]] : [[x - gap, x]]).forEach(function (p) {
            svg.append('line').attr('class', 'arch-c2-link' + (loose ? ' loose' : '')).attr('x1', p[0]).attr('x2', p[1]).attr('y1', ym).attr('y2', ym);
          });
        }
        var y = y0 + (state === 'fail' ? -14 : state === 'untrusted' ? 8 : 0);
        svg.append('rect').attr('class', 'arch-c2-block ' + state).attr('rx', 7).attr('x', x).attr('y', y).attr('width', bw).attr('height', bh);
        svg.append('text').attr('class', 'lbl').attr('text-anchor', 'middle').attr('x', x + bw / 2).attr('y', y + bh / 2 + 4).text(e.entry_no);
      });
    }
    el.replaceChildren(host);
    store.subs.push(draw);
    store.markSubs.push(draw);
    H.onResize(host, function (W) { width = W; draw(); });
  }

  H.viz['arch-chain3d'] = function (el) {
    var A = H.archLedger;
    if (!A) return;                                                // keep the text the page wrote
    var stage = h('div', { class: 'three arch-chain3d', role: 'img' }), api = null, ctx = null;
    if (H.three && typeof THREE !== 'undefined') {
      el.appendChild(stage);
      try {
        ctx = H.three(stage, function (c) { api = chainScene(c, A.store, stage); return api; });
      } catch (e) { console.error('[helder] visual "arch-chain3d" failed', e); ctx = null; }
      if (!ctx || !api) el.removeChild(stage);
    }
    if (!ctx || !api) {                                            // no WebGL: the flat drawing, or the page's text without D3
      if (typeof d3 !== 'undefined') chain2d(el, A.store);
      return;
    }
    el.replaceChildren(stage);
    function sync() { api.sync(); stage.setAttribute('aria-label', chainLabel(A.store)); }
    A.store.subs.push(sync);
    A.store.markSubs.push(sync);
    stage.setAttribute('aria-label', chainLabel(A.store));
  };

  register('arch-system', true, buildSystem);
  register('arch-flow', true, buildFlow);
  register('arch-erd', true, buildErd);
  register('arch-round', true, buildRounding);
  register('arch-vat', true, buildVat);
  register('arch-cash', true, buildCash);
  register('arch-reorder', true, buildReorder);
})();
