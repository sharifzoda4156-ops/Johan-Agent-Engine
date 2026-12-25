"""Пересчитывает файл версии 2 и сравнивает с сохранёнными значениями."""

import json
import sys

from .evaluate import Book, Cell, Error, Sheet, key_of, literal, text
from .formula import FormulaError, corner, name_reference, parse


class BadFile(Exception):
    pass


def require(ok):
    if not ok:
        raise BadFile


def reject(_):
    raise BadFile


def load(path):
    """Читает только sheets и names; history и сохранённые значения в расчёт не идут."""
    with open(path, encoding="utf-8") as f:
        data = json.load(f, parse_constant=reject)
    require(isinstance(data, dict) and type(data.get("v")) is int and data["v"] == 2)
    require(isinstance(data.get("sheets"), list) and isinstance(data.get("names"), dict))
    sheets, stored = {}, []
    for entry in data["sheets"]:
        require(isinstance(entry, dict) and isinstance(entry.get("name"), str) and isinstance(entry.get("cells"), dict))
        name = entry["name"]
        require(name not in sheets)
        cells, saved = {}, []
        for address, raw in entry["cells"].items():
            at = corner(address)
            require(at is not None and isinstance(raw, dict) and isinstance(raw.get("input"), str))
            entered = raw["input"]
            if entered.startswith("="):
                cell = Cell(name, tree=parse(entered))
            else:
                cell = Cell(name, value=literal(entered))
                require(cell.value is not None)
            key = key_of(*at)
            cells[key] = cell
            saved.append((key, address, raw.get("type"), raw.get("value"), cell))
        sheets[name] = Sheet(cells)
        stored.append((name, sorted(saved, key=lambda item: item[0])))
    names = {}
    for name, ref in data["names"].items():
        require(isinstance(ref, str))
        names[name] = name_reference(ref)
    return Book(sheets, names), stored


def described(value):
    if isinstance(value, bool):
        return "bool", value
    if isinstance(value, int):
        return "number", text(value)
    if isinstance(value, Error):
        return "error", value.code
    return "text", value


def check(path):
    """Возвращает (отчёт, код выхода)."""
    try:
        book, stored = load(path)
        book.calculate()
    except (BadFile, FormulaError, OSError, ValueError, RecursionError):
        return {"error": "BAD_FILE"}, 2
    report = {"cells": 0, "formulas": 0, "ok": True}
    mismatches = []
    for sheet, cells in stored:
        for _, address, kind, value, cell in cells:
            report["cells"] += 1
            report["formulas"] += cell.tree is not None
            expected_kind, expected = described(cell.value)
            if kind != expected_kind or type(value) is not type(expected) or value != expected:
                mismatches.append({
                    "at": address,
                    "expected": {"type": expected_kind, "value": expected},
                    "sheet": sheet,
                    "stored": {"type": kind, "value": value},
                })
    if mismatches:
        report.update(ok=False, mismatches=mismatches)
        return report, 1
    return report, 0


def main(argv):
    report, code = check(argv[0]) if len(argv) == 1 else ({"error": "BAD_FILE"}, 2)
    line = json.dumps(report, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    # Одинокие суррогаты выводятся так же, как в JSON от Node.js: \udXXX.
    sys.stdout.buffer.write((line + "\n").encode("utf-8", "backslashreplace"))
    return code
