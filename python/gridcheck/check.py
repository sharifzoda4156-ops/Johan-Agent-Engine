"""Независимая сверка файла книги gridbook версии 2."""

import json

from .address import (
    ParseError,
    cell_name,
    is_valid_name,
    is_valid_sheet_name,
    parse_cell_part,
    parse_qualified_ref,
)
from .decimal_math import format_decimal
from .evaluator import EMPTY, VALID_ERRORS, Evaluator, SparseSheet, parse_literal_input
from .parser import extract_deps, parse_formula


class BadFileError(Exception):
    pass


class _CellData:
    __slots__ = ("sheet_name", "r", "c", "addr", "inp", "ast", "deps", "val", "stored_type", "stored_value")

    def __init__(self, sheet_name, r, c, addr, inp, ast, deps, val, stored_type, stored_value):
        self.sheet_name = sheet_name
        self.r = r
        self.c = c
        self.addr = addr
        self.inp = inp
        self.ast = ast
        self.deps = deps
        self.val = val
        self.stored_type = stored_type
        self.stored_value = stored_value


def _to_public_value(v):
    if v[0] == "number":
        return format_decimal(v[1])
    return v[1]


def _validate_stored_field(stype, svalue):
    if stype == "number":
        return isinstance(svalue, str)
    if stype == "text":
        return isinstance(svalue, str)
    if stype == "bool":
        return type(svalue) is bool
    if stype == "error":
        return isinstance(svalue, str) and svalue in VALID_ERRORS
    return False


def _values_match(computed, stored_type, stored_value) -> bool:
    if computed[0] != stored_type:
        return False
    pub = _to_public_value(computed)
    if stored_type == "bool":
        return type(stored_value) is bool and pub is stored_value
    return pub == stored_value


def canonical_json(obj) -> str:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def verify_file(path: str):
    """Возвращает (exit_code, payload_dict): 0=ok, 1=mismatches, 2=BAD_FILE."""
    try:
        try:
            with open(path, encoding="utf-8") as f:
                data = json.load(f)
        except Exception as exc:
            raise BadFileError("cannot read json") from exc

        if not isinstance(data, dict):
            raise BadFileError("root must be object")
        if type(data.get("v")) is not int or data["v"] != 2:
            raise BadFileError("version must be 2")
        if "version" in data:
            raise BadFileError("unexpected version field")

        raw_sheets = data.get("sheets")
        if not isinstance(raw_sheets, list) or len(raw_sheets) == 0:
            raise BadFileError("sheets must be non-empty list")

        raw_names = data.get("names")
        if not isinstance(raw_names, dict):
            raise BadFileError("names must be object")

        names = {}
        for nm, ref in raw_names.items():
            if not is_valid_name(nm) or not isinstance(ref, str):
                raise BadFileError("bad name")
            if ref == "#REF!":
                names[nm] = "#REF!"
            else:
                try:
                    names[nm] = parse_qualified_ref(ref, allow_range=True, allow_dollar=True)
                except ParseError as exc:
                    raise BadFileError("bad name ref") from exc

        sheets_order = []
        sheets_by_name = {}
        all_formulas = []
        total_cells = 0
        total_formulas = 0

        for sh_obj in raw_sheets:
            if not isinstance(sh_obj, dict):
                raise BadFileError("sheet must be object")
            sh_name = sh_obj.get("name")
            raw_cells = sh_obj.get("cells")
            if not is_valid_sheet_name(sh_name) or sh_name in sheets_by_name:
                raise BadFileError("bad or duplicate sheet name")
            if not isinstance(raw_cells, dict):
                raise BadFileError("cells must be object")

            sheet = SparseSheet(sh_name)
            for addr, cell_obj in raw_cells.items():
                try:
                    r, c, _, _ = parse_cell_part(addr, allow_dollar=False)
                except ParseError as exc:
                    raise BadFileError("bad cell addr") from exc
                if addr != cell_name(r, c):
                    raise BadFileError("non-canonical cell addr")
                if not isinstance(cell_obj, dict):
                    raise BadFileError("cell entry must be object")
                inp = cell_obj.get("input")
                stype = cell_obj.get("type")
                svalue = cell_obj.get("value")
                if not isinstance(inp, str) or len(inp) == 0:
                    raise BadFileError("bad cell input")
                if not _validate_stored_field(stype, svalue):
                    raise BadFileError("bad stored cell value")

                total_cells += 1
                if inp[0] == "=":
                    total_formulas += 1
                    try:
                        ast = parse_formula(inp)
                    except ParseError as exc:
                        raise BadFileError("bad formula") from exc
                    deps = extract_deps(ast, sh_name)
                    cell = _CellData(sh_name, r, c, addr, inp, ast, deps, EMPTY, stype, svalue)
                    all_formulas.append(cell)
                else:
                    ok, val = parse_literal_input(inp)
                    if not ok:
                        raise BadFileError("input number out of range")
                    cell = _CellData(sh_name, r, c, addr, inp, None, None, val, stype, svalue)
                sheet.add_cell(cell)

            sheet.finalize()
            sheets_order.append(sheet)
            sheets_by_name[sh_name] = sheet

        # Независимый пересчёт всех формул
        evaluator = Evaluator(sheets_by_name, names)
        evaluator.evaluate_all(all_formulas)

        # Сверка по порядку листов и построчно
        mismatches = []
        for sheet in sheets_order:
            for r in sheet.sorted_rows:
                row_map = sheet.by_row[r]
                for c in sheet.row_cols_sorted[r]:
                    cell = row_map[c]
                    if not _values_match(cell.val, cell.stored_type, cell.stored_value):
                        mismatches.append({
                            "at": cell.addr,
                            "expected": {"type": cell.val[0], "value": _to_public_value(cell.val)},
                            "sheet": sheet.name,
                            "stored": {"type": cell.stored_type, "value": cell.stored_value},
                        })

        if not mismatches:
            return 0, {"cells": total_cells, "formulas": total_formulas, "ok": True}
        return 1, {
            "cells": total_cells,
            "formulas": total_formulas,
            "mismatches": mismatches,
            "ok": False,
        }
    except BadFileError:
        return 2, {"error": "BAD_FILE"}


def check(path: str) -> str:
    _, payload = verify_file(path)
    return canonical_json(payload)
