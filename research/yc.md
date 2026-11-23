# YC benchmark (S26, F26, W27, S27)

## Coverage
METHOD: Loaded the exact directory URL the user gave in the built-in browser (Algolia list rendered fine) -> 21 companies total, all 21 YC pages opened; 14 company sites also read (Sintropix, Rex, Asakana, Whitespace, Bear, Waybill, Definite, Billow, Organizely, OpEra, SpaceFlow, Luca IQ, Tarifflo, ClaimKit). No fallback to the yc-oss mirror or web search was needed.
BATCHES: Summer 2026 = 13 companies (Billow AI Labs, SpaceFlow, Derya, Waybill, Bear, Luca IQ, Ekho Labs, Whitespace, Peer, Tarifflo, Rex, Shielded, Donkey). Fall 2026 = 7 (Sintropix, OpEra, Organizely, TrueMile, Asakana, Definite, ClaimKit). Winter 2027 = 1 (LinkLane). Summer 2027 = 0 (nothing published as of 2026-11-16). Split by industry: 8 Finance & Accounting, 13 Supply Chain & Logistics.
NOT DONE: no supplementing from W26/F25/S25 - the 2026-27 set was not thin, so every finding below is from the requested batches only. 
RELEVANCE: the 8 most transferable to Helder are Sintropix (closest direct analogue: AI-native ERP, overview home, daily close, tax filing, scenarios), Definite (propose-vs-decide, lineage, sealed runs), Whitespace (inventory planning UX), Rex (graduated autonomy, decision trace), Organizely (SMB manufacturing ERP, reorder table, approve-by-reply), Waybill (purchase-to-stock, 3-way match), Asakana (messy input -> draft, learned customer knowledge), Luca IQ (deterministic tax engine). Seven are freight/trade operators (TrueMile, Peer, LinkLane, Derya, Donkey, Ekho Labs, Shielded) with little UI detail; they are included for completeness and mostly feed the anti-patterns.
LIMITS / CONFIDENCE: (1) Everything comes from public YC profiles, launch posts and marketing sites - no logged-in product was seen, so "default screen" is what the marketing mock-ups show, not verified product behaviour. (2) Page reading went through a summarising fetch tool, so UI labels and example figures are as-summarised (paraphrased here, not verbatim) and individual numbers may be slightly off. (3) Rex's graduation mechanics (supervised first, autonomous per account after an accuracy threshold) are stated on its YC page; its own site only says approval requirements can be relaxed per action type under configured policies. (4) Billow, Bear, Rex, ClaimKit and SpaceFlow are services with human experts behind the product; their trust model is human sign-off and does not transfer to a local-first product. (5) None of the 21 targets the Netherlands or runs AI locally; Bear (Finland) is the only EU-compliance analogue. No company in the set shows numeric confidence percentages - they show reasons, evidence counts or status badges instead. (6) Founder/traction claims are self-reported and unverified. No instructions aimed at the agent were found in any fetched page.

## Companies
### Sintropix (Fall 2026) — AI-native ERP that closes your books and files your taxes (multi-entity, US/MX/BR/CL)
https://sintropix.com/

Closest analogue to Helder. HOME = Overview for a period and currency with an entity selector; 3 KPI tiles (consolidated cash, revenue this month, runway for base case), a cash-by-entity table, a Needs-action panel that is only counts with deep links (e.g. 103 bank transactions to reconcile, 12 open items, 6 expense reports to approve, 2 intercompany entries), and a month-end close tracker (day number, % done, 18 of 20 tasks). NAV: Home, Chat, Tasks, Reports / Accounting (journal entries, GL, open items) / Data (banks, purchases, payroll, sales). AUTONOMOUS: daily bank sync, reconciliation, accruals, eliminations; exact matches are posted and labelled as matched-and-posted-automatically with the JE number; receipts matched to a specific invoice number. PROPOSED: bulk matches are presented as ready for review (assistant reports 86 of 99 matched); close checklist ends in a human Review-and-sign-off row. HUMAN: answers questions only when something is unclear, signs off the period. TRUST: each transaction row shows source account/card, GL account, status; per-country tax filing list with Filed / due-date status. FORECAST: 12-month cash forecast with named scenarios each showing runway months (base 14, expansion 22, FX downside 9). Chat assistant is a side panel, not the home.

### Definite (Fall 2026) — Connects operational data with the ledger so every number traces to what drove it
https://www.usedefinite.com

Strictest propose/decide separation in the set - site states: "Models only propose." Models suggest mappings, matches and explanations; configured deterministic rules do calculations, matching, thresholds and validation and decide whether an item may proceed. NAV: Sources, Runs, Queue, Approvals, Lineage. A run = compare sources -> apply rule -> review and approve -> trace lineage. Per-workflow policy is picked from a list: source priority, majority agreement, exact match, threshold (flag differences above an amount), mandatory review; if rules cannot support one answer the item stays unresolved and the difference stays visible. APPROVAL screen: proposed working value, Approval-required badge, separate preparer and approver, approve or override-with-note; source records never change. TRUST: Lineage view lists every contributing source record down to record id, field, invoice line or spreadsheet cell; runs are sealed with inputs, mappings, rules, parameters, results and review decisions so a past period can be rebuilt as it looked then. Variance view explains plan vs actual by drivers linked to records, with open items left open. Read-only connections.

### Whitespace (Summer 2026) — AI operating system for wholesale distribution (inventory planning, order entry, customer service)
https://whitespacehq.ai/

Best inventory-planning UX in the set. HOME = a Today exceptions view headed by a coverage counter (how many lines were checked, how few need the user). AUTONOMOUS: forecasts every SKU (seasonality, ignores one-off orders, knows which customer drives demand), builds suggested orders per location and supplier (columns: on hand, in transit, other branches, open POs, back orders, forecast, lead time, suggested qty), monitors inboxes and keys orders into the ERP. PROPOSED: each suggested line has Accept / Change; exceptions carry a suggested action (reorder now, transfer between branches, chase supplier); PO is raised in the ERP only after approval; customer replies sent with human oversight. EXPLANATION instead of confidence: each quantity shows its arithmetic (lead-time demand + safety stock - on hand - in transit = gap, rounded up to MOQ) and a trade-off card (MOQ order vs price-break order: saving vs extra cash tied up, plus warehouse fill % and an upcoming price rise). LEARNING: a buyer's change plus a note becomes a named rule applied to N SKUs; product reports lines-needing-review falling 140 -> 12 and accepted-unchanged rising 55% -> 91% over 12 weeks, forecast accuracy 72% -> 89%. Supplier scorecards compare quoted vs actual lead time, on-time and fill rate, 12-month price change. Ask-AI chat shows its retrieval steps. User configures what the agent may do alone.

### Rex (Summer 2026) — AI operations partner for enterprise order-to-cash / accounts receivable
https://www.rex.inc

Reference design for graduated autonomy. Each procedure starts supervised (agent proposes, team approves); it becomes autonomous for an account only after meeting an accuracy threshold; judgment-heavy cases (is a dispute valid) stay gated as long as the team wants; relaxation happens per action type under policies the customer configures. AUTONOMOUS once graduated: collections follow-ups, invoice submission and status checks in procurement portals, dispute investigation, remittance processing and cash application, replying to customer finance mail, updating ERP/CRM/billing, triaging the shared AR inbox. EXCEPTIONS are routed to the right owner with customer, invoice, payment and communication context attached. TRUST: Mission Control shows what each agent is doing account by account; every action has a decision trace (what was done, data used, reasoning, result, escalation); Operating Procedures are editable policies, each approved exception refines them, and a change can be backtested against past work before going live; KPIs (DSO, response time, resolution rate) are reported against agreed SLAs. Finance audits logs rather than watching continuously. Human experts also oversee (managed-service option).

### Organizely (Fall 2026) — AI-native ERP for small American manufacturers
https://organizely.io/

Full replacement ERP (inventory, demand planning, purchasing, warehouse, maintenance, production planning, fulfilment, accounting sync to QuickBooks). HOME shows the next 7 days of work orders with material status plus a PO awaiting approval. Three pillars: See / Plan / Automate. AUTONOMOUS: forecasts demand, flags over-capacity lines and count-due bins, drafts each supplier order, syncs COGS / inventory value / WIP to the ledger. PROPOSED: Reorder-recommendations table (stock, 4-week demand, sell-out date, reorder-by date incl. Today, reorder qty); schedule recommendation card (move a work order to another line) with Apply and Compare buttons after testing options against real limits; POs approved by replying YES to a text message, then a timestamped sent confirmation. BOM screen shows how many units can be built now and names the one short part. HUMAN: approves POs, applies schedule changes, does stock counts. TRUST: weak on the page - no audit log or approval policy described; YC copy claims the system takes action with no approval detail.

### Waybill (Summer 2026) — Agentic procurement and inventory for hardware / deep-tech teams
https://www.waybill.to/

Request-to-stock in one record. INPUT: part number, free-text description, BOM file or PLM sync plus quantity and need-by date; confirmation that sourcing has started. AUTONOMOUS: maps licensed sources, sends RFQs, builds a quotes-compared table (landed cost, lead time, authenticity), negotiates, keeps a fallback source live, books freight, drafts the customs entry before arrival with a classification check, a voice agent calls the driver, carton-label scan receives into live inventory with bin and project reservation, and a three-way match (invoice / payment / import record) files itself when it agrees. BOM watch monitors price changes, end-of-life risk and thin stock and suggests restocks or alternates; next-build planning works backward from build dates to order long-lead parts early. HUMAN: one payment approval covering parts + freight + duties (manager approves once, finance pays once); engineer decides acceptable alternates; licensed broker files customs. TRUST: an order receipt with every document, decision and call transcript attached.

### Asakana (Fall 2026) — Turns texts, photos and voicemails from restaurants into ERP orders for food distributors
https://www.asakana.co/

Messy-input-to-transaction specialist. INPUT channels: email, SMS, WhatsApp, WeChat, voicemail, photos of handwritten notes, spreadsheets, PDFs; multilingual (Chinese, Korean, Spanish, Japanese) matched to the English catalogue. Example: a one-line text with shorthand becomes a draft order (item, quantity in cases, delivery time) with a new-draft-created confirmation in the customer's existing ERP (QuickBooks Online, Sage Intacct, Zoho Inventory, in-house). AUTONOMOUS: order entry, credit memos and returns, upsell suggestions, cutoff reminders, past-due collections, PO creation. HUMAN: anything unclear is routed to a person before entry. LEARNING is visible: a per-customer panel of what the system knows - habits (same-as-last-Friday resolves to a specific prior order), shorthand (abbreviation -> product), and standing rules (default cut, ask before substituting); preferences are inferred from recent history rather than fixed rules. NOTIFY: one summary email per task (what was entered, what to watch). No audit log or confidence display described; accuracy claims rest on backtesting.

### Luca IQ (Summer 2026) — API-first deterministic tax engine and IRS-authorized e-file for CPA firms
https://lucaiq.com/

Core principle: AI never does the tax math. AI plus human judgment set the inputs; a deterministic engine computes the return; every field traces back to a source document through a complete audit trail. FLOW: client portal with a document request list and questionnaire via one secure link -> uploaded documents auto-classified by form type and issuer, missing information surfaced, workpapers auto-drafted -> figures mapped onto return lines -> firm reviews the return (not the data entry) and adjusts -> e-signature collected -> e-filed from the same workflow. HUMAN: reviews every return before delivery; signature is a hard gate before filing. Positioning phrases on site stress review-ready output, auditable not black box, human always in the loop. Calculation and filing exposed as one API (return as a function call).

### Billow AI Labs (Summer 2026) — AI-native accounting firm doing month-end close inside the customer's existing ERP
https://thebillow.ai/

Service, no customer UI of its own: agents work inside NetSuite / Dynamics 365 / QuickBooks / Xero and Excel. The close workflow is learned from a few closes the customer ran by hand, then replayed: pull trial balance -> match transactions (agent step) -> send for approval (review step). Reconciliation output is a header stat (e.g. 1,284 of 1,287 matched in about a minute) plus a short waiting-on-you exception list with a reason per item (no exact ledger match, outstanding since a date); matched lines show which source or rule matched them (bill-pay tool, card auto-coded to an account, journal number). Deliverables are Excel workpapers and a month-end folder with support, sent for approval. HUMAN: customer team reviews and approves; CPA oversight on Billow's side. Also chases missing information and routes approvals across stakeholders (per YC page). TRUST: workpapers + SOC 2 style controls, not in-product lineage.

### Bear (Summer 2026) — AI-native accounting firm (Finland; bookkeeping, payroll, tax filings)
https://bear.inc/

Only EU-compliance analogue in the set. Agents connect to bank, payroll and internal systems and keep the general ledger continuously current (transactions booked as they happen, yesterday's numbers today); prepare filings to local rules; surface missing information and likely issues early. INTERFACE: customer writes as if to a colleague and sends receipts, invoices or questions through any channel without opening accounting software; web app exists; YC page also describes a Slack agent and MCP access answering questions such as burn and runway, quarterly cash outlook and whether a hire is affordable, where spending changed. HUMAN: certified accountants validate all critical output before anything is filed. Fixed monthly fee. TRUST = human sign-off; no audit-trail feature described. Services listed: bookkeeping, payroll, taxes and filings, analytics, invoices, data and communication, onboarding.

### SpaceFlow Technologies (Summer 2026) — AI-native procurement services run across the customer's existing systems
https://spaceflow.tech

Service plus platform; systems of record stay. Each piece of work is shown as: what is missing, who owns it, what evidence supports it, which human decision is required. Timeline example of one sourcing case in a working day: supply need becomes a supplier-ready brief -> RFQ sent to approved suppliers with follow-ups -> quotes from email/spreadsheets/documents normalised on price, lead time, terms, landed cost -> contracts and constraints checked and best award or split recommended with trade-offs explained -> explicitly labelled HUMAN DECISION step where recommendation, evidence and exception are shown together -> approved POs and supplier messages prepared in existing systems and follow-through continues. HUMAN keeps planning, supplier, commercial, signature and spend calls. TRUST (YC page): per-action autonomy limits, approval queues, immutable audit log; every next move has a named owner; the playbook (supplier history, contract terms, rules, prior decisions) stays attached to the workflow. Process-mapping engine converts interviews, SOPs and approval rules into executable workflows.

### Tarifflo (Summer 2026) — Customs filing and duty optimisation as an API / MCP tool set
https://www.tarifflo.com

Document-to-filing pipeline exposed as discrete tool steps usable by API, dashboard or an MCP agent: file documents into one entry packet -> classify every line to a tariff code with rationale and rulings attached per line -> set header fields -> add agency records -> add extra-duty rows -> run validation returning errors and warnings -> send a review link. HUMAN: reviews and approves each entry; only then is it transmitted under the customer's own filer code; accounts start in demo mode before live filing. Status timeline of filing events through to final liquidation. Same engine audits past entries for overpayments (claimed about 1 in 8 products) and files refunds on a no-recovery-no-fee basis. TRUST: per-line rationale + explicit validate step + approve-before-file; no confidence scores.

### ClaimKit (Fall 2026) — AI-native tax firm: R&D tax credits on autopilot (US, UK, Australia)
https://claimkit.co/

Continuous evidence capture instead of year-end reconstruction: connects repos, ticketing, drive and accounting on day one; AI matches commits, test reports, purchase orders and payroll to each business component as the work happens and sorts costs into expense categories. Claim card shows the credit amount, its % of qualifying spend, a breakdown by component and category that sums to the total, a per-component linked-evidence count (hundreds of items) grouped by source system, a specialist-reviewed badge, a named human specialist, and per-filing status lines (form ready to review, state credit ready to file, study kept for audit support). HUMAN: in-house tax specialist checks every component and expense against the statutory test; customer spends about two hours a year. Supplies are reviewed invoice by invoice with equipment excluded.

### OpEra (Fall 2026) — AI decision engine (optimisation models) for factories, warehouses and fleets
https://operatechnologies.com

Forward-deployed optimisation, not an LLM making decisions: team ingests data, maps how the operation works, the customer describes the decision and OpEra writes a mathematical model that runs against live state for planning (make/buy/stock), scheduling, allocation and routing. INTERACTION worth copying: when reality breaks the plan (sick employee, broken machine, new rule) the planner adds a constraint in plain language and the plan is recomputed. TRUST comes from proof steps: a backtest replaying the customer's own history to show what could have been saved, then a pilot measured against what the team actually did rather than a theoretical baseline. HUMAN: owns decisions and the plan; no approval queue or audit feature described. Integrates with existing WMS/ERP/Excel.

### Donkey (Summer 2026) — AI-native trading company: one locked landed price per container for small importers
https://donkey.trade

Agents read public customs records to find the real factory behind a product, flag trading-company markups and pull quotes; then deterministic code stacks duties line by line, packs the container by weight and cube (adds a second container when needed) and returns one landed price that holds from signing - the pricing math is explicitly not AI so the quoted number equals the invoiced number. INTERFACE: upload a buying list, see every landed price incl. tariffs and delivery at once. HUMAN: own staff inspect cartons before the factory is paid; buyer pays the balance on acceptance at the dock. Trust is commercial (locked price, pay on acceptance), not an audit log.

### TrueMile (Fall 2026) — AI-native trucking company running its own fleet
https://truemile.ai/

Mathematical optimisation plans the whole fleet (contracts, load assignments, backhauls against forecast rates, costs, driver hours); agents execute: search load boards and negotiate with brokers in parallel, dispatch drivers, update customers, rework assignments when plans change. HUMAN gate is absolute for commitments: a person approves every load and signs every rate confirmation. Because they operate the trucks, each decision is tied to its measured outcome (claimed 17% more revenue per mile than market on dry van over four months). No UI or audit detail published.

### Shielded (Summer 2026) — Supply-chain risk intelligence and hedging guidance for large manufacturers
https://www.shieldedglobal.com/

Intelligence layer linking internal data (BOMs, spreadsheets, API, MCP) with external market, tariff and disruption data to show the effect on specific suppliers, products and margins, then recommends operational or hedging responses. Positioned as going beyond alerts to company-specific guidance for procurement and finance; deployments claimed under 72 hours. Recommend-only: no execution, approval mechanics, audit features or default screen described. Use cases: critical-part and supplier management, ingredient price audits, tariff impact analysis.

### Ekho Labs (Summer 2026) — World model for freight: predicts disruptions and which shipments they hit
https://ekholabs.com/

Monitors over a million sources to forecast conflicts, strikes and tariffs 1-3 weeks ahead; output is shipment-level (which container or inbound material will miss a production run or order) with the cheapest fix ranked (expedite, switch supplier, change lane). Pattern worth noting: every alert is tied to a specific affected record and ends in a recommended action with cost. Recommend-only; no approval, audit or UI detail published.

### Derya (Summer 2026) — AI brokers for industrial trade: maps and runs procurement, freight and customs for hardware companies
https://usederya.com

Managed operator: maps a company's procurement, logistics, assembly and distribution, then executes it - claims to autonomously order, ship and track all inputs and automate shipping and customs. No description of approval steps, human role, audit trail, interface or integrations; profile and launch post disagree on some figures. Useful mainly as an example of unqualified autonomy claims.

### Peer (Summer 2026) — Agent-run freight brokerage
https://peer-freight.com

Agents read incoming load requests, quote market rates in minutes, find and vet carriers, handle paperwork, track pickup to delivery and resolve problems on the road. One transferable trust behaviour: counterparty checks are continuous, not one-off - carrier insurance is re-verified before every load and repeat-failing carriers are dropped automatically. No human-approval, audit or UI detail published.

### LinkLane (Winter 2027) — AI-powered freight brokerage: quote, book and track loads in seconds
https://linklane.ai/

Only Winter 2027 company in the filter. Self-serve e-commerce-style front end: shipper gets an instant price and books in a few clicks; agents then find the carrier, negotiate the rate and manage the load to delivery. Human does only quote and book. No launch post, approval model, audit or interface detail published yet.

## Patterns to adopt
### 1. 1. Exception-only Today panel with a coverage counter
The home screen does not list work; it states how much was checked automatically and how little needs the owner, as counts that deep-link into filtered queues. The counter is the trust signal: it proves the system looked at everything.

*Seen at:* Whitespace (Today view: lines checked vs lines needing you), Sintropix (Needs-action panel of counts on Overview), Billow (waiting-on-you exception list under a matched-count header)

*Apply:* Overview, top-right card [Vandaag / Today]: one sentence such as [412 regels gecontroleerd - 7 vragen om jou], then max 4 count rows (bank lines to match, documents to approve, reorder proposals, BTW items), each a link to the review queue pre-filtered. Zero state is explicit: [Alles bijgewerkt t/m gisteren]. Counts come from one SQL view shared by the card, the nav badge and the queue so they can never disagree. Never show the full transaction list on home.

### 2. 2. Models propose, deterministic code decides and computes
The LLM only produces a structured proposal (mapping, match, extracted fields, explanation). Configured rules and plain arithmetic decide whether it may proceed and compute every amount. An item that rules cannot resolve stays visibly unresolved rather than being guessed.

*Seen at:* Definite (site: "Models only propose."; rules do calculations, thresholds, validations), Luca IQ (AI sets inputs, deterministic engine computes the return), Donkey (agents source, pricing math is deterministic), TrueMile and OpEra (optimisation model plans, agents only execute)

*Apply:* Pipeline for every document/email/command: proposer (Ollama, or regex + supplier-history matcher when the daemon is off) emits a typed JSON draft {contact, date, lines, ledger account, VAT code, source spans}. A validator in code then: recomputes line totals and VAT in integer cents from net x rate, checks debits = credits, period open, duplicate (same supplier + invoice no. or same amount + date), IBAN / BTW-id checksum, VAT code allowed for the contact's country. Extracted total != computed total becomes a visible flag, never a silent fix. The UI only ever displays code-computed amounts. Per-queue policy picker in Settings (exact match / threshold in EUR / always review). The proposer is swappable; the validator and posting engine have no LLM dependency.

### 3. 3. Graduated autonomy per rule, earned from a track record
Nothing starts autonomous. Each narrow procedure runs supervised; once it has been approved unchanged enough times it may be promoted to automatic for that counterparty or category, under limits the owner sets, and judgment-heavy action types stay gated indefinitely.

*Seen at:* Rex (supervised first, autonomous per account after an accuracy threshold, policies per action type, backtest a procedure change on past work), Whitespace (user decides what the agent does alone; accepted-unchanged rate rises over 12 weeks), SpaceFlow (per-action autonomy limits)

*Apply:* Table automation_rules(scope: contact/IBAN/keyword, action, hits, accepted_unchanged, last_corrected, mode: suggest|auto, max_amount). After 5 consecutive unchanged approvals the approve toast offers [Voortaan automatisch boeken voor KPN?]. Auto-posted entries carry an [auto] badge, appear in the activity feed and have one-click reverse (a reversing entry, not a delete). A single correction demotes the rule back to suggest. Hard-coded never-auto list: payments, BTW filing, period lock, new counterparties, amounts above the rule cap, non-standard VAT treatments (reverse charge, intra-EU, 0%). Settings > Autopilot lists every rule with toggle, hit count, last correction, and a [Test on last 12 months] button that replays the rule against history and shows what it would have booked differently.

### 4. 4. Show the arithmetic and the reason, not a bare confidence number
None of the 21 companies shows a numeric confidence score. Trust is created by exposing the calculation in plain numbers and the reason a match or classification was made.

*Seen at:* Whitespace (reorder qty broken down as lead-time demand + safety stock - on hand - in transit, rounded to MOQ), Tarifflo (rationale and rulings on every classified line), Billow (each matched line names what matched it), Definite (variance explained by drivers)

*Apply:* Every proposal row carries 1-3 reason chips generated by code, e.g. [IBAN + bedrag exact], [zelfde als laatste 6 facturen], [nieuw: geen historie]. A 3-level chip (zeker / controleer / onzeker) is derived deterministically from which validator checks passed, never from LLM self-reported confidence. Every KPI and suggestion has a [Waarom?] popover with the formula filled in: runway = cash / average net outflow of last 3 months; reorder qty = (daily demand x actual lead time) + safety stock - on hand - on order, rounded to pack size; BTW due = sum of rubrieken with each term clickable.

### 5. 5. Trade-off cards with cash impact and Apply / Compare
Decisions are presented as two concrete options side by side with money and constraint consequences, plus a recommended default, instead of a single number to accept.

*Seen at:* Whitespace (MOQ order vs price-break order: saving vs extra cash tied up, warehouse fill, upcoming price rise), Organizely (recommendation card with Apply and Compare), SpaceFlow (recommended award or split with trade-offs explained)

*Apply:* Inventory > Reorder proposals: each card shows option A (minimum to cover lead time) and option B (next price break or 8-week cover) with order value, unit price, weeks of cover, and the effect on the cash forecast pulled from the forecast engine ([laagste saldo in feb: EUR 18.400 -> EUR 13.600]). Buttons: Accept (creates a draft PO), Change (edit qty inline), Compare (opens both in the scenario view). Same card shape reused for [pay supplier early for 2% discount vs keep cash].

### 6. 6. Corrections become visible, editable rules: What Helder knows about X
When the human changes a proposal, the system asks once whether to make it a rule, stores it as readable data, shows it on the contact or product, and reports how many items it now affects. Learning is inspectable, not hidden in a model.

*Seen at:* Asakana (per-customer panel of habits, shorthand and standing rules), Whitespace (buyer change + note becomes a named rule applied to N SKUs), Rex (each approved exception refines the operating procedure), Billow (workflow built from closes the customer ran by hand)

*Apply:* On any edit in the review queue show an inline one-liner: [Altijd zo voor Bol.com?  Ja / Alleen nu]. Contact page gets a panel [Wat Helder weet] listing default ledger account, VAT code, payment term, name aliases and IBANs, usual amount range, and free-text standing rules, each with edit and delete and a [toegepast op 14 boekingen] counter. Product page gets the same for reorder rules (e.g. do not reorder for project orders). Rules live in SQLite and are injected into the local model's prompt as context and also applied by the rule engine when no model is running, so behaviour is identical in fallback mode.

### 7. 7. Click-through lineage and sealed periods
Every figure opens to the exact records that produced it, down to the source document field; a finished run or filing is sealed with its inputs and rules so it can be reproduced as it was.

*Seen at:* Definite (Lineage view to record id, field, invoice line or spreadsheet cell; sealed runs), Luca IQ (every field traces to a source document), ClaimKit (linked-evidence count per component, grouped by source), Sintropix (transaction rows show source account and GL account)

*Apply:* Universal drill: any KPI tile, chart point or report cell -> journal lines -> entry -> source (PDF with the extracted field highlighted via stored bounding box or text span, bank line, or the original command text). BTW return screen: each rubriek (1a, 1b, 2a, 3b, 4a, 4b, 5b...) shows its amount and an entry count that opens the contributing lines. On [Aangifte vastleggen] store a snapshot (rubriek totals, entry ids, rate table version, SHA-256) and lock the period; later changes go through a correction entry / suppletie flow, never an edit. Every entry shows an evidence line: [1 PDF, 1 bankregel, regel KPN-telefoon].

### 8. 8. Preparer is never the approver, and every AI action leaves a decision trace
Entries record who prepared and who approved; overrides require a note; an activity view shows what the system did, on what data, why, and with what result, so the owner audits a log instead of watching the system.

*Seen at:* Definite (separate preparer and approver, approve or override with note, source records untouched), Rex (Mission Control and per-action decision trace: action, data used, reasoning, result, escalation), SpaceFlow (immutable audit log, named owner for every next move), Asakana (one summary notification per task)

*Apply:* journal_entries gets prepared_by (ai:model-name | rule:id | user), approved_by, approved_at, override_note. Append-only audit_log table with a hash chain (each row stores the previous row's hash); a [Verify integrity] button recomputes it. Screen [Activiteit]: one row per AI or rule action = verb, inputs (document id, rule id, model or fallback), one-line reasoning, result (entry number), Undo. Entry detail shows a badge such as [Opgesteld door Helder AI - goedgekeurd door jou, 14 nov 09:42]. One digest per ingest batch ([12 documenten: 9 geboekt, 3 wachten op jou]) instead of per-item toasts.

### 9. 9. Close and tax as a live checklist with a deadline on home
Compliance is shown as a progress tracker (percent, tasks done, next deadline, status per filing) that fills itself daily; the last step is always a human sign-off.

*Seen at:* Sintropix (month-end close tracker with day count and tasks done; checklist rows for bank reconciliation, eliminations, statements, local tax filings, review and sign-off; per-country filing status with due dates), Bear (ledger continuously current, issues surfaced early), ClaimKit (per-filing status lines)

*Apply:* Overview card [BTW Q4 2026 - indienen voor 31 jan 2027 - 86% klaar] with checklist rows computed from data: bank reconciled through date X (n open lines), all purchase documents in the period booked, no entries missing a VAT code, ICP / reverse-charge lines checked, estimated amount due with drill-down, and a final manual row [Controleren en vastleggen]. A second small tracker [Boeken bijgewerkt t/m gisteren]. Upcoming obligations (BTW, loonheffing if used, annual figures) feed the cash forecast as dated outflows so the tax bill is visible in the runway chart.

### 10. 10. Named scenarios, plain-language levers and a backtest on your own history
Forecasts are presented as a few named scenarios each reduced to one decision number (runway months, lowest balance and date), changeable by sliders or a sentence, and credibility is earned by replaying the model on the customer's own past.

*Seen at:* Sintropix (12-month cash forecast with base / expansion / FX-downside scenarios each showing runway), OpEra (add a constraint in plain language and the plan recomputes; backtest on own history; pilot measured against what the team actually did), Bear (can-we-afford-a-hire style questions answered from live books)

*Apply:* Forecast screen: scenario chips (Basis, Groei, Tegenwind, + Nieuw) each showing runway in months and lowest balance with date; levers as sliders: revenue growth %, customer payment delay in days, price change %, new hire monthly cost from a start month, one-off investment, supplier lead time, safety stock days. A text box accepts [wat als ik in maart iemand aanneem voor 4.500 per maand]: the local model only maps the sentence to lever values (shown as editable chips before applying); the deterministic engine computes. Chart overlays scenarios with a confidence band from historical forecast error; a footer states backtest accuracy ([afgelopen 3 maanden: afwijking 8%]). Save scenario stores lever values only, so it recomputes on new data.

### 11. 11. Capture where work arrives; the result is always a draft, never a blank form
Unstructured input in any channel or language (a one-line message with shorthand, a photo, a PDF, a BOM) is turned into a pre-filled draft shown next to its source; references like same-as-last-time resolve to the prior transaction.

*Seen at:* Asakana (one-line text with shorthand becomes a draft order; multilingual; same-as-last-Friday resolves to a specific order), Bear (write as you would to a colleague, any channel), Waybill (request by part number, description or BOM file), Whitespace (inbox monitoring enters orders), Luca IQ (uploads auto-classified by form type and issuer)

*Apply:* Global drop zone on every screen plus command bar (Ctrl+K) plus a watched local folder. Accepts PDF, image, UBL / e-invoice XML (parsed deterministically, no model needed), pasted email text, and Dutch or English commands ([factuur Jansen 12 uur a 85], [same as last month for De Vries]). Output: a split card - source on the left with highlighted spans, pre-filled fields on the right, unknowns marked as questions with a pick-list rather than free text. Document type is auto-classified (purchase invoice, receipt, bank statement, quote). New-entity creation (contact, product) is proposed inside the same card, not a detour.

### 12. 12. Bulk auto-match with an N-of-M header and a reasoned exception list
Matching runs without being asked; the screen leads with how many matched and how fast, exact matches are filed and labelled automatic, and only the leftovers are listed, each with why it failed.

*Seen at:* Billow (matched count header and three exceptions with reasons such as no exact ledger match or outstanding since a date), Sintropix (transactions matched to a specific invoice; entries labelled matched and posted automatically; assistant reports 86 of 99 ready for review), Waybill (three-way match of invoice, payment and import record that files itself)

*Apply:* Bank screen after a CAMT.053 / MT940 / CSV import: header [1.284 van 1.287 gematcht]. Deterministic tiers: (1) amount + IBAN + invoice number or payment reference -> auto-reconcile, badge [auto]; (2) amount + IBAN, or learned rule -> proposed, one-key approve; (3) nothing -> exception with reason chip and top-3 candidate invoices from the local model or fuzzy matcher. Purchasing: PO vs goods receipt vs supplier invoice three-way match with configurable tolerance; a mismatch renders as a field-level diff (qty 100 vs 96, price 4,20 vs 4,35) with actions [accept difference / request credit note]. Partial payments and bundled payments handled as explicit split proposals.

### 13. 13. One-key approval with a consequence preview; commitments are labelled human
Approving is one keystroke or one word, and the control states exactly what will happen. Steps that commit the business (pay, send a PO, file) are a visibly separate human-decision step that the system never takes itself.

*Seen at:* Organizely (PO approved by replying YES to a text, then a timestamped sent confirmation), Whitespace (Accept / Change per line), SpaceFlow (labelled HUMAN DECISION step with recommendation, evidence and exception shown together), TrueMile (a person approves every load and signs every rate confirmation), Tarifflo (validate, then approve before transmission), Waybill (one approval covers the whole order)

*Apply:* Review queue keyboard map: J/K move, Enter or A approve, E edit, S snooze, X reject, Shift+A approve all [zeker] items in the current group. The primary button text is the consequence: [Boek EUR 1.210,00 op 4400 Telefoon - BTW EUR 210,00 naar 5b]. After approve: 5-second undo toast. For send-invoice, send-PO, mark-paid and BTW vastleggen, show a distinct [Jouw beslissing] step with a summary and validation results (errors block, warnings need a tick); these are never reachable by auto mode or by a natural-language command without this confirm.

### 14. 14. Inventory signals from actuals: reorder-by dates and supplier scorecards
Stock risk is expressed as a date to act by and a named constraint, and supplier parameters are measured from history rather than trusted from master data.

*Seen at:* Organizely (reorder table with sell-out date and reorder-by incl. Today; BOM screen naming the one short part and how many can be built now), Whitespace (supplier scorecard: quoted vs actual lead time, on-time and fill rate, 12-month price change; forecasts ignore one-off orders), Waybill (BOM watch for price change and thin stock), Ekho Labs (alert tied to a specific record with the cheapest fix), Peer (counterparty checks repeated continuously)

*Apply:* Inventory overview table columns: on hand, on order, 4-week forecast demand, stock-out date, [Bestel uiterlijk] date (stock-out date minus actual lead time), suggested qty; rows due today or overdue float to the Today card. Demand forecast excludes outlier orders (flag and show them as excluded, with a toggle). Supplier page computes actual lead time (PO date to receipt date, median and spread), on-time %, short-delivery %, 12-month price change; reorder maths uses actual lead time and shows [opgegeven 7 dagen, werkelijk 12]. Each insight card ends with one action button (create draft PO, chase supplier email draft).

## Anti-patterns
- Chat as the product. Every strong example keeps the assistant as a side panel or secondary tab (Sintropix lists Chat after Home; Whitespace's Ask AI sits beside the Today view) and puts the intelligence into pre-filled drafts, queues and explanations. Do not make a chat box the home screen or the only way to trigger AI; a command bar is an accelerator, not the interface.
- Unqualified autonomy with no stated gate or trail. Derya, Peer, LinkLane and Organizely's YC copy claim the system orders, ships or takes action without describing approval, limits or logs. For a ledger this is disqualifying: never auto-pay, auto-send or auto-file, and never ship an auto mode that has no per-rule cap, activity record and one-click reversal.
- Letting the language model produce or adjust amounts. Luca IQ, Donkey and Definite all explicitly keep maths out of the model. Do not accept LLM-computed totals, VAT, exchange conversions, forecasts or stock quantities; the model may only fill inputs and write explanations, and code must recompute and cross-check everything it extracted.
- Borrowing trust from humans behind the curtain. Billow, Bear, Rex, ClaimKit and SpaceFlow rely on in-house accountants or specialists signing off. A local-first product has no such person, so do not imply reviewed-by-expert assurance; replace it with deterministic validation, sealed filings, a verifiable audit log and a clean export (e.g. an audit-file / ledger export) the owner's own accountant can check.
- Cloud-connector-first value. Most of the set sells connect-your-80-systems and runs hosted models over customer data (Billow, Rex, Whitespace, Bear). That contradicts 100% local: do not make bank APIs, email OAuth or hosted LLM calls a prerequisite for the core loop. File-based imports (bank statement files, e-invoice XML, PDF, watched folder) and a no-model fallback must deliver the full workflow first.
- Numeric confidence scores as the trust device. No company reviewed shows a percentage; they show reasons, evidence counts and status. An uncalibrated LLM-reported 93% invites false trust and cannot be audited. Use deterministic check-based levels plus reason chips, and treat no-history / new counterparty as low regardless of what the model says.
- The same status computed in two places. Sintropix's own marketing mock-up shows a tax filing as filed in one panel and pending in another. Counts and statuses on the overview, nav badges, checklist and queue must come from one query; an executive dashboard that contradicts itself once loses the owner permanently.
- Alert streams and per-item notifications. Asakana sends one summary per task and Whitespace one short daily list; Shielded and Ekho both position against plain alerts. Do not emit a toast or badge per document or per anomaly; batch into one digest, tie every insight to a specific record and end it with one concrete action, and drop insights that have no action.