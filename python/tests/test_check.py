import json
import os
import subprocess
import sys
import tempfile
import unittest

from gridcheck.check import check

ROOT = os.path.join(os.path.dirname(__file__), "..")


def cell(entered, kind, value):
    return {"input": entered, "type": kind, "value": value}


def book(cells, names=None):
    return {"v": 2, "rev": 1, "names": names or {}, "history": "не читается",
            "sheets": [{"name": "Sheet1", "cells": cells}]}


class CheckTest(unittest.TestCase):
    def run_check(self, content):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            with open(path, "w", encoding="utf-8") as f:
                f.write(content if isinstance(content, str) else json.dumps(content))
            done = subprocess.run([sys.executable, "-m", "gridcheck", path], cwd=ROOT, capture_output=True)
            self.assertEqual(os.listdir(d), ["book.json"])
            return done.returncode, done.stdout.decode()

    def test_ok(self):
        code, out = self.run_check(book({
            "A1": cell("0.1", "number", "0.1"),
            "A2": cell("=A1+0.2", "number", "0.3"),
            "A3": cell('=SUMIF(all,">0.2")', "error", "#CYCLE!"),
        }, {"all": "Sheet1!$A$1:$A$3"}))
        self.assertEqual((code, out), (0, '{"cells":3,"formulas":2,"ok":true}\n'))

    def test_one_mismatch_per_wrong_cell(self):
        code, out = self.run_check(book({
            "A1": cell("2", "number", "3"),
            "B1": cell("=A1*2", "number", "4"),
            "A2": cell("=B1&\"я\"", "text", "4я"),
        }))
        self.assertEqual(code, 1)
        self.assertEqual(out, '{"cells":3,"formulas":2,"mismatches":[{"at":"A1","expected":{"type":"number",'
                         '"value":"2"},"sheet":"Sheet1","stored":{"type":"number","value":"3"}}],"ok":false}\n')

    def test_long_chain_and_long_formula(self):
        cells = {"A1": cell("1", "number", "1")}
        for i in range(2, 50001):
            cells[f"A{i}"] = cell(f"=A{i - 1}+1", "number", str(i))
        cells["B1"] = cell("=1" + "+1" * 4095, "number", "4096")
        self.assertEqual(self.run_check(book(cells))[0], 0)

    def test_bad_file(self):
        for content in ("{", '{"v":1}', book({"A1": cell("=1+", "number", "1")})):
            self.assertEqual(self.run_check(content), (2, '{"error":"BAD_FILE"}\n'))
        self.assertEqual(check("/нет/такого")[1], 2)


if __name__ == "__main__":
    unittest.main()
