"""Сверка файла gridbook версии 2: свой разбор и вычисление формул.

Печатает одну строку — канонический JSON и `\\n`:
  всё сошлось (код 0): {"cells":N,"formulas":M,"ok":true}
  не сошлось (код 1): то же с "ok":false и "mismatches" (по одной записи на ошибку)
  BAD_FILE (код 2): {"error":"BAD_FILE"} — файла нет, не JSON, версия не 2,
  формулу нельзя разобрать или файл не той формы.
"""
import json

from .engine import Engine, addr_to_rc, parse_ref_text
from .lexer import FormulaError
from .numbers import DEC_RE, in_limit, scaled_to_string, to_scaled
from .values import is_err, type_of, value_out

VALUE_TYPES = {"number", "text", "bool", "error", "empty"}


class BadFile(Exception):
    pass


def _canon(obj):
    """Канонический JSON: ключи по кодовым точкам, без пробелов, не-ASCII как есть."""
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def _plain_repr(inp):
    """Ожидаемое значение обычной ячейки по её input -> (type, value)."""
    from .values import parse_input, Fail
    try:
        typ, val = parse_input(inp)
    except Fail:
        return "error", "#VALUE!"
    if typ == "number":
        from .numbers import scaled_to_string
        return "number", scaled_to_string(val)
    if typ == "bool":
        return "bool", val
    return "text", val


def _repr(v):
    """Значение вычислителя -> (type, value), как у get()."""
    if is_err(v):
        return "error", v.code
    t = type_of(v)
    if t == "bool":
        return "bool", v
    return t, value_out(v)


def _validate(data):
    if not isinstance(data, dict) or data.get("v") != 2:
        raise BadFile()
    sheets = data.get("sheets")
    names = data.get("names")
    if not isinstance(sheets, list) or not isinstance(names, dict):
        raise BadFile()
    for s in sheets:
        if not isinstance(s, dict) or not isinstance(s.get("name"), str) or not isinstance(s.get("cells"), dict):
            raise BadFile()
        for addr, cell in s["cells"].items():
            if not isinstance(cell, dict) or not isinstance(cell.get("input"), str):
                raise BadFile()
            t = cell.get("type")
            if t not in VALUE_TYPES:
                raise BadFile()
            v = cell.get("value")
            if t == "number":
                if not isinstance(v, str) or not DEC_RE.fullmatch(v):
                    raise BadFile()
                n = to_scaled(v)
                if n is None or not in_limit(n):
                    raise BadFile()
            elif t == "text" or t == "error":
                if not isinstance(v, str):
                    raise BadFile()
            elif t == "bool":
                if not isinstance(v, bool):
                    raise BadFile()
            elif t == "empty":
                if v is not None or cell.get("input") != "":
                    raise BadFile()
    for name, ref in names.items():
        if not isinstance(name, str) or not isinstance(ref, str):
            raise BadFile()
        if ref == "#REF!":
            continue
        try:
            parsed = parse_ref_text(ref)
        except ValueError:
            raise BadFile()
        if parsed is None:
            raise BadFile()
    return sheets, names


def _stored_repr(cell):
    """Сохранённое (type, value) ячейки в нормализованном виде."""
    t = cell["type"]
    v = cell["value"]
    if t == "number":
        from .numbers import to_scaled, scaled_to_string
        return "number", scaled_to_string(to_scaled(v))
    if t == "error":
        return "error", v
    if t == "empty":
        return "empty", None
    return t, v


def check(path):
    """Сверяет файл и возвращает (текст канонического JSON, код выхода)."""
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return _canon({"error": "BAD_FILE"}) + "\n", 2
    try:
        data = json.loads(text)
    except (ValueError, RecursionError):
        return _canon({"error": "BAD_FILE"}) + "\n", 2
    try:
        sheets, names = _validate(data)
    except BadFile:
        return _canon({"error": "BAD_FILE"}) + "\n", 2

    eng = Engine(sheets, names)
    try:
        eng.prepare()
    except FormulaError:
        return _canon({"error": "BAD_FILE"}) + "\n", 2
    eng.evaluate_all()

    cells_count = 0
    formulas = 0
    mismatches = []
    for si, s in enumerate(sheets):
        order = sorted(s["cells"].keys(), key=lambda a: (addr_to_rc(a)[0], addr_to_rc(a)[1]))
        for addr in order:
            cell = s["cells"][addr]
            cells_count += 1
            is_formula = addr in eng.formula[si]
            if is_formula:
                formulas += 1
                expected = _repr(eng.values[(si, addr)])
            else:
                expected = _plain_repr(cell["input"])
            stored = _stored_repr(cell)
            if expected != stored:
                mismatches.append({
                    "at": addr,
                    "expected": {"type": expected[0], "value": expected[1]},
                    "sheet": s["name"],
                    "stored": {"type": stored[0], "value": stored[1]},
                })
    out = {"cells": cells_count, "formulas": formulas, "ok": not mismatches}
    if mismatches:
        out["mismatches"] = mismatches
    return _canon(out) + "\n", (0 if not mismatches else 1)
