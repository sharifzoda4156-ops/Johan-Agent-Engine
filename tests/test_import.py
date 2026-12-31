import contextlib
import io
import json
import os
import tempfile
import unittest

from kassa import cli, storage

SAMPLE = os.path.join(os.path.dirname(__file__), "..", "примеры", "vypiska.csv")
HEAD = "Выписка по карте *4411\r\n\r\nДата операции;Описание;Сумма;Валюта;Статус\r\n"


class ImportTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = tmp.name
        self.file = os.path.join(tmp.name, "kassa.json")

    def run_cli(self, *args):
        self.out = io.StringIO()
        with contextlib.redirect_stdout(self.out), contextlib.redirect_stderr(self.out):
            return cli.main(["--file", self.file, *args])

    def statement(self, *rows, name="s.csv"):
        path = os.path.join(self.dir, name)
        with open(path, "wb") as f:
            f.write((HEAD + "\r\n".join(rows) + "\r\n").encode("cp1251"))
        return path

    def amounts(self):
        return [e["amount"] for e in storage.load(self.file).expenses]

    def test_sample(self):
        self.run_cli("people", "Саша", "Фаррух")
        self.run_cli("import", "Саша", SAMPLE)
        self.assertEqual(self.amounts(), [412.5, 236, 1184.35, 600, 98, 98, -84.35])
        self.assertEqual(storage.load(self.file).balances(), {"Саша": 1272.25, "Фаррух": -1272.25})
        self.assertIn("add Фаррух 500.00 перевод --for Саша", self.out.getvalue())

    def test_same_file_twice(self):
        self.run_cli("import", "Саша", SAMPLE)
        self.run_cli("rm", "2")
        before = self.amounts()
        self.run_cli("import", "Саша", SAMPLE)
        self.assertEqual(self.amounts(), before)

    def test_overlapping_statements(self):
        a, b, c = (f"0{i}.08.2026 10:00;Чай;-{i},00;TJS;Выполнено" for i in (1, 2, 3))
        self.run_cli("import", "Саша", self.statement(a, b, b))
        self.run_cli("import", "Саша", self.statement(b, b, c, name="s2.csv"))
        self.assertEqual(self.amounts(), [1, 2, 2, 3])

    def test_pending_is_loaded_once_completed(self):
        row = "01.08.2026 10:00;Чай;-5,00;TJS;"
        self.run_cli("import", "Саша", self.statement(row + "В обработке"))
        self.assertEqual(self.amounts(), [])
        self.run_cli("import", "Саша", self.statement(row + "Выполнено"))
        self.assertEqual(self.amounts(), [5])

    def test_other_currency_and_income_are_skipped(self):
        self.run_cli("import", "Саша", self.statement(
            "01.08.2026 10:00;Отель;-5,00;USD;Выполнено",
            "01.08.2026 11:00;Зарплата;900,00;TJS;Выполнено",
            "01.08.2026 12:00;Перевод Фаррух А.;-50,00;TJS;Выполнено"))
        self.assertEqual(self.amounts(), [])

    def test_broken_file_loads_nothing(self):
        good = "01.08.2026 10:00;Чай;-5,00;TJS;Выполнено"
        for bad in ("01.08.2026 10:00;Чай;много;TJS;Выполнено", "обрыв;стр"):
            self.assertEqual(self.run_cli("import", "Саша", self.statement(good, bad)), 1)
            self.assertEqual(self.amounts(), [])

    def test_warns_about_manual_duplicate(self):
        self.run_cli("add", "Саша", "412,50", "бензин")
        self.run_cli("import", "Саша", SAMPLE)
        self.assertIn("похож на вбитый руками #1", self.out.getvalue())

    def test_spaces_in_names(self):
        self.run_cli("add", "Саша", "100", "чай", "--for", "Саша, Фаррух")
        self.assertEqual(storage.load(self.file).people, ["Саша", "Фаррух"])

    def test_old_file(self):
        def old(i, payer, among):
            return {"id": i, "payer": payer, "amount": 300.0, "what": "x", "among": among, "date": None}
        with open(self.file, "w") as f:
            json.dump({"people": ["Фаррух", "Саша"], "expenses": [
                old(1, "Фаррух", ["Фаррух"]), old(3, "Саша", ["Фаррух", "Саша"]),
                old(3, "Саша", ["Саша"])]}, f)
        self.assertEqual([e["id"] for e in storage.load(self.file).expenses], [1, 3, 4])
        self.run_cli("rm", "4")
        self.run_cli("split", "1")
        self.assertEqual(storage.load(self.file).settle(), [])
