import json
import os

from .ledger import Ledger


def load(path):
    if not os.path.exists(path):
        return Ledger()
    with open(path) as f:
        data = json.load(f)
    return Ledger(data["people"], data["expenses"])


def save(path, ledger):
    with open(path, "w") as f:
        json.dump({"people": ledger.people, "expenses": ledger.expenses}, f)
