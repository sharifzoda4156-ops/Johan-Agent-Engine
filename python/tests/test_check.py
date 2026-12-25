import json
import os
import tempfile
import unittest

from gridcheck.check import check


class CheckTest(unittest.TestCase):
    def test_counts(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "book.json")
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"version": 1, "sheets": [{"name": "Sheet1", "cells": {"A1": 1, "A2": "=A1+1"}}], "names": {}}, f)
            self.assertEqual(check(path), "листов 1, ячеек 2, формул 1")


if __name__ == "__main__":
    unittest.main()
