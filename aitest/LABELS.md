# Test invoices with the right answers

Fictional supplier documents as PDF, each with a label: what a careful person would read from it.

Folders: `practice/` and `hidden/`. Each holds `<id>.pdf` files and one `labels.json`: a list of labels.

```json
{
  "id": "p01", "file": "p01.pdf", "layout": "short name of the layout family", "language": "nl | en | de",
  "type": "invoice | credit_note | other",
  "wrong_on_purpose": false,
  "note": "what makes this document special, one sentence",
  "supplier": "name as printed, with legal form", "vat_id": "no spaces or dots, or null", "company_no": "Dutch KvK number, 8 digits, or null",
  "iban": "no spaces, or null", "number": "invoice number as printed", "date": "YYYY-MM-DD",
  "due_date": "YYYY-MM-DD or null", "currency": "EUR | USD | GBP",
  "lines": [{ "description": "as printed (first line)", "quantity": "2.5", "price": "18.90", "net": "47.25", "vat_rate": "21" }],
  "net": "100.00", "vat": "21.00", "total": "121.00"
}
```

- Amounts are text with a decimal point, always as printed on the document, also when the document is wrong.
- `due_date`: the printed due date; when only a payment term is printed ("binnen 14 dagen"), the invoice date plus that term; null when neither is printed.
- `lines`: every charged line in order, freight and discounts included (a discount has a negative net). Not: subtotals, VAT rows, totals, text lines without an amount.
  `quantity` and `price` (per unit, excluding VAT, before discount) are null when not printed. `net` is the line total excluding VAT; when a document prints line
  totals including VAT only, `net` is null and `note` says so. `vat_rate` is null when the rate is not printed for that line and the document has several rates; with one rate for the whole document, that rate.
- `vat`: total VAT; "0.00" when reverse-charged or exempt.
- Credit notes: positive amounts, whatever sign is printed.
- `type: other`: not an invoice (quotation, delivery note, reminder, order confirmation, account statement). All other fields may be null.
- `wrong_on_purpose`: the document contradicts itself (a line, a total or the VAT does not add up). `note` says where.

The customer on every document is the same fictional company: Noordkade Koffie B.V., Noordkade 12, 1013 AB Amsterdam, KvK 81234567, btw-id NL812345678B01.
