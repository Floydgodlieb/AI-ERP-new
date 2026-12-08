"""Bulk test, step 3: compare Helder's figures with the second calculation, to the cent.

Usage: python compare.py <folder>     reads helder.json and python.json, writes summary.json
"""
import collections
import json
import pathlib
import sys
from decimal import Decimal

NAMES = {
    "doc": "Invoices, bills and credit notes", "tb": "Trial balance per month", "day": "Total booked per day", "pl": "Profit and loss", "bs": "Balance sheet per quarter",
    "stock": "Stock per product and quarter", "vat": "VAT returns as filed", "vat_exact": "VAT returns before rounding",
    "icp": "EU sales lists", "open": "Open items by age and contact",
}

folder = pathlib.Path(sys.argv[1])
helder, python = (json.loads((folder / name).read_text(encoding="utf-8")) for name in ("helder.json", "python.json"))

compared, different, not_zero = collections.Counter(), collections.Counter(), collections.Counter()
examples = collections.defaultdict(list)
for key in sorted(helder.keys() | python.keys()):
    part = key.split("/")[0]
    if part not in NAMES:
        sys.exit(f"unknown figure: {key}")
    ours, theirs = Decimal(helder.get(key, "0")), Decimal(python.get(key, "0"))
    compared[part] += 1
    not_zero[part] += bool(ours or theirs)
    if ours != theirs:
        different[part] += 1
        if len(examples[part]) < 5:
            examples[part].append(f"{key}: Helder {ours}, second calculation {theirs}")

print(f"{'':36}{'compared':>10}{'not zero':>10}{'different':>11}")
for part, name in NAMES.items():
    print(f"{name:36}{compared[part]:>10,}{not_zero[part]:>10,}{different[part]:>11,}")
    for line in examples[part]:
        print("    " + line)
print(f"{'Total':36}{sum(compared.values()):>10,}{sum(not_zero.values()):>10,}{sum(different.values()):>11,}")
(folder / "summary.json").write_text(json.dumps(
    [{"part": NAMES[p], "compared": compared[p], "not_zero": not_zero[p], "different": different[p]} for p in NAMES], indent=1), encoding="utf-8")
missing = [name for part, name in NAMES.items() if not not_zero[part]]
if missing:
    print("NOTHING TO COMPARE in: " + ", ".join(missing))
sys.exit(1 if sum(different.values()) or missing else 0)
