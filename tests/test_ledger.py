import unittest

from kassa.ledger import Ledger


class LedgerTest(unittest.TestCase):
    def test_two_people(self):
        ledger = Ledger()
        ledger.add_person("Саша")
        ledger.add_person("Фаррух")
        ledger.add_expense("Саша", 100, "такси")
        self.assertEqual(ledger.settle(), [("Фаррух", "Саша", 50.0)])
