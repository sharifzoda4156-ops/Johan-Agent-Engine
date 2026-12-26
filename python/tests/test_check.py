import json
import os
import subprocess
import sys
import tempfile
import unittest

from gridcheck.check import check


def check_dict(path):
    return json.loads(check(path))

PY_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def canon(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def book(cells, names=None, rev=0, history=None):
    return {
        "v": 2,
        "rev": rev,
        "names": names or {},
        "history": history or {"revs": [{} for _ in range(rev)], "undo": [], "redo": [], "sheetIds": [], "ids": []},
        "sheets": [{"name": "Sheet1", "cells": cells}],
    }


def cell(inp, typ, val):
    return {"input": inp, "type": typ, "value": val}


class CheckTest(unittest.TestCase):
    def write(self, data):
        d = tempfile.mkdtemp()
        path = os.path.join(d, "book.json")
        with open(path, "w", encoding="utf-8") as f:
            if isinstance(data, str):
                f.write(data)
            else:
                f.write(canon(data) + "\n")
        return path

    def run_cli(self, path):
        return subprocess.run(
            [sys.executable, "-m", "gridcheck", path],
            cwd=PY_DIR,
            capture_output=True,
            text=True,
        )

    def test_ok_counts_and_output(self):
        data = book({
            "A1": cell("1", "number", "1"),
            "A2": cell("=A1+2", "number", "3"),
            "A3": cell("=SUM(A1:A2)", "number", "4"),
        })
        path = self.write(data)
        self.assertEqual(check_dict(path), {"cells": 3, "formulas": 2, "ok": True})
        r = self.run_cli(path)
        self.assertEqual(r.returncode, 0)
        self.assertEqual(r.stdout, '{"cells":3,"formulas":2,"ok":true}\n')
        self.assertEqual(r.stderr, "")

    def test_mismatch_one_stored_formula(self):
        data = book({
            "A1": cell("1", "number", "1"),
            "A2": cell("=A1+2", "number", "999"),
            "A3": cell("=A2*10", "number", "30"),
        })
        path = self.write(data)
        r = self.run_cli(path)
        self.assertEqual(r.returncode, 1)
        out = json.loads(r.stdout)
        self.assertFalse(out["ok"])
        self.assertEqual(out["cells"], 3)
        self.assertEqual(out["formulas"], 2)
        self.assertEqual(out["mismatches"], [
            {
                "at": "A2",
                "expected": {"type": "number", "value": "3"},
                "sheet": "Sheet1",
                "stored": {"type": "number", "value": "999"},
            }
        ])
        self.assertEqual(
            r.stdout,
            '{"cells":3,"formulas":2,"mismatches":[{"at":"A2","expected":{"type":"number","value":"3"},"sheet":"Sheet1","stored":{"type":"number","value":"999"}}],"ok":false}\n',
        )

    def test_mismatch_one_stored_literal_uses_input(self):
        data = book({
            "A1": cell("1", "number", "999"),
            "A2": cell("=A1+2", "number", "3"),
        })
        path = self.write(data)
        out = check_dict(path)
        self.assertFalse(out["ok"])
        self.assertEqual(len(out["mismatches"]), 1)
        self.assertEqual(out["mismatches"][0]["at"], "A1")
        self.assertEqual(out["mismatches"][0]["expected"], {"type": "number", "value": "1"})
        self.assertEqual(out["mismatches"][0]["stored"], {"type": "number", "value": "999"})

    def test_order_sheets_and_rows(self):
        data = {
            "v": 2,
            "rev": 0,
            "names": {},
            "history": {"revs": [], "undo": [], "redo": []},
            "sheets": [
                {"name": "First", "cells": {
                    "A2": cell("=1+1", "number", "9"),
                    "A10": cell("=1+1", "number", "9"),
                    "B1": cell("=1+1", "number", "9"),
                }},
                {"name": "Second", "cells": {"A1": cell("=1+1", "number", "9")}},
            ],
        }
        out = check_dict(self.write(data))
        self.assertEqual(
            [(m["sheet"], m["at"]) for m in out["mismatches"]],
            [("First", "B1"), ("First", "A2"), ("First", "A10"), ("Second", "A1")],
        )

    def test_bad_file(self):
        self.assertEqual(check_dict(os.path.join(tempfile.mkdtemp(), "missing.json")), {"error": "BAD_FILE"})
        self.assertEqual(check_dict(self.write("{not json")), {"error": "BAD_FILE"})
        self.assertEqual(check_dict(self.write({"version": 1, "sheets": []})), {"error": "BAD_FILE"})
        self.assertEqual(check_dict(self.write({"v": 1, "sheets": []})), {"error": "BAD_FILE"})
        bad_formula = book({"A1": cell("=1+", "error", "#VALUE!")})
        r = self.run_cli(self.write(bad_formula))
        self.assertEqual(r.returncode, 2)
        self.assertEqual(r.stdout, '{"error":"BAD_FILE"}\n')

    def test_left_to_right_binary_and_long_criterion_digits(self):
        longnum = "9" * 5001
        data = book({
            "A1": cell('=1+"x"+1/0', "error", "#VALUE!"),
            "A2": cell('="x"+1/0', "error", "#DIV/0!"),
            "B1": cell("'" + longnum, "text", longnum),
            "B2": cell("10", "number", "10"),
            "C1": cell(f'=SUMIF(B1,"={longnum}",B2)', "number", "0"),
        })
        path = self.write(data)
        r = self.run_cli(path)
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertTrue(json.loads(r.stdout)["ok"])

    def test_long_chain_and_long_formula(self):
        cells = {"A1": cell("1", "number", "1")}
        for i in range(2, 1501):
            cells[f"A{i}"] = cell(f"=A{i-1}+1", "number", str(i))
        cells["B1"] = cell("=1" + "+1" * 4000, "number", "4001")
        path = self.write(book(cells))
        r = self.run_cli(path)
        self.assertEqual(r.returncode, 0, r.stdout)
        out = json.loads(r.stdout)
        self.assertEqual(out["ok"], True)
        self.assertEqual(out["cells"], 1501)
        self.assertEqual(out["formulas"], 1500)

    def test_functions_cycles_names(self):
        data = book(
            {
                "A1": cell("=A2+1", "error", "#CYCLE!"),
                "A2": cell("=A1+1", "error", "#CYCLE!"),
                "A3": cell("=IFERROR(A1,42)", "number", "42"),
                "B1": cell("1", "number", "1"),
                "B2": cell("=COUNT(A1:A2,B1)", "number", "1"),
                "B3": cell("=MATCH(1,B1:B2)", "number", "1"),
                "B4": cell('=SUMIF(A1:B1,">0")', "number", "1"),
                "B5": cell("=INDEX(B1:B2,1)", "number", "1"),
                "C1": cell("=SUM(R)", "number", "1"),
            },
            names={"R": "Sheet1!$B$1:$B$1"},
        )
        path = self.write(data)
        r = self.run_cli(path)
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertTrue(json.loads(r.stdout)["ok"])


if __name__ == "__main__":
    unittest.main()
