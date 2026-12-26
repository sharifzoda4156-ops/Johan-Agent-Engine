import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

from gridcheck.check import check

PYTHON_DIR = Path(__file__).resolve().parents[1]


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def cell(inp, typ, value):
    return {"input": inp, "type": typ, "value": value}


def write_doc(path, doc):
    with open(path, "w", encoding="utf-8") as f:
        f.write(canonical(doc) + "\n")


def write_v2(path, sheets, names=None, rev=0, history=None):
    write_doc(path, {
        "v": 2,
        "rev": rev,
        "sheets": sheets,
        "names": names or {},
        "history": history if history is not None else {},
    })


def sheet(name, cells):
    return {"name": name, "cells": cells}


def run_cli(path):
    return subprocess.run(
        [sys.executable, "-m", "gridcheck", str(path)],
        cwd=PACKAGE_DIR,
        capture_output=True,
        text=True,
        timeout=40,
    )


PACKAGE_DIR = str(PYTHON_DIR)


class GridcheckV2Test(unittest.TestCase):
    def test_ok_counts_and_canonical_output(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            sheets = [sheet("Sheet1", {
                "A1": cell("2", "number", "2"),
                "A2": cell("=A1+1", "number", "3"),
                "B1": cell("Привет", "text", "Привет"),
            })]
            write_v2(path, sheets)
            expected = canonical({"cells": 3, "formulas": 1, "ok": True})
            res = run_cli(path)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(res.stdout, expected + "\n")
            self.assertEqual(check(path).rstrip("\n"), expected)

    def test_mismatch_one_cell_dependents_use_correct_values(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            write_v2(path, [sheet("Sheet1", {
                "A1": cell("2", "number", "5"),
                "B1": cell("=A1+1", "number", "3"),
            })])
            expected = canonical({
                "cells": 2,
                "formulas": 1,
                "mismatches": [{
                    "at": "A1",
                    "expected": {"type": "number", "value": "2"},
                    "sheet": "Sheet1",
                    "stored": {"type": "number", "value": "5"},
                }],
                "ok": False,
            })
            res = run_cli(path)
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertEqual(res.stdout, expected + "\n")
            self.assertEqual(check(path).rstrip("\n"), expected)

    def test_mismatch_formula_stored_value(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            write_v2(path, [sheet("Sheet1", {
                "A1": cell("2", "number", "2"),
                "B1": cell("=A1+1", "number", "99"),
            })])
            expected = canonical({
                "cells": 2,
                "formulas": 1,
                "mismatches": [{
                    "at": "B1",
                    "expected": {"type": "number", "value": "3"},
                    "sheet": "Sheet1",
                    "stored": {"type": "number", "value": "99"},
                }],
                "ok": False,
            })
            res = run_cli(path)
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertEqual(res.stdout, expected + "\n")

    def test_mismatch_order_and_non_ascii(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            write_v2(path, [
                sheet("Sheet1", {
                    "B1": cell("1", "number", "9"),
                    "A2": cell("2", "number", "8"),
                }),
                sheet("Мой", {
                    "A1": cell("да", "text", "нет"),
                }),
            ])
            expected = canonical({
                "cells": 3,
                "formulas": 0,
                "mismatches": [
                    {
                        "at": "B1",
                        "expected": {"type": "number", "value": "1"},
                        "sheet": "Sheet1",
                        "stored": {"type": "number", "value": "9"},
                    },
                    {
                        "at": "A2",
                        "expected": {"type": "number", "value": "2"},
                        "sheet": "Sheet1",
                        "stored": {"type": "number", "value": "8"},
                    },
                    {
                        "at": "A1",
                        "expected": {"type": "text", "value": "да"},
                        "sheet": "Мой",
                        "stored": {"type": "text", "value": "нет"},
                    },
                ],
                "ok": False,
            })
            res = run_cli(path)
            self.assertEqual(res.returncode, 1, res.stdout + res.stderr)
            self.assertEqual(res.stdout, expected + "\n")
            self.assertIn("Мой", res.stdout)
            self.assertNotIn("\\u", res.stdout)

    def test_bad_file_cases_exit_2(self):
        with tempfile.TemporaryDirectory() as d:
            missing = os.path.join(d, "missing.json")
            res = run_cli(missing)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            not_json = os.path.join(d, "not.json")
            with open(not_json, "w", encoding="utf-8") as f:
                f.write("{")
            res = run_cli(not_json)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            v1 = os.path.join(d, "v1.json")
            write_doc(v1, {"version": 1, "sheets": [], "names": {}})
            res = run_cli(v1)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            v3 = os.path.join(d, "v3.json")
            write_doc(v3, {"v": 3, "rev": 0, "sheets": [], "names": {}, "history": []})
            res = run_cli(v3)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            bad_formula = os.path.join(d, "badf.json")
            write_v2(bad_formula, [sheet("Sheet1", {
                "A1": cell("=1+", "error", "#VALUE!"),
            })])
            res = run_cli(bad_formula)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            bad_addr = os.path.join(d, "bada.json")
            write_v2(bad_addr, [sheet("Sheet1", {
                "A1": cell("=AAA1", "error", "#REF!"),
            })])
            res = run_cli(bad_addr)
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

    def test_check_writes_nothing_to_disk(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            write_v2(path, [sheet("Sheet1", {
                "A1": cell("2", "number", "2"),
                "A2": cell("=A1+1", "number", "3"),
            })])
            before_names = sorted(os.listdir(d))
            before_bytes = Path(path).read_bytes()
            before_mtime = os.stat(path).st_mtime_ns
            res = run_cli(path)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(sorted(os.listdir(d)), before_names)
            self.assertEqual(Path(path).read_bytes(), before_bytes)
            self.assertEqual(os.stat(path).st_mtime_ns, before_mtime)

    def test_formula_semantics(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            s1 = {
                "A1": cell("2", "number", "2"),
                "A2": cell("3", "number", "3"),
                "A3": cell("текст", "text", "текст"),
                "A4": cell("TRUE", "bool", True),
                "A5": cell("=A1+A2*2", "number", "8"),
                "A6": cell("=(1/3)*3", "number", "0.999999999999"),
                "A7": cell("=0.1+0.2", "number", "0.3"),
                "A8": cell("=ROUND(1.005,2)", "number", "1.01"),
                "A9": cell("=ROUND(-1.005,2)", "number", "-1.01"),
                "A10": cell('="a"&1&TRUE', "text", "a1TRUE"),
                "A11": cell('=1="1"', "bool", False),
                "A12": cell('=1<"a"', "bool", True),
                "A13": cell("=SUM(A1:A4)", "number", "5"),
                "A14": cell("=COUNT(A1:A4,10)", "number", "3"),
                "A15": cell("=AVERAGE(A3:A4)", "error", "#DIV/0!"),
                "A16": cell("=IF(TRUE,1,1/0)", "number", "1"),
                "A17": cell("=IFERROR(1/0,7)", "number", "7"),
                "A18": cell('=LEN("😀")', "number", "1"),
                "A19": cell('=SUMIF(A1:A3,">2",A1:A3)', "number", "3"),
                "A20": cell("=MATCH(3,A1:A2)", "number", "2"),
                "A21": cell("=INDEX(A1:A2,2)", "number", "3"),
                "A22": cell('="a""b"', "text", 'a"b'),
                "A23": cell("=Z99=0", "bool", True),
                "A24": cell("=1/0", "error", "#DIV/0!"),
                "A25": cell("=999999999999999999+1", "error", "#NUM!"),
                "A26": cell("=Нет!A1", "error", "#REF!"),
                "A27": cell("=nope", "error", "#NAME?"),
                "A28": cell("=IF(TRUE,1,A28)", "error", "#CYCLE!"),
            }
            s2 = {
                "A1": cell("5", "number", "5"),
                "B1": cell("=RATE*2", "number", "10"),
                "B2": cell("=Sheet1!A1+Sheet2!A1", "number", "7"),
            }
            s3 = {
                "A1": cell("=B1", "error", "#CYCLE!"),
                "B1": cell("=A1", "error", "#CYCLE!"),
            }
            sheets = [sheet("Sheet1", s1), sheet("Sheet2", s2), sheet("Sheet3", s3)]
            write_v2(path, sheets, names={"RATE": "Sheet2!$A$1"})
            total_cells = sum(len(s["cells"]) for s in sheets)
            total_formulas = sum(
                1 for s in sheets for c in s["cells"].values()
                if c["input"].startswith("=")
            )
            res = run_cli(path)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(
                res.stdout,
                canonical({"cells": total_cells, "formulas": total_formulas, "ok": True}) + "\n",
            )

    def test_long_chain_of_formulas(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "chain.json")
            n = 20000
            cells = {"A1": cell("1", "number", "1")}
            for i in range(2, n + 1):
                cells[f"A{i}"] = cell(f"=A{i - 1}+1", "number", str(i))
            write_v2(path, [sheet("Sheet1", cells)])
            started = time.monotonic()
            res = run_cli(path)
            elapsed = time.monotonic() - started
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(
                res.stdout,
                canonical({"cells": n, "formulas": n - 1, "ok": True}) + "\n",
            )
            self.assertLess(elapsed, 20.0)

    def test_empty_cell_not_counted_as_filled(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            write_v2(path, [sheet("Sheet1", {
                "A1": cell("", "empty", None),
                "A2": cell("5", "number", "5"),
            })])
            res = run_cli(path)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(
                res.stdout,
                canonical({"cells": 1, "formulas": 0, "ok": True}) + "\n",
            )

    def test_strict_bad_file_for_rev_history_type_and_value(self):
        with tempfile.TemporaryDirectory() as d:
            cases = [
                ("rev", {"v": 2, "rev": -1, "sheets": [sheet("Sheet1", {})], "names": {}, "history": {}}),
                ("histlist", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {})], "names": {}, "history": []}),
                ("histnull", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {})], "names": {}, "history": None}),
                ("bogus", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {"A1": cell("1", "bogus", "1")})], "names": {}, "history": {}}),
                ("num", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {"A1": cell("1", "number", 1)})], "names": {}, "history": {}}),
                ("bignum", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {"A1": cell("1", "number", "1000000000000000000")})], "names": {}, "history": {}}),
                ("emptyinput", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {"A1": cell("", "number", "1")})], "names": {}, "history": {}}),
                ("badname", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {})], "names": {"A1": "Sheet1!$A$1"}, "history": {}}),
                ("noncanonname", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {})], "names": {"X": "Sheet1!A1"}, "history": {}}),
                ("missingsheetname", {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {})], "names": {"X": "Нет!$A$1"}, "history": {}}),
            ]
            for name, doc in cases:
                path = os.path.join(d, name + ".json")
                write_doc(path, doc)
                res = run_cli(path)
                self.assertEqual(res.returncode, 2, name + ": " + res.stdout)
                self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n', name)

            no_hist = os.path.join(d, "nohist.json")
            write_doc(no_hist, {"v": 2, "rev": 0, "sheets": [sheet("Sheet1", {"A1": cell("1", "number", "1")})], "names": {}})
            res = run_cli(no_hist)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)

            incomplete = os.path.join(d, "incomplete.json")
            write_doc(incomplete, {
                "v": 2, "rev": 1, "sheets": [sheet("Sheet1", {})], "names": {}, "history": {},
            })
            res = run_cli(incomplete)
            self.assertEqual(res.returncode, 2, res.stdout)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            short_log = os.path.join(d, "shortlog.json")
            write_doc(short_log, {
                "v": 2, "rev": 2, "sheets": [sheet("Sheet1", {})], "names": {},
                "history": {"log": [{"actions": []}, {"actions": [{"op": "noop"}]}]},
            })
            res = run_cli(short_log)
            self.assertEqual(res.returncode, 2, res.stdout)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

    def test_long_formulas_and_deep_nesting(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "long.json")
            flat = "=" + "+".join(["1"] * 4000)
            nested = "=" + "SUM(" * 60 + "1" + ")" * 60
            parens = "=" + "(" * 64 + "1" + ")" * 64
            write_v2(path, [sheet("Sheet1", {
                "A1": cell(flat, "number", "4000"),
                "A2": cell(nested, "number", "1"),
                "A3": cell(parens, "number", "1"),
            })])
            res = run_cli(path)
            self.assertEqual(res.returncode, 0, res.stdout + res.stderr)
            self.assertEqual(
                res.stdout,
                canonical({"cells": 3, "formulas": 3, "ok": True}) + "\n",
            )


if __name__ == "__main__":
    unittest.main()
