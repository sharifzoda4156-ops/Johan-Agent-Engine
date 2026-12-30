import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from gridcheck.check import check


def cell(input_text, typ, value):
    return {"input": input_text, "type": typ, "value": value}


class CheckTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.file = Path(directory.name) / "book.json"

    def write(self, cells, names=None):
        book = {"v": 2, "sheets": [{"name": "Лист", "cells": cells}], "names": names or {}, "history": "ignored"}
        self.file.write_text(json.dumps(book, ensure_ascii=False), encoding="utf-8")

    def test_only_the_corrupt_saved_value_mismatches(self):
        self.write({"A1": cell("0.1", "number", "0.5"), "A2": cell("=A1+0.2", "number", "0.3")})
        response = subprocess.run([sys.executable, "-m", "gridcheck", self.file], capture_output=True, check=False)
        self.assertEqual(response.returncode, 1)
        self.assertEqual(response.stdout.decode("utf-8"),
                         '{"cells":2,"formulas":1,"mismatches":[{"at":"A1","expected":{"type":"number","value":"0.1"},'
                         '"sheet":"Лист","stored":{"type":"number","value":"0.5"}}],"ok":false}\n')

    def test_cycles_and_sparse_ranges(self):
        self.write({
            "A1": cell("=IF(FALSE,A2,3)", "error", "#CYCLE!"),
            "A2": cell("=IFERROR(ONE,4)", "error", "#CYCLE!"),
            "B1": cell("=IFERROR(A1,8)", "number", "8"),
            "B2": cell("=SUMIF(D1:D100000,\">=2\",E1:E100000)", "number", "5"),
            "B3": cell("=MATCH(3,D1:D100000)", "number", "100000"),
            "B4": cell("=INDEX(D1:E100000,100000,2)", "number", "5"),
            "D100000": cell("3", "number", "3"),
            "E100000": cell("5", "number", "5"),
        }, {"ONE": "Лист!$A$1"})
        self.assertEqual(check(self.file), ({"cells": 8, "formulas": 6, "ok": True}, 0))

    def test_bad_files(self):
        result = ({"error": "BAD_FILE"}, 2)
        self.assertEqual(check(self.file), result)
        for data in ("?", '{"version":1}', '{"v":2,"sheets":[{"name":"S","cells":[]}],"names":{}}'):
            self.file.write_text(data, encoding="utf-8")
            self.assertEqual(check(self.file), result)
        self.write({"A1": cell("=SUM(AAA1)", "number", "0")})
        self.assertEqual(check(self.file), result)

    def test_long_formulas_and_deep_dependencies(self):
        count = 50000
        cells = {"A1": cell("=" + "+".join(["1"] * 4000), "number", "4000")}
        for i in range(2, count + 1):
            cells[f"A{i}"] = cell(f"=A{i-1}+1", "number", str(i + 3999))
        self.write(cells)
        self.assertEqual(check(self.file), ({"cells": count, "formulas": count, "ok": True}, 0))
