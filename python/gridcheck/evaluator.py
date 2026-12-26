"""Разреженный вычислитель формул на Python: все 17 функций, итеративный Тарьян (циклы), точная арифметика."""

from bisect import bisect_left

from .decimal_math import (
    ONE,
    SCALE,
    ZERO,
    dec_div,
    dec_mul,
    dec_round,
    div_round_half_away,
    format_decimal,
    in_limit,
    parse_decimal_string,
)

VALID_ERRORS = frozenset({
    "#DIV/0!",
    "#VALUE!",
    "#REF!",
    "#NAME?",
    "#NUM!",
    "#N/A",
    "#CYCLE!",
})

EMPTY = ("empty", None)
TRUE_VAL = ("bool", True)
FALSE_VAL = ("bool", False)
CYCLE_ERR = ("error", "#CYCLE!")

TYPE_RANK = {"number": 0, "text": 1, "bool": 2}


class EvalFail(Exception):
    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


def num_val(v: int):
    return ("number", v)


def text_val(s: str):
    return ("text", s)


def bool_val(b: bool):
    return TRUE_VAL if b else FALSE_VAL


def err_val(code: str):
    return ("error", code)


def is_error(v) -> bool:
    return v[0] == "error"


def to_number(v) -> int:
    t = v[0]
    if t == "error":
        raise EvalFail(v[1])
    if t == "number":
        return v[1]
    if t == "bool":
        return ONE if v[1] else ZERO
    if t == "empty":
        return ZERO
    raise EvalFail("#VALUE!")


def to_text(v) -> str:
    t = v[0]
    if t == "error":
        raise EvalFail(v[1])
    if t == "empty":
        return ""
    if t == "bool":
        return "TRUE" if v[1] else "FALSE"
    if t == "number":
        return format_decimal(v[1])
    return v[1]


def to_bool(v) -> bool:
    t = v[0]
    if t == "error":
        raise EvalFail(v[1])
    if t == "bool":
        return v[1]
    if t == "number":
        return v[1] != ZERO
    if t == "empty":
        return False
    raise EvalFail("#VALUE!")


def compare_values(a, b) -> int:
    if a[0] == "empty" and b[0] == "empty":
        return 0
    x, y = a, b
    if x[0] == "empty":
        yt = y[0]
        if yt == "number":
            x = num_val(ZERO)
        elif yt == "text":
            x = text_val("")
        elif yt == "bool":
            x = FALSE_VAL
    elif y[0] == "empty":
        xt = x[0]
        if xt == "number":
            y = num_val(ZERO)
        elif xt == "text":
            y = text_val("")
        elif xt == "bool":
            y = FALSE_VAL
    if x[0] != y[0]:
        return TYPE_RANK[x[0]] - TYPE_RANK[y[0]]
    if x[0] == "bool":
        return (1 if x[1] else 0) - (1 if y[1] else 0)
    # Для int и str (в Python str сравнивается по кодовым точкам Unicode)
    if x[1] < y[1]:
        return -1
    if x[1] > y[1]:
        return 1
    return 0


def parse_literal_input(inp: str):
    """Разбор неформульного ввода (раздел 2). Возвращает (ok, Value)."""
    if inp == "":
        return True, EMPTY
    if inp[0] == "'":
        return True, text_val(inp[1:])
    ok, res = parse_decimal_string(inp, allow_sign=True)
    if ok:
        return True, num_val(res)
    if res == "overflow":
        return False, None
    up = inp.upper()
    if up == "TRUE":
        return True, TRUE_VAL
    if up == "FALSE":
        return True, FALSE_VAL
    return True, text_val(inp)


class SparseSheet:
    """Разреженный лист с построчным и постолбцовым индексами."""

    def __init__(self, name: str):
        self.name = name
        self.cells = {}  # (r, c) -> CellData
        self.by_row = {}  # r -> dict[c, CellData]
        self.by_col = {}  # c -> dict[r, CellData]
        self.row_cols_sorted = {}  # r -> list[int]
        self.col_rows_sorted = {}  # c -> list[int]
        self.sorted_rows = []
        self.formulas = []  # list[CellData]

    def add_cell(self, cell):
        key = (cell.r, cell.c)
        self.cells[key] = cell
        self.by_row.setdefault(cell.r, {})[cell.c] = cell
        self.by_col.setdefault(cell.c, {})[cell.r] = cell
        if cell.ast is not None:
            self.formulas.append(cell)

    def finalize(self):
        self.sorted_rows = sorted(self.by_row.keys())
        for r, cols in self.by_row.items():
            self.row_cols_sorted[r] = sorted(cols.keys())
        for c, rows in self.by_col.items():
            self.col_rows_sorted[c] = sorted(rows.keys())

    def get(self, r: int, c: int):
        return self.cells.get((r, c))

    def iter_range(self, r1: int, c1: int, r2: int, c2: int):
        if not self.cells:
            return
        if r1 == r2 and c1 == c2:
            cell = self.cells.get((r1, c1))
            if cell is not None:
                yield cell
            return
        if r1 == r2:
            cols = self.row_cols_sorted.get(r1)
            if not cols:
                return
            row_map = self.by_row[r1]
            i = bisect_left(cols, c1)
            n = len(cols)
            while i < n and cols[i] <= c2:
                yield row_map[cols[i]]
                i += 1
            return
        if c1 == c2:
            rows = self.col_rows_sorted.get(c1)
            if not rows:
                return
            col_map = self.by_col[c1]
            i = bisect_left(rows, r1)
            n = len(rows)
            while i < n and rows[i] <= r2:
                yield col_map[rows[i]]
                i += 1
            return
        if c2 - c1 + 1 <= 16:
            col_total = sum(len(self.by_col[c]) for c in range(c1, c2 + 1) if c in self.by_col)
            if col_total == 0:
                return
            if col_total * 2 < len(self.by_row):
                found = []
                for c in range(c1, c2 + 1):
                    rows = self.col_rows_sorted.get(c)
                    if not rows:
                        continue
                    col_map = self.by_col[c]
                    i = bisect_left(rows, r1)
                    n = len(rows)
                    while i < n and rows[i] <= r2:
                        found.append(col_map[rows[i]])
                        i += 1
                found.sort(key=lambda cell: (cell.r, cell.c))
                yield from found
                return

        rows = self.sorted_rows
        ri = bisect_left(rows, r1)
        rn = len(rows)
        while ri < rn and rows[ri] <= r2:
            r = rows[ri]
            cols = self.row_cols_sorted[r]
            row_map = self.by_row[r]
            ci = bisect_left(cols, c1)
            cn = len(cols)
            while ci < cn and cols[ci] <= c2:
                yield row_map[cols[ci]]
                ci += 1
            ri += 1


def _tarjan_scc(nodes, get_deps):
    """Итеративный алгоритм Тарьяна: выдаёт SCC в порядке «зависимости первыми»."""
    next_idx = 0
    index = {}
    lowlink = {}
    on_stack = set()
    t_stack = []
    sccs = []

    for start in nodes:
        if start in index:
            continue
        call_stack = []

        def enter(node):
            nonlocal next_idx
            index[node] = next_idx
            lowlink[node] = next_idx
            next_idx += 1
            t_stack.append(node)
            on_stack.add(node)
            call_stack.append([node, get_deps(node), 0])

        enter(start)
        while call_stack:
            frame = call_stack[-1]
            node, deps, di = frame
            if di < len(deps):
                frame[2] = di + 1
                dep = deps[di]
                if dep not in index:
                    enter(dep)
                elif dep in on_stack:
                    d_idx = index[dep]
                    if d_idx < lowlink[node]:
                        lowlink[node] = d_idx
            else:
                call_stack.pop()
                if call_stack:
                    parent = call_stack[-1][0]
                    if lowlink[node] < lowlink[parent]:
                        lowlink[parent] = lowlink[node]
                if lowlink[node] == index[node]:
                    scc = []
                    while True:
                        w = t_stack.pop()
                        on_stack.remove(w)
                        scc.append(w)
                        if w is node:
                            break
                    sccs.append(scc)
    return sccs


def _unwrap_parens(node):
    cur = node
    while cur[0] == "paren":
        cur = cur[1]
    return cur


def _parse_sumif_criteria(crit_val):
    t = crit_val[0]
    if t == "empty":
        return "=", num_val(ZERO)
    if t == "number" or t == "bool":
        return "=", crit_val
    s = crit_val[1]
    op = None
    rest = None
    for cand in ("<>", "<=", ">=", "=", "<", ">"):
        if s.startswith(cand):
            op = cand
            rest = s[len(cand) :]
            break
    if op is None:
        return "=", crit_val
    if rest == "":
        return op, text_val("")
    if rest[0] == "'":
        return op, text_val(rest[1:])
    ok, res = parse_decimal_string(rest, allow_sign=True)
    if ok:
        return op, num_val(res)
    if res == "overflow":
        raise EvalFail("#NUM!")
    up = rest.upper()
    if up == "TRUE":
        return op, TRUE_VAL
    if up == "FALSE":
        return op, FALSE_VAL
    return op, text_val(rest)


def _matches_criteria(v, op: str, sample) -> bool:
    if v[0] == "empty" or v[0] == "error":
        return False
    if v[0] != sample[0]:
        return op == "<>"
    cmp = compare_values(v, sample)
    if op == "=":
        return cmp == 0
    if op == "<>":
        return cmp != 0
    if op == "<":
        return cmp < 0
    if op == "<=":
        return cmp <= 0
    if op == ">":
        return cmp > 0
    return cmp >= 0


class Evaluator:
    def __init__(self, sheets_by_name: dict, names: dict):
        self.sheets = sheets_by_name
        self.names = names  # name -> ('cell', sh, r, c) | ('range', sh, r1, c1, r2, c2) | '#REF!'

    def evaluate_all(self, all_formulas: list):
        if not all_formulas:
            return
        self_loops = set()

        def get_deps(cell):
            refs, ranges, name_set = cell.deps
            all_refs = list(refs)
            all_ranges = list(ranges)
            for nm in name_set:
                nr = self.names.get(nm)
                if nr is None or nr == "#REF!":
                    continue
                if nr[0] == "cell":
                    all_refs.append((nr[1], nr[2], nr[3]))
                else:
                    all_ranges.append((nr[1], nr[2], nr[3], nr[4], nr[5]))

            deps = []
            for sh_name, r, c in all_refs:
                sh = self.sheets.get(sh_name)
                if sh is None:
                    continue
                target = sh.get(r, c)
                if target is not None and target.ast is not None:
                    if target is cell:
                        self_loops.add(cell)
                    deps.append(target)
            for sh_name, r1, c1, r2, c2 in all_ranges:
                sh = self.sheets.get(sh_name)
                if sh is None or not sh.formulas:
                    continue
                area = (r2 - r1 + 1) * (c2 - c1 + 1)
                if len(sh.formulas) <= 64 or area > len(sh.formulas) * 4:
                    for target in sh.formulas:
                        if r1 <= target.r <= r2 and c1 <= target.c <= c2:
                            if target is cell:
                                self_loops.add(cell)
                            deps.append(target)
                else:
                    for target in sh.iter_range(r1, c1, r2, c2):
                        if target.ast is not None:
                            if target is cell:
                                self_loops.add(cell)
                            deps.append(target)
            return deps

        sccs = _tarjan_scc(all_formulas, get_deps)
        for scc in sccs:
            if len(scc) > 1 or scc[0] in self_loops:
                for cell in scc:
                    cell.val = CYCLE_ERR
            else:
                cell = scc[0]
                cell.val = self._eval_formula(cell.ast, cell.sheet_name)

    def _eval_formula(self, ast, sheet_name: str):
        res = self._eval_scalar_safe(ast, sheet_name)
        if res[0] == "empty":
            return num_val(ZERO)
        return res

    def _eval_scalar_safe(self, node, sheet_name: str):
        try:
            return self._eval_scalar(node, sheet_name)
        except EvalFail as e:
            return err_val(e.code)

    def _resolve_name(self, name: str):
        if name not in self.names:
            return err_val("#NAME?")
        nr = self.names[name]
        if nr == "#REF!":
            return err_val("#REF!")
        return nr

    def _eval_range_or_scalar(self, node, sheet_name: str):
        inner = _unwrap_parens(node)
        kind = inner[0]
        if kind == "ref":
            sh_name = inner[1] if inner[1] is not None else sheet_name
            sh = self.sheets.get(sh_name)
            if sh is None:
                return err_val("#REF!")
            return ("range_arg", sh, inner[2], inner[3], inner[2], inner[3])
        if kind == "range":
            sh_name = inner[1] if inner[1] is not None else sheet_name
            sh = self.sheets.get(sh_name)
            if sh is None:
                return err_val("#REF!")
            return ("range_arg", sh, inner[2], inner[3], inner[4], inner[5])
        if kind == "name":
            resolved = self._resolve_name(inner[1])
            if resolved[0] == "error":
                return resolved
            sh = self.sheets.get(resolved[1])
            if sh is None:
                return err_val("#REF!")
            if resolved[0] == "cell":
                return ("range_arg", sh, resolved[2], resolved[3], resolved[2], resolved[3])
            return ("range_arg", sh, resolved[2], resolved[3], resolved[4], resolved[5])
        val = self._eval_scalar_safe(node, sheet_name)
        if is_error(val):
            return val
        return ("scalar_arg", val)

    def _find_first_error(self, items):
        for item in items:
            if item[0] == "error":
                return item
            if item[0] == "range_arg":
                _, sh, r1, c1, r2, c2 = item
                for cell in sh.iter_range(r1, c1, r2, c2):
                    if is_error(cell.val):
                        return cell.val
        return None

    def _collect_numbers(self, args, sheet_name: str):
        items = [self._eval_range_or_scalar(a, sheet_name) for a in args]
        err = self._find_first_error(items)
        if err is not None:
            raise EvalFail(err[1])
        nums = []
        for item in items:
            if item[0] == "range_arg":
                _, sh, r1, c1, r2, c2 = item
                for cell in sh.iter_range(r1, c1, r2, c2):
                    if cell.val[0] == "number":
                        nums.append(cell.val[1])
            else:
                nums.append(to_number(item[1]))
        return nums

    def _eval_scalar(self, node, sheet_name: str):
        kind = node[0]
        if kind == "number":
            return num_val(node[1])
        if kind == "text":
            return text_val(node[1])
        if kind == "bool":
            return bool_val(node[1])
        if kind == "error":
            return err_val(node[1])
        if kind == "paren":
            return self._eval_scalar(node[1], sheet_name)
        if kind == "ref":
            sh_name = node[1] if node[1] is not None else sheet_name
            sh = self.sheets.get(sh_name)
            if sh is None:
                return err_val("#REF!")
            cell = sh.get(node[2], node[3])
            return cell.val if cell is not None else EMPTY
        if kind == "range":
            return err_val("#VALUE!")
        if kind == "name":
            resolved = self._resolve_name(node[1])
            if resolved[0] == "error":
                return resolved
            if resolved[0] == "range":
                return err_val("#VALUE!")
            sh = self.sheets.get(resolved[1])
            if sh is None:
                return err_val("#REF!")
            cell = sh.get(resolved[2], resolved[3])
            return cell.val if cell is not None else EMPTY
        if kind == "unary":
            v = self._eval_scalar(node[2], sheet_name)
            if is_error(v):
                return v
            n = to_number(v)
            res = -n if (node[1] == "-" and n != ZERO) else n
            if not in_limit(res):
                return err_val("#NUM!")
            return num_val(res)
        if kind == "chain":
            acc = self._eval_scalar(node[1], sheet_name)
            for op, right in node[2]:
                rv = self._eval_scalar(right, sheet_name)
                if is_error(acc):
                    return acc
                if is_error(rv):
                    return rv
                acc = self._binary(op, acc, rv)
                if is_error(acc):
                    return acc
            return acc
        if kind == "call":
            return self._call(node[1], node[2], sheet_name)
        raise RuntimeError(f"unknown AST node: {kind}")

    def _binary(self, op: str, a, b):
        if op == "+":
            res = to_number(a) + to_number(b)
            return num_val(res) if in_limit(res) else err_val("#NUM!")
        if op == "-":
            res = to_number(a) - to_number(b)
            return num_val(res) if in_limit(res) else err_val("#NUM!")
        if op == "*":
            res = dec_mul(to_number(a), to_number(b))
            return num_val(res) if in_limit(res) else err_val("#NUM!")
        if op == "/":
            n = to_number(a)
            d = to_number(b)
            if d == ZERO:
                return err_val("#DIV/0!")
            res = dec_div(n, d)
            return num_val(res) if in_limit(res) else err_val("#NUM!")
        if op == "&":
            return text_val(to_text(a) + to_text(b))
        cmp = compare_values(a, b)
        if op == "=":
            return bool_val(cmp == 0)
        if op == "<>":
            return bool_val(cmp != 0)
        if op == "<":
            return bool_val(cmp < 0)
        if op == "<=":
            return bool_val(cmp <= 0)
        if op == ">":
            return bool_val(cmp > 0)
        return bool_val(cmp >= 0)

    def _call(self, name: str, args: list, sheet_name: str):
        if name == "SUM":
            total = sum(self._collect_numbers(args, sheet_name))
            return num_val(total) if in_limit(total) else err_val("#NUM!")

        if name == "MIN":
            nums = self._collect_numbers(args, sheet_name)
            return num_val(min(nums)) if nums else num_val(ZERO)

        if name == "MAX":
            nums = self._collect_numbers(args, sheet_name)
            return num_val(max(nums)) if nums else num_val(ZERO)

        if name == "AVERAGE":
            nums = self._collect_numbers(args, sheet_name)
            if not nums:
                return err_val("#DIV/0!")
            avg = div_round_half_away(sum(nums), len(nums))
            return num_val(avg) if in_limit(avg) else err_val("#NUM!")

        if name == "COUNT":
            count = 0
            for arg in args:
                item = self._eval_range_or_scalar(arg, sheet_name)
                if item[0] == "error":
                    continue
                if item[0] == "range_arg":
                    _, sh, r1, c1, r2, c2 = item
                    for cell in sh.iter_range(r1, c1, r2, c2):
                        if cell.val[0] == "number":
                            count += 1
                elif item[1][0] == "number":
                    count += 1
            return num_val(count * SCALE)

        if name == "IF":
            cond_val = self._eval_scalar_safe(args[0], sheet_name)
            if is_error(cond_val):
                return cond_val
            if to_bool(cond_val):
                return self._eval_scalar_safe(args[1], sheet_name)
            return self._eval_scalar_safe(args[2], sheet_name) if len(args) >= 3 else FALSE_VAL

        if name == "IFERROR":
            v = self._eval_scalar_safe(args[0], sheet_name)
            if is_error(v):
                return self._eval_scalar_safe(args[1], sheet_name)
            return v

        if name in ("AND", "OR"):
            items = [self._eval_range_or_scalar(a, sheet_name) for a in args]
            err = self._find_first_error(items)
            if err is not None:
                return err
            count = 0
            result = True if name == "AND" else False
            for item in items:
                if item[0] == "range_arg":
                    _, sh, r1, c1, r2, c2 = item
                    for cell in sh.iter_range(r1, c1, r2, c2):
                        t = cell.val[0]
                        if t == "bool" or t == "number":
                            count += 1
                            b = to_bool(cell.val)
                            if name == "AND":
                                if not b:
                                    result = False
                            elif b:
                                result = True
                else:
                    count += 1
                    b = to_bool(item[1])
                    if name == "AND":
                        if not b:
                            result = False
                    elif b:
                        result = True
            if count == 0:
                return err_val("#VALUE!")
            return bool_val(result)

        if name == "NOT":
            v = self._eval_scalar_safe(args[0], sheet_name)
            if is_error(v):
                return v
            return bool_val(not to_bool(v))

        if name == "ROUND":
            v = self._eval_scalar_safe(args[0], sheet_name)
            d = self._eval_scalar_safe(args[1], sheet_name) if len(args) >= 2 else num_val(ZERO)
            if is_error(v):
                return v
            if is_error(d):
                return d
            res = dec_round(to_number(v), to_number(d))
            return num_val(res) if res is not None else err_val("#NUM!")

        if name == "ABS":
            v = self._eval_scalar_safe(args[0], sheet_name)
            if is_error(v):
                return v
            x = to_number(v)
            return num_val(-x if x < ZERO else x)

        if name == "LEN":
            v = self._eval_scalar_safe(args[0], sheet_name)
            if is_error(v):
                return v
            return num_val(len(to_text(v)) * SCALE)

        if name == "CONCAT":
            items = [self._eval_range_or_scalar(a, sheet_name) for a in args]
            err = self._find_first_error(items)
            if err is not None:
                return err
            parts = []
            for item in items:
                if item[0] == "range_arg":
                    _, sh, r1, c1, r2, c2 = item
                    for cell in sh.iter_range(r1, c1, r2, c2):
                        parts.append(to_text(cell.val))
                else:
                    parts.append(to_text(item[1]))
            return text_val("".join(parts))

        if name == "SUMIF":
            where_arg = self._eval_range_or_scalar(args[0], sheet_name)
            crit_val = self._eval_scalar_safe(args[1], sheet_name)
            what_arg = self._eval_range_or_scalar(args[2], sheet_name) if len(args) >= 3 else where_arg
            if where_arg[0] == "error":
                return where_arg
            if is_error(crit_val):
                return crit_val
            if what_arg[0] == "error":
                return what_arg
            if where_arg[0] != "range_arg" or what_arg[0] != "range_arg":
                return err_val("#VALUE!")
            _, wsh, wr1, wc1, wr2, wc2 = where_arg
            _, ssh, sr1, sc1, sr2, sc2 = what_arg
            if (wr2 - wr1) != (sr2 - sr1) or (wc2 - wc1) != (sc2 - sc1):
                return err_val("#VALUE!")
            op, sample = _parse_sumif_criteria(crit_val)
            same = where_arg is what_arg
            total = ZERO
            for cell in wsh.iter_range(wr1, wc1, wr2, wc2):
                if not _matches_criteria(cell.val, op, sample):
                    continue
                if same:
                    tval = cell.val
                else:
                    tcell = ssh.get(sr1 + (cell.r - wr1), sc1 + (cell.c - wc1))
                    tval = tcell.val if tcell is not None else EMPTY
                if is_error(tval):
                    return tval
                if tval[0] == "number":
                    total += tval[1]
            return num_val(total) if in_limit(total) else err_val("#NUM!")

        if name == "MATCH":
            needle_raw = self._eval_scalar_safe(args[0], sheet_name)
            range_arg = self._eval_range_or_scalar(args[1], sheet_name)
            if is_error(needle_raw):
                return needle_raw
            if range_arg[0] == "error":
                return range_arg
            if range_arg[0] != "range_arg":
                return err_val("#VALUE!")
            _, sh, r1, c1, r2, c2 = range_arg
            if r1 != r2 and c1 != c2:
                return err_val("#VALUE!")
            needle = num_val(ZERO) if needle_raw[0] == "empty" else needle_raw
            for cell in sh.iter_range(r1, c1, r2, c2):
                v = cell.val
                if v[0] == "error" or v[0] == "empty":
                    continue
                if v[0] == needle[0] and v[1] == needle[1]:
                    pos = (cell.r - r1) + (cell.c - c1) + 1
                    return num_val(pos * SCALE)
            return err_val("#N/A")

        if name == "INDEX":
            range_arg = self._eval_range_or_scalar(args[0], sheet_name)
            row_val = self._eval_scalar_safe(args[1], sheet_name)
            col_val = self._eval_scalar_safe(args[2], sheet_name) if len(args) >= 3 else num_val(ONE)
            if range_arg[0] == "error":
                return range_arg
            if is_error(row_val):
                return row_val
            if is_error(col_val):
                return col_val
            if range_arg[0] != "range_arg":
                return err_val("#VALUE!")
            _, sh, r1, c1, r2, c2 = range_arg
            r_scaled = to_number(row_val)
            c_scaled = to_number(col_val)
            if r_scaled % SCALE != ZERO or c_scaled % SCALE != ZERO:
                return err_val("#REF!")
            ri = r_scaled // SCALE
            ci = c_scaled // SCALE
            if ri < 1 or ri > (r2 - r1 + 1) or ci < 1 or ci > (c2 - c1 + 1):
                return err_val("#REF!")
            cell = sh.get(r1 + ri - 1, c1 + ci - 1)
            return cell.val if cell is not None else EMPTY

        return err_val("#NAME?")
