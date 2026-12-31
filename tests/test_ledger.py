import random
import unittest

from kassa.ledger import Ledger


def with_balances(**balances):
    """Касса, где у людей ровно такие балансы (в сумме ноль)."""
    ledger = Ledger()
    for name, value in balances.items():
        ledger.add_person(name)
        if value > 0:
            ledger.add_expense(name, value, "x", ["bank"])
        elif value < 0:
            ledger.add_expense("bank", -value, "x", [name])
    return ledger


class LedgerTest(unittest.TestCase):
    def test_two_people(self):
        ledger = Ledger()
        ledger.add_person("Саша")
        ledger.add_person("Фаррух")
        ledger.add_expense("Саша", 100, "такси")
        self.assertEqual(ledger.settle(), [("Фаррух", "Саша", 50.0)])

    def test_first_payer_is_not_charged_alone(self):
        ledger = Ledger()
        ledger.add_expense("Фаррух", 300, "бензин")
        ledger.add_expense("Саша", 300, "еда")
        self.assertEqual(ledger.balances(), {"Фаррух": 0, "Саша": 0})
        self.assertEqual(ledger.settle(), [])

    def test_explicit_among_is_not_widened(self):
        ledger = Ledger()
        ledger.add_expense("А", 100, "x", ["А", "Б"])
        ledger.add_person("В")
        self.assertEqual(ledger.balances(), {"А": 50, "Б": -50, "В": 0})

    def test_kopecks_add_up(self):
        for amount in ("100", "0,01", "-84,35", "1 184,35"):
            ledger = Ledger(["А", "Б", "В"])
            ledger.add_expense("А", amount, "x")
            self.assertEqual(sum(ledger._balances_cents().values()), 0)

    def test_extra_kopecks_are_spread(self):
        ledger = Ledger(["А", "Б", "В"])
        for _ in range(30):
            ledger.add_expense("А", 100, "x")
        self.assertEqual(ledger.balances(), {"А": 2000, "Б": -1000, "В": -1000})

    def test_remove_uses_id(self):
        ledger = Ledger()
        for what in ("раз", "два", "три"):
            ledger.add_expense("А", 1, what)
        ledger.remove_expense(1)
        ledger.remove_expense(2)
        self.assertEqual([e["what"] for e in ledger.expenses], ["три"])
        self.assertEqual(ledger.add_expense("А", 1, "четыре")["id"], 4)
        for missing in (0, 1, 99):
            with self.assertRaises(ValueError):
                ledger.remove_expense(missing)

    def test_bad_amount_changes_nothing(self):
        for amount in ("abc", "nan", "inf", ""):
            ledger = Ledger()
            with self.assertRaises(ValueError):
                ledger.add_expense("А", amount, "x")
            self.assertEqual((ledger.people, ledger.expenses), ([], []))

    def test_settle_finds_independent_groups(self):
        # жадно «большой — большому» тут выходит 5 переводов, а хватает 4
        ledger = with_balances(а=6, б=5, в=-3, г=-3, д=-4, е=-1)
        self.assertEqual(len(ledger.settle()), 4)

    def test_settle_clears_everyone(self):
        rnd = random.Random(1)
        for n in (2, 3, 6, 9, 20):  # 20 — больше предела точного перебора
            people = [f"p{i}" for i in range(n)]
            ledger = Ledger(list(people))
            for _ in range(30):
                ledger.add_expense(rnd.choice(people), rnd.randint(1, 99999) / 100, "x",
                                   rnd.sample(people, rnd.randint(1, n)))
            transfers = ledger.settle()
            self.assertLess(len(transfers), n)
            for debtor, creditor, value in transfers:
                self.assertGreater(value, 0)
                ledger.add_expense(debtor, value, "перевод", [creditor])
            self.assertEqual(set(ledger.balances().values()), {0})
