"""Значения книги по введённому: порядок вычисления, циклы, правила docs/functions.md.

Число — int (умноженный на 10**12), текст — str, логическое — bool, пусто — None, ошибка — Error.
"""

import re
from bisect import bisect_left

from .formula import MAX_COL, references
from .numbers import LIMIT, PLACES, SCALE, div_round, format_decimal, parse_decimal


class Error:
    def __init__(self, code):
        self.code = code


DIV0, VALUE, REF, NAME, NUM, NA, CYCLE = map(
    Error, ("#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!")
)


def key_of(row, col):
    return (row - 1) * MAX_COL + col - 1


def position(key):
    row, col = divmod(key, MAX_COL)
    return row + 1, col + 1


def literal(text):
    """Значение ввода, который не формула."""
    if text.startswith("'"):
        return text[1:]
    is_number, value = parse_decimal(text)
    if is_number:
        return value
    if re.fullmatch("true|false", text, re.IGNORECASE | re.ASCII):
        return text.lower() == "true"
    return text


class Sheet:
    def __init__(self, cells):
        self.cells = cells  # ключ -> Cell
        self.keys = sorted(cells)

    def filled(self, top, left, bottom, right):
        """Ключи заполненных ячеек прямоугольника построчно."""
        keys = self.keys
        end = key_of(bottom, right)
        i = bisect_left(keys, key_of(top, left))
        while i < len(keys) and keys[i] <= end:
            row, col = position(keys[i])
            if col < left:
                i = bisect_left(keys, key_of(row, left), i + 1)
            elif col > right:
                i = bisect_left(keys, key_of(row + 1, left), i + 1)
            else:
                yield keys[i]
                i += 1


class Cell:
    def __init__(self, sheet, tree=None, value=None):
        self.sheet = sheet  # имя листа
        self.tree = tree
        self.value = value
        self.deps = []


class Area:
    def __init__(self, sheet, first, last):
        self.sheet = sheet
        self.single = last is None
        self.top, self.left = first
        self.bottom, self.right = last or first
        self.rows = self.bottom - self.top + 1
        self.cols = self.right - self.left + 1

    def value(self, row, col):
        cell = self.sheet.cells.get(key_of(row, col))
        return None if cell is None else cell.value

    def filled(self):
        """(строка, столбец, значение) заполненных ячеек построчно."""
        for key in self.sheet.filled(self.top, self.left, self.bottom, self.right):
            yield (*position(key), self.sheet.cells[key].value)

    def scalar(self):
        return self.value(self.top, self.left) if self.single else VALUE


# ---- правила значений


def bounded(n):
    return n if abs(n) < LIMIT else NUM


def number(v):
    if isinstance(v, bool):
        return SCALE if v else 0
    if v is None:
        return 0
    if isinstance(v, (int, Error)):
        return v
    return VALUE


def text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return format_decimal(v)
    return v.code if isinstance(v, Error) else v


def condition(v):
    n = number(v)
    return n if isinstance(n, Error) else n != 0


RANK = {int: 0, str: 1, bool: 2}


def compare(a, b):
    if a is None and b is None:
        return 0
    if a is None:
        a = type(b)()
    if b is None:
        b = type(a)()
    if type(a) is not type(b):
        return RANK[type(a)] - RANK[type(b)]
    # Строки Python сравниваются по кодовым точкам.
    return (a > b) - (a < b)


TESTS = {
    "=": lambda d: d == 0,
    "<>": lambda d: d != 0,
    "<": lambda d: d < 0,
    "<=": lambda d: d <= 0,
    ">": lambda d: d > 0,
    ">=": lambda d: d >= 0,
}


def binary(op, a, b):
    if isinstance(a, Error):
        return a
    if isinstance(b, Error):
        return b
    if op == "&":
        return text(a) + text(b)
    if op in TESTS:
        return TESTS[op](compare(a, b))
    x = number(a)
    if isinstance(x, Error):
        return x
    y = number(b)
    if isinstance(y, Error):
        return y
    if op == "+":
        return bounded(x + y)
    if op == "-":
        return bounded(x - y)
    if op == "*":
        return bounded(div_round(x * y, SCALE))
    return DIV0 if y == 0 else bounded(div_round(x * SCALE, y))


# ---- функции


def scalar(v):
    return v.scalar() if isinstance(v, Area) else v


def first_error(args):
    for arg in args:
        if isinstance(arg, Error):
            return arg
        if isinstance(arg, Area):
            for _, _, v in arg.filled():
                if isinstance(v, Error):
                    return v
    return None


def aggregate(name, args):
    error = first_error(args)
    if error:
        return error
    numbers = []
    for arg in args:
        if isinstance(arg, Area):
            numbers.extend(v for _, _, v in arg.filled() if type(v) is int)
        else:
            n = number(arg)
            if isinstance(n, Error):
                return n
            numbers.append(n)
    if name == "SUM":
        return bounded(sum(numbers))
    if name == "AVERAGE":
        return bounded(div_round(sum(numbers), len(numbers))) if numbers else DIV0
    return (min if name == "MIN" else max)(numbers, default=0)


def logical(name, args):
    error = first_error(args)
    if error:
        return error
    values = []
    for arg in args:
        if isinstance(arg, Area):
            values.extend(condition(v) for _, _, v in arg.filled() if not isinstance(v, str))
        else:
            c = condition(arg)
            if isinstance(c, Error):
                return c
            values.append(c)
    if not values:
        return VALUE
    return all(values) if name == "AND" else any(values)


def count(args):
    total = 0
    for arg in args:
        values = (v for _, _, v in arg.filled()) if isinstance(arg, Area) else (arg,)
        total += sum(type(v) is int for v in values)
    return total * SCALE


def concat(args):
    error = first_error(args)
    if error:
        return error
    parts = []
    for arg in args:
        if isinstance(arg, Area):
            parts.extend(text(v) for _, _, v in arg.filled())
        else:
            parts.append(text(arg))
    return "".join(parts)


def of_values(name, args):
    values = [scalar(a) for a in args]
    for v in values:
        if isinstance(v, Error):
            return v
    if name == "LEN":
        return len(text(values[0])) * SCALE
    if name == "NOT":
        c = condition(values[0])
        return c if isinstance(c, Error) else not c
    x = number(values[0])
    if isinstance(x, Error):
        return x
    if name == "ABS":
        return abs(x)
    digits = number(values[1]) if len(values) > 1 else 0
    if isinstance(digits, Error):
        return digits
    if digits % SCALE or abs(digits // SCALE) > PLACES:
        return NUM
    step = 10 ** (PLACES - digits // SCALE)
    return bounded(div_round(x, step) * step)


def sumif(where, criterion, what=None):
    what = where if what is None else what
    wanted = scalar(criterion)
    for v in (where, wanted, what):
        if isinstance(v, Error):
            return v
    if not isinstance(where, Area) or not isinstance(what, Area):
        return VALUE
    if (where.rows, where.cols) != (what.rows, what.cols):
        return VALUE
    op, sample = "=", 0 if wanted is None else wanted
    if isinstance(wanted, str) and (m := re.match("(<>|<=|>=|=|<|>)", wanted)):
        rest = wanted[m.end():]
        op, sample = m.group(1), literal(rest) if rest else ""
        if sample is None:  # число вне предела остаётся текстом
            sample = rest
    total = 0
    for row, col, v in where.filled():
        if isinstance(v, Error):
            continue
        same_type = type(v) is type(sample)
        if op == "<>":
            matches = not same_type or v != sample
        else:
            matches = same_type and TESTS[op](compare(v, sample))
        if not matches:
            continue
        found = what.value(what.top + row - where.top, what.left + col - where.left)
        if isinstance(found, Error):
            return found
        if type(found) is int:
            total += found
    return bounded(total)


def match(x, area):
    wanted = scalar(x)
    for v in (wanted, area):
        if isinstance(v, Error):
            return v
    if not isinstance(area, Area) or (area.rows > 1 and area.cols > 1):
        return VALUE
    wanted = 0 if wanted is None else wanted
    for row, col, v in area.filled():
        if type(v) is type(wanted) and v == wanted:
            return (row - area.top + col - area.left + 1) * SCALE
    return NA


def index(area, row, col=SCALE):
    row, col = scalar(row), scalar(col)
    for v in (area, row, col):
        if isinstance(v, Error):
            return v
    if not isinstance(area, Area):
        return VALUE
    offsets = []
    for value, size in ((row, area.rows), (col, area.cols)):
        n = number(value)
        if isinstance(n, Error):
            return n
        if n % SCALE or not 1 <= n // SCALE <= size:
            return REF
        offsets.append(n // SCALE - 1)
    return area.value(area.top + offsets[0], area.left + offsets[1])


FUNCTIONS = {
    **{name: (lambda *args, name=name: aggregate(name, args)) for name in ("SUM", "AVERAGE", "MIN", "MAX")},
    **{name: (lambda *args, name=name: logical(name, args)) for name in ("AND", "OR")},
    **{name: (lambda *args, name=name: of_values(name, args)) for name in ("NOT", "ABS", "LEN", "ROUND")},
    "COUNT": lambda *args: count(args),
    "CONCAT": lambda *args: concat(args),
    "SUMIF": sumif,
    "MATCH": match,
    "INDEX": index,
}


# ---- вычисление


class Book:
    def __init__(self, sheets, names):
        self.sheets = sheets  # имя -> Sheet
        self.names = names  # имя -> узел ref или None

    def area(self, sheet, first, last):
        found = self.sheets.get(sheet)
        return REF if found is None else Area(found, first, last)

    def operand(self, node, host):
        kind = node[0]
        if kind == "const":
            return node[1]
        if kind == "ref":
            return self.area(node[1] or host, node[2], node[3])
        if kind == "name":
            if node[1] not in self.names:
                return NAME
            ref = self.names[node[1]]
            return REF if ref is None else self.area(*ref[1:])
        if kind == "err":
            return REF
        if kind == "group":
            return self.operand(node[1], host)
        if kind == "un":
            v = number(self.scalar(node[2], host))
            return v if isinstance(v, Error) or node[1] == "+" else -v
        if kind == "chain":
            value = self.scalar(node[1], host)
            for op, x in node[2]:
                value = binary(op, value, self.scalar(x, host))
            return value
        return self.call(node[1], node[2], host)

    def scalar(self, node, host):
        return scalar(self.operand(node, host))

    def call(self, name, args, host):
        if name == "IF":
            test = condition(self.scalar(args[0], host))
            if isinstance(test, Error):
                return test
            if test:
                return self.scalar(args[1], host)
            return self.scalar(args[2], host) if len(args) > 2 else False
        if name == "IFERROR":
            v = self.scalar(args[0], host)
            return self.scalar(args[1], host) if isinstance(v, Error) else v
        if name not in FUNCTIONS:
            return NAME
        return FUNCTIONS[name](*[self.operand(a, host) for a in args])

    # ---- порядок

    def link(self):
        """Зависимости формул. Диапазон — общий узел, чтобы не плодить рёбра."""
        ranges = {}
        formulas = []
        for name, sheet in self.sheets.items():
            for key in sheet.keys:
                cell = sheet.cells[key]
                if cell.tree is None:
                    continue
                formulas.append(cell)
                for node in references(cell.tree):
                    if node[0] == "name":
                        node = self.names.get(node[1])
                        if node is None:
                            continue
                    _, target, first, last = node
                    target = target or name
                    if target not in self.sheets:
                        continue
                    if last is None or last == first:
                        found = self.sheets[target].cells.get(key_of(*first))
                        if found is not None and found.tree is not None:
                            cell.deps.append(found)
                        continue
                    area = (target, first, last)
                    if area not in ranges:
                        ranges[area] = Range()
                        ranges[area].area = area
                    cell.deps.append(ranges[area])
        for node in ranges.values():
            target, first, last = node.area
            sheet = self.sheets[target]
            inside = (sheet.cells[k] for k in sheet.filled(*first, *last))
            node.deps = [c for c in inside if c.tree is not None]
        return formulas

    def calculate(self):
        for group in components(self.link()):
            cyclic = len(group) > 1 or group[0] in group[0].deps
            for vertex in group:
                if isinstance(vertex, Cell):
                    if cyclic:
                        vertex.value = CYCLE
                    else:
                        value = self.scalar(vertex.tree, vertex.sheet)
                        vertex.value = 0 if value is None else value


class Range:
    deps = ()
    area = None


def components(roots):
    """Сильно связные компоненты (Тарьян без рекурсии): сначала те, от кого зависят."""
    index_of, low, on_stack, stack = {}, {}, set(), []
    for root in roots:
        if root in index_of:
            continue
        path = []

        def enter(v):
            index_of[v] = low[v] = len(index_of)
            stack.append(v)
            on_stack.add(v)
            path.append((v, iter(v.deps)))

        enter(root)
        while path:
            vertex, rest = path[-1]
            following = next(rest, None)
            if following is not None:
                if following not in index_of:
                    enter(following)
                elif following in on_stack:
                    low[vertex] = min(low[vertex], index_of[following])
                continue
            path.pop()
            if path:
                parent = path[-1][0]
                low[parent] = min(low[parent], low[vertex])
            if low[vertex] == index_of[vertex]:
                group = []
                while not group or group[-1] is not vertex:
                    group.append(stack.pop())
                    on_stack.discard(group[-1])
                yield group
