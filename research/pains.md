# Incumbent ERP pain points and Dutch vocabulary

# Helder: incumbent pain points, design responses, vocabulary

**Evidence base (fetched 2026-11-16):** Trustpilot pages for Exact (2.3/5, n=718), Odoo (3.0, n=1,320), NetSuite (1.4, n=53), Moneybird (2.3, n=260), AFAS (4.2, n=242), e-Boekhouden (4.5, n=2,072), SnelStart (4.1, n=2,301); onderneming.nl editorial reviews; vendor help/status pages. Trustpilot is self-selected: read it as which themes recur, not how common they are.

## 1+2. Twelve pain points and what Helder does instead

| # | Pain and evidence | Helder response |
|---|---|---|
| 1 | **Price creep and metering per module, user, feature.** Exact: +25% in 2025, 77% since 2022; 14% renewal rise Jan 2026; extra users about €18.50–46/month. NetSuite: +45% in two years. Odoo: contract allows 7%/year; no role-based licences. Moneybird: bank link moved to the €35 plan; plans cap bank transactions at 20/50 per month. | One install, every module on. No user, document or scan metering (local AI has no marginal cost). No greyed-out upsell items in the UI. |
| 2 | **Too many clicks, dense navigation.** Exact (Mar 2026): "far too many clicks to reach basic functions". NetSuite: too many fields, bad defaults. AFAS: hardest part is finding your way. | Two navigation levels at most. Command bar (Ctrl+K) takes plain language ("factuur Jansen 3 uur à 95"). Purchase invoice = drop file, check prefilled proposal, Enter. Each list row carries its main action inline. |
| 3 | **Slow screens.** Exact status page lists performance incidents (Nov 2025). NetSuite "bulky and slow". Odoo database slow for two weeks (Nov 2026). Moneybird slow pages. | Local database, no network round trip. Budget: every list and report under 200 ms on seed data. AI runs async and never blocks a screen. |
| 4 | **Bank feeds break.** PSD2 consent expires every 180 days. Exact bank sign-in broken about a month. e-Boekhouden link dead after days. Moneybird dropped its direct ING link. SnelStart linking fails in the app. | File import is first-class: CAMT.053, MT940, CSV by drag-and-drop. Idempotent (dedupe on bank reference plus hash). Balance-continuity check flags missing days. "Bank bijgewerkt t/m [datum]" always visible. Live connector is a later optional module. |
| 5 | **Setup needs an accountant or consultant.** Exact: hard to start without accountant or training, "often requiring a partner". NetSuite: consultant for most tasks. Odoo: Python developers for customisation. e-Boekhouden beginner: no clear starting point. | Three-question onboarding (rechtsvorm, btw-tijdvak, branche) seeds chart of accounts, VAT rules and numbering. Everything else defaulted. Demo company from first boot. |
| 6 | **Support unreachable or a chatbot wall.** Top complaint at Exact (2021–2026), NetSuite, Moneybird (AI chatbot), SnelStart (45-minute waits). | Make support unnecessary: every figure drills to its source entries; every AI proposal and VAT box has "Waarom?" showing the rule applied; errors state the fix in plain Dutch. |
| 7 | **Recognition is wrong.** SnelStart scan misreads invoice number, date, amount, category. Moneybird: incorrect AI bookings. | AI proposes, never posts. Per-field confidence, value highlighted on the document, deterministic checks before "Goedkeuren" (lines + btw = total, IBAN and btw-id checksum, duplicate detection). Supplier rules learned from approvals are visible and editable. |
| 8 | **VAT mistakes.** Payment date used instead of invoice date, wrong period, reverse charge and foreign invoices omitted, non-deductible items claimed; wrong rate leads to suppletie. Twinfield lets admins lock the VAT-code field. | No VAT codes in the UI. User sees situations ("21%", "9%", "0%, verlegd binnen EU", "vrijgesteld"), preselected from contact country, btw-id and product. Btw-aangifte mirrors rubrieken 1a–5b, each drills to invoices. Pre-filing checks. Filed period locks. Later corrections produce a suppletie proposal. |
| 9 | **Weak overview and reports.** Exact: no dashboard (Mar 2026), margin view removed by a UI update (Jan 2026). AFAS support excludes self-built reports. SnelStart Web lacks an export. | Overzicht is home: cash, runway, margin, btw due, stock-out risk, all drill-down. Natural-language questions return a chart plus the query used. Every table exports CSV and PDF. |
| 10 | **Lock-in and data hostage.** Exact: billing after cancellation, account blocked, data request refused. Odoo: production database blocked over a quote. NetSuite: full-term contracts. | Data is a local file the user owns. One-click full export (CSV, XAF auditfile, documents). Nothing can lock the user out. |
| 11 | **Upgrades and version sprawl.** Odoo: surprise €224 upgrade fee, upgrades break custom modules. SnelStart: three products (12, Web, Polaris) with different features. Exact UI update removed functions. | One codebase. Automatic schema migration with backup first. Posted entries are append-only, so an upgrade cannot alter history. |
| 12 | **Reconciliation and period-close friction, currency gaps** (thinner evidence). Odoo forum: must leave reconciliation to create a missing payment. NetSuite: closing with unreconciled foreign bank lines. SnelStart: foreign-currency invoices converted by hand. | Reconcile inline: create payment or cost from the bank line. "Periode afsluiten" shows a computed checklist (unmatched bank lines, drafts, suspense balance, btw filed), then locks. Corrections only by reversing entry. Invoice currency stored with rate; FX difference posted automatically. |

## 3. Six things users love that we must keep

1. **Start in minutes, intuitive.** Moneybird "zeer intuïtief"; e-Boekhouden "little time needed"; SnelStart "almost everything works intuitively". Keep the default path short; advanced options stay out of sight.
2. **Bank lines arrive and match themselves.** Open invoices are marked paid automatically; recurring transactions follow booking rules (e-Boekhouden, Moneybird). Auto-match on amount, invoice number and IBAN; show only exceptions.
3. **Scan, mail and recognise.** Photo or forwarded PDF becomes a booking proposal. Editorial reviewers count its absence against Exact. Keep a drop zone and a watched inbox folder.
4. **Btw-aangifte straight from the books.** No retyping; Moneybird and Exact file or export from the administration. Ours: one screen, prefilled, exportable.
5. **A knowledgeable human who answers.** The main reason SnelStart and e-Boekhouden score above 4. Our substitute is in-product explanation plus clean accountant hand-off.
6. **Low, predictable price and the accountant in the same books.** e-Boekhouden's price; Exact's accountant network. Keep an accountant view and auditfile export. Also keep invoices in the company's own house style (Moneybird).

## 4. Dutch vocabulary

Owner-facing labels by default; accountant terms behind a "Boekhoudersweergave" toggle.

| Object | Owner label | Accountant term / note |
|---|---|---|
| Overview | Overzicht | not "Dashboard" or "Cockpit" |
| Invoices | Facturen | Verkoopfacturen |
| Quotes | Offertes | |
| Purchase invoices | Inkoopfacturen | receipts: Bonnetjes |
| Bank | Bank | rows: Bij- en afschrijvingen |
| VAT return | Btw-aangifte | "btw" lowercase mid-sentence |
| Contacts | Contacten | filters Klanten / Leveranciers; alt. Relaties |
| Products | Producten en diensten | Artikelen |
| Stock | Voorraad | |
| Ledger | Boekhouding | Grootboek; accounts: Grootboekrekeningen |
| Journal entry | Boeking | Memoriaalboeking |
| Trial balance | Saldibalans | Proef- en saldibalans |
| P&L | Winst en verlies | Winst-en-verliesrekening |
| Balance sheet | Balans | |
| Receivables | Nog te ontvangen | Debiteuren |
| Payables | Nog te betalen | Crediteuren |
| Reminders | Herinneringen | later stage: Aanmaning |

Supporting words: statuses Concept, Verstuurd, Te laat, Betaald. Actions Goedkeuren, Controleren, Koppelen, Periode afsluiten. VAT: Af te dragen, Terug te vragen, Btw verlegd, Suppletie. Also Creditfactuur. Avoid in owner mode: dagboek, memoriaal, debiteuren, crediteuren, mutaties.

## Not verified

- G2, Capterra and TrustRadius returned 403; no Reddit or Tweakers threads surfaced. Findings lean on Trustpilot and editorial reviews.
- AFAS "consultants needed" is not supported by the reviews found (AFAS reviews are mostly positive; the complaint is complexity).
- Mobile complaints: almost no evidence (one SnelStart app bank-link failure). Do not treat mobile as a top incumbent weakness.
- Vocabulary is partly confirmed against Moneybird and e-Boekhouden feature pages (Facturen, Offertes, Inkoopfacturen, Bank, Btw-aangifte, Rapporten, Grootboekrekeningen); the rest follows Dutch bookkeeping convention and needs a native-speaker pass.

## Key facts
- [high] Exact scores 2.3/5 on Trustpilot from 718 reviews (44% one-star); customer support is the most frequent complaint, spanning 2021-2026. (https://www.trustpilot.com/review/exact.com)
- [medium] Exact reviewers report a roughly 25% price increase in April 2025 (77% cumulative since 2022) and a 14% renewal increase in January 2026; several report billing continuing after cancellation and a blocked account. Individual reviewer claims, not audited figures. (https://www.trustpilot.com/review/exact.com)
- [medium] A March 2026 Exact reviewer wrote that navigation requires far too many clicks to reach basic functions and that the interface lacks a dashboard; a January 2026 reviewer said a UI update removed order-margin visibility. (https://www.trustpilot.com/review/exact.com)
- [high] Exact Online list prices are EUR 49 / 99 / 159 / 299 per month; Essentials includes 1 user, extra users cost roughly EUR 18.50-46 per month; the editorial review scores price 4/10, overall 6.3, and calls the design somewhat old-fashioned. (https://www.onderneming.nl/boekhoudprogramma/exact/)
- [medium] NetSuite scores 1.4/5 on Trustpilot (53 reviews, about 90% one-star); recurring themes are renewal uplifts (one reports +45% in two years), a consultant being needed for most tasks, slow performance, full-term contract lock-in and unreachable support. (https://au.trustpilot.com/review/netsuite.com)
- [medium] Odoo scores 3.0/5 on Trustpilot (1,320 reviews, polarised: 45% five-star, 44% one-star); recent complaints cite renewal increases (Odoo's reply cites a contract clause allowing up to 7% per year), no role-based licences, a production database being blocked, and a database slowdown unresolved for about two weeks. (https://www.trustpilot.com/review/odoo.com)
- [high] Moneybird scores 2.3/5 on Trustpilot (260 reviews, 100 in the last 12 months); the dominant complaint is price and plan changes, including the bank link requiring the Groei plan (EUR 35/month) and the discontinued direct ING link; praise centres on it being very intuitive. (https://nl.trustpilot.com/review/moneybird.nl)
- [medium] Moneybird plans cap bank transactions (Start 20/month, Groei 50/month, Compleet unlimited at EUR 41-49/month); the editorial review highlights that bank transactions are linked to invoices and marked paid automatically and that the btw-aangifte is filed from within the product. (https://www.onderneming.nl/boekhoudprogramma/moneybird/)
- [high] e-Boekhouden scores 4.5/5 on Trustpilot (2,072 reviews); users praise ease of use, low price, automatic bank import with matching rules and quickly answered phone support; complaints are a bank link that stopped working and fragmented onboarding for beginners. (https://nl.trustpilot.com/review/e-boekhouden.nl)
- [medium] SnelStart scores 4.1/5 on Trustpilot (2,301 reviews); users praise the helpdesk and intuitive use; complaints are phone waits of 20-45 minutes, three parallel product versions (12, Web, Polaris) with differing features, scan-and-recognise misassigning invoice number/date/amount, manual conversion of foreign-currency invoices and bank linking failing in the app. (https://nl.trustpilot.com/review/snelstart.nl)
- [medium] AFAS scores 4.2/5 on Trustpilot (242 reviews); the software complaint that recurs is complexity and finding your way around; no reviews were found supporting consultancy cost as a user complaint. (https://nl.trustpilot.com/review/afas.nl)
- [high] PSD2 bank-link consent must be renewed every 180 days (previously 90), a structural cause of bank feeds silently stopping in Dutch bookkeeping packages. (https://bjornlunden.com/nl/kennisbank/blogs/psd2-bankkoppeling-5-tips/)
- [high] Most common btw-aangifte mistakes: using payment date instead of invoice date, booking invoices in the wrong period, omitting reverse-charge / 0% foreign invoices, deducting VAT on business meals and private use; a filed return cannot be edited and is corrected via suppletie. (https://www.informer.nl/blog/meest-gemaakte-fouten-btw-aangifte)
- [medium] An independent tool review lists Exact Online's cons as expensive with steeply scaling cost by module and users, implementation effort often requiring a partner, and a dated interface; it calls the product substantial overkill for a freelancer or five-person company. (https://europeanpurpose.com/tool/exact-online)
- [low] On the Odoo forum an accountant describes bank reconciliation as not intuitive enough, with users having to leave the reconciliation screen to create missing payments. Single thread, read via search summary only. (https://odoo.com/forum/help-1/reconciling-bank-account-with-checking-off-not-matching-entries-145351)