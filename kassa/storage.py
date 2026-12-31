import json
import os

from .ledger import Ledger


def load(path):
    if not os.path.exists(path):
        return Ledger()
    with open(path) as f:
        data = json.load(f)
    _fix_duplicate_ids(data["expenses"])
    return Ledger(data["people"], data["expenses"], data.get("imported"))


def _fix_duplicate_ids(expenses):
    """Старая версия после удаления могла выдать один номер двум расходам."""
    seen = set()
    top = max((e["id"] for e in expenses), default=0)
    for e in expenses:
        if e["id"] in seen:
            top += 1
            e["id"] = top
        seen.add(e["id"])


def save(path, ledger):
    with open(path, "w") as f:
        json.dump({
            "people": ledger.people,
            "expenses": ledger.expenses,
            "imported": ledger.imported,
        }, f)
