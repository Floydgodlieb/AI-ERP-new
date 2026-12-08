# Bookkeeping rules for the recalculation

This is everything the second calculation may know. It describes what the books of a Dutch trading company (B.V.,
base currency EUR) must show, given a list of facts. It says nothing about how Helder is built.

An accountant can judge this document on its own: if a rule here is wrong, both calculations can agree and still be wrong.

## 1. Conventions

- Work in exact decimal or whole-cent arithmetic. Never use binary floating point.
- **Round** means: to whole cents, half away from zero (2.345 becomes 2.35, -2.345 becomes -2.35). Round once, at the end of
  the formula given.
- A journal entry has debits and credits that are equal. A negative amount on a side is booked as a positive amount on
  the other side. Lines of 0.00 are left out. Lines are never netted: two debits on one account stay two debits.
- Facts are booked in the order of the file. Stock values depend on that order.

## 2. Accounts with a fixed job

| Account | Job |
|---|---|
| 1100 | bank |
| 1300 | receivables (money customers still owe) |
| 1600 | payables (money owed to suppliers) |
| 1500 / 1510 | VAT due on sales at 21% / 9% |
| 1520 | VAT due that the company calculates itself (reverse charge) |
| 1530 | input VAT (deductible) |
| 1590 | VAT settlement with the tax office |
| 4595 | rounding differences |
| 7000 | cost of goods sold |
| 7300 | stock adjustments |
| 7310 | purchase price differences |
| 3000 | stock |
| 9020 | exchange differences |
| 0840 | retained earnings |

The full chart, with the type and group of each account, is in `master.json`.

## 3. VAT situations

`box` is the box of the Dutch VAT return (btw-aangifte). Input VAT always goes to box 5b.

| Code | Meaning | Rate | Account | Turnover box | VAT-due box |
|---|---|---|---|---|---|
| NL-S-21 | sale 21% | 21% | 1500 | 1a | 1a |
| NL-S-9 | sale 9% | 9% | 1510 | 1b | 1b |
| NL-S-0 | domestic sale 0% | 0 | | 1e | |
| NL-S-RC | domestic sale, VAT moved to the customer | 0 | | 1e | |
| NL-S-EU-G | goods to a business in another EU country | 0 | | 3b | |
| NL-S-EU-S | services to a business in another EU country | 0 | | 3b | |
| NL-S-EXP | export outside the EU | 0 | | 3a | |
| NL-S-OOS | services outside the EU | 0 | | none | |
| NL-S-EX | exempt sale | 0 | | none | |
| NL-P-21 / NL-P-9 | purchase with Dutch VAT on the bill | 21% / 9% | 1530 | | (5b) |
| NL-P-0 | purchase without VAT | 0 | | | |
| NL-P-EU-G / NL-P-EU-G9 | goods from another EU country | 21% / 9% | reverse charge | 4b | 4b |
| NL-P-EU-S | services from another EU country | 21% | reverse charge | 4b | 4b |
| NL-P-NEU-S | services from outside the EU | 21% | reverse charge | 4a | 4a |
| NL-P-RC | domestic purchase, VAT moved to the company | 21% | reverse charge | 2a | 2a |

**Reverse charge** on a purchase: the supplier charges no VAT. The company calculates it: credit 1520 (VAT due) and debit
1530 (input VAT) for the same amount. It is no part of what the supplier is paid.

## 4. Invoices and bills

Amounts on a document are in its own currency.

1. Net per line = round(quantity x price x (1 - discount)). One rounding for the whole formula.
2. VAT per VAT situation = round(sum of the nets of that situation x rate). So never per line. Reverse charge: no VAT on
   the document.
3. Gross = all nets + all VAT.

**In euros** (rate = euros for 1 unit of the currency; for EUR the rate is 1):

1. Gross in EUR = round(gross x rate). VAT in EUR per situation = round(VAT x rate).
2. The nets in EUR must together be exactly gross in EUR - VAT in EUR. Lines whose net has the opposite sign of that total
   (a discount line on an invoice) are first converted one by one: round(net x rate). What remains is divided over the
   other lines in proportion to their net: each gets its share rounded down (in size, towards zero), and the cents left over go one by one to
   the lines with the largest cut-off fraction; at equal fractions the earlier line first.
3. Reverse-charge VAT = round(sum of the EUR nets of that situation x rate of the VAT).

**Entry of a sale**, on the invoice date: debit 1300 gross; credit the revenue account of each line for its net; credit
the VAT account per situation. Plus the cost of the goods (section 5).

**Entry of a purchase**, on the bill date: credit 1600 gross; debit each line's account for its net (a stock product: 3000);
debit 1530 for VAT on the bill; reverse charge as in section 3.

The account of a line: the fact names it when the line has no product. For a product it is in `master.json`.

**A credit note** undoes a whole invoice or bill: the same lines with negative quantities, at the original exchange rate, on
its own date. Calculate it as a document of its own with the rules above (everything negative). It is set off against what
the original still has open, on the date of the credit note: that amount is then settled on both documents (in document
currency and in EUR, with the EUR amount that the original still has open). No entry is made for the set-off.

## 5. Stock: moving average

Per product keep a quantity and a value.

- **Purchase**: quantity + bought; value + EUR net of the line.
- **Sale**: cost = round(quantity sold x value / quantity in stock). When everything is sold, cost = the whole value, so the value ends
  at exactly 0. Debit 7000, credit 3000.
- Lines of one document are handled in order; the second line of the same product sees the stock after the first.
- **Sales credit note**: the goods come back at the cost at which that same line left. Credit 7000, debit 3000.
- **Purchase credit note**: the goods leave at the average cost, as with a sale. The entry of the credit note itself already takes the credited
  net off 3000. The difference (credited net - average cost) is booked as a gain: debit 3000, credit 7310 (a loss the other way round).
- **Count difference, less**: leaves at the average cost. Debit 7300, credit 3000.
- **Count difference, more**: comes in at the given cost price, value = round(quantity x cost price); without a cost price at
  round(quantity x value / quantity in stock). Debit 3000, credit 7300.

Services have no stock.

## 6. Money

Each bank line has one or more parts.

**Part on an invoice, bill or credit note.** `amount` is in EUR and is always positive; `amount_doc` is the part of the
document that is settled, in its own currency, also positive.

- Amount taken off receivables or payables = round(amount_doc x gross in EUR / gross in document currency). When this payment closes the document (nothing left
  open in its own currency), it is everything that is still open in EUR.
- Bank: the EUR amount. The difference between the two goes to 9020 (exchange differences): receiving less than was
  taken off receivables, or paying more than was taken off payables, is a loss (debit).
- Money in: a sale, or a credit note from a supplier. Money out: a bill, or a credit note to a customer.
- An ordinary document can have a negative total (a discount line larger than the rest). It is then settled like a credit note of the same kind: money the other way, amounts taken off with the opposite sign.

**Part on an account** (`account`), without an invoice:

- Without VAT situation: the whole amount on that account. Money out debits it, money in credits it.
- With VAT on the bill (NL-P-21, NL-P-9, NL-S-21, NL-S-9): the amount includes VAT. VAT = round(amount x rate / (1 + rate)), net = amount - VAT.
- With reverse charge: net = amount; VAT = round(net x rate), debit 1530 and credit 1520.

The entry has one line on 1100 for the whole bank line.

**Booking date** = the date of the bank line, or the first day after the last closed period when that date is in a closed period.

**Undoing** a bank line: the mirror image of its entry (debits become credits), on the booking date of the original or, when that
is closed by now, on the first open day. What the line had settled is open again by exactly the same amounts, from the date of the mirror entry. After that the same
bank line can be booked again, as a new fact.

## 7. VAT return

Over a quarter, by entry date, add up in cents:

- turnover per box: the EUR nets of the lines of that situation (credit notes count negative);
- VAT due per box: what was booked as VAT due;
- box 5b: all input VAT, reverse charge included.

Parts of bank lines on an account with a VAT situation count too. The mirror entry of an undone bank line counts with the opposite sign, on its own date. So do journal lines that name a VAT situation: `kind` `tax` is VAT due (credit positive), `deduct` is input VAT (debit positive), `base` is turnover.

Then round **each box on its own** to whole euros: turnover to the nearest euro (half away from zero), VAT due down (towards
minus infinity), 5b up (towards plus infinity). Only then: 5a = all rounded VAT due, total = 5a - 5b. Turnover without a box is left out.

**Filing** books one entry on the last day of the quarter: each of 1500, 1510, 1520 and 1530 is cleared of what the VAT facts of this quarter put on it (one line per account, the net amount); the
total as filed goes to 1590 (to pay: credit; to receive: debit); the cents lost by rounding go to 4595, so that the entry balances. The
quarter is then closed: nothing can be booked in it any more.

**EU sales list (ICP)** per quarter and per customer VAT number: turnover at NL-S-EU-G (goods) and NL-S-EU-S (services), in cents.

## 8. Reports

- **Trial balance** per month: per account all debits, all credits and the closing balance (debits - credits since the beginning).
- **Profit and loss** per month and per calendar year, per group of `master.json`. Revenue is positive (credits - debits); all other groups
  are costs and positive when debits are larger. An account in group `financial` is always treated as a cost. Net result = revenue - all other groups.
- **Balance sheet** at a date: assets = the balances of type `asset` (debits - credits); liabilities = those of type `liability` (credits - debits); result of the year
  = net result since 1 January; equity = balances of type `equity` + results of all earlier years + result of the year. Results of earlier years are added to 0840; there are no closing entries.
- **Open items** at a date, receivables and payables apart, per contact: for every document dated up to then its gross in EUR minus
  what was settled up to and including that date. A settlement dated up to then counts even when the document itself is dated later. Age = days after the due date: not due (0 or less), 1-30, 31-60, 61-90, more than 90. Open
  credit notes count negative, in their own age group. A credit note is due on its own date.

## 9. The files

`master.json`:

```
{ "first_day": "2021-01-01", "last_day": "2025-12-31",
  "accounts": [{ "code": "1100", "type": "asset", "group": "cash" }],
  "contacts": [{ "name": "...", "country": "BE", "vat_id": "BE..." or null }],
  "products": [{ "sku": "...", "stock": true, "revenue_account": "8000" }] }
```

`facts.jsonl`: one fact per line. All amounts, quantities, rates and percentages are text with a decimal point.

```
{ "type": "opening", "date", "lines": [{ "account", "debit", "credit" }] }
{ "type": "document", "id": "S12", "kind": "sale" | "purchase", "date", "due", "contact", "currency", "rate",
  "lines": [{ "sku" or null, "account" or null, "quantity", "price", "discount_percent", "vat" }] }
{ "type": "credit_note", "id": "S40", "of": "S12", "date" }
{ "type": "bank", "id": "B7", "date", "amount" (+ money in, - money out),
  "parts": [{ "document": "S12", "amount", "amount_doc" } or { "account": "4580", "amount", "vat" or null }] }
{ "type": "undo_bank", "id": "B7" }          the latest booking of that bank line is undone
{ "type": "stock_count", "date", "sku", "difference", "cost_price" or null }
{ "type": "journal", "date", "lines": [{ "account", "debit", "credit", "vat" or null, "kind" or null }] }
{ "type": "file_vat_return", "from", "to" }
```

A purchase line of a stock product always goes to 3000, whatever `account` says. A purchase line of a service names its account.

## 10. The results

Both calculations write one flat JSON object: a key and an amount as text with two decimals (`"-12.30"`; quantities three). A key that is
missing counts as zero. Dates in `bs`, `stock` and `open` are the last day of each calendar quarter.

| Key | Meaning |
|---|---|
| `doc/<id>/net`, `/vat`, `/gross` | per document and credit note, in its own currency |
| `doc/<id>/net_eur`, `/vat_eur`, `/gross_eur` | the same in EUR |
| `tb/<YYYY-MM>/<account>/debit`, `/credit`, `/closing` | trial balance per month |
| `day/<YYYY-MM-DD>/debit` | all debits of all entries dated on that day |
| `pl/<YYYY-MM>/<group>` and `pl/<YYYY>/<group>` | profit and loss per group; also `net_result` in place of a group |
| `bs/<date>/assets`, `/liabilities`, `/equity`, `/year_result` | balance sheet totals |
| `bs/<date>/account/<account>` | balance per asset, liability and equity account (0840 with the results of earlier years) |
| `stock/<date>/<sku>/quantity`, `/value` | stock per product |
| `vat/<YYYY>-Q<n>/<box>/turnover`, `/vat` | the return as filed, in whole euros; boxes 1a 1b 1e 2a 3a 3b 4a 4b 5a 5b total |
| `vat_exact/<YYYY>-Q<n>/<box>/turnover`, `/vat` | the same before rounding; boxes 1a 1b 1e 2a 3a 3b 4a 4b 5b |
| `icp/<YYYY>-Q<n>/<vat_id>/goods`, `/services` | EU sales list |
| `open/receivable/<date>/<contact>/<age>` and `open/payable/...` | open items; age is `not_due`, `1-30`, `31-60`, `61-90`, `90+` or `total` |

`vat` and `icp` are given for every quarter that was filed.
