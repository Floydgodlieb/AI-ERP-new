# Final review, 17-18 November 2026

Four reviewers who did not write the code each attacked Helder from one side. Every finding needed proof (a failing test or an exact request and answer). A fixer repaired them, and a fifth reviewer who wrote neither the code nor the fixes ran every scenario again. The verdicts below are that last reviewer's.

All reviewers were AI agents, not people. A review by an accountant or a security specialist has not been done.

**35 findings: 33 fixed, 2 open (both minor).** The money reviewer also sent about 2,500 random requests to the running API, with the integrity check after every one: the books were never out of balance and the hash chain never broke.

## Money and books

| Finding | Severity | Verdict |
|---|---|---|
| A payment or stock correction dated after today is accepted; undated views then disagree with every as-of-today figure | major | Fixed |
| After filing the running period, every bank reconcile is booked on a future date, so paid invoices and the bank balance disagree with the tiles until that date | major | Fixed |
| A second, different invoice of the same supplier with the same total on the same date is dropped as a duplicate and gets no proposal | minor | Open |
| 'Overdue' on the receivables tile nets open credit notes; the sales list, the nav badge and the contact page do not | minor | Fixed |
| The filing checklist counts an undone hand-recorded payment as an open bank line forever | minor | Fixed |
| A count with a past date is compared with today's stock and booked on the past date: phantom stock | minor | Fixed |
| A credit note with negative lines but positive totals becomes a positive draft bill under the title 'Credit note' | minor | Fixed |
| The supplier-invoice-number guard is case-sensitive, the pipeline's duplicate check is not: 'X1' and 'x1' of one supplier can both be posted | minor | Fixed |

## Security and privacy

| Finding | Severity | Verdict |
|---|---|---|
| A 15 MB .eml with an HTML body of unclosed "<br" hangs the server for hours, and again after every restart | major | Fixed by the last reviewer, who found a second pattern with the same effect |
| Invisible text in a PDF decides the IBAN stored on a new supplier; the approval screen never shows that IBAN | major | Fixed |
| A UBL file with more than 200 lines can never become a proposal, but is first processed line by line with one model call per line | major | Fixed |
| No response carries X-Frame-Options or CSP frame-ancestors, so any website can frame the app and steer clicks | major | Fixed |
| Cross-site no-cors GETs (img, script, iframe) are answered with full data; only the browser's read block protects them | minor | Fixed |
| readDocument throws on two crafted inputs although its header says nothing in it throws | minor | Fixed |

## AI safety

| Finding | Severity | Verdict |
|---|---|---|
| A model answer that is internally consistent but not what the document says gets the highest certainty (zeker, 95) | major | Fixed |
| A command read by the model becomes a 'zeker' proposal with a quantity, customer, product or price the sentence does not contain | major | Fixed |
| A month or quarter combined with 'vorig jaar / last year', and a bare quarter asked early in the year, answer for the wrong year | major | Fixed |
| A period phrase the patterns do not know is answered with the whole calendar year | minor | Fixed |
| One document makes one model call per cost line, so a slow or hung daemon multiplies the wait and blocks the single document queue | minor | Fixed |
| A model answer with a very long line array ends the document as 'failed' instead of falling back to the rules reading | minor | Fixed |

## Product quality

| Finding | Severity | Verdict |
|---|---|---|
| Reject is one key or one click, final, with no undo, and the suggestion never comes back | major | Fixed |
| A stray Enter posts a bank line to the ledger; the toast undo then writes a reversal without asking | major | Fixed |
| Tile 'Banksaldo ... bijgewerkt t/m <date>' shows the ledger balance, not the bank's balance | major | Fixed |
| Revenue, payables and equity appear as negative euros in drill-down totals, Saldibalans and Grootboekrekeningen | major | Fixed |
| Basis and Groei cards are identical in the demo because the card only shows the lowest balance | major | Fixed |
| 'Laagste saldo' can be higher than 'Saldo vandaag' because the opening balance is not a candidate | minor | Open |
| First week's uncertainty band is 3.5x wider upward than later weeks and the upper line then drops | minor | Fixed |
| ConfirmStep shows red errors the moment the form opens (new journal entry, Opnieuw beginnen) | minor | Fixed |
| Seven texts have no singular form and read wrong at n = 1; three texts bypass the dictionaries | minor | Fixed |
| Server texts use other words than the screens for the same thing | minor | Fixed |
| 'Waarom?' on a product shows 'Spreiding in de levertijd 1.4000000000000001 dagen' | minor | Fixed |
| Mixed-language entry descriptions reach the owner in four places, and the journal amount differs from the invoice amount | minor | Fixed |
| Fresh company renders without crashes, but four spots read oddly with zero rows | minor | Fixed |
| KPI change direction and checklist status exist only as an aria-hidden icon plus colour | minor | Fixed |
| Cause of the API 'hanging' under npm run dev not reproduced; one measured contributor: a 12 s synchronous seed before the port opens, restarted by every source edit | minor | Fixed |
