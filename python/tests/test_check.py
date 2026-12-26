import json
import os
import subprocess
import sys
import tempfile
import unittest

from gridcheck.check import canonical_json, verify_file

PYTHON_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def run_cli(path):
    return subprocess.run(
        [sys.executable, "-m", "gridcheck", path],
        cwd=PYTHON_DIR,
        capture_output=True,
        text=True,
        check=False,
    )


def make_v2(sheets, names=None):
    return {
        "v": 2,
        "rev": 0,
        "sheets": sheets,
        "names": names or {},
        "history": {"log": [], "undo": [], "redo": []},
    }


class GridcheckV2Test(unittest.TestCase):
    def test_ok_and_cli_exit_0(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "ok.json")
            data = make_v2(
                [
                    {
                        "name": "Sheet1",
                        "cells": {
                            "A1": {"input": "0.1", "type": "number", "value": "0.1"},
                            "A2": {"input": "0.2", "type": "number", "value": "0.2"},
                            "A3": {"input": "=A1+A2", "type": "number", "value": "0.3"},
                            "A4": {"input": "'007", "type": "text", "value": "007"},
                            "A5": {"input": "=SUMIF(A1:A4,\">0\")", "type": "number", "value": "0.6"},
                            "A6": {"input": "=MATCH(\"007\",A1:A4)", "type": "number", "value": "4"},
                            "A7": {"input": "=INDEX(A1:A4,4)", "type": "text", "value": "007"},
                            "A8": {"input": "=LEN(\"a😀b\")", "type": "number", "value": "3"},
                        },
                    }
                ]
            )
            with open(p, "w", encoding="utf-8") as f:
                json.dump(data, f)

            res = run_cli(p)
            self.assertEqual(res.returncode, 0)
            self.assertEqual(res.stdout, '{"cells":8,"formulas":5,"ok":true}\n')

    def test_single_tampered_cell_reports_exactly_one_mismatch(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "mismatch.json")
            # A1 испорчено в сохранённом значении ("99" вместо "10"),
            # но A2 хранит правильное "20" — зависимая A2 считается от правильного A1 (=10),
            # поэтому расхождение должно быть ровно одно (A1)!
            data = make_v2(
                [
                    {
                        "name": "Лист1",
                        "cells": {
                            "A1": {"input": "10", "type": "number", "value": "99"},
                            "A2": {"input": "=A1*2", "type": "number", "value": "20"},
                        },
                    }
                ]
            )
            with open(p, "w", encoding="utf-8") as f:
                json.dump(data, f)

            res = run_cli(p)
            self.assertEqual(res.returncode, 1)
            parsed = json.loads(res.stdout)
            self.assertEqual(parsed["ok"], False)
            self.assertEqual(parsed["cells"], 2)
            self.assertEqual(parsed["formulas"], 1)
            self.assertEqual(
                parsed["mismatches"],
                [
                    {
                        "at": "A1",
                        "expected": {"type": "number", "value": "10"},
                        "sheet": "Лист1",
                        "stored": {"type": "number", "value": "99"},
                    }
                ],
            )
            self.assertEqual(res.stdout, canonical_json(parsed) + "\n")

    def test_cycles_and_iferror(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "cycle.json")
            data = make_v2(
                [
                    {
                        "name": "Sheet1",
                        "cells": {
                            "A1": {"input": "=IF(TRUE,1,A2)", "type": "error", "value": "#CYCLE!"},
                            "A2": {"input": "=IFERROR(A1,5)", "type": "error", "value": "#CYCLE!"},
                            "B1": {"input": "=IFERROR(A1,99)", "type": "number", "value": "99"},
                        },
                    }
                ]
            )
            with open(p, "w", encoding="utf-8") as f:
                json.dump(data, f)
            code, payload = verify_file(p)
            self.assertEqual(code, 0)
            self.assertTrue(payload["ok"])

    def test_long_chain_and_long_formula_no_recursion_error(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "big.json")
            cells = {"A1": {"input": "1", "type": "number", "value": "1"}}
            # Цепочка из 5000 формул (превышает стандартный recursionlimit=1000 в 5 раз)
            for i in range(2, 5001):
                cells[f"A{i}"] = {"input": f"=A{i - 1}+1", "type": "number", "value": str(i)}
            # Длинная цепочка 1+1+...+1 (4000 слагаемых, 7999 символов)
            long_f = "=" + "+".join(["1"] * 4000)
            cells["B1"] = {"input": long_f, "type": "number", "value": "4000"}
            # Глубина 64 скобок
            d64 = "=" + "(" * 64 + "7" + ")" * 64
            cells["B2"] = {"input": d64, "type": "number", "value": "7"}

            data = make_v2([{"name": "Sheet1", "cells": cells}])
            with open(p, "w", encoding="utf-8") as f:
                json.dump(data, f)
            code, payload = verify_file(p)
            self.assertEqual(code, 0)
            self.assertEqual(payload, {"cells": 5002, "formulas": 5001, "ok": True})

    def test_bad_file_exit_2(self):
        with tempfile.TemporaryDirectory() as d:
            # Нет файла
            res = run_cli(os.path.join(d, "missing.json"))
            self.assertEqual(res.returncode, 2)
            self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n')

            bad_cases = [
                "{broken",
                json.dumps({"version": 1, "sheets": [{"name": "Sheet1", "cells": {}}]}),
                json.dumps(make_v2([{"name": "Sheet1", "cells": {"A1": {"input": "=1+", "type": "error", "value": "#VALUE!"}}}])),
                json.dumps(make_v2([{"name": "Sheet1", "cells": {"A1": {"input": "=SUM()", "type": "number", "value": "0"}}}])),
            ]
            for i, content in enumerate(bad_cases):
                p = os.path.join(d, f"bad-{i}.json")
                with open(p, "w", encoding="utf-8") as f:
                    f.write(content)
                res = run_cli(p)
                self.assertEqual(res.returncode, 2, f"case {i}")
                self.assertEqual(res.stdout, '{"error":"BAD_FILE"}\n', f"case {i}")


if __name__ == "__main__":
    unittest.main()
