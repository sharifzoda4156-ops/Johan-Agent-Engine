import json
import tempfile
import unittest
from pathlib import Path

from stockaudit import audit


class AuditV1Test(unittest.TestCase):
    """Старый формат: после перехода на v2 этот тест нужно заменить."""

    def test_receipts(self):
        with tempfile.TemporaryDirectory() as directory:
            event = {"seq": 1, "at": "2026-01-05T10:00:00.000Z", "type": "receive", "warehouse": "main",
                     "lines": [{"sku": "tea", "lot": "L1", "qty": 10, "price": 2.5}]}
            Path(directory, "journal.jsonl").write_text(json.dumps(event) + "\n")
            self.assertEqual(audit(directory)["lots"],
                             [{"warehouse": "main", "sku": "tea", "lot": "L1", "received": 10, "cost": 2500}])


if __name__ == "__main__":
    unittest.main()
