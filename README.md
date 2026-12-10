# Helder

Helder is an AI-native, local-first ERP for Dutch small businesses: invoices, bills, stock, bank, VAT return and bookkeeping in one app.
The AI reads documents and prepares the work as proposals; nothing reaches the books until you approve it, and every figure can be traced back to its entries.
Everything runs on your own computer: one Node server, one SQLite file, and (optionally) a local Ollama model. No cloud, no account.

The app starts empty. Fictional demo data (De Zevende Boon Koffiebranders B.V.) is kept and can be loaded in one step, see "Demo data" below.

## Requirements

- Windows 10 or 11 with **Node.js 24 or newer** (built and tested on Node 26.12). Check with:

```powershell
node -v
```

- **Ollama is optional.** Without it Helder uses fixed rules: PDF and e-mail invoices in Dutch and English are still read, e-invoices (UBL) are always read exactly, bank lines are matched, questions in the command bar are answered, and the daily briefing is a template. The pill at the top right then says `AI uit · regels actief`.
- With Ollama, Helder picks the best installed model that fits in 60% of your RAM. The model it prefers most (about 15 GB, needs roughly 32 GB RAM):

```powershell
ollama pull mistral-small3.2
```

- A smaller model that also works, and the one this project was tested with (4.9 GB):

```powershell
ollama pull llama3.1
```

Photos and scanned PDFs are not read, with or without a model.

## Install and run

Open PowerShell in the project folder and run the commands one at a time.

Install (once):

```powershell
npm install
```

Start the app (builds the web app, then starts one server on http://localhost:4680):

```powershell
npm start
```

A new database starts as an **empty company** ("Mijn bedrijf"): no contacts, products, invoices or bank lines. Fill in your company details and add a bank account under Instellingen. You will see:

```
[helder] database file: C:\...\data\helder.db
[helder] one database file in use
[helder] empty database - started an empty company (demo data: Instellingen > Opnieuw beginnen, or npm run seed)
[helder] ready on http://localhost:4680 (0.0 s)
```

### Show Helder to someone else (demo)

This starts Helder with the fictional demo company on **http://localhost:4681**. It uses its own folder (`data\demo`), so your own books are never opened, and it can run next to your own Helder:

```powershell
npm run demo
```

The demo is made new at every start (about 12 seconds); whatever was typed or dropped in during the last one is gone. Stop it with Ctrl+C.

### Demo data in your own database (switched off)

The demo company (De Zevende Boon Koffiebranders B.V., 12 months of fictional data) is not loaded by default. It is kept in three places, so you can bring it back at any time:

- **In the app:** Instellingen > Opnieuw beginnen > "Demo opnieuw laden" (about 12 seconds). This replaces whatever is in the database.
- **From PowerShell** (stop the app first): `npm run seed`, see below.
- **A saved copy of a demo database**, if you made one in `data\demo-backup` (the `data` folder is never part of the repository, so a fresh clone has none). To put it back, stop the app and run:

```powershell
Remove-Item data\helder.db*, data\uploads -Recurse -ErrorAction SilentlyContinue
```

```powershell
Copy-Item data\demo-backup\* data\ -Recurse
```

To let a brand-new database start with the demo automatically, as before:

```powershell
$env:HELDER_DEMO = "1"
```

The sample documents in `samples\` and the generator in `src\server\seed\` stay in the project; they only matter when the demo is loaded.

Stop the app with Ctrl+C.

Development mode (API on port 4680 with restart on save, web app with hot reload on http://127.0.0.1:5180):

```powershell
npm run dev
```

Run all tests (1314 tests, about 70 seconds):

```powershell
npm test
```

Type check (a few seconds, prints nothing when clean):

```powershell
npm run typecheck
```

Calculate five years of made-up books twice, in Helder and in a separate Python program, and compare every figure (about two minutes, needs Python 3.12 or newer; results and method: `docs/test-report.html`):

```powershell
npm run bulktest
```

Measure how well Helder reads supplier invoices: 64 made-up documents with the right answers, with the local AI and without (Ollama must run for `model`; about four minutes; results and method: `docs/reading-test.html`). Keep `--quiet` on the hidden set, so it stays hidden:

```powershell
npx tsx aitest/score.ts aitest/practice model
```

```powershell
npx tsx aitest/score.ts aitest/hidden model --quiet
```

Integrity report of the live database (read-only, under a second; 14 lines starting with `OK` and then `De boeken kloppen / the books are sound`):

```powershell
npm run verify
```

Throw the database away and load the demo company again as of today (about 12 seconds; **stop the app first**):

```powershell
npm run seed
```

### Date, database location and port

Three environment variables change the defaults. Set them in the same PowerShell window before you start the app.

Pin "today" (for a reproducible demo):

```powershell
$env:HELDER_TODAY = "2026-11-17"
```

Use another database file:

```powershell
$env:HELDER_DB = "C:\Temp\helder-test\helder.db"
```

Use another port:

```powershell
$env:HELDER_PORT = "4690"
```

Clear them again:

```powershell
Remove-Item Env:HELDER_TODAY, Env:HELDER_DB, Env:HELDER_PORT, Env:HELDER_DEMO -ErrorAction SilentlyContinue
```

## Where the data lives

- One file: `data\helder.db` in the project folder. Uploaded documents are next to it in `data\uploads`.
- Every start prints the full path (`[helder] database file: ...`) and checks that exactly one database file is open. The Microsoft Store builds of Python and Node can silently redirect files under AppData; that does not apply here, because the file is in the project folder and the path that is printed is the path that is used.
- Backup: stop the app, then copy the whole `data` folder. Restore: stop the app and put the folder back.

## Privacy

Nothing you put in Helder leaves your computer. The server only answers this computer, the AI address can only be this computer, and Ollama's cloud models are never used. `src/server/privacy.test.ts` checks it: it opens every part of the app, uses every AI function and records each network connection. What you have to arrange yourself (password, disk encryption, OneDrive, backups) is on `docs\privacy.html`, in English and Dutch.

## Five-minute tour

The tour needs the demo data: start `npm run demo` and use port 4681 instead of 4680. The sample files in `samples\` belong to the demo company as of 2026-11-17. On another day, either pin the date before the first start (see above) or make the samples again (11 seconds):

```powershell
npx tsx src/server/seed/samples.ts
```

1. **Overzicht** (http://localhost:4680): what waits for you today, the briefing, eight figures with "Waarom?" behind each one.
2. **Inbox**: drag `samples\1-factuur-verpakkingshuis.pdf` onto the page (or use "Bestanden toevoegen"). After a few seconds the proposal "Inkoopfactuur VP-118377 van Verpakkingshuis De Vouw B.V." appears, marked "Zeker", € 2.356,86, with the checks it passed. Click the blue button to approve. This makes a draft bill; nothing is posted yet.
3. **Bank**: drop `samples\8-bankafschrift-camt053.xml` on "Sleep je bankbestand hierheen". You get "8 nieuwe regels, 0 had je al" and a suggested match per line. Click "Goedkeuren" on a line: it is posted ("Bankregel geboekt") and can be undone with "Ongedaan maken".
4. **Prognose**: scroll to "Wat als…" and move the levers (revenue growth, price, customers paying later, a new employee). The chart and the three scenarios change; nothing is saved.
5. Press **Ctrl+K** and type `omzet deze maand`, then Enter. The answer comes from the ledger (in the demo of 17 November 2026: € 73.781,60).
6. **Btw-aangifte**: the running quarter with every box of the Dutch return, and a list of what to finish first.
7. **Boekhouding > Controle**: "De boeken kloppen: 14 controles geslaagd", plus the log of who did what.

Reload the demo at any time: Instellingen > Opnieuw beginnen > "Demo opnieuw laden".

## Documentation

Open these in a browser:

- `docs\index.html` - start page
- `docs\prd.html` - product requirements
- `docs\architecture.html` - architecture
- `docs\build-plan.html` - build plan
- `docs\privacy.html` - privacy, in English and Dutch
- `docs	est-report.html` - the books calculated twice, and six cases to check by hand

`docs\ARCHITECTURE.md` is the engineering contract (sections 1, 9 and 12 are binding). `research\backend-api.md` is the API reference; `research\foundation-notes.md` holds the findings and limits per build stage; `research\final-review.md` lists what the final review found.

## How the integrity guarantees work

1. Money is integer cents everywhere (`src/shared/money.ts`); there are no floating-point amounts.
2. Every journal entry must balance, and the database itself refuses one that does not (triggers and CHECKs in `src/server/schema.sql`).
3. Posted entries, invoices, payments, stock moves, filed returns and the audit log cannot be changed or deleted; a correction is a new, opposite entry.
4. Every entry carries a check value that includes the previous entry, and numbers have no gaps, so a change made behind the app's back is found.
5. Filing a VAT return locks the period, and `npm run verify` (or Boekhouding > Controle) re-computes 14 checks: ledger, sub-ledgers, stock, bank and tax all have to agree.

## Project layout

```
src/shared/          money, dates, types, validators, forecast engine (used by server and web)
src/server/core/     the financial kernel: ledger, invoices, payments, stock, bank, VAT return, integrity
src/server/jurisdictions/nl/   Dutch chart of accounts, VAT codes and rules
src/server/ai/       reading documents, proposals, command bar; the only code that talks to Ollama
src/server/bank/     CAMT.053 and CSV statement parsers
src/server/insights/ overview figures, briefing, detectors, autopilot
src/server/routes/   the HTTP API (under /api)
src/server/seed/     the demo company and the sample files
src/server/cli/      npm run verify
src/web/             the React app (pages, features, components, i18n nl/en)
samples/             files to drop into the app
data/                your database (created on first start, not part of the source)
docs/, research/     documentation and research notes
```

## Known limits

- One company, one user, no login. The server listens on 127.0.0.1 only.
- Helder prepares the VAT return; filing with the Belastingdienst is done by you. Payment reminders are drafted, not sent (no e-mail).
- No scans or photos (no OCR). Attachments inside an e-mail are ignored.
- E-invoice export (UBL) was not run through the official Peppol validator.
- Bank import: CAMT.053 and CSV from ING and Rabobank only; no live bank connection.
- After filing a VAT return before its period has ended, payments on invoices are refused until the period is over.
- Invoices and manual entries can be dated in the future; payments and stock corrections cannot.
- A second bill from the same supplier with the same date and total is taken for a duplicate and gets no proposal; enter it by hand.
- "Laagste saldo" in the forecast is an end-of-day figure and can be above today's balance.
- The local model can make mistakes that still look "Zeker" (for example two lines with equal totals swapped). Read the proposal before approving.
- Command bar: "eerste helft" and "tot nu toe" answer the whole year; "sinds 1 oktober" answers October only.
- Stock is valued at moving average; a backdated document uses the average of the moment it is posted.
- Lists are not paged (the demo year loads fine; many years of data were not tried).
- `npm run dev` is written for Windows (it uses `NUL`). The app was tested with the llama3.1 model only.

## Troubleshooting

**`Error: listen EADDRINUSE: address already in use 127.0.0.1:4680`** - Helder (or something else) is already running on that port. Find it:

```powershell
Get-NetTCPConnection -LocalPort 4680 -State Listen | Select-Object OwningProcess
```

Stop it (use the number from the previous command):

```powershell
Stop-Process -Id 12345
```

Or start Helder on another port (see "Date, database location and port").

**The pill says `AI uit · regels actief`** - Ollama is not running or has no model. Helder keeps working with fixed rules. Check what is installed:

```powershell
ollama list
```

If that fails, start the Ollama app from the Start menu, then press "Opnieuw controleren" in Instellingen. The pill can say "AI uit" for the first few seconds after a page load.

**Reset the demo** - in the app: Instellingen > Opnieuw beginnen > "Demo opnieuw laden" (about 12 seconds). From PowerShell: stop the app, then `npm run seed`.

**`npm run verify` says there are no books yet** - start the app once first; it creates the database.
