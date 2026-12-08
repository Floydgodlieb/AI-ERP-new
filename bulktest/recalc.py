"""Independent recalculation of the books, written only from RULES.md.

Usage:  python recalc.py <folder>
Reads   <folder>/master.json and <folder>/facts.jsonl
Writes  <folder>/python.json   (format: RULES.md section 10)

How amounts are kept
  * Money is a whole number of cents (int). Quantities, prices and rates are exact fractions. There is no float.
  * In a journal entry one signed number is kept per line: plus is debit, minus is credit. That is exactly the rule
    "a negative amount on a side is booked as a positive amount on the other side" (section 1).

The program stops with the line number of the fact as soon as something is impossible or not covered by the rules.
"""

import json
import re
import sys
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, timedelta
from fractions import Fraction
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple


class RecalcError(Exception):
    """The facts cannot be booked according to the rules, or a check failed."""


# ---------------------------------------------------------------------------------------------------------------------
# Section 2: accounts with a fixed job
# ---------------------------------------------------------------------------------------------------------------------
BANK = "1100"
RECEIVABLES = "1300"
PAYABLES = "1600"
VAT_DUE_21 = "1500"
VAT_DUE_9 = "1510"
VAT_DUE_REVERSE = "1520"
INPUT_VAT = "1530"
VAT_SETTLEMENT = "1590"
ROUNDING = "4595"
COST_OF_GOODS = "7000"
STOCK_ADJUSTMENTS = "7300"
PRICE_DIFFERENCES = "7310"
STOCK = "3000"
EXCHANGE = "9020"
RETAINED_EARNINGS = "0840"

VAT_ACCOUNTS = (VAT_DUE_21, VAT_DUE_9, VAT_DUE_REVERSE, INPUT_VAT)
FIXED_ACCOUNTS = VAT_ACCOUNTS + (
    BANK, RECEIVABLES, PAYABLES, VAT_SETTLEMENT, ROUNDING, COST_OF_GOODS,
    STOCK_ADJUSTMENTS, PRICE_DIFFERENCES, STOCK, EXCHANGE, RETAINED_EARNINGS)


# ---------------------------------------------------------------------------------------------------------------------
# Section 3: VAT situations
# ---------------------------------------------------------------------------------------------------------------------
class VatSituation(NamedTuple):
    side: str                  # "sale" or "purchase"
    percent: int
    due_account: str | None    # account for VAT due; None when no VAT is due
    turnover_box: str | None
    due_box: str | None
    reverse: bool = False      # reverse charge: the company calculates the VAT itself

    @property
    def rate(self):
        return Fraction(self.percent, 100)

    @property
    def vat_on_document(self):
        return self.percent != 0 and not self.reverse


VAT = {
    "NL-S-21":    VatSituation("sale", 21, VAT_DUE_21, "1a", "1a"),
    "NL-S-9":     VatSituation("sale", 9, VAT_DUE_9, "1b", "1b"),
    "NL-S-0":     VatSituation("sale", 0, None, "1e", None),
    "NL-S-RC":    VatSituation("sale", 0, None, "1e", None),
    "NL-S-EU-G":  VatSituation("sale", 0, None, "3b", None),
    "NL-S-EU-S":  VatSituation("sale", 0, None, "3b", None),
    "NL-S-EXP":   VatSituation("sale", 0, None, "3a", None),
    "NL-S-OOS":   VatSituation("sale", 0, None, None, None),
    "NL-S-EX":    VatSituation("sale", 0, None, None, None),
    "NL-P-21":    VatSituation("purchase", 21, None, None, None),
    "NL-P-9":     VatSituation("purchase", 9, None, None, None),
    "NL-P-0":     VatSituation("purchase", 0, None, None, None),
    "NL-P-EU-G":  VatSituation("purchase", 21, VAT_DUE_REVERSE, "4b", "4b", True),
    "NL-P-EU-G9": VatSituation("purchase", 9, VAT_DUE_REVERSE, "4b", "4b", True),
    "NL-P-EU-S":  VatSituation("purchase", 21, VAT_DUE_REVERSE, "4b", "4b", True),
    "NL-P-NEU-S": VatSituation("purchase", 21, VAT_DUE_REVERSE, "4a", "4a", True),
    "NL-P-RC":    VatSituation("purchase", 21, VAT_DUE_REVERSE, "2a", "2a", True),
}
TURNOVER_BOXES = ("1a", "1b", "1e", "2a", "3a", "3b", "4a", "4b")
DUE_BOXES = ("1a", "1b", "2a", "4a", "4b")
ICP_KIND = {"NL-S-EU-G": "goods", "NL-S-EU-S": "services"}


def vat_situation(code):
    if code not in VAT:
        raise RecalcError(f"unknown VAT code {code!r}")
    return VAT[code]


# ---------------------------------------------------------------------------------------------------------------------
# Section 1: numbers, rounding and dates
# ---------------------------------------------------------------------------------------------------------------------
NUMBER = re.compile(r"[+-]?\d+(\.\d+)?")


@lru_cache(maxsize=100_000)
def number(text):
    """'12.50' -> exact fraction. Only text with a decimal point is accepted."""
    if not isinstance(text, str) or not NUMBER.fullmatch(text):
        raise RecalcError(f"not a number written as text: {text!r}")
    return Fraction(text)


def money(text):
    """'12.50' -> 1250 cents. Empty counts as zero. An amount of money must be in whole cents."""
    if text is None or text == "":
        return 0
    cents = number(text) * 100
    if cents.denominator != 1:
        raise RecalcError(f"amount is not in whole cents: {text!r}")
    return cents.numerator


def round_half_away(value):
    """Fraction -> whole number, half away from zero: 234.5 -> 235 and -234.5 -> -235."""
    size = (2 * abs(value.numerator) + value.denominator) // (2 * value.denominator)
    return -size if value < 0 else size


def cents_as_text(cents):
    sign = "-" if cents < 0 else ""
    return f"{sign}{abs(cents) // 100}.{abs(cents) % 100:02d}"


def quantity_as_text(quantity):
    thousandths = round_half_away(quantity * 1000)
    sign = "-" if thousandths < 0 else ""
    return f"{sign}{abs(thousandths) // 1000}.{abs(thousandths) % 1000:03d}"


@lru_cache(maxsize=10_000)
def day(text):
    try:
        return date.fromisoformat(text)
    except (TypeError, ValueError):
        raise RecalcError(f"not a date: {text!r}") from None


@lru_cache(maxsize=10_000)
def month_of(when):
    return f"{when.year:04d}-{when.month:02d}"


@lru_cache(maxsize=10_000)
def quarter_of(when):
    return f"{when.year:04d}-Q{(when.month + 2) // 3}"


def last_day_of_month(year, month):
    first_of_next = date(year + month // 12, month % 12 + 1, 1)
    return first_of_next - timedelta(days=1)


# ---------------------------------------------------------------------------------------------------------------------
# Section 4: amounts of an invoice, bill or credit note
# ---------------------------------------------------------------------------------------------------------------------
def line_net(quantity, price, discount_percent):
    """Net of one line in cents of the document currency; one rounding for the whole formula."""
    return round_half_away(quantity * price * (1 - discount_percent / 100) * 100)


def divide_by_largest_remainder(total, weights):
    """Divide `total` cents in proportion to `weights` (cents, all of one sign or zero)."""
    weight_sum = abs(sum(weights))
    if weight_sum == 0:
        if total != 0:
            raise RecalcError(f"{cents_as_text(total)} EUR cannot be divided: there is no line to carry it")
        return [0] * len(weights)
    shares, cut_off = [], []
    for weight in weights:
        share, remainder = divmod(abs(total) * abs(weight), weight_sum)   # rounded down, in size
        shares.append(share)
        cut_off.append(remainder)
    left_over = abs(total) - sum(shares)
    # Largest cut-off fraction first; the sort keeps the earlier line first when the fractions are equal.
    for index in sorted(range(len(weights)), key=lambda i: -cut_off[i])[:left_over]:
        shares[index] += 1
    return [-share for share in shares] if total < 0 else shares


def nets_in_euro(nets, total_eur, rate, usual_sign):
    """Section 4, 'In euros', rule 2. `usual_sign` (+1, credit note -1) is used only when the total is 0."""
    sign = (total_eur > 0) - (total_eur < 0) or usual_sign
    result = [None] * len(nets)
    for index, net in enumerate(nets):
        if net * sign < 0:                                    # e.g. a discount line on an invoice
            result[index] = round_half_away(net * rate)
    others = [index for index, value in enumerate(result) if value is None]
    remaining = total_eur - sum(value for value in result if value is not None)
    for index, share in zip(others, divide_by_largest_remainder(remaining, [nets[i] for i in others])):
        result[index] = share
    return result


@dataclass
class DocumentLine:
    sku: str | None
    account: str
    is_stock: bool
    quantity: Fraction
    price: Fraction
    discount: Fraction
    vat: str
    net: int = 0
    net_eur: int = 0
    cost: int = 0          # cost at which the goods of a sales line left the stock (section 5)


@dataclass
class Document:
    id: str
    kind: str              # "sale" or "purchase"
    is_credit_note: bool
    date: date
    due: date
    contact: str
    currency: str
    rate: Fraction
    lines: list
    # calculated:
    net: int = 0
    vat: int = 0
    gross: int = 0
    net_eur: int = 0
    vat_eur: int = 0
    gross_eur: int = 0
    vat_eur_by_code: dict = field(default_factory=dict)        # VAT that is on the document
    reverse_eur_by_code: dict = field(default_factory=dict)    # VAT the company calculates itself
    open_doc: int = 0      # still open in the document currency (a credit note: negative)
    open_eur: int = 0
    credited: bool = False

    def calculate(self):
        for line in self.lines:
            line.net = line_net(line.quantity, line.price, line.discount)
        self.net = sum(line.net for line in self.lines)

        # VAT per situation over the summed nets, never per line.
        net_by_code = defaultdict(int)
        for line in self.lines:
            net_by_code[line.vat] += line.net
        vat_by_code = {code: round_half_away(net * VAT[code].rate)
                       for code, net in net_by_code.items() if VAT[code].vat_on_document}
        self.vat = sum(vat_by_code.values())
        self.gross = self.net + self.vat

        # In euros.
        self.gross_eur = round_half_away(self.gross * self.rate)
        self.vat_eur_by_code = {code: round_half_away(vat * self.rate) for code, vat in vat_by_code.items()}
        self.vat_eur = sum(self.vat_eur_by_code.values())
        self.net_eur = self.gross_eur - self.vat_eur
        euro_nets = nets_in_euro([line.net for line in self.lines], self.net_eur, self.rate,
                                 -1 if self.is_credit_note else 1)
        if sum(euro_nets) != self.net_eur:
            raise RecalcError(f"document {self.id}: the nets in EUR do not add up")
        base_by_code = defaultdict(int)
        for line, euro_net in zip(self.lines, euro_nets):
            line.net_eur = euro_net
            base_by_code[line.vat] += euro_net
        self.reverse_eur_by_code = {code: round_half_away(base * VAT[code].rate)
                                    for code, base in base_by_code.items() if VAT[code].reverse}


# ---------------------------------------------------------------------------------------------------------------------
# Journal entries, with the VAT facts that belong to them
# ---------------------------------------------------------------------------------------------------------------------
class VatFact(NamedTuple):
    kind: str              # "turnover", "due" or "input"
    code: str
    account: str | None    # the account the VAT was booked on
    amount: int


class Entry:
    def __init__(self, when):
        self.date = when
        self.lines = []        # (account, amount): plus is debit, minus is credit
        self.vat_facts = []

    def debit(self, account, amount):
        if amount != 0:        # lines of 0.00 are left out
            self.lines.append((account, amount))

    def credit(self, account, amount):
        self.debit(account, -amount)

    def add_turnover(self, code, amount):
        self.vat_facts.append(VatFact("turnover", code, None, amount))

    def add_vat_due(self, code, amount, account=None):
        account = account or VAT[code].due_account
        self.credit(account, amount)
        self.vat_facts.append(VatFact("due", code, account, amount))

    def add_input_vat(self, code, amount, account=INPUT_VAT):
        self.debit(account, amount)
        self.vat_facts.append(VatFact("input", code, account, amount))

    def add_reverse_charge(self, code, amount):
        """Section 3: VAT due and input VAT for the same amount."""
        self.add_vat_due(code, amount)
        self.add_input_vat(code, amount)

    def mirror(self, when):
        """Section 6, undoing: debits become credits."""
        mirror = Entry(when)
        mirror.lines = [(account, -amount) for account, amount in self.lines]
        mirror.vat_facts = [fact._replace(amount=-fact.amount) for fact in self.vat_facts]
        return mirror


class VatQuarter:
    """The VAT facts of one quarter, in cents (section 7)."""

    def __init__(self):
        self.turnover = defaultdict(int)       # per box
        self.due = defaultdict(int)            # per box
        self.input = 0                         # box 5b
        self.on_account = defaultdict(int)     # what the VAT facts put on each account (plus is debit)
        self.icp = defaultdict(int)            # per (VAT number, goods or services)

    def add(self, fact):
        situation = VAT[fact.code]
        if fact.kind == "turnover":
            if situation.turnover_box:         # turnover without a box is left out
                self.turnover[situation.turnover_box] += fact.amount
        elif fact.kind == "due":
            self.due[situation.due_box] += fact.amount
            self.on_account[fact.account] -= fact.amount
        else:
            self.input += fact.amount
            self.on_account[fact.account] += fact.amount


class VatReturn:
    """The return as filed: every box rounded on its own, in whole euros (section 7)."""

    def __init__(self, quarter):
        self.turnover = {box: round_half_away(Fraction(quarter.turnover[box], 100)) for box in TURNOVER_BOXES}
        self.due = {box: quarter.due[box] // 100 for box in DUE_BOXES}    # // goes towards minus infinity
        self.box_5a = sum(self.due.values())
        self.box_5b = -(-quarter.input // 100)                            # towards plus infinity
        self.total = self.box_5a - self.box_5b


@dataclass
class StockItem:
    quantity: Fraction = Fraction(0)
    value: int = 0


@dataclass
class BankBooking:
    entry: Entry
    settlements: list      # (document, amount in document currency, amount in EUR)


# ---------------------------------------------------------------------------------------------------------------------
# The books
# ---------------------------------------------------------------------------------------------------------------------
REVENUE_TYPES = ("revenue", "income")
COST_TYPES = ("expense", "expenses", "cost", "costs")
BALANCE_TYPES = ("asset", "liability", "equity")


class Books:
    def __init__(self, master):
        self.first_day = day(master["first_day"])
        self.last_day = day(master["last_day"])
        self.accounts = {account["code"]: account for account in master["accounts"]}
        self.contacts = {contact["name"]: contact for contact in master["contacts"]}
        self.products = {product["sku"]: product for product in master["products"]}
        self.warnings = []
        self.check_master(master)

        self.documents = {}
        self.bank_bookings = {}                  # bank id -> BankBooking, or None after it was undone
        self.closed_periods = []                 # (first day, last day)
        self.stock = defaultdict(StockItem)
        self.vat_quarters = defaultdict(VatQuarter)
        self.filed = {}                          # quarter -> (VatQuarter, VatReturn)
        # History for the reports.
        self.month_totals = defaultdict(lambda: defaultdict(lambda: [0, 0]))            # month, account: debit, credit
        self.day_debits = defaultdict(int)       # entry date: all debits
        self.stock_moves = defaultdict(lambda: defaultdict(lambda: [Fraction(0), 0]))   # month, sku: quantity, value
        self.open_item_changes = []              # (date, document id, change in EUR)

    def check_master(self, master):
        for name, kept in (("accounts", self.accounts), ("contacts", self.contacts), ("products", self.products)):
            if len(kept) != len(master[name]):
                raise RecalcError(f"master.json: a code or name occurs twice in {name}")
        missing = [code for code in FIXED_ACCOUNTS if code not in self.accounts]
        if missing:
            raise RecalcError(f"master.json: accounts missing: {', '.join(missing)}")
        is_revenue_group = {}
        for code, account in self.accounts.items():
            if account["type"] in BALANCE_TYPES:
                continue
            if account["type"] not in REVENUE_TYPES + COST_TYPES:
                raise RecalcError(f"master.json: account {code} has unknown type {account['type']!r}")
            group = account["group"]
            if is_revenue_group.setdefault(group, self.is_revenue(code)) != self.is_revenue(code):
                raise RecalcError(f"master.json: group {group!r} has revenue accounts and cost accounts")
        for group, revenue in is_revenue_group.items():
            if revenue and group != "revenue":
                self.warnings.append(f"group {group!r} holds revenue-type accounts and is reported as revenue")

    def is_revenue(self, code):
        """Section 8: an account in group `financial` is always treated as a cost."""
        account = self.accounts[code]
        return account["type"] in REVENUE_TYPES and account["group"] != "financial"

    # --- dates and posting -------------------------------------------------------------------------------------------
    def is_closed(self, when):
        return any(first <= when <= last for first, last in self.closed_periods)

    def first_allowed_day(self, when):
        """Section 6, booking date: the day itself, or the first day after the last closed period."""
        if not self.is_closed(when):
            return when
        return max(last for _, last in self.closed_periods) + timedelta(days=1)

    def post(self, entry):
        if self.is_closed(entry.date):
            raise RecalcError(f"booking on {entry.date} in a closed period")
        difference = sum(amount for _, amount in entry.lines)
        if difference != 0:
            raise RecalcError(f"entry does not balance: debits - credits = {cents_as_text(difference)}")
        totals = self.month_totals[month_of(entry.date)]
        for account, amount in entry.lines:
            if account not in self.accounts:
                raise RecalcError(f"unknown account {account!r}")
            if amount > 0:
                totals[account][0] += amount
                self.day_debits[entry.date] += amount
            else:
                totals[account][1] -= amount
        quarter = self.vat_quarters[quarter_of(entry.date)]
        for fact in entry.vat_facts:
            quarter.add(fact)

    # --- section 5: stock --------------------------------------------------------------------------------------------
    def move_stock(self, when, sku, quantity, value):
        item = self.stock[sku]
        item.quantity += quantity
        item.value += value
        if item.quantity < 0:
            raise RecalcError(f"negative stock of {sku}")
        if item.quantity == 0 and item.value != 0:
            raise RecalcError(f"stock of {sku} is 0 but its value is {cents_as_text(item.value)}")
        move = self.stock_moves[month_of(when)][sku]
        move[0] += quantity
        move[1] += value

    def take_out_at_average(self, when, sku, quantity):
        """Goods leave at the moving average. Returns the cost; when everything leaves that is the whole value."""
        item = self.stock[sku]
        if quantity > item.quantity:
            raise RecalcError(f"negative stock: {quantity_as_text(quantity)} of {sku} leaves, "
                              f"{quantity_as_text(item.quantity)} in stock")
        if quantity == item.quantity:
            cost = item.value
        else:
            cost = round_half_away(quantity * item.value / item.quantity)
        self.move_stock(when, sku, -quantity, -cost)
        return cost

    # --- section 4: invoices, bills and credit notes -----------------------------------------------------------------
    def book_document(self, fact):
        kind = fact["kind"]
        if kind not in ("sale", "purchase"):
            raise RecalcError(f"unknown kind of document {kind!r}")
        if fact["contact"] not in self.contacts:
            raise RecalcError(f"unknown contact {fact['contact']!r}")
        rate = number(fact["rate"])
        if rate <= 0 or (fact["currency"] == "EUR" and rate != 1):
            raise RecalcError(f"impossible exchange rate {fact['rate']} for {fact['currency']}")
        document = Document(
            id=fact["id"], kind=kind, is_credit_note=False, date=day(fact["date"]), due=day(fact["due"]),
            contact=fact["contact"], currency=fact["currency"], rate=rate,
            lines=[self.read_line(kind, line) for line in fact["lines"]])
        entry = self.start_document(document)
        for line in document.lines:
            if not line.is_stock or line.quantity == 0:
                continue
            if kind == "purchase":
                self.move_stock(document.date, line.sku, line.quantity, line.net_eur)
            else:
                line.cost = self.take_out_at_average(document.date, line.sku, line.quantity)
                entry.debit(COST_OF_GOODS, line.cost)
                entry.credit(STOCK, line.cost)
        self.post(entry)

    def read_line(self, kind, fact_line):
        code = fact_line["vat"]
        if vat_situation(code).side != kind:
            raise RecalcError(f"VAT code {code} does not belong on a {kind}")
        sku, is_stock = fact_line.get("sku"), False
        account = fact_line.get("account")
        if sku is not None:
            if sku not in self.products:
                raise RecalcError(f"unknown product {sku!r}")
            is_stock = self.products[sku]["stock"]
            if kind == "sale":
                account = self.products[sku]["revenue_account"]
            elif is_stock:
                account = STOCK                        # section 9: whatever the fact says
        if account not in self.accounts:
            raise RecalcError(f"unknown account {account!r}")
        quantity = number(fact_line["quantity"])
        if is_stock and quantity < 0:
            raise RecalcError(f"negative quantity of stock product {sku} outside a credit note: not in the rules")
        return DocumentLine(sku, account, is_stock, quantity, number(fact_line["price"]),
                            number(fact_line.get("discount_percent") or "0"), code)

    def start_document(self, document):
        """Calculate and register the document; returns its entry without the cost of the goods."""
        if document.id in self.documents:
            raise RecalcError(f"document {document.id} exists already")
        document.calculate()
        self.documents[document.id] = document
        document.open_doc, document.open_eur = document.gross, document.gross_eur
        self.open_item_changes.append((document.date, document.id, document.gross_eur))

        entry = Entry(document.date)
        if document.kind == "sale":
            entry.debit(RECEIVABLES, document.gross_eur)
        else:
            entry.credit(PAYABLES, document.gross_eur)
        for line in document.lines:
            if document.kind == "sale":
                entry.credit(line.account, line.net_eur)
                self.add_to_icp(document, line)
            else:
                entry.debit(line.account, line.net_eur)
            entry.add_turnover(line.vat, line.net_eur)
        for code, vat in document.vat_eur_by_code.items():
            if document.kind == "sale":
                entry.add_vat_due(code, vat)
            else:
                entry.add_input_vat(code, vat)
        for code, vat in document.reverse_eur_by_code.items():
            entry.add_reverse_charge(code, vat)
        return entry

    def add_to_icp(self, document, line):
        """Section 7, EU sales list: only documents have a customer, so only documents count."""
        if line.vat not in ICP_KIND:
            return
        vat_id = self.contacts[document.contact]["vat_id"]
        if vat_id:
            self.vat_quarters[quarter_of(document.date)].icp[vat_id, ICP_KIND[line.vat]] += line.net_eur
        else:
            self.warnings.append(f"document {document.id}: {line.vat} without a customer VAT number, not in the ICP")

    def book_credit_note(self, fact):
        original = self.find_document(fact["of"])
        if original.is_credit_note or original.credited:
            raise RecalcError(f"document {original.id} is a credit note or was credited already")
        original.credited = True
        when = day(fact["date"])
        note = Document(
            id=fact["id"], kind=original.kind, is_credit_note=True, date=when, due=when, contact=original.contact,
            currency=original.currency, rate=original.rate,
            lines=[DocumentLine(line.sku, line.account, line.is_stock, -line.quantity, line.price, line.discount,
                                line.vat) for line in original.lines])
        entry = self.start_document(note)
        for line, original_line in zip(note.lines, original.lines):
            if not line.is_stock or line.quantity == 0:
                continue
            quantity = -line.quantity
            if note.kind == "sale":                    # goods come back at the cost at which that line left
                self.move_stock(when, line.sku, quantity, original_line.cost)
                entry.debit(STOCK, original_line.cost)
                entry.credit(COST_OF_GOODS, original_line.cost)
            else:                                      # goods leave at average; the rest is a price difference
                gain = -line.net_eur - self.take_out_at_average(when, line.sku, quantity)
                entry.debit(STOCK, gain)
                entry.credit(PRICE_DIFFERENCES, gain)
        self.post(entry)
        # Set-off: what the original still has open is settled on both documents. No entry.
        open_doc, open_eur = original.open_doc, original.open_eur
        self.settle(original, when, open_doc, open_eur)
        self.settle(note, when, -open_doc, -open_eur)

    def find_document(self, document_id):
        if document_id not in self.documents:
            raise RecalcError(f"unknown document {document_id!r}")
        return self.documents[document_id]

    def settle(self, document, when, amount_doc, amount_eur):
        document.open_doc -= amount_doc
        document.open_eur -= amount_eur
        if amount_eur != 0:
            self.open_item_changes.append((when, document.id, -amount_eur))

    # --- section 6: money --------------------------------------------------------------------------------------------
    def book_bank(self, fact):
        if self.bank_bookings.get(fact["id"]) is not None:
            raise RecalcError(f"bank line {fact['id']} is booked already and was not undone")
        amount = money(fact["amount"])
        entry = Entry(self.first_allowed_day(day(fact["date"])))
        entry.debit(BANK, amount)
        settlements, received = [], 0                  # received: total of the parts, plus is money in
        for part in fact["parts"]:
            document_id, account = part.get("document"), part.get("account")
            if (document_id is None) == (account is None):
                raise RecalcError("a bank part must name either a document or an account")
            if document_id is not None:
                received += self.add_document_part(entry, settlements, part)
            else:
                if amount == 0:
                    raise RecalcError("part on an account in a bank line of 0.00: direction unknown")
                received += self.add_account_part(entry, part, 1 if amount > 0 else -1)
        if received != amount:
            raise RecalcError(f"bank line {fact['id']}: parts add up to {cents_as_text(received)}, "
                              f"the bank line is {cents_as_text(amount)}")
        self.post(entry)
        self.bank_bookings[fact["id"]] = BankBooking(entry, settlements)

    def add_document_part(self, entry, settlements, part):
        """Returns what this part adds to the bank: plus is money in."""
        document = self.find_document(part["document"])
        paid, paid_doc = money(part["amount"]), money(part["amount_doc"])
        if paid < 0 or paid_doc <= 0:
            raise RecalcError("amounts of a part on a document must be positive")
        # A credit note has a negative total. An ordinary document can have one too and is then settled like a credit
        # note of the same kind. So the sign of the total decides, not the name of the document.
        sign = -1 if document.gross < 0 else 1
        if paid_doc > sign * document.open_doc:
            raise RecalcError(f"settling {cents_as_text(paid_doc)} on {document.id}, "
                              f"open is {cents_as_text(sign * document.open_doc)} {document.currency}")
        if paid_doc == sign * document.open_doc:       # this payment closes the document
            taken_off = sign * document.open_eur
        else:
            taken_off = round_half_away(Fraction(paid_doc * document.gross_eur, document.gross))
        self.settle(document, entry.date, sign * paid_doc, sign * taken_off)
        settlements.append((document, sign * paid_doc, sign * taken_off))

        ledger = RECEIVABLES if document.kind == "sale" else PAYABLES
        if (document.kind == "sale") == (sign > 0):    # money in
            entry.credit(ledger, taken_off)
            entry.debit(EXCHANGE, taken_off - paid)    # received less than taken off: loss
            return paid
        entry.debit(ledger, taken_off)                 # money out
        entry.debit(EXCHANGE, paid - taken_off)        # paid more than taken off: loss
        return -paid

    def add_account_part(self, entry, part, direction):
        """`direction` is +1 when the bank line is money in and -1 when it is money out."""
        account, code, received = part["account"], part.get("vat"), money(part["amount"]) * direction
        if code is None:
            entry.credit(account, received)
            return received
        situation = vat_situation(code)
        # Positive is the normal direction: money in for a sale, money out for a purchase. A refund is negative.
        amount = received if situation.side == "sale" else -received
        vat = 0
        if situation.vat_on_document:                  # the amount includes VAT
            vat = round_half_away(amount * situation.rate / (1 + situation.rate))
        net = amount - vat
        entry.add_turnover(code, net)
        if situation.side == "sale":
            entry.credit(account, net)
            if vat:
                entry.add_vat_due(code, vat)
        else:
            entry.debit(account, net)
            if vat:
                entry.add_input_vat(code, vat)
        if situation.reverse:
            entry.add_reverse_charge(code, round_half_away(net * situation.rate))
        return received

    def undo_bank(self, fact):
        booking = self.bank_bookings.get(fact["id"])
        if booking is None:
            raise RecalcError(f"bank line {fact['id']} is not booked, so it cannot be undone")
        mirror = booking.entry.mirror(self.first_allowed_day(booking.entry.date))
        self.post(mirror)
        for document, amount_doc, amount_eur in booking.settlements:     # open again by exactly the same amounts
            self.settle(document, mirror.date, -amount_doc, -amount_eur)
        self.bank_bookings[fact["id"]] = None

    # --- sections 5, 7 and 9: the other facts ------------------------------------------------------------------------
    def book_stock_count(self, fact):
        sku, when, difference = fact["sku"], day(fact["date"]), number(fact["difference"])
        if sku not in self.products or not self.products[sku]["stock"]:
            raise RecalcError(f"{sku!r} is not a stock product")
        item = self.stock[sku]
        if difference < 0:
            value = -self.take_out_at_average(when, sku, -difference)
        else:
            if fact.get("cost_price") is not None:
                value = round_half_away(difference * number(fact["cost_price"]) * 100)
            elif item.quantity > 0:
                value = round_half_away(difference * item.value / item.quantity)
            else:
                raise RecalcError(f"count difference of {sku}: no cost price and no stock to take an average from")
            self.move_stock(when, sku, difference, value)
        entry = Entry(when)
        entry.debit(STOCK, value)
        entry.credit(STOCK_ADJUSTMENTS, value)
        self.post(entry)

    def book_journal(self, fact):
        """Journal entry; the opening balance is booked in the same way."""
        entry = Entry(day(fact["date"]))
        for line in fact["lines"]:
            account, debit, credit = line["account"], money(line.get("debit")), money(line.get("credit"))
            code, kind = line.get("vat"), line.get("kind")
            if code is None and kind is None:
                entry.debit(account, debit)
                entry.credit(account, credit)
                continue
            if code is None or kind is None:
                raise RecalcError("a journal line must have both a VAT code and a kind, or neither")
            self.add_journal_vat_line(entry, account, code, kind, debit, credit)
        self.post(entry)

    @staticmethod
    def add_journal_vat_line(entry, account, code, kind, debit, credit):
        situation = vat_situation(code)
        if kind not in ("tax", "deduct", "base"):
            raise RecalcError(f"unknown kind {kind!r} on a journal line")
        if debit and credit:
            raise RecalcError("a journal line with a VAT code has both a debit and a credit")
        if kind == "base":                             # positive: credit for a sale, debit for a purchase
            entry.debit(account, debit - credit)
            entry.add_turnover(code, credit - debit if situation.side == "sale" else debit - credit)
            return
        if account not in VAT_ACCOUNTS:
            raise RecalcError(f"journal line of kind {kind} on account {account}: filing would never clear it")
        if kind == "tax":
            if situation.due_box is None:
                raise RecalcError(f"journal line of kind tax with {code}, which has no box for VAT due")
            entry.add_vat_due(code, credit - debit, account)
        else:
            entry.add_input_vat(code, debit - credit, account)

    def file_vat_return(self, fact):
        first, last = day(fact["from"]), day(fact["to"])
        if first.day != 1 or first.month % 3 != 1 or last != last_day_of_month(first.year, first.month + 2):
            raise RecalcError(f"{first} to {last} is not a calendar quarter")
        name = quarter_of(first)
        quarter = self.vat_quarters[name]
        filed = VatReturn(quarter)
        entry = Entry(last)
        for account in VAT_ACCOUNTS:                   # cleared, one line per account
            entry.credit(account, quarter.on_account[account])
        entry.credit(VAT_SETTLEMENT, filed.total * 100)
        rounding = -sum(amount for _, amount in entry.lines)
        # Every box is rounded in favour of the company, by less than one euro per box (5 boxes due and 5b).
        if not -600 < rounding <= 0:
            raise RecalcError(f"VAT return {name}: rounding difference {cents_as_text(rounding)} is impossible")
        entry.debit(ROUNDING, rounding)
        self.post(entry)
        self.closed_periods.append((first, last))
        self.filed[name] = (quarter, filed)

    def book(self, fact):
        handlers = {
            "opening": self.book_journal, "journal": self.book_journal, "document": self.book_document,
            "credit_note": self.book_credit_note, "bank": self.book_bank, "undo_bank": self.undo_bank,
            "stock_count": self.book_stock_count, "file_vat_return": self.file_vat_return}
        if fact.get("type") not in handlers:
            raise RecalcError(f"unknown type of fact {fact.get('type')!r}")
        handlers[fact["type"]](fact)


# ---------------------------------------------------------------------------------------------------------------------
# Sections 8 and 10: reports
# ---------------------------------------------------------------------------------------------------------------------
class Report:
    def __init__(self, books):
        self.books = books
        self.out = {}
        # A month is counted here as year x 12 + month - 1, so that the next month is always one more.
        months = range(books.first_day.year * 12 + books.first_day.month - 1,
                       books.last_day.year * 12 + books.last_day.month)
        self.months = [f"{n // 12:04d}-{n % 12 + 1:02d}" for n in months]
        ends = [last_day_of_month(n // 12, n % 12 + 1) for n in months if n % 3 == 2]
        self.quarter_ends = [end for end in ends if end <= books.last_day]

    def put(self, key, cents):
        self.out[key] = cents_as_text(cents)

    def build(self):
        self.report_documents()
        self.report_vat()
        self.report_days()
        self.report_ledger()
        self.report_stock()
        self.report_open_items()
        return self.out

    def report_documents(self):
        for document in self.books.documents.values():
            for name in ("net", "vat", "gross", "net_eur", "vat_eur", "gross_eur"):
                self.put(f"doc/{document.id}/{name}", getattr(document, name))

    def report_vat(self):
        for name, (exact, filed) in self.books.filed.items():
            for box in TURNOVER_BOXES:
                self.put(f"vat/{name}/{box}/turnover", filed.turnover[box] * 100)
                self.put(f"vat_exact/{name}/{box}/turnover", exact.turnover[box])
            for box in DUE_BOXES:
                self.put(f"vat/{name}/{box}/vat", filed.due[box] * 100)
                self.put(f"vat_exact/{name}/{box}/vat", exact.due[box])
            self.put(f"vat/{name}/5a/vat", filed.box_5a * 100)
            self.put(f"vat/{name}/5b/vat", filed.box_5b * 100)
            self.put(f"vat/{name}/total/vat", filed.total * 100)
            self.put(f"vat_exact/{name}/5b/vat", exact.input)
            for (vat_id, kind), amount in exact.icp.items():
                self.put(f"icp/{name}/{vat_id}/{kind}", amount)

    def report_days(self):
        """All debits per entry date, for every day that has entries."""
        for when, debits in self.books.day_debits.items():
            self.put(f"day/{when}/debit", debits)

    def report_ledger(self):
        """Trial balance, profit and loss and balance sheet, month by month."""
        books = self.books
        balances = defaultdict(int)                    # debits - credits since the beginning
        result_by_year = defaultdict(int)
        year_groups = defaultdict(lambda: defaultdict(int))
        for month in sorted(set(books.month_totals) | set(self.months)):
            year, groups = month[:4], defaultdict(int)
            for code, (debit, credit) in books.month_totals.get(month, {}).items():
                balances[code] += debit - credit
                account = books.accounts[code]
                if account["type"] not in BALANCE_TYPES:
                    sign = -1 if books.is_revenue(code) else 1
                    groups[account["group"]] += sign * (debit - credit)
                    groups["net_result"] += credit - debit
                    result_by_year[year] += credit - debit
            if month not in self.months:
                continue                               # outside first_day - last_day: counted, not reported
            self.report_trial_balance(month, balances)
            for group, amount in groups.items():
                self.put(f"pl/{month}/{group}", amount)
                year_groups[year][group] += amount
            end = last_day_of_month(int(year), int(month[5:]))
            if end in self.quarter_ends:
                self.report_balance_sheet(end, balances, result_by_year)
        for year, groups in year_groups.items():
            for group, amount in groups.items():
                self.put(f"pl/{year}/{group}", amount)

    def report_trial_balance(self, month, balances):
        if sum(balances.values()) != 0:
            raise RecalcError(f"check failed: the trial balance of {month} is not zero")
        totals = self.books.month_totals.get(month, {})
        for code in sorted(balances):
            debit, credit = totals.get(code, (0, 0))
            self.put(f"tb/{month}/{code}/debit", debit)
            self.put(f"tb/{month}/{code}/credit", credit)
            self.put(f"tb/{month}/{code}/closing", balances[code])

    def report_balance_sheet(self, end, balances, result_by_year):
        accounts = self.books.accounts
        this_year = f"{end.year:04d}"
        earlier_results = sum(result for year, result in result_by_year.items() if year < this_year)
        totals = {"asset": 0, "liability": 0, "equity": 0}
        for code in sorted(set(balances) | {RETAINED_EARNINGS}):
            kind = accounts[code]["type"]
            if kind not in totals:
                continue
            amount = balances[code] if kind == "asset" else -balances[code]
            if code == RETAINED_EARNINGS:
                amount += earlier_results
            totals[kind] += amount
            self.put(f"bs/{end}/account/{code}", amount)
        year_result = result_by_year[this_year]
        equity = totals["equity"] + year_result
        if totals["asset"] != totals["liability"] + equity:
            raise RecalcError(f"check failed: balance sheet {end}: assets are not liabilities + equity")
        self.put(f"bs/{end}/assets", totals["asset"])
        self.put(f"bs/{end}/liabilities", totals["liability"])
        self.put(f"bs/{end}/equity", equity)
        self.put(f"bs/{end}/year_result", year_result)

    def report_stock(self):
        moves = self.books.stock_moves
        stock = defaultdict(lambda: [Fraction(0), 0])
        waiting = sorted(moves)
        for end in self.quarter_ends:
            while waiting and waiting[0] <= month_of(end):
                for sku, (quantity, value) in moves[waiting.pop(0)].items():
                    stock[sku][0] += quantity
                    stock[sku][1] += value
            for sku, (quantity, value) in stock.items():
                self.out[f"stock/{end}/{sku}/quantity"] = quantity_as_text(quantity)
                self.put(f"stock/{end}/{sku}/value", value)
            check_equal(f"stock value and account {STOCK} at {end}", sum(value for _, value in stock.values()),
                        ledger_balance(self.books, STOCK, month_of(end)))

    def report_open_items(self):
        """A document counts from its own date, a settlement from its own date, whichever comes first."""
        books = self.books
        changes = sorted(books.open_item_changes, key=lambda change: change[0])
        open_eur, position = defaultdict(int), 0
        for end in self.quarter_ends:
            while position < len(changes) and changes[position][0] <= end:
                _, document_id, amount = changes[position]
                position += 1
                open_eur[document_id] += amount
                if open_eur[document_id] == 0:
                    del open_eur[document_id]
            totals, side_total = defaultdict(int), {"sale": 0, "purchase": 0}
            for document_id, amount in open_eur.items():
                document = books.documents[document_id]
                side = "receivable" if document.kind == "sale" else "payable"
                age = age_group((end - document.due).days)
                totals[f"open/{side}/{end}/{document.contact}/{age}"] += amount
                totals[f"open/{side}/{end}/{document.contact}/total"] += amount
                side_total[document.kind] += amount
            for key, amount in totals.items():
                self.put(key, amount)
            check_open_items(books, side_total, month_of(end), f"at {end}")


def age_group(days_late):
    if days_late <= 0:
        return "not_due"
    for limit, name in ((30, "1-30"), (60, "31-60"), (90, "61-90")):
        if days_late <= limit:
            return name
    return "90+"


# ---------------------------------------------------------------------------------------------------------------------
# Checks at the end
# ---------------------------------------------------------------------------------------------------------------------
def ledger_balance(books, account, up_to_month="9999-12"):
    total = 0
    for month, totals in books.month_totals.items():
        if month <= up_to_month and account in totals:
            total += totals[account][0] - totals[account][1]
    return total


def check_equal(what, calculated, ledger):
    if calculated != ledger:
        raise RecalcError(f"check failed: {what}: {cents_as_text(calculated)} against {cents_as_text(ledger)} in the "
                          "ledger. (An opening or journal line directly on 1300, 1600 or 3000 also causes this.)")


def check_open_items(books, side_total, up_to_month, when):
    check_equal(f"open receivables and account {RECEIVABLES} {when}", side_total["sale"],
                ledger_balance(books, RECEIVABLES, up_to_month))
    check_equal(f"open payables and account {PAYABLES} {when}", side_total["purchase"],
                -ledger_balance(books, PAYABLES, up_to_month))


def check_end(books):
    """Over everything that was booked, also after last_day."""
    balances = {code: ledger_balance(books, code) for code in books.accounts}
    if sum(balances.values()) != 0:
        raise RecalcError("check failed: the trial balance is not zero")
    by_type = defaultdict(int)
    for code, balance in balances.items():
        kind = books.accounts[code]["type"]
        by_type[kind if kind in BALANCE_TYPES else "result"] += balance
    if by_type["asset"] != -by_type["liability"] - by_type["equity"] - by_type["result"]:
        raise RecalcError("check failed: assets are not liabilities + equity")
    side_total = {"sale": 0, "purchase": 0}
    for document in books.documents.values():
        side_total[document.kind] += document.open_eur
        if document.open_doc == 0 and document.open_eur != 0:
            raise RecalcError(f"check failed: document {document.id} is closed but has EUR open")
    check_open_items(books, side_total, "9999-12", "at the end")
    check_equal(f"stock value and account {STOCK} at the end", sum(item.value for item in books.stock.values()),
                ledger_balance(books, STOCK))


# ---------------------------------------------------------------------------------------------------------------------
# Reading and writing
# ---------------------------------------------------------------------------------------------------------------------
def refuse_float(text):
    raise RecalcError(f"number {text} is not written as text")


def recalculate(folder):
    """Book all facts in the order of the file and return (results, books)."""
    folder = Path(folder)
    books = Books(json.loads((folder / "master.json").read_text(encoding="utf-8")))
    with open(folder / "facts.jsonl", encoding="utf-8") as facts:
        for line_number, text in enumerate(facts, start=1):
            if not text.strip():
                continue
            try:
                books.book(json.loads(text, parse_float=refuse_float))
            except RecalcError as error:
                raise RecalcError(f"facts.jsonl line {line_number}: {error}") from None
            except (KeyError, TypeError, ValueError) as error:
                raise RecalcError(f"facts.jsonl line {line_number}: unreadable fact: {error!r}") from error
    check_end(books)
    return Report(books).build(), books


def main(arguments):
    if len(arguments) != 1:
        print("Usage: python recalc.py <folder>", file=sys.stderr)
        return 2
    target = Path(arguments[0]) / "python.json"
    target.unlink(missing_ok=True)                     # never leave an old result behind after a stop
    try:
        results, books = recalculate(arguments[0])
    except RecalcError as error:
        print(f"STOPPED: {error}", file=sys.stderr)
        return 1
    for warning in books.warnings:
        print(f"warning: {warning}", file=sys.stderr)
    with open(target, "w", encoding="utf-8", newline="\n") as output:
        json.dump(results, output, ensure_ascii=False, indent=0, sort_keys=True)
    print(f"{len(books.documents)} documents booked, {len(results)} results written to {target}; all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
