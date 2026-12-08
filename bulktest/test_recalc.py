"""Small cases for recalc.py. Every expected figure is worked out by hand in the comments, from RULES.md.

Run:  python -m unittest test_recalc -v
"""

import contextlib
import io
import json
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path

import recalc

ACCOUNTS = [
    ("0840", "equity", "equity"), ("0800", "equity", "equity"), ("1100", "asset", "cash"),
    ("1300", "asset", "receivables"), ("3000", "asset", "stock"), ("1500", "liability", "vat"),
    ("1510", "liability", "vat"), ("1520", "liability", "vat"), ("1530", "liability", "vat"),
    ("1590", "liability", "vat"), ("1600", "liability", "payables"), ("4580", "expense", "other"),
    ("4595", "expense", "other"), ("7000", "expense", "cogs"), ("7300", "expense", "cogs"),
    ("7310", "expense", "cogs"), ("8000", "revenue", "revenue"), ("8010", "revenue", "revenue"),
    ("8020", "revenue", "revenue"), ("8030", "revenue", "revenue"), ("9020", "expense", "financial"),
    ("9100", "revenue", "financial")]
MASTER = {
    "first_day": "2021-01-01", "last_day": "2022-12-31",
    "accounts": [{"code": code, "type": kind, "group": group} for code, kind, group in ACCOUNTS],
    "contacts": [{"name": "Café Één", "country": "NL", "vat_id": None},
                 {"name": "Demo BE", "country": "BE", "vat_id": "BE0000000000"}],
    "products": [{"sku": "P1", "stock": True, "revenue_account": "8000"},
                 {"sku": "SERVICE", "stock": False, "revenue_account": "8010"}]}


# --- short ways to write facts ---------------------------------------------------------------------------------------
def line(quantity, price, vat, account="8000", sku=None, discount="0"):
    return {"sku": sku, "account": None if sku and account == "8000" else account, "quantity": quantity,
            "price": price, "discount_percent": discount, "vat": vat}


def document(kind, number, when, lines, due=None, currency="EUR", rate="1", contact="Café Één"):
    return {"type": "document", "id": number, "kind": kind, "date": when, "due": due or when, "contact": contact,
            "currency": currency, "rate": rate, "lines": lines}


def sale(*args, **kwargs):
    return document("sale", *args, **kwargs)


def purchase(*args, **kwargs):
    return document("purchase", *args, **kwargs)


def credit_note(number, of, when):
    return {"type": "credit_note", "id": number, "of": of, "date": when}


def bank(number, when, amount, *parts):
    return {"type": "bank", "id": number, "date": when, "amount": amount, "parts": list(parts)}


def on_document(number, amount, amount_doc=None):
    return {"document": number, "amount": amount, "amount_doc": amount_doc or amount}


def on_account(account, amount, vat=None):
    return {"account": account, "amount": amount, "vat": vat}


def undo(number):
    return {"type": "undo_bank", "id": number}


def count(when, difference, cost_price=None):
    return {"type": "stock_count", "date": when, "sku": "P1", "difference": difference, "cost_price": cost_price}


def journal(when, *lines):
    return {"type": "journal", "date": when, "lines": [
        dict(zip(("account", "debit", "credit", "vat", "kind"), (*values, None, None)[:5])) for values in lines]}


def file_return(first, last):
    return {"type": "file_vat_return", "from": first, "to": last}


FILE_Q1 = file_return("2021-01-01", "2021-03-31")
FILE_Q2 = file_return("2021-04-01", "2021-06-30")


class RecalcTest(unittest.TestCase):
    def write_folder(self, facts):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        folder = Path(temporary.name)
        (folder / "master.json").write_text(json.dumps(MASTER, ensure_ascii=False), encoding="utf-8")
        (folder / "facts.jsonl").write_text(
            "\n".join(json.dumps(fact, ensure_ascii=False) for fact in facts) + "\n", encoding="utf-8")
        return folder

    def run_facts(self, *facts):
        self.result, _ = recalc.recalculate(self.write_folder(facts))

    def check(self, prefix, expected):
        """Compare keys below a prefix; a missing key counts as zero (section 10)."""
        for key, value in expected.items():
            with self.subTest(key=f"{prefix}/{key}"):
                self.assertEqual(value, self.result.get(f"{prefix}/{key}", "0.00"))

    def check_stop(self, message, *facts):
        with self.assertRaises(recalc.RecalcError) as caught:
            recalc.recalculate(self.write_folder(facts))
        self.assertIn(message, str(caught.exception))
        return str(caught.exception)


class Rounding(RecalcTest):
    def test_half_away_from_zero(self):
        for text, cents in (("2.345", 235), ("-2.345", -235), ("2.344", 234), ("-2.344", -234), ("0.005", 1),
                            ("-0.005", -1), ("0.004", 0), ("-0.004", 0)):
            with self.subTest(text):
                self.assertEqual(cents, recalc.round_half_away(Fraction(text) * 100))
        self.assertEqual("-0.05", recalc.cents_as_text(-5))
        self.assertEqual("-0.500", recalc.quantity_as_text(Fraction("-0.5")))

    def test_one_rounding_for_the_whole_line(self):
        # 3 x 1.15 = 3.45; less 10% = 3.105 -> 3.11. (In binary floating point this becomes 3.10.)
        self.assertEqual(311, recalc.line_net(Fraction(3), Fraction("1.15"), Fraction(10)))
        # 7 x 0.333 x 0.95 = 2.21445 -> 2.21. Rounding 2.331 first to 2.33 gives 2.2135, also 2.21;
        # 5 x 0.333 x 0.5 = 0.8325 -> 0.83. Rounding 1.665 first to 1.67 gives 0.835 -> 0.84, which is wrong.
        self.assertEqual(83, recalc.line_net(Fraction(5), Fraction("0.333"), Fraction(50)))


class Documents(RecalcTest):
    def test_vat_on_the_summed_base(self):
        # Net 3 x 1.12 = 3.36. VAT 3.36 x 21% = 0.7056 -> 0.71. Per line it would be 3 x 0.24 = 0.72.
        # A 9% line of 1.00 gives its own VAT: 0.09. Gross = 4.36 + 0.80 = 5.16.
        self.run_facts(sale("S1", "2021-01-10", [line("1", "1.12", "NL-S-21")] * 3 + [line("1", "1", "NL-S-9")]))
        self.check("doc/S1", {"net": "4.36", "vat": "0.80", "gross": "5.16"})
        self.check("tb/2021-01", {"1500/credit": "0.71", "1510/credit": "0.09", "1300/debit": "5.16",
                                  "8000/credit": "4.36"})

    def test_foreign_currency_with_discount_line(self):
        # USD, rate 0.9123. Net 100 + 50 + 33.33 - 10 = 173.33. VAT 36.3993 -> 36.40. Gross 209.73.
        # EUR: gross 209.73 x 0.9123 = 191.336679 -> 191.34; VAT 36.40 x 0.9123 = 33.20772 -> 33.21; nets 158.13.
        # Discount line first: -10 x 0.9123 = -9.123 -> -9.12. Remains 167.25 for 100 / 50 / 33.33 (sum 183.33):
        #   100.00: 91.22|893 -> 91.22    50.00: 45.61|447 -> 45.61    33.33: 30.40|660 -> 30.40
        # Together 167.23, so 2 cents left over: to the 1st (.893) and the 3rd (.660).
        lines = [line("1", "100", "NL-S-21", "8000"), line("1", "50", "NL-S-21", "8010"),
                 line("1", "33.33", "NL-S-21", "8020"), line("1", "-10", "NL-S-21", "8030")]
        self.run_facts(sale("S1", "2021-01-10", lines, currency="USD", rate="0.9123"),
                       credit_note("S2", "S1", "2021-02-10"))
        self.check("doc/S1", {"net": "173.33", "vat": "36.40", "gross": "209.73",
                              "net_eur": "158.13", "vat_eur": "33.21", "gross_eur": "191.34"})
        self.check("tb/2021-01", {"8000/credit": "91.23", "8010/credit": "45.61", "8020/credit": "30.41",
                                  "8030/debit": "9.12", "1500/credit": "33.21", "1300/debit": "191.34"})
        # The credit note is the exact mirror image: every balance returns to zero.
        self.check("doc/S2", {"net": "-173.33", "gross": "-209.73", "net_eur": "-158.13", "gross_eur": "-191.34"})
        self.check("tb/2021-02", {"8000/debit": "91.23", "8030/credit": "9.12", "8000/closing": "0.00",
                                  "8010/closing": "0.00", "8020/closing": "0.00", "1300/closing": "0.00"})

    def test_left_over_cents_at_equal_fractions(self):
        # 1.00 over three equal lines: 0.33 each, the cent left over to the first. In size, so the same for -1.00.
        self.assertEqual([34, 33, 33], recalc.divide_by_largest_remainder(100, [5, 5, 5]))
        self.assertEqual([-34, -33, -33], recalc.divide_by_largest_remainder(-100, [-5, -5, -5]))

    def test_reverse_charge(self):
        # Goods from Belgium 100.10: VAT 21.021 -> 21.02 on 1520 (credit) and 1530 (debit). The supplier gets 100.10.
        # Return: 4b turnover 100, 4b VAT 21 (down), 5b 22 (up), total 21 - 22 = -1.
        # Filing: debit 1520 21.02, credit 1530 21.02, debit 1590 1.00 (to receive), credit 4595 1.00.
        self.run_facts(purchase("P1", "2021-01-10", [line("1", "100.10", "NL-P-EU-G", "4580")], contact="Demo BE"),
                       FILE_Q1)
        self.check("doc/P1", {"net": "100.10", "vat": "0.00", "gross": "100.10", "vat_eur": "0.00"})
        self.check("tb/2021-01", {"1600/credit": "100.10", "4580/debit": "100.10", "1520/credit": "21.02",
                                  "1530/debit": "21.02"})
        self.check("vat/2021-Q1", {"4b/turnover": "100.00", "4b/vat": "21.00", "5a/vat": "21.00", "5b/vat": "22.00",
                                   "total/vat": "-1.00"})
        self.check("vat_exact/2021-Q1", {"4b/turnover": "100.10", "4b/vat": "21.02", "5b/vat": "21.02"})
        self.check("tb/2021-03", {"1520/debit": "21.02", "1530/credit": "21.02", "1590/debit": "1.00",
                                  "4595/credit": "1.00", "1520/closing": "0.00", "1530/closing": "0.00"})

    def test_reverse_charge_is_calculated_over_the_euro_nets(self):
        # USD 99.99 x rate 0.9 = 89.991 -> 89.99 EUR. VAT 89.99 x 21% = 18.8979 -> 18.90, in box 4a.
        self.run_facts(purchase("P1", "2021-01-10", [line("1", "99.99", "NL-P-NEU-S", "4580")], currency="USD",
                                rate="0.9"), FILE_Q1)
        self.check("vat_exact/2021-Q1", {"4a/turnover": "89.99", "4a/vat": "18.90", "5b/vat": "18.90"})


class Stock(RecalcTest):
    def test_moving_average_to_exactly_zero(self):
        # Buy 3 at 3.3333 = 9.9999 -> 10.00.
        # One invoice, two lines of 1: first 10.00 / 3 = 3.333 -> 3.33 (left 2 / 6.67); second 3.335 -> 3.34 (left 3.33).
        # Sell the last one: the whole value, 3.33.
        self.run_facts(
            purchase("P1", "2021-01-05", [line("3", "3.3333", "NL-P-0", "4580", "P1")]),
            sale("S1", "2021-02-05", [line("1", "9", "NL-S-21", sku="P1")] * 2),
            sale("S2", "2021-05-05", [line("1", "9", "NL-S-21", sku="P1")]))
        self.check("tb/2021-01", {"3000/debit": "10.00", "4580/debit": "0.00"})
        self.check("tb/2021-02", {"7000/debit": "6.67", "3000/credit": "6.67"})
        self.check("stock/2021-03-31/P1", {"quantity": "1.000", "value": "3.33"})
        self.check("tb/2021-05", {"7000/debit": "3.33", "3000/closing": "0.00"})
        self.check("stock/2021-06-30/P1", {"quantity": "0.000", "value": "0.00"})

    def test_credit_notes(self):
        # Jan: buy 10 at 5 = 50.00.     Feb: sell 4, cost 4 x 50/10 = 20.00 -> left 6 / 30.00.
        # Mar: buy 6 at 8 = 48.00 -> 12 / 78.00.
        # Apr: the sale is credited: 4 come back at 20.00 (not at the average 26.00) -> 16 / 98.00.
        # May: the January purchase is credited: 10 leave at 10 x 98/16 = 61.25 -> 6 / 36.75.
        #      Credited 50.00 - 61.25 = -11.25: a loss, debit 7310, credit 3000. So 3000: credit 50.00 + 11.25.
        self.run_facts(
            purchase("P1", "2021-01-05", [line("10", "5", "NL-P-0", sku="P1")]),
            sale("S1", "2021-02-05", [line("4", "10", "NL-S-21", sku="P1")]),
            purchase("P2", "2021-03-05", [line("6", "8", "NL-P-0", sku="P1")]),
            credit_note("S2", "S1", "2021-04-05"),
            credit_note("P3", "P1", "2021-05-05"))
        self.check("tb/2021-04", {"3000/debit": "20.00", "7000/credit": "20.00", "8000/debit": "40.00",
                                  "1500/debit": "8.40", "1300/credit": "48.40"})
        self.check("tb/2021-05", {"3000/credit": "61.25", "7310/debit": "11.25", "1600/debit": "50.00",
                                  "3000/closing": "36.75"})
        self.check("stock/2021-06-30/P1", {"quantity": "6.000", "value": "36.75"})

    def test_purchase_credit_note_with_gain(self):
        # Buy 1 at 10 and 1 at 4: 2 / 14.00. Credit the first: leaves at 7.00. Gain 10 - 7 = 3.00:
        # 3000 credit 10.00 and debit 3.00; 7310 credit 3.00. Left 1 / 7.00.
        self.run_facts(
            purchase("P1", "2021-01-05", [line("1", "10", "NL-P-0", sku="P1")]),
            purchase("P2", "2021-01-06", [line("1", "4", "NL-P-0", sku="P1")]),
            credit_note("P3", "P1", "2021-02-05"))
        self.check("tb/2021-02", {"3000/credit": "10.00", "3000/debit": "3.00", "7310/credit": "3.00"})
        self.check("stock/2021-03-31/P1", {"quantity": "1.000", "value": "7.00"})

    def test_count_differences(self):
        # Buy 3 for 10.00. One missing: 3.33 (left 2 / 6.67). Half one more without price: 0.5 x 6.67/2 = 1.6675 -> 1.67
        # (2.5 / 8.34). One more at 4.005 -> 4.01 (3.5 / 12.35).
        self.run_facts(purchase("P1", "2021-01-05", [line("3", "3.3333", "NL-P-0", sku="P1")]),
                       count("2021-01-31", "-1"), count("2021-02-28", "0.5"), count("2021-03-31", "1", "4.005"))
        self.check("tb/2021-01", {"7300/debit": "3.33"})
        self.check("tb/2021-02", {"7300/credit": "1.67"})
        self.check("tb/2021-03", {"7300/credit": "4.01"})
        self.check("stock/2021-03-31/P1", {"quantity": "3.500", "value": "12.35"})


class Money(RecalcTest):
    def test_partial_payments_in_foreign_currency(self):
        # USD 100 at 0.8567 = 85.67 EUR.
        # Jan: 33.33 USD, received 30.00. Taken off 33.33 x 85.67/100 = 28.5538 -> 28.55. Gain 1.45.
        # Feb: 33.33 USD, received 28.00. Taken off 28.55. Loss 0.55.
        # Mar: 33.34 USD closes it, received 28.00. Taken off 85.67 - 57.10 = 28.57 (the formula gives 28.56). Loss 0.57.
        self.run_facts(
            sale("S1", "2021-01-05", [line("1", "100", "NL-S-EXP")], currency="USD", rate="0.8567"),
            bank("B1", "2021-01-20", "30.00", on_document("S1", "30.00", "33.33")),
            bank("B2", "2021-02-20", "28.00", on_document("S1", "28.00", "33.33")),
            bank("B3", "2021-03-20", "28.00", on_document("S1", "28.00", "33.34")))
        self.check("tb/2021-01", {"1300/credit": "28.55", "9020/credit": "1.45", "1100/debit": "30.00"})
        self.check("tb/2021-02", {"1300/credit": "28.55", "9020/debit": "0.55"})
        self.check("tb/2021-03", {"1300/credit": "28.57", "9020/debit": "0.57", "1300/closing": "0.00",
                                  "9020/closing": "-0.33"})
        self.check("pl/2021", {"financial": "-0.33", "revenue": "85.67", "net_result": "86.00"})
        self.assertFalse([key for key in self.result if key.startswith("open/")])

    def test_bill_in_foreign_currency(self):
        # USD 100 at 0.90 = 90.00 EUR; paid 92.00: 2.00 more than was taken off, a loss.
        self.run_facts(
            purchase("P1", "2021-01-05", [line("1", "100", "NL-P-0", "4580")], currency="USD", rate="0.90"),
            bank("B1", "2021-01-20", "-92.00", on_document("P1", "92.00", "100.00")))
        self.check("tb/2021-01", {"1600/debit": "90.00", "9020/debit": "2.00", "1100/credit": "92.00"})

    def test_credit_note_after_a_part_payment_and_refund(self):
        # Invoice 121.00, 21.00 paid, 100.00 open. Credit note -121.00: 100.00 is set off, -21.00 stays open.
        # At 31 March (note due on its own date, 1 March: 30 days) that is -21.00 in 1-30. In April 21.00 is refunded.
        # One bank line in April holds the refund (out 21.00) and a new invoice (in 50.00): 29.00 in.
        self.run_facts(
            sale("S1", "2021-01-05", [line("1", "100", "NL-S-21")], due="2021-02-05"),
            bank("B1", "2021-02-01", "21.00", on_document("S1", "21.00")),
            credit_note("S2", "S1", "2021-03-01"),
            sale("S3", "2021-04-01", [line("1", "50", "NL-S-0")]),
            bank("B2", "2021-04-10", "29.00", on_document("S3", "50.00"), on_document("S2", "21.00")))
        self.check("open/receivable/2021-03-31/Café Één", {"1-30": "-21.00", "31-60": "0.00", "total": "-21.00"})
        self.check("tb/2021-04", {"1100/debit": "29.00", "1300/debit": "71.00", "1300/credit": "50.00",
                                  "1300/closing": "0.00"})

    def test_documents_with_a_negative_total(self):
        # Sale in USD at 0.90: 10.00 - 110.00 = -100.00 net, VAT -21.00, gross -121.00; EUR gross -108.90, VAT -18.90.
        # It is settled like a credit note to a customer: money out.
        # Feb: 40.00 USD refunded for 37.00 EUR. Taken off 40 x 108.90/121 = 36.00: debit 1300. Paid 1.00 more: loss.
        # Mar: 81.00 USD closes it for 72.00 EUR. Taken off 108.90 - 36.00 = 72.90. Paid 0.90 less: gain.
        # Bill in EUR of 5.00 - 8.00 = -3.00: the supplier pays, money in, credit 1600.
        # The February refund is undone in April: 1300 credit 36.00, so -36.00 is open again.
        self.run_facts(
            sale("S1", "2021-01-05", [line("1", "10", "NL-S-21"), line("-1", "110", "NL-S-21", "8030")],
                 currency="USD", rate="0.90"),
            purchase("P1", "2021-01-05", [line("1", "5", "NL-P-0", "4580"), line("-1", "8", "NL-P-0", "4580")]),
            bank("B1", "2021-02-10", "-37.00", on_document("S1", "37.00", "40.00")),
            bank("B2", "2021-03-10", "-72.00", on_document("S1", "72.00", "81.00")),
            bank("B3", "2021-03-11", "3.00", on_document("P1", "3.00")),
            FILE_Q1, undo("B1"))
        self.check("doc/S1", {"gross": "-121.00", "gross_eur": "-108.90", "vat_eur": "-18.90"})
        self.check("tb/2021-01", {"1300/credit": "108.90", "1600/debit": "3.00"})
        self.check("tb/2021-02", {"1300/debit": "36.00", "9020/debit": "1.00", "1100/credit": "37.00"})
        self.check("tb/2021-03", {"1300/debit": "72.90", "9020/credit": "0.90", "1100/credit": "72.00",
                                  "1100/debit": "3.00", "1600/credit": "3.00", "1300/closing": "0.00",
                                  "1600/closing": "0.00"})
        self.check("open/receivable/2021-03-31/Café Één", {"total": "0.00"})
        self.check("open/receivable/2021-06-30/Café Één", {"61-90": "0.00", "90+": "-36.00", "total": "-36.00"})

    def test_negative_total_keeps_the_checks(self):
        # -10.00 is open: 10.01 is too much, and money in is the wrong way.
        negative = sale("S1", "2021-01-05", [line("-1", "10", "NL-S-0")])
        self.check_stop("settling 10.01", negative, bank("B1", "2021-01-06", "-10.01", on_document("S1", "10.01")))
        self.check_stop("parts add up to -10.00", negative,
                        bank("B1", "2021-01-06", "10.00", on_document("S1", "10.00")))

    def test_bank_part_with_vat(self):
        # Out 100.00 incl. 21%: VAT 100 x 21/121 = 17.355 -> 17.36, net 82.64.
        # In 10.00 incl. 9%: VAT 10 x 9/109 = 0.8257 -> 0.83, net 9.17.
        # Out 50.00, service from the EU: net 50.00, VAT 10.50 both sides.
        # Out 5.00 without VAT situation. Back in 12.10 incl. 21% on a cost: VAT -2.10, net -10.00.
        self.run_facts(
            bank("B1", "2021-01-10", "-155.00", on_account("4580", "100.00", "NL-P-21"),
                 on_account("4580", "50.00", "NL-P-EU-S"), on_account("4580", "5.00")),
            bank("B2", "2021-02-10", "10.00", on_account("8000", "10.00", "NL-S-9")),
            bank("B3", "2021-03-10", "12.10", on_account("4580", "12.10", "NL-P-21")),
            FILE_Q1)
        self.check("tb/2021-01", {"1100/credit": "155.00", "4580/debit": "137.64", "1530/debit": "27.86",
                                  "1520/credit": "10.50"})
        self.check("tb/2021-02", {"8000/credit": "9.17", "1510/credit": "0.83"})
        # 5b: 17.36 + 10.50 - 2.10 = 25.76.
        self.check("vat_exact/2021-Q1", {"1b/turnover": "9.17", "1b/vat": "0.83", "4b/turnover": "50.00",
                                         "4b/vat": "10.50", "5b/vat": "25.76"})

    def test_late_bank_line_in_closed_quarter(self):
        # The line is dated 30 March, but the first quarter is filed: booked on 1 April, input VAT in Q2.
        self.run_facts(FILE_Q1, bank("B1", "2021-03-30", "-121.00", on_account("4580", "121.00", "NL-P-21")), FILE_Q2)
        self.check("tb/2021-03", {"1100/credit": "0.00"})
        self.check("tb/2021-04", {"1100/credit": "121.00", "1530/debit": "21.00"})
        self.check("vat/2021-Q1", {"5b/vat": "0.00"})
        self.check("vat/2021-Q2", {"5b/vat": "21.00", "total/vat": "-21.00"})

    def test_undo_and_book_again(self):
        # Q1: invoice 121.00 paid by B1. B2: cost 12.10 incl. 21%, VAT 2.10. Then Q1 is filed.
        # Undo both: mirror entries on 1 April. B2 again at 9%: VAT 12.10 x 9/109 = 0.999 -> 1.00, net 11.10.
        # Q2 5b = -2.10 + 1.00 = -1.10, rounded up -1; total 0 - -1 = 1 to pay.
        # Filing Q2: 1530 stands at -1.10 -> debit 1.10; credit 1590 1.00; credit 4595 0.10.
        # B1 is booked again in August only, so the invoice is open at 30 June but not at 31 March.
        self.run_facts(
            sale("S1", "2021-01-05", [line("1", "100", "NL-S-21")], due="2021-01-31"),
            bank("B1", "2021-03-20", "121.00", on_document("S1", "121.00")),
            bank("B2", "2021-03-21", "-12.10", on_account("4580", "12.10", "NL-P-21")),
            FILE_Q1, undo("B1"), undo("B2"),
            bank("B2", "2021-03-21", "-12.10", on_account("4580", "12.10", "NL-P-9")),
            FILE_Q2,
            bank("B1", "2021-08-20", "121.00", on_document("S1", "121.00")))
        self.check("tb/2021-04", {"1100/credit": "133.10", "1100/debit": "12.10", "1300/debit": "121.00",
                                  "1530/credit": "2.10", "1530/debit": "1.00", "4580/credit": "10.00",
                                  "4580/debit": "11.10"})
        self.check("vat_exact/2021-Q2", {"5b/vat": "-1.10"})
        self.check("vat/2021-Q2", {"5b/vat": "-1.00", "total/vat": "1.00"})
        self.check("tb/2021-06", {"1530/debit": "1.10", "1590/credit": "1.00", "4595/credit": "0.10"})
        self.check("open/receivable/2021-03-31/Café Één", {"total": "0.00"})
        self.check("open/receivable/2021-06-30/Café Één", {"90+": "121.00", "total": "121.00"})
        self.check("open/receivable/2021-09-30/Café Één", {"total": "0.00"})


class VatReturn(RecalcTest):
    def test_rounding_per_box_and_filing_entry(self):
        # 1a: 1234.50 -> 1235; VAT 259.245 -> 259.25 -> 259.    1b: 100.49 -> 100; VAT 9.0441 -> 9.04 -> 9.
        # 5b: 50.01 x 21% = 10.5021 -> 10.50 -> 11.              5a 268, total 257.
        # Filing: debit 1500 259.25, debit 1510 9.04, credit 1530 10.50, credit 1590 257.00. Left: credit 4595 0.79.
        # Q2, credit note of the 21% invoice: 1a -1234.50 -> -1235; VAT -259.25 -> -260 (down). Total -260.
        # Filing: credit 1500 259.25, debit 1590 260.00, credit 4595 0.75.
        self.run_facts(
            sale("S1", "2021-01-10", [line("1", "1234.50", "NL-S-21")]),
            sale("S2", "2021-01-11", [line("1", "100.49", "NL-S-9"), line("1", "7", "NL-S-EX")]),
            purchase("P1", "2021-01-12", [line("1", "50.01", "NL-P-21", "4580")]),
            FILE_Q1, credit_note("S3", "S1", "2021-04-10"), FILE_Q2)
        self.check("vat/2021-Q1", {"1a/turnover": "1235.00", "1a/vat": "259.00", "1b/turnover": "100.00",
                                   "1b/vat": "9.00", "1e/turnover": "0.00", "5a/vat": "268.00", "5b/vat": "11.00",
                                   "total/vat": "257.00"})
        self.check("vat_exact/2021-Q1", {"1a/turnover": "1234.50", "1a/vat": "259.25", "5b/vat": "10.50"})
        self.check("tb/2021-03", {"1500/debit": "259.25", "1510/debit": "9.04", "1530/credit": "10.50",
                                  "1590/credit": "257.00", "4595/credit": "0.79"})
        self.check("vat/2021-Q2", {"1a/turnover": "-1235.00", "1a/vat": "-260.00", "total/vat": "-260.00"})
        self.check("tb/2021-06", {"1500/credit": "259.25", "1590/debit": "260.00", "4595/credit": "0.75"})

    def test_journal_lines_with_vat(self):
        # Correction: turnover 100 and VAT due 21 more (credit), input VAT 5 less (credit on 1530, so -5).
        self.run_facts(
            journal("2021-01-10", ("8000", "0", "100.00", "NL-S-21", "base"), ("1500", "0", "21.00", "NL-S-21", "tax"),
                    ("1530", "0", "5.00", "NL-P-21", "deduct"), ("4580", "126.00", "0")),
            journal("2021-01-11", ("1500", "0", "3.00"), ("4580", "3.00", "0")),       # no VAT fact: never cleared
            FILE_Q1)
        self.check("vat/2021-Q1", {"1a/turnover": "100.00", "1a/vat": "21.00", "5b/vat": "-5.00", "total/vat": "26.00"})
        self.check("tb/2021-03", {"1500/debit": "21.00", "1530/debit": "5.00", "1590/credit": "26.00",
                                  "1500/closing": "-3.00"})

    def test_eu_sales_list(self):
        # Goods 100.10 and services 20.05; the goods invoice is credited in Q2.
        self.run_facts(
            sale("S1", "2021-01-10", [line("1", "100.10", "NL-S-EU-G")], contact="Demo BE"),
            sale("S2", "2021-01-10", [line("1", "20.05", "NL-S-EU-S", sku="SERVICE")], contact="Demo BE"),
            FILE_Q1, credit_note("S3", "S1", "2021-04-01"), FILE_Q2)
        self.check("icp/2021-Q1/BE0000000000", {"goods": "100.10", "services": "20.05"})
        self.check("icp/2021-Q2/BE0000000000", {"goods": "-100.10", "services": "0.00"})
        self.check("vat/2021-Q1", {"3b/turnover": "120.00"})
        self.check("tb/2021-01", {"8010/credit": "20.05"})        # the service product has its own revenue account


class Reports(RecalcTest):
    def test_ageing(self):
        # Days late at 31 March 2021. Amounts are powers of two, so every mistake shows which invoice moved.
        invoices = [("2021-03-31", "1"),     # 0 days   not due
                    ("2021-03-30", "2"),     # 1        1-30
                    ("2021-03-01", "4"),     # 30       1-30
                    ("2021-02-28", "8"),     # 31       31-60
                    ("2021-01-30", "16"),    # 60       31-60   (1 + 28 + 31)
                    ("2021-01-29", "32"),    # 61       61-90
                    ("2020-12-31", "64"),    # 90       61-90   (31 + 28 + 31)
                    ("2020-12-30", "128")]   # 91       90+
        self.run_facts(*[sale(f"S{i}", "2021-01-05", [line("1", amount, "NL-S-0")], due=due)
                         for i, (due, amount) in enumerate(invoices)],
                       # A bill of 5 April paid on 20 March: at 31 March it counts as -10.00, not due.
                       purchase("P1", "2021-04-05", [line("1", "10", "NL-P-0", "4580")]),
                       bank("B1", "2021-03-20", "-10.00", on_document("P1", "10.00")))
        self.check("open/receivable/2021-03-31/Café Één", {
            "not_due": "1.00", "1-30": "6.00", "31-60": "24.00", "61-90": "96.00", "90+": "128.00", "total": "255.00"})
        self.check("open/payable/2021-03-31/Café Één", {"not_due": "-10.00", "total": "-10.00"})
        self.check("open/payable/2021-06-30/Café Één", {"total": "0.00"})

    def test_debits_per_day(self):
        # 10 January: invoice 100.10 + VAT 21.021 -> 21.02. Debit 1300 121.12.
        # 31 March, filing: debit 1500 21.02 (credit 1590 21.00 and 4595 0.02).
        # A bank line of 30 March comes after the filing, so it is booked on 1 April: debit 4580 10.00 and 1530 2.10.
        # 1 April, credit note: debit 8000 100.10 and 1500 21.02 = 121.12. That day together 12.10 + 121.12 = 133.22.
        self.run_facts(
            sale("S1", "2021-01-10", [line("1", "100.10", "NL-S-21")]),
            FILE_Q1,
            bank("B1", "2021-03-30", "-12.10", on_account("4580", "12.10", "NL-P-21")),
            credit_note("S2", "S1", "2021-04-01"))
        self.check("day", {"2021-01-10/debit": "121.12", "2021-03-30/debit": "0.00", "2021-03-31/debit": "21.02",
                           "2021-04-01/debit": "133.22"})

    def test_profit_and_balance_over_two_years(self):
        # Opening: bank 1000 against equity 0800. 2021: revenue 300, cost 100, interest received 5 (group financial,
        # so a cost of -5). Result 2021 = 300 - 100 - (-5) = 205. 2022: cost 50, result -50.
        self.run_facts(
            {"type": "opening", "date": "2021-01-01", "lines": [
                {"account": "1100", "debit": "1000.00", "credit": "0.00"},
                {"account": "0800", "debit": "0.00", "credit": "1000.00"}]},
            bank("B1", "2021-02-01", "300.00", on_account("8000", "300.00")),
            bank("B2", "2021-02-01", "-100.00", on_account("4580", "100.00")),
            bank("B3", "2021-02-01", "5.00", on_account("9100", "5.00")),
            bank("B4", "2022-02-01", "-50.00", on_account("4580", "50.00")))
        self.check("pl/2021", {"revenue": "300.00", "other": "100.00", "financial": "-5.00", "net_result": "205.00"})
        self.check("pl/2022-02", {"other": "50.00", "net_result": "-50.00"})
        self.check("bs/2021-12-31", {"assets": "1205.00", "equity": "1205.00", "year_result": "205.00",
                                     "account/0840": "0.00"})
        self.check("bs/2022-03-31", {"assets": "1155.00", "equity": "1155.00", "year_result": "-50.00",
                                     "account/0840": "205.00", "account/0800": "1000.00"})


class Stops(RecalcTest):
    INVOICE = sale("S1", "2021-01-05", [line("1", "100", "NL-S-0")])

    def test_stops(self):
        buy = purchase("P1", "2021-01-05", [line("1", "5", "NL-P-0", sku="P1")])
        cases = [
            ("does not balance", [journal("2021-01-01", ("1100", "1.00", "0"), ("4580", "0", "0.99"))]),
            ("closed period", [FILE_Q1, self.INVOICE]),
            ("closed period", [FILE_Q1, FILE_Q1]),
            ("negative stock", [buy, sale("S1", "2021-01-05", [line("2", "5", "NL-S-0", sku="P1")])]),
            ("negative stock", [buy, count("2021-01-31", "-2")]),
            ("settling 100.01", [self.INVOICE, bank("B1", "2021-01-06", "100.01", on_document("S1", "100.01"))]),
            ("unknown VAT code", [sale("S1", "2021-01-05", [line("1", "5", "NL-S-19")])]),
            ("unknown account", [bank("B1", "2021-01-06", "1.00", on_account("9999", "1.00"))]),
            ("unknown product", [sale("S1", "2021-01-05", [line("1", "5", "NL-S-0", sku="NONE")])]),
            ("unknown contact", [sale("S1", "2021-01-05", [line("1", "5", "NL-S-0")], contact="Nobody")]),
            ("unknown type", [{"type": "surprise"}]),
            ("parts add up to 99.00", [self.INVOICE, bank("B1", "2021-01-06", "100.00", on_document("S1", "99.00"))]),
            ("not booked", [undo("B1")]),
            ("whole cents", [bank("B1", "2021-01-06", "1.001", on_account("4580", "1.001"))]),
            ("not a number", [bank("B1", "2021-01-06", 1, on_account("4580", "1"))]),
            ("not written as text", [bank("B1", "2021-01-06", 1.5, on_account("4580", "1.5"))])]
        for message, facts in cases:
            with self.subTest(message):
                text = self.check_stop(message, *facts)
                self.assertIn(f"line {len(facts)}:", text)         # always the last fact of the case

    def test_final_checks_catch_direct_bookings(self):
        for account, message in (("1300", "receivables"), ("1600", "payables"), ("3000", "stock value")):
            with self.subTest(account):
                self.check_stop(message, journal("2021-01-01", (account, "1.00", "0"), ("4580", "0", "1.00")))

    def test_command_line(self):
        folder = self.write_folder([self.INVOICE])
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(0, recalc.main([str(folder)]))
        written = json.loads((folder / "python.json").read_text(encoding="utf-8"))
        self.assertEqual("100.00", written["open/receivable/2021-03-31/Café Één/total"])
        # A stopped run leaves no old result behind.
        (folder / "facts.jsonl").write_text('{"type": "surprise"}\n', encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()) as errors:
            self.assertEqual(1, recalc.main([str(folder)]))
        self.assertIn("line 1", errors.getvalue())
        self.assertFalse((folder / "python.json").exists())


if __name__ == "__main__":
    unittest.main()
