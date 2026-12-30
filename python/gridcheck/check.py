"""Read saved inputs, independently evaluate their graph, and compare the results."""

from bisect import bisect_left
from dataclasses import dataclass
import json

from .formula import (
    AGGREGATES, ARITY, RANGE_POSITIONS, SCALE, Error, EvaluationError, FormulaError,
    Reference, address_text, checked, compare, display, fail, identifier, kind, literal,
    number, parse, point, references, relation, rounded, valid_sheet,
)


@dataclass
class Region:
    book: object
    sheet: str
    start: tuple[int, int]
    end: tuple[int, int]

    @property
    def shape(self):
        return tuple(last - first + 1 for first, last in zip(self.start, self.end))

    def entries(self):
        for at in self.book.within(self.sheet, self.start, self.end):
            yield at, self.book.values[self.sheet][at]

    def get(self, row, col):
        return self.book.values[self.sheet].get((self.start[0] + row, self.start[1] + col))


def scalar(value):
    if isinstance(value, Error):
        fail(value.code)
    if isinstance(value, Region):
        fail("#VALUE!")
    return value


def region(value):
    if not isinstance(value, Region):
        scalar(value)
        fail("#VALUE!")
    return value


def operands(args):
    for arg in args:
        if isinstance(arg, Region):
            for _, value in arg.entries():
                yield value, True
        else:
            yield arg, False


def aggregate(name, args):
    total = count = 0
    extreme = None
    boolean = name == "AND"
    invalid_type = False
    for value, from_range in operands(args):
        if name == "COUNT":
            count += type(value) is int
            continue
        if isinstance(value, Error):
            fail(value.code)
        if name in ("AND", "OR"):
            if from_range and (value is None or isinstance(value, str)):
                continue
            if isinstance(value, str):
                invalid_type = True
                continue
            truth = number(value) != 0
            boolean = boolean and truth if name == "AND" else boolean or truth
            count += 1
            continue
        if from_range and type(value) is not int:
            continue
        if isinstance(value, str):
            invalid_type = True
            continue
        num = number(value)
        count += 1
        total += num
        if extreme is None or (num < extreme if name == "MIN" else num > extreme):
            extreme = num
    if invalid_type:
        fail("#VALUE!")
    if name == "COUNT":
        return count * SCALE
    if name == "SUM":
        return checked(total)
    if name == "AVERAGE":
        return checked(rounded(total, count))
    if name in ("MIN", "MAX"):
        return extreme if extreme is not None else 0
    if count == 0:
        fail("#VALUE!")
    return boolean


def sumif(args):
    where = region(args[0])
    what = region(args[2]) if len(args) == 3 else where
    if where.shape != what.shape:
        fail("#VALUE!")
    sample = scalar(args[1])
    if sample is None:
        sample = 0
    operator = "="
    if isinstance(sample, str):
        for prefix in ("<>", "<=", ">=", "=", "<", ">"):
            if sample.startswith(prefix):
                operator, sample = prefix, literal(sample[len(prefix):])
                break
    total = 0
    for (row, col), value in where.entries():
        if value is None or isinstance(value, Error):
            continue
        matches = relation(operator, compare(value, sample)) if kind(value) == kind(sample) else operator == "<>"
        if matches:
            target = scalar(what.get(row - where.start[0], col - where.start[1]))
            if type(target) is int:
                total += target
    return checked(total)


def match(args):
    sample = scalar(args[0])
    if sample is None:
        sample = 0
    cells = region(args[1])
    if min(cells.shape) > 1:
        fail("#VALUE!")
    for (row, col), value in cells.entries():
        if value is not None and not isinstance(value, Error) and kind(value) == kind(sample) and value == sample:
            return (row - cells.start[0] + col - cells.start[1] + 1) * SCALE
    fail("#N/A")


def index(args):
    cells = region(args[0])
    row = number(scalar(args[1]))
    col = number(scalar(args[2])) if len(args) == 3 else SCALE
    height, width = cells.shape
    if row % SCALE or col % SCALE or not SCALE <= row <= height * SCALE or not SCALE <= col <= width * SCALE:
        fail("#REF!")
    return cells.get(row // SCALE - 1, col // SCALE - 1)


def call(name, args):
    if name == "CONCAT":
        return "".join(display(scalar(value)) for value, _ in operands(args))
    if name in AGGREGATES:
        return aggregate(name, args)
    for value in args:
        if isinstance(value, Error):
            fail(value.code)
    if name == "SUMIF":
        return sumif(args)
    if name == "MATCH":
        return match(args)
    if name == "INDEX":
        return index(args)
    value = scalar(args[0])
    if name == "LEN":
        return len(display(value)) * SCALE
    if name == "ABS":
        return abs(number(value))
    if name == "NOT":
        return number(value) == 0
    digits = number(scalar(args[1])) if len(args) == 2 else 0
    if digits % SCALE or not -12 * SCALE <= digits <= 12 * SCALE:
        fail("#NUM!")
    unit = 10 ** (12 - digits // SCALE)
    return checked(rounded(number(value), unit) * unit)


def binary(operator, left, right):
    for operand in (left, right):
        if isinstance(operand, Error):
            fail(operand.code)
    a, b = scalar(left), scalar(right)
    if operator == "&":
        return display(a) + display(b)
    if operator in ("=", "<>", "<=", ">=", "<", ">"):
        return relation(operator, compare(a, b))
    x, y = number(a), number(b)
    if operator == "+":
        return checked(x + y)
    if operator == "-":
        return checked(x - y)
    if operator == "*":
        return checked(rounded(x * y, SCALE))
    return checked(rounded(x * SCALE, y))


def evaluate(tree, book, host, wants_range=False):
    tag, *parts = tree
    try:
        if tag == "literal":
            return parts[0]
        if tag in ("ref", "name"):
            ref = parts[0] if tag == "ref" else book.names.get(parts[0], Error("#NAME?"))
            if isinstance(ref, Error):
                return ref
            sheet = host if ref.sheet is None else ref.sheet
            if sheet not in book.values:
                return Error("#REF!")
            if wants_range:
                return Region(book, sheet, ref.start, ref.end or ref.start)
            if ref.end:
                return Error("#VALUE!")
            return book.values[sheet].get(ref.start)
        if tag == "unary":
            operator, arg = parts
            value = number(scalar(evaluate(arg, book, host)))
            return -value if operator == "-" else value
        if tag == "chain":
            first, terms = parts
            value = evaluate(first, book, host)
            for operator, term in terms:
                if isinstance(value, Error):
                    break
                value = binary(operator, value, evaluate(term, book, host))
            return value
        name, args = parts
        if name == "IF":
            branch = 1 if number(scalar(evaluate(args[0], book, host))) != 0 else 2
            return evaluate(args[branch], book, host) if branch < len(args) else False
        if name == "IFERROR":
            value = evaluate(args[0], book, host)
            return evaluate(args[1], book, host) if isinstance(value, Error) else value
        if name not in ARITY:
            return Error("#NAME?")
        candidates = [evaluate(arg, book, host, name in AGGREGATES or i in RANGE_POSITIONS.get(name, ()))
                      for i, arg in enumerate(args)]
        return call(name, candidates)
    except EvaluationError as error:
        return Error(error.args[0])


def components(edges):
    """Yield Tarjan components in dependency-first order using explicit DFS frames."""
    low = {}
    number_by_node = {}
    active = set()
    members = []
    for root in edges:
        if root in number_by_node:
            continue
        frames = [(root, iter(edges[root]))]
        while frames:
            node, children = frames[-1]
            if node not in number_by_node:
                low[node] = number_by_node[node] = len(number_by_node)
                active.add(node)
                members.append(node)
            child = next(children, None)
            if child is not None:
                if child not in number_by_node:
                    frames.append((child, iter(edges[child])))
                elif child in active:
                    low[node] = min(low[node], number_by_node[child])
                continue
            frames.pop()
            if low[node] == number_by_node[node]:
                group = []
                while True:
                    member = members.pop()
                    active.remove(member)
                    group.append(member)
                    if member == node:
                        break
                yield group
            if frames:
                parent = frames[-1][0]
                low[parent] = min(low[parent], low[node])


def reject():
    raise ValueError("invalid version 2 book")


def non_json(_):
    reject()


class Workbook:
    def __init__(self, data):
        if not isinstance(data, dict) or type(data.get("v")) is not int or data["v"] != 2:
            reject()
        if not isinstance(data.get("sheets"), list) or not data["sheets"] or not isinstance(data.get("names"), dict):
            reject()
        self.stored = {}
        self.values = {}
        self.trees = {}
        self.names = {}
        for sheet in data["sheets"]:
            name = sheet["name"]
            if not valid_sheet(name) or name in self.stored or not isinstance(sheet["cells"], dict):
                reject()
            self.stored[name] = {}
            self.values[name] = {}
            for at, cell in sheet["cells"].items():
                position = point(at)
                if address_text(position) != at or not isinstance(cell["input"], str):
                    reject()
                self.stored[name][position] = {"type": cell["type"], "value": cell["value"]}
                source = cell["input"]
                if source.startswith("="):
                    self.trees[name, position] = parse(source)
                else:
                    self.values[name][position] = literal(source) if source else None
        for name, source in data["names"].items():
            if not identifier(name) or name.upper() in ("TRUE", "FALSE") or not isinstance(source, str):
                reject()
            tag, ref = parse("=" + source)
            if tag == "literal" and isinstance(ref, Error):
                self.names[name] = ref
            elif tag == "ref" and ref.sheet is not None:
                self.names[name] = ref
            else:
                reject()
        self.indexes = {sheet: sorted(cells) for sheet, cells in self.stored.items()}

    def within(self, sheet, start, end, indexes=None):
        rows = (self.indexes if indexes is None else indexes).get(sheet, ())
        i = bisect_left(rows, (start[0], 0))
        while i < len(rows) and rows[i][0] <= end[0]:
            at = rows[i]
            if start[1] <= at[1] <= end[1]:
                yield at
            i += 1

    def calculate(self):
        formula_points = {sheet: [] for sheet in self.stored}
        for sheet, at in self.trees:
            formula_points[sheet].append(at)
        for points in formula_points.values():
            points.sort()
        edges = {}
        for (host, at), tree in self.trees.items():
            deps = set()
            for ref in references(tree, self.names):
                target = ref.sheet if ref.sheet is not None else host
                if ref.end:
                    deps.update((target, pos) for pos in self.within(target, ref.start, ref.end, formula_points))
                elif (target, ref.start) in self.trees:
                    deps.add((target, ref.start))
            edges[host, at] = deps
        for group in components(edges):
            if len(group) > 1 or group[0] in edges[group[0]]:
                for sheet, at in group:
                    self.values[sheet][at] = Error("#CYCLE!")
                continue
            sheet, at = group[0]
            value = evaluate(self.trees[sheet, at], self, sheet)
            self.values[sheet][at] = 0 if value is None else value

    def compare(self):
        mismatches = []
        count = 0
        for sheet, stored_sheet in self.stored.items():
            for at in self.indexes[sheet]:
                count += 1
                value = self.values[sheet][at]
                typ = kind(value)
                expected = {"type": typ, "value": display(value) if typ in ("number", "error") else value}
                stored = stored_sheet[at]
                if expected != stored or type(expected["value"]) is not type(stored["value"]):
                    mismatches.append({"at": address_text(at), "expected": expected, "sheet": sheet, "stored": stored})
        result = {"cells": count, "formulas": len(self.trees), "ok": not mismatches}
        if mismatches:
            result["mismatches"] = mismatches
        return result, int(bool(mismatches))


def check(path):
    try:
        with open(path, encoding="utf-8") as file:
            book = Workbook(json.load(file, parse_constant=non_json))
        book.calculate()
        return book.compare()
    except (OSError, ValueError, EvaluationError, TypeError, KeyError, RecursionError):
        return {"error": "BAD_FILE"}, 2
