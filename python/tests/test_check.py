"""Тесты сверки gridcheck: файл версии 2, свои формулы, циклы, длины, ошибки."""
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
PY_ROOT = os.path.dirname(HERE)


def run_cli(args):
    p = subprocess.run(
        [sys.executable, "-m", "gridcheck", *args],
        cwd=PY_ROOT, capture_output=True, text=True,
    )
    return p.returncode, p.stdout


def write_book(d, sheets, names=None, rev=0, history=None, v=2, name="book.json"):
    path = os.path.join(d, name)
    data = {"history": history or {"journal": [], "redo": [], "undo": []}, "names": names or {}, "rev": rev, "sheets": sheets, "v": v}
    with open(path, "w", encoding="utf-8") as f:
        f.write(json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n")
    return path


def sheet(name, cells):
    return {"name": name, "cells": cells}


def num(v):
    return {"input": v, "type": "number", "value": v}


class CheckTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.d = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def test_ok_counts_and_sums(self):
        path = write_book(self.d, [sheet("Sheet1", {
            "A1": num("1"), "A2": num("2"), "B1": {"input": "=A1*10", "type": "number", "value": "10"},
            "B2": {"input": "=SUM(A1:A2)", "type": "number", "value": "3"},
            "C1": {"input": '=IF(B1>5,"да","нет")', "type": "text", "value": "да"},
            "C2": {"input": "=0.1+0.2", "type": "number", "value": "0.3"},
        })])
        code, out = run_cli([path])
        self.assertEqual(code, 0)
        self.assertEqual(out, '{"cells":6,"formulas":4,"ok":true}\n')

    def test_mismatch_one_record_and_dependents_from_correct_values(self):
        # у A1 неверное сохранённое значение; B1 зависит от A1 и считается от правильного
        path = write_book(self.d, [sheet("Лист 1", {
            "A1": {"input": "5", "type": "number", "value": "6"},
            "B1": {"input": "=A1*2", "type": "number", "value": "10"},
        })], names={})
        code, out = run_cli([path])
        self.assertEqual(code, 1)
        data = json.loads(out)
        self.assertFalse(data["ok"])
        self.assertEqual(data["cells"], 2)
        self.assertEqual(data["formulas"], 1)
        self.assertEqual(data["mismatches"], [{
            "at": "A1", "expected": {"type": "number", "value": "5"}, "sheet": "Лист 1",
            "stored": {"type": "number", "value": "6"},
        }])
        self.assertTrue(out.endswith("\n"))

    def test_mismatches_in_sheet_and_row_order(self):
        path = write_book(self.d, [
            sheet("Второй", {"B2": {"input": "1", "type": "number", "value": "2"}}),
            sheet("Первый", {"B1": {"input": "1", "type": "number", "value": "2"}, "A2": {"input": "1", "type": "number", "value": "2"}, "A1": {"input": "1", "type": "number", "value": "2"}}),
        ])
        code, out = run_cli([path])
        self.assertEqual(code, 1)
        got = [(m["sheet"], m["at"]) for m in json.loads(out)["mismatches"]]
        self.assertEqual(got, [("Второй", "B2"), ("Первый", "A1"), ("Первый", "B1"), ("Первый", "A2")])

    def test_bad_file(self):
        code, out = run_cli([os.path.join(self.d, "missing.json")])
        self.assertEqual((code, out), (2, '{"error":"BAD_FILE"}\n'))
        for name, content in [
            ("not.json", "не json"),
            ("v1.json", json.dumps({"version": 1, "sheets": [], "names": {}})),
            ("v3.json", json.dumps({"v": 3, "rev": 0, "sheets": [], "names": {}})),
            ("badformula.json", json.dumps({"v": 2, "rev": 0, "names": {}, "sheets": [sheet("S", {"A1": {"input": "=1+", "type": "error", "value": "#REF!"}})]})),
        ]:
            p = os.path.join(self.d, name)
            with open(p, "w", encoding="utf-8") as f:
                f.write(content)
            code, out = run_cli([p])
            self.assertEqual((code, out), (2, '{"error":"BAD_FILE"}\n'), name)

    def test_uses_names_and_cross_sheet(self):
        path = write_book(self.d, [
            sheet("Данные", {"A1": num("4"), "A2": num("6")}),
            sheet("Итог", {"A1": {"input": "=Данные!A1+Данные!A2", "type": "number", "value": "10"},
                          "A2": {"input": "=RATE*2", "type": "number", "value": "12"},
                          "A3": {"input": "=SUM(RANGE)", "type": "number", "value": "10"}}),
        ], names={"RATE": "Данные!$A$2", "RANGE": "Данные!$A$1:$A$2"})
        code, out = run_cli([path])
        self.assertEqual(code, 0, out)

    def test_values_and_errors_and_cycles(self):
        cells = {
            "A1": {"input": "=1/0", "type": "error", "value": "#DIV/0!"},
            "A2": {"input": "=ROUND(-1.235,2)", "type": "number", "value": "-1.24"},
            "A3": {"input": "=LEN(\"😀x\")", "type": "number", "value": "2"},
            "A4": {"input": "=0.1+0.2", "type": "number", "value": "0.3"},
            "A5": {"input": "=-0.0000000000005", "type": "number", "value": "-0.000000000001"},
            "A6": {"input": "=999999999999999999*10", "type": "error", "value": "#NUM!"},
            "A7": {"input": "=C1+1", "type": "error", "value": "#CYCLE!"},
            "C1": {"input": "=A7*2", "type": "error", "value": "#CYCLE!"},
            "B1": {"input": "=SUMIF(A2:A4,\">0\",A2:A4)", "type": "number", "value": "2.3"},
            "B2": {"input": "=MATCH(0.3,A4:A4)", "type": "number", "value": "1"},
            "B3": {"input": "=INDEX(A2:A4,3)", "type": "number", "value": "0.3"},
            "B4": {"input": '="да"', "type": "text", "value": "да"},
            "B5": {"input": "=IFERROR(A1,7)", "type": "number", "value": "7"},
            "B6": {"input": "=TRUE&1", "type": "text", "value": "TRUE1"},
            "B7": {"input": "=1=1", "type": "bool", "value": True},
            "B8": {"input": "=CONCAT(\"a\",A4)", "type": "text", "value": "a0.3"},
            "B9": {"input": "=AND(TRUE,1)", "type": "bool", "value": True},
            "B10": {"input": "=OR(FALSE,0)", "type": "bool", "value": False},
            "B11": {"input": "=NOT(FALSE)", "type": "bool", "value": True},
            "B12": {"input": "=ABS(-3)", "type": "number", "value": "3"},
            "B13": {"input": "=MIN(A2:A4)", "type": "number", "value": "-1.24"},
            "B14": {"input": "=MAX(A2:A4)", "type": "number", "value": "2"},
            "B15": {"input": "=COUNT(A2:A4)", "type": "number", "value": "3"},
            "B16": {"input": "=AVERAGE(A2:A4)", "type": "number", "value": "0.353333333333"},
        }
        path = write_book(self.d, [sheet("S", cells)])
        code, out = run_cli([path])
        self.assertEqual(code, 0, out)

    def test_long_chain_and_long_formula(self):
        n = 50000
        cells = {"A1": num("1")}
        for i in range(2, n + 1):
            cells[f"A{i}"] = {"input": f"=A{i-1}+1", "type": "number", "value": str(i)}
        long_sum = "=" + "+".join(["1"] * 4000)  # длина < 8192
        cells["B1"] = {"input": long_sum, "type": "number", "value": "4000"}
        deep = "=" + "(" * 30 + "1" + ")" * 30
        cells["B2"] = {"input": deep, "type": "number", "value": "1"}
        path = write_book(self.d, [sheet("S", cells)])
        code, out = run_cli([path])
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(out)["formulas"], n + 1)  # 49999 в цепочке, B1 и B2

    def test_long_range_over_sparse_sheet(self):
        cells = {"A1": num("1"), "A2": num("2")}
        for i in range(1, 50):
            cells[f"ZZ{i}"] = {"input": "=SUM(A1:ZY100000)", "type": "number", "value": "3"}
        path = write_book(self.d, [sheet("S", cells)])
        code, out = run_cli([path])
        self.assertEqual(code, 0, out)

    def test_canonical_json_non_ascii(self):
        path = write_book(self.d, [sheet("Мой лист", {"A1": {"input": "'текст", "type": "text", "value": "текст"}})])
        code, out = run_cli([path])
        self.assertEqual((code, out), (0, '{"cells":1,"formulas":0,"ok":true}\n'))
        # не-ASCII в выводе как есть: имя листа в mismatch
        p2 = write_book(self.d, [sheet("Мой лист", {"A1": {"input": "'текст", "type": "text", "value": "другое"}})], name="b2.json")
        code, out = run_cli([p2])
        self.assertEqual(code, 1)
        self.assertIn('"sheet":"Мой лист"', out)
        self.assertIn('"expected":{"type":"text","value":"текст"}', out)


if __name__ == "__main__":
    unittest.main()
