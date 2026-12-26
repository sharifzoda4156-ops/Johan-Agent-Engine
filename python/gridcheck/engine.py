"""Вычисление книги: зависимости, циклы, значения ячеек."""
import bisect

from .numbers import ONE, add, div, div_round_half_away, in_limit, mul, negate, round_to, sub
from .parser import col_name, order_corners, parse
from .values import (
    ERR, Err, Fail, compare, fail, is_err, parse_input, to_condition, to_number, to_text,
)

# ------------------------------------------------------------------ адреса, диапазон


def cell_name(row, col):
    return col_name(col) + str(row)


def addr_to_rc(addr):
    r = 0
    c = 0
    for ch in addr:
        if ch.isdigit():
            r = r * 10 + ord(ch) - 48
        else:
            c = c * 26 + ord(ch) - 64
    return r, c


class Range:
    """Прямоугольник на листе: значения берутся по требованию (без перебора площади)."""

    kind = "range"

    def __init__(self, engine, sheet, r1, r2, c1, c2):
        self.engine = engine
        self.sheet = sheet  # имя листа, на котором лежит диапазон
        self.r1 = r1
        self.r2 = r2
        self.c1 = c1
        self.c2 = c2

    @property
    def is_single_row(self):
        return self.r1 == self.r2

    @property
    def is_single_col(self):
        return self.c1 == self.c2

    @property
    def width(self):
        return self.c2 - self.c1 + 1

    @property
    def height(self):
        return self.r2 - self.r1 + 1

    def get(self, row, col):
        return self.engine.cell_value(self.sheet, row, col)

    def cell(self, row, col):
        return self.get(self.r1 + row - 1, self.c1 + col - 1)

    def filled(self):
        """Заполненные ячейки диапазона: (row, col, value) в порядке построчно."""
        return self.engine.filled_in_range(self.sheet, self.r1, self.r2, self.c1, self.c2)


def is_range(v):
    return isinstance(v, Range)


def parse_ref_text(text):
    """`Sheet!$A$1` / `'My Sheet'!$A$1:$B$2` -> (sheet, r1, r2, c1, c2) | None для '#REF!'."""
    if text == "#REF!":
        return None
    i = text.rfind("!")
    if i < 1:
        raise ValueError(text)
    sheet = text[:i]
    if len(sheet) > 1 and sheet.startswith("'") and sheet.endswith("'"):
        sheet = sheet[1:-1].replace("''", "'")
    body = text[i + 1:]

    def cell(part):
        import re
        m = re.fullmatch(r"\$?([A-Z]{1,3})\$?([0-9]+)", part)
        if not m:
            raise ValueError(text)
        return int(m.group(2)), col_number(m.group(1))

    if ":" in body:
        a, b = body.split(":", 1)
        r1, c1 = cell(a)
        r2, c2 = cell(b)
        return sheet, min(r1, r2), max(r1, r2), min(c1, c2), max(c1, c2)
    r, c = cell(body)
    return sheet, r, r, c, c


def col_number(name):
    n = 0
    for ch in name:
        n = n * 26 + ord(ch) - 64
    return n


def plain_value(cell):
    """Значение обычной (не формульной) ячейки — по её input правилами ввода."""
    inp = cell.get("input", "")
    try:
        _typ, val = parse_input(inp)
    except Fail:
        return ERR["#VALUE!"]
    return val


# ------------------------------------------------------------------ книга


class Engine:
    """Книга: листы с ячейками и имена; считает значения формул по зависимостям."""

    def __init__(self, sheets, names, formula_flags=None):
        """sheets: [{name, cells: {addr: {input, type, ...}}}], names: {имя: ref}.

        formula_flags: необязательный список множеств адресов-формул (если формулы
        уже отобраны при чтении файла).
        """
        self.sheet_names = [s["name"] for s in sheets]
        self.sheet_index = {n: i for i, n in enumerate(self.sheet_names)}
        self.cells = [dict(s["cells"]) for s in sheets]
        self.formula = [set() for _ in sheets]
        if formula_flags is not None:
            for i, f in enumerate(formula_flags):
                self.formula[i] = set(f)
        self.names = {}
        for name, ref in names.items():
            self.names[name] = parse_ref_text(ref)
        self.trees = {}
        self.deps = {}
        self.values = {}
        self._filled = None
        self._planned = False

    def prepare(self):
        for si, cells in enumerate(self.cells):
            for addr, cell in cells.items():
                inp = cell.get("input")
                if isinstance(inp, str) and inp.startswith("="):
                    self.formula[si].add(addr)
                    self.trees[(si, addr)] = parse(inp)

    def index_cells(self):
        """Для быстрого поиска заполненных ячеек в прямоугольнике: (sorted rows, {row: [(col, addr)]})."""
        if self._filled is not None:
            return self._filled
        out = []
        for si, cells in enumerate(self.cells):
            rows = {}
            for addr in cells:
                r, c = addr_to_rc(addr)
                rows.setdefault(r, []).append((c, addr))
            for r in rows:
                rows[r].sort()
            out.append((sorted(rows), rows))
        self._filled = out
        return out

    def filled_in_range(self, sheet_name, r1, r2, c1, c2):
        si = self.sheet_index.get(sheet_name)
        if si is None:
            return []
        row_keys, rows = self.index_cells()[si]
        lo = bisect.bisect_left(row_keys, r1)
        hi = bisect.bisect_right(row_keys, r2)
        out = []
        for r in row_keys[lo:hi]:
            row = rows[r]
            j = bisect.bisect_left(row, (c1, ""))
            while j < len(row) and row[j][0] <= c2:
                c, addr = row[j]
                out.append((r, c, self.cell_value(sheet_name, r, c)))
                j += 1
        return out

    def cell_value(self, sheet_name, row, col):
        """Значение ячейки листа по имени (листа нет -> #REF!)."""
        si = self.sheet_index.get(sheet_name)
        if si is None:
            return ERR["#REF!"]
        addr = cell_name(row, col)
        cell = self.cells[si].get(addr)
        if cell is None:
            return None
        key = (si, addr)
        if key in self.values:
            return self.values[key]
        if key in self.formula:
            self.evaluate_all()
            return self.values.get(key, None)
        v = plain_value(cell)
        self.values[key] = v
        return v

    # ---------------------------------------------------------- зависимости

    def deps_of(self, si, addr):
        key = (si, addr)
        if key in self.deps:
            return self.deps[key]
        out = []
        tree = self.trees[key]
        refs, names = collect_deps(tree)
        for ref in refs:
            sheet = self.sheet_names[si] if ref["sheet"] is None else ref["sheet"]
            tsi = self.sheet_index.get(sheet)
            if tsi is None:
                continue
            out.append((tsi, ref["r1"], ref["r2"], ref["c1"], ref["c2"]))
        for nm in names:
            if nm not in self.names:
                continue
            d = self.names[nm]
            if d is None:
                continue
            sheet, r1, r2, c1, c2 = d
            tsi = si if sheet is None else self.sheet_index.get(sheet)
            if tsi is None:
                continue
            out.append((tsi, r1, r2, c1, c2))
        self.deps[key] = out
        return out

    def _rect_formulas(self, tsi, r1, r2, c1, c2):
        out = []
        if r1 == r2 and c1 == c2:
            a = cell_name(r1, c1)
            if a in self.formula[tsi]:
                out.append((tsi, a))
            return out
        row_keys, rows = self.index_cells()[tsi]
        lo = bisect.bisect_left(row_keys, r1)
        hi = bisect.bisect_right(row_keys, r2)
        for r in row_keys[lo:hi]:
            row = rows[r]
            j = bisect.bisect_left(row, (c1, ""))
            while j < len(row) and row[j][0] <= c2:
                a = row[j][1]
                if a in self.formula[tsi]:
                    out.append((tsi, a))
                j += 1
        return out

    def formula_deps(self, si, addr):
        """Ключи формул, от которых прямо зависит формула (si, addr)."""
        out = []
        for tsi, r1, r2, c1, c2 in self.deps_of(si, addr):
            out.extend(self._rect_formulas(tsi, r1, r2, c1, c2))
        return out

    # ---------------------------------------------------------- вычисление

    def evaluate_all(self):
        """Считает все формулы книги: итеративный Тарьян, участники циклов — #CYCLE!."""
        if self._planned:
            return
        self._planned = True
        nodes = [(si, addr) for si in range(len(self.cells)) for addr in sorted(self.formula[si])]
        node_set = set(nodes)
        index = {}
        low = {}
        on = set()
        stack = []
        comps = []
        counter = 0
        for root in nodes:
            if root in index:
                continue
            call = [[root, None, 0]]
            while call:
                f = call[-1]
                v = f[0]
                if f[1] is None:
                    f[1] = [w for w in self.formula_deps(*v) if w in node_set]
                    index[v] = counter
                    low[v] = counter
                    counter += 1
                    stack.append(v)
                    on.add(v)
                edges = f[1]
                if f[2] < len(edges):
                    w = edges[f[2]]
                    f[2] += 1
                    if w not in index:
                        call.append([w, None, 0])
                    elif w in on:
                        low[v] = min(low[v], index[w])
                else:
                    call.pop()
                    if call:
                        p = call[-1][0]
                        low[p] = min(low[p], low[v])
                    if low[v] == index[v]:
                        comp = []
                        while True:
                            w = stack.pop()
                            on.discard(w)
                            comp.append(w)
                            if w == v:
                                break
                        comps.append(comp)
        for comp in comps:
            if len(comp) > 1 or comp[0] in self.formula_deps(*comp[0]):
                for k in comp:
                    self.values[k] = ERR["#CYCLE!"]
            else:
                k = comp[0]
                self.values[k] = self.compute(*k)

    def compute(self, si, addr):
        tree = self.trees[(si, addr)]
        try:
            v = self.eval_tree(tree, si)
        except Fail as e:
            v = ERR.get(e.code) or Err(e.code)
        if v is None:
            v = 0
        if is_range(v):
            v = ERR["#VALUE!"]
        return v

    # ---------------------------------------------------------- вычисление дерева

    def eval_tree(self, tree, self_si):
        """Вычисление выражения на явном стеке кадров (без рекурсии вглубь)."""
        stack = [{"n": tree, "s": 0, "vals": None}]
        ret = None
        while stack:
            f = stack[-1]
            n = f["n"]
            t = n["type"]
            if f["s"] == 0:
                if t == "literal":
                    ret = n["value"]
                    stack.pop()
                elif t == "error":
                    ret = ERR.get(n["code"]) or Err(n["code"])
                    stack.pop()
                elif t == "ref":
                    a = n["a"]
                    sheet = n["sheet"]
                    if f.get("arg"):
                        ret = self.make_range(self_si, sheet, a["row"], a["row"], a["col"], a["col"])
                    else:
                        ret = self.cell_value(self.sheet_names[self_si] if sheet is None else sheet, a["row"], a["col"])
                    stack.pop()
                elif t == "range":
                    p, q = order_corners(n["a"], n["b"])
                    ret = self.make_range(self_si, n["sheet"], p["row"], q["row"], p["col"], q["col"])
                    stack.pop()
                elif t == "name":
                    nm = n["name"]
                    d = self.names.get(nm, "missing")
                    if d == "missing":
                        ret = ERR["#NAME?"]
                    elif d is None:
                        ret = ERR["#REF!"]
                    else:
                        sheet, r1, r2, c1, c2 = d
                        sn = self.sheet_names[self_si] if sheet is None else sheet
                        if sn not in self.sheet_index:
                            ret = ERR["#REF!"]
                        elif r1 == r2 and c1 == c2 and not f.get("arg"):
                            ret = self.cell_value(sn, r1, c1)
                        else:
                            ret = self.make_range(self_si, sheet, r1, r2, c1, c2)
                    stack.pop()
                elif t == "paren":
                    f["s"] = 1
                    stack.append({"n": n["inner"], "s": 0, "vals": None})
                elif t == "unary":
                    f["s"] = 1
                    stack.append({"n": n["arg"], "s": 0, "vals": None})
                elif t == "binary":
                    f["s"] = 1
                    f["vals"] = []
                    stack.append({"n": n["left"], "s": 0, "vals": None})
                elif t == "call":
                    name = n["name"]
                    if name not in FUNCTIONS and name not in ("IF", "IFERROR"):
                        ret = ERR["#NAME?"]
                        stack.pop()
                    elif name in ("IF", "IFERROR"):
                        f["s"] = 2
                        f["stage"] = 0
                    else:
                        f["s"] = 3
                        f["vals"] = []
                        stack.append({"n": n["args"][0], "s": 0, "vals": None, "arg": True})
                else:
                    raise ValueError(t)
            elif f["s"] == 1:
                if t == "paren":
                    stack.pop()
                elif t == "unary":
                    ret = apply_unary(n["op"], ret)
                    stack.pop()
                else:
                    f["vals"].append(ret)
                    if len(f["vals"]) == 1:
                        stack.append({"n": n["right"], "s": 0, "vals": None})
                    else:
                        ret = apply_binary(n["op"], f["vals"][0], f["vals"][1])
                        stack.pop()
            elif f["s"] == 2:
                if n["name"] == "IF":
                    if f["stage"] == 0:
                        f["stage"] = 1
                        stack.append({"n": n["args"][0], "s": 0, "vals": None})
                    elif f["stage"] == 1:
                        if is_err(ret):
                            cond = ret
                        else:
                            try:
                                cond = to_condition(ret)
                            except Fail as e:
                                cond = ERR.get(e.code) or Err(e.code)
                        if is_err(cond):
                            ret = cond
                            stack.pop()
                        else:
                            if cond:
                                branch = n["args"][1]
                            else:
                                branch = n["args"][2] if len(n["args"]) > 2 else None
                            if branch is None:
                                ret = False
                                stack.pop()
                            else:
                                f["stage"] = 2
                                stack.append({"n": branch, "s": 0, "vals": None})
                    else:
                        stack.pop()
                else:  # IFERROR
                    if f["stage"] == 0:
                        f["stage"] = 1
                        stack.append({"n": n["args"][0], "s": 0, "vals": None})
                    elif f["stage"] == 1:
                        if not is_err(ret):
                            stack.pop()
                        else:
                            f["stage"] = 2
                            stack.append({"n": n["args"][1], "s": 0, "vals": None})
                    else:
                        stack.pop()
            else:
                f["vals"].append(ret)
                if len(f["vals"]) < len(n["args"]):
                    stack.append({"n": n["args"][len(f["vals"])], "s": 0, "vals": None, "arg": True})
                else:
                    try:
                        ret = call_function(n["name"], f["vals"])
                    except Fail as e:
                        ret = ERR.get(e.code) or Err(e.code)
                    stack.pop()
        return ret

    def make_range(self, self_si, sheet_name, r1, r2, c1, c2):
        name = self.sheet_names[self_si] if sheet_name is None else sheet_name
        return Range(self, name, r1, r2, c1, c2)


# ------------------------------------------------------------------ зависимости


def collect_deps(tree):
    """Все ссылки и имена в тексте формулы, включая невыбранные ветки."""
    refs = []
    names = []
    stack = [tree]
    while stack:
        n = stack.pop()
        t = n["type"]
        if t == "ref":
            a = n["a"]
            refs.append({"sheet": n["sheet"], "r1": a["row"], "r2": a["row"], "c1": a["col"], "c2": a["col"]})
        elif t == "range":
            refs.append({"sheet": n["sheet"], "r1": n["a"]["row"], "r2": n["b"]["row"], "c1": n["a"]["col"], "c2": n["b"]["col"]})
        elif t == "name":
            names.append(n["name"])
        elif t == "paren":
            stack.append(n["inner"])
        elif t == "unary":
            stack.append(n["arg"])
        elif t == "binary":
            stack.append(n["left"])
            stack.append(n["right"])
        elif t == "call":
            stack.extend(n["args"])
    return refs, names


# ------------------------------------------------------------------ операторы и функции


def _checked(x):
    if not in_limit(x):
        fail("#NUM!")
    return x


def apply_unary(op, v):
    if is_err(v):
        return v
    if is_range(v):
        return ERR["#VALUE!"]
    try:
        x = to_number(v)
        return _checked(negate(x) if op == "-" else x)
    except Fail as e:
        return ERR.get(e.code) or Err(e.code)


def apply_binary(op, a, b):
    if is_err(a):
        return a
    if is_err(b):
        return b
    if is_range(a) or is_range(b):
        return ERR["#VALUE!"]
    if op == "&":
        return to_text(a) + to_text(b)
    if op == "=":
        return compare(a, b) == 0
    if op == "<>":
        return compare(a, b) != 0
    if op == "<":
        return compare(a, b) < 0
    if op == "<=":
        return compare(a, b) <= 0
    if op == ">":
        return compare(a, b) > 0
    if op == ">=":
        return compare(a, b) >= 0
    try:
        x = to_number(a)
        y = to_number(b)
        if op == "+":
            return _checked(add(x, y))
        if op == "-":
            return _checked(sub(x, y))
        if op == "*":
            return _checked(mul(x, y))
        if op == "/":
            r = div(x, y)
            if r is None:
                fail("#DIV/0!")
            return _checked(r)
        raise ValueError(op)
    except Fail as e:
        return ERR.get(e.code) or Err(e.code)


def _values(args):
    for a in args:
        if is_err(a):
            fail(a.code)
    return args


def _as_number(v):
    if is_range(v):
        fail("#VALUE!")
    return to_number(v)


def _scalar(v):
    if is_range(v):
        fail("#VALUE!")
    return v


def _collect_numbers(args):
    acc = {"total": 0, "count": 0, "min": None, "max": None}

    def push(n):
        acc["total"] = add(acc["total"], n)
        acc["count"] += 1
        acc["min"] = n if acc["min"] is None or n < acc["min"] else acc["min"]
        acc["max"] = n if acc["max"] is None or n > acc["max"] else acc["max"]

    for arg in args:
        if is_err(arg):
            fail(arg.code)
        if is_range(arg):
            for _r, _c, v in arg.filled():
                if is_err(v):
                    fail(v.code)
                if type(v) is int:
                    push(v)
        else:
            push(_as_number(arg))
    return acc


def _re_fullmatch(pattern, text):
    import re
    return re.fullmatch(pattern, text) is not None


def _sample_for(text):
    if text == "":
        return ""
    if _re_fullmatch(r"[+-]?[0-9]+(\.[0-9]+)?", text):
        from .numbers import to_scaled
        return to_scaled(text)
    if _re_fullmatch(r"(?i:true|false)", text):
        return text.upper() == "TRUE"
    return text


def _criterion(cond):
    if is_range(cond):
        fail("#VALUE!")
    if is_err(cond):
        fail(cond.code)
    if cond is None:
        return "=", 0
    if isinstance(cond, bool) or type(cond) is int:
        return "=", cond
    for op in ("<=", ">=", "<>", "<", ">", "="):
        if cond.startswith(op):
            return op, _sample_for(cond[len(op):])
    return "=", _sample_for(cond)


def _matches(cell, crit):
    op, sample = crit
    if cell is None or is_err(cell):
        return False
    if type(cell) is not type(sample):
        return op == "<>"
    if op == "<>":
        return compare(cell, sample) != 0
    c = compare(cell, sample)
    if op == "=":
        return c == 0
    if op == "<":
        return c < 0
    if op == "<=":
        return c <= 0
    if op == ">":
        return c > 0
    return c >= 0


def _logic(args, is_and):
    _values(args)
    seen = False
    result = is_and
    for arg in args:
        if is_range(arg):
            for _r, _c, v in arg.filled():
                if is_err(v):
                    fail(v.code)
                if v is None or isinstance(v, str):
                    continue
                seen = True
                on = to_condition(v)
                result = (result and on) if is_and else (result or on)
        else:
            seen = True
            on = to_condition(arg)
            result = (result and on) if is_and else (result or on)
    if not seen:
        fail("#VALUE!")
    return result


def _range_arg(v):
    if not is_range(v):
        fail("#VALUE!")
    return v


def _int_arg(v):
    n = _as_number(v)
    if n % ONE != 0:
        return None
    return n // ONE


def _sumif(args):
    where = _range_arg(args[0])
    cond = _criterion(args[1])
    what = _range_arg(args[2]) if len(args) > 2 else where
    if what.height != where.height or what.width != where.width:
        fail("#VALUE!")
    total = 0
    for r, c, v in where.filled():
        if not _matches(v, cond):
            continue
        v2 = what.get(r - where.r1 + what.r1, c - where.c1 + what.c1)
        if is_err(v2):
            fail(v2.code)
        if type(v2) is int:
            total = add(total, v2)
    return total


def _match(args):
    x = _scalar(args[0])
    if is_err(x):
        fail(x.code)
    r = _range_arg(args[1])
    if not (r.is_single_row or r.is_single_col):
        fail("#VALUE!")
    sample = 0 if x is None else x
    for row, col, v in r.filled():
        if is_err(v):
            continue
        if type(v) is type(sample) and compare(v, sample) == 0:
            n = (row - r.r1 + 1) if r.is_single_col else (col - r.c1 + 1)
            return n * ONE
    fail("#N/A")


def _index(args):
    r = _range_arg(args[0])
    row_arg = _scalar(args[1])
    col_arg = _scalar(args[2]) if len(args) > 2 else ONE
    if is_err(row_arg):
        fail(row_arg.code)
    if is_err(col_arg):
        fail(col_arg.code)
    row = _int_arg(row_arg)
    col = _int_arg(col_arg)
    if row is None or col is None or row < 1 or col < 1 or row > r.height or col > r.width:
        fail("#REF!")
    return r.cell(row, col)


def _round(args):
    _values(args)
    x = _as_number(args[0])
    n = _as_number(args[1] if len(args) > 1 else 0)
    if n % ONE != 0:
        fail("#NUM!")
    digits = n // ONE
    if digits < -12 or digits > 12:
        fail("#NUM!")
    return round_to(x, digits)


def _count(args):
    count = 0
    for arg in args:
        if is_range(arg):
            for _r, _c, v in arg.filled():
                if type(v) is int:
                    count += 1
        elif type(arg) is int or isinstance(arg, bool):
            count += 1
    return count * ONE


def _concat(args):
    out = ""
    for arg in args:
        if is_err(arg):
            fail(arg.code)
        if is_range(arg):
            for _r, _c, v in arg.filled():
                if is_err(v):
                    fail(v.code)
                out += to_text(v)
        else:
            out += to_text(arg)
    return out


def _len(args):
    _values(args)
    return len(to_text(_scalar(args[0]))) * ONE


def _not(args):
    _values(args)
    return not to_condition(_scalar(args[0]))


def _abs(args):
    _values(args)
    x = _as_number(args[0])
    return -x if x < 0 else x


def _sum(args):
    return _collect_numbers(args)["total"]


def _min(args):
    m = _collect_numbers(args)["min"]
    return 0 if m is None else m


def _max(args):
    m = _collect_numbers(args)["max"]
    return 0 if m is None else m


def _average(args):
    acc = _collect_numbers(args)
    if acc["count"] == 0:
        fail("#DIV/0!")
    return div_round_half_away(acc["total"], acc["count"])


FUNCTIONS = {
    "SUM": _sum, "MIN": _min, "MAX": _max, "AVERAGE": _average, "COUNT": _count,
    "AND": lambda a: _logic(a, True), "OR": lambda a: _logic(a, False), "NOT": _not,
    "ROUND": _round, "ABS": _abs, "LEN": _len, "CONCAT": _concat,
    "SUMIF": _sumif, "MATCH": _match, "INDEX": _index,
}


def call_function(name, args):
    fn = FUNCTIONS.get(name)
    if fn is None:
        return ERR["#NAME?"]
    try:
        return fn(args)
    except Fail as e:
        return ERR.get(e.code) or Err(e.code)
