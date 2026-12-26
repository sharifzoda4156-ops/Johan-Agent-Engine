"""Независимая сверка файла книги gridbook версии 2 на Python."""
import json
import re
import sys
import unicodedata

SCALE_DIGITS = 12
SCALE = 10 ** 12
LIMIT = 10 ** 18 * SCALE
MAX_ROW = 100000
MAX_COL = 702
MAX_FORMULA_LENGTH = 8192
MAX_DEPTH = 64
ERROR_CODES = {"#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!"}


class BadFile(Exception):
    pass


class ParseError(Exception):
    pass


class Fail(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class Err:
    __slots__ = ("code",)

    def __init__(self, code):
        self.code = code

    def __eq__(self, other):
        return isinstance(other, Err) and self.code == other.code


def is_err(v):
    return isinstance(v, Err)


def is_letter(ch):
    return unicodedata.category(ch).startswith("L")


def is_num_char(ch):
    return unicodedata.category(ch).startswith("N")


def is_ident_start(ch):
    return ch == "_" or is_letter(ch)


def is_ident_cont(ch):
    return ch == "_" or is_letter(ch) or is_num_char(ch)


def is_identifier(s):
    if not s:
        return False
    if not is_ident_start(s[0]):
        return False
    if any(not is_ident_cont(ch) for ch in s[1:]):
        return False
    if re.fullmatch(r"[A-Za-z]{1,3}[0-9]+", s):
        return False
    return True


def is_sheet_name(s):
    if not isinstance(s, str):
        return False
    if not (1 <= len(s) <= 64):
        return False
    return all(ord(ch) > 0x1F for ch in s)


def col_name(col):
    out = ""
    while col > 0:
        out = chr(65 + (col - 1) % 26) + out
        col = (col - 1) // 26
    return out


def col_number(name):
    n = 0
    for ch in name.upper():
        n = n * 26 + ord(ch) - 64
    return n


def cell_name(row, col):
    return f"{col_name(col)}{row}"


def parse_cell_letters(letters, row):
    letters = letters.upper()
    if len(letters) > 2:
        raise ParseError("address out of bounds")
    col = col_number(letters)
    if col < 1 or col > MAX_COL or row < 1 or row > MAX_ROW:
        raise ParseError("address out of bounds")
    return col, row


def div_round(num, den):
    if den == 0:
        raise ValueError("zero denominator")
    neg = (num < 0) != (den < 0)
    a = -num if num < 0 else num
    b = -den if den < 0 else den
    q, r = divmod(a, b)
    if r * 2 >= b:
        q += 1
    return -q if neg else q


def parse_decimal(text, limit=True):
    m = re.fullmatch(r"([+-]?)([0-9]*)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?", text)
    if not m:
        return None
    sign_text, int_raw, frac_raw, exp_text = m.groups()
    frac_raw = frac_raw or ""
    if int_raw == "" and frac_raw == "":
        return None
    digits_str = int_raw + frac_raw
    frac_len = len(frac_raw) - int(exp_text or 0)
    digits_str = digits_str.lstrip("0") or "0"
    if frac_len < 0:
        digits_str += "0" * (-frac_len)
        frac_len = 0
    if len(digits_str) > 5000:
        return None
    digits = int(digits_str)
    if frac_len <= SCALE_DIGITS:
        scaled = digits * (10 ** (SCALE_DIGITS - frac_len))
    else:
        scaled = div_round(digits, 10 ** (frac_len - SCALE_DIGITS))
    if sign_text == "-":
        scaled = -scaled
    if limit and abs(scaled) >= LIMIT:
        return None
    return scaled


def format_number(scaled):
    if scaled == 0:
        return "0"
    neg = scaled < 0
    a = -scaled if neg else scaled
    int_part, frac_part = divmod(a, SCALE)
    out = str(int_part)
    if frac_part:
        frac = str(frac_part).rjust(SCALE_DIGITS, "0").rstrip("0")
        out += "." + frac
    return ("-" if neg else "") + out


def in_range(x):
    return abs(x) < LIMIT


def to_number(v):
    if v is None:
        return 0
    if isinstance(v, bool):
        return SCALE if v else 0
    if type(v) is int:
        return v
    raise Fail("#VALUE!")


def to_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if type(v) is int:
        return format_number(v)
    if isinstance(v, Err):
        return v.code
    return v


def to_condition(v):
    if v is None:
        return False
    if isinstance(v, bool):
        return v
    if type(v) is int:
        return v != 0
    raise Fail("#VALUE!")


def type_rank(v):
    if type(v) is int:
        return 0
    if isinstance(v, str):
        return 1
    return 2


def compare_values(a, b):
    if a is None and b is None:
        return 0
    if a is None:
        if type(b) is int:
            a = 0
        elif isinstance(b, bool):
            a = False
        elif isinstance(b, str):
            a = ""
    elif b is None:
        if type(a) is int:
            b = 0
        elif isinstance(a, bool):
            b = False
        elif isinstance(a, str):
            b = ""
    if isinstance(a, bool):
        ra = 2
    elif type(a) is int:
        ra = 0
    elif isinstance(a, str):
        ra = 1
    else:
        ra = 3
    if isinstance(b, bool):
        rb = 2
    elif type(b) is int:
        rb = 0
    elif isinstance(b, str):
        rb = 1
    else:
        rb = 3
    if ra != rb:
        return -1 if ra < rb else 1
    if type(a) is int:
        return -1 if a < b else (1 if a > b else 0)
    if isinstance(a, bool):
        if a == b:
            return 0
        return 1 if a else -1
    return -1 if a < b else (1 if a > b else 0)


def same_type_value(a, b):
    if isinstance(a, bool) != isinstance(b, bool):
        return False
    if type(a) is not type(b):
        return False
    return a == b


# ---------------- Лексер и парсер формул ----------------

def lex_formula(src):
    tokens = []
    pos = 0
    n = len(src)
    while pos < n:
        ch = src[pos]
        if ch.isspace():
            pos += 1
            continue
        if "0" <= ch <= "9":
            m = re.match(r"[0-9]+(?:\.[0-9]+)?", src[pos:])
            tokens.append(("number", m.group(0)))
            pos += len(m.group(0))
            continue
        if ch == '"':
            i = pos + 1
            out = []
            while i < n:
                if src[i] == '"':
                    if i + 1 < n and src[i + 1] == '"':
                        out.append('"')
                        i += 2
                    else:
                        i += 1
                        break
                else:
                    out.append(src[i])
                    i += 1
            else:
                raise ParseError("unterminated string")
            tokens.append(("string", "".join(out)))
            pos = i
            continue
        if ch == "'":
            i = pos + 1
            out = []
            while i < n:
                if src[i] == "'":
                    if i + 1 < n and src[i + 1] == "'":
                        out.append("'")
                        i += 2
                    else:
                        i += 1
                        if i >= n or src[i] != "!":
                            raise ParseError("expected !")
                        i += 1
                        break
                else:
                    out.append(src[i])
                    i += 1
            else:
                raise ParseError("unterminated sheet")
            sheet = "".join(out)
            if not is_sheet_name(sheet):
                raise ParseError("bad sheet")
            tokens.append(("sheet", sheet))
            pos = i
            continue
        if ch == "$":
            m = re.match(r"\$?[A-Za-z]+\$?[0-9]+", src[pos:])
            if not m:
                raise ParseError("bad cell")
            text = m.group(0)
            end = pos + len(text)
            if end < n and (is_ident_cont(src[end]) or src[end] == "$"):
                raise ParseError("bad cell")
            cm = re.fullmatch(r"(\$?)([A-Za-z]+)(\$?)([0-9]+)", text)
            col, row = parse_cell_letters(cm.group(2), int(cm.group(4)))
            tokens.append(("cell", (col, row, cm.group(1) == "$", cm.group(3) == "$")))
            pos = end
            continue
        if ch == "#":
            if src.startswith("#REF!", pos):
                tokens.append(("error", "#REF!"))
                pos += 5
                continue
            raise ParseError("bad #")
        if is_ident_start(ch):
            i = pos + 1
            while i < n and is_ident_cont(src[i]):
                i += 1
            ident = src[pos:i]
            if i < n and src[i] == "!":
                if not is_identifier(ident) or not is_sheet_name(ident):
                    raise ParseError("bad sheet")
                tokens.append(("sheet", ident))
                pos = i + 1
                continue
            if re.fullmatch(r"[A-Za-z]{1,3}", ident) and i < n and src[i] == "$":
                rm = re.match(r"\$[0-9]+", src[i:])
                if rm:
                    cell_text = ident + rm.group(0)
                    end = i + len(rm.group(0))
                    if end < n and (is_ident_cont(src[end]) or src[end] == "$"):
                        raise ParseError("bad cell")
                    cm = re.fullmatch(r"([A-Za-z]+)(\$?)([0-9]+)", cell_text)
                    col, row = parse_cell_letters(cm.group(1), int(cm.group(3)))
                    tokens.append(("cell", (col, row, False, cm.group(2) == "$")))
                    pos = end
                    continue
            if re.fullmatch(r"[A-Za-z]{1,3}[0-9]+", ident):
                cm = re.fullmatch(r"([A-Za-z]+)([0-9]+)", ident)
                col, row = parse_cell_letters(cm.group(1), int(cm.group(2)))
                tokens.append(("cell", (col, row, False, False)))
                pos = i
                continue
            up = ident.upper()
            if i >= n or src[i] != "(":
                if up == "TRUE":
                    tokens.append(("bool", True))
                    pos = i
                    continue
                if up == "FALSE":
                    tokens.append(("bool", False))
                    pos = i
                    continue
            tokens.append(("word", ident))
            pos = i
            continue
        two = src[pos:pos + 2]
        if two in ("<>", "<=", ">="):
            tokens.append(("symbol", two))
            pos += 2
            continue
        if ch in "=<>+-*/&(),:":
            tokens.append(("symbol", ch))
            pos += 1
            continue
        raise ParseError(f"bad char at {pos}")
    return tokens


KNOWN_ARGS = {
    "SUM": (1, 10 ** 9), "MIN": (1, 10 ** 9), "MAX": (1, 10 ** 9),
    "AVERAGE": (1, 10 ** 9), "COUNT": (1, 10 ** 9), "AND": (1, 10 ** 9),
    "OR": (1, 10 ** 9), "CONCAT": (1, 10 ** 9), "IF": (2, 3), "IFERROR": (2, 2),
    "NOT": (1, 1), "ROUND": (1, 2), "ABS": (1, 1), "LEN": (1, 1),
    "SUMIF": (2, 3), "MATCH": (2, 2), "INDEX": (2, 3),
}


class Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.pos = 0
        self.depth = 0

    def tok(self):
        if self.pos < len(self.tokens):
            return self.tokens[self.pos]
        return ("end", None)

    def is_sym(self, text):
        t, v = self.tok()
        return t == "symbol" and v == text

    def eat(self, text):
        if not self.is_sym(text):
            raise ParseError(f"expected {text}")
        self.pos += 1

    def enter(self):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise ParseError("too deep")

    def leave(self):
        self.depth -= 1

    def binary(self, ops, next_fn):
        args = [next_fn()]
        op_list = []
        while True:
            t, v = self.tok()
            if t == "symbol" and v in ops:
                op_list.append(v)
                self.pos += 1
                args.append(next_fn())
            else:
                break
        if not op_list:
            return args[0]
        return ("binary", op_list, args)

    def comparison(self):
        return self.binary(["=", "<>", "<", "<=", ">", ">="], self.concat)

    def concat(self):
        return self.binary(["&"], self.sum)

    def sum(self):
        return self.binary(["+", "-"], self.product)

    def product(self):
        return self.binary(["*", "/"], self.unary)

    def unary(self):
        t, v = self.tok()
        if t == "symbol" and v in ("+", "-"):
            self.pos += 1
            self.enter()
            arg = self.unary()
            self.leave()
            return ("unary", v, arg)
        return self.primary()

    def primary(self):
        t, v = self.tok()
        if t == "number":
            self.pos += 1
            if not re.fullmatch(r"[0-9]+(?:\.[0-9]+)?", v):
                raise ParseError("bad number")
            n = parse_decimal(v, limit=True)
            if n is None:
                raise ParseError("number out of range")
            return ("num", n)
        if t == "string":
            self.pos += 1
            return ("str", v)
        if t == "bool":
            self.pos += 1
            return ("bool", v)
        if t == "error":
            self.pos += 1
            return ("err", v)
        if t == "sheet":
            self.pos += 1
            return self.reference(v)
        if t == "cell":
            return self.reference(None)
        if t == "word":
            self.pos += 1
            if self.is_sym("("):
                return self.call(v)
            return ("name", v)
        if t == "symbol" and v == "(":
            self.pos += 1
            self.enter()
            inner = self.comparison()
            self.eat(")")
            self.leave()
            return ("paren", inner)
        raise ParseError("unexpected token")

    def cell(self):
        t, v = self.tok()
        if t != "cell":
            raise ParseError("expected cell")
        self.pos += 1
        return v

    def reference(self, sheet):
        col, row, col_abs, row_abs = self.cell()
        if not self.is_sym(":"):
            return ("ref", sheet, col, row)
        self.pos += 1
        col2, row2, _, _ = self.cell()
        r1, r2 = min(row, row2), max(row, row2)
        c1, c2 = min(col, col2), max(col, col2)
        return ("range", sheet, r1, c1, r2, c2)

    def call(self, name):
        upper = name.upper()
        self.eat("(")
        self.enter()
        args = []
        if not self.is_sym(")"):
            args.append(self.comparison())
            while self.is_sym(","):
                self.pos += 1
                args.append(self.comparison())
        self.eat(")")
        self.leave()
        if upper in KNOWN_ARGS:
            lo, hi = KNOWN_ARGS[upper]
            if not (lo <= len(args) <= hi):
                raise ParseError("wrong arg count")
        return ("call", upper, args)


def parse_formula(formula):
    if not isinstance(formula, str) or not formula.startswith("="):
        raise ParseError("formula must start with =")
    if len(formula) > MAX_FORMULA_LENGTH:
        raise ParseError("formula too long")
    parser = Parser(lex_formula(formula[1:]))
    tree = parser.comparison()
    if parser.tok()[0] != "end":
        raise ParseError("trailing tokens")
    return tree


# ---------------- Разбор значений ячеек ----------------

NUMBER_RE = re.compile(r"^[+-]?[0-9]+(?:\.[0-9]+)?$")


def parse_input_value(inp):
    if inp == "":
        return "empty", None
    if inp.startswith("'"):
        return "text", inp[1:]
    if NUMBER_RE.match(inp):
        n = parse_decimal(inp)
        if n is None:
            raise BadFile("number out of range")
        return "number", n
    up = inp.upper()
    if up == "TRUE":
        return "bool", True
    if up == "FALSE":
        return "bool", False
    return "text", inp


def value_type(v):
    if v is None:
        return "empty"
    if isinstance(v, Err):
        return "error"
    if type(v) is int:
        return "number"
    if isinstance(v, bool):
        return "bool"
    return "text"


def value_to_json(v):
    if v is None:
        return None
    if isinstance(v, Err):
        return v.code
    if type(v) is int:
        return format_number(v)
    if isinstance(v, bool):
        return v
    return v


def parse_name_ref(text):
    if text == "#REF!":
        return None
    if not isinstance(text, str):
        raise BadFile("bad name ref")
    bang = text.rfind("!")
    if bang < 1:
        raise BadFile("bad name ref")
    raw_sheet = text[:bang]
    rest = text[bang + 1:]
    if raw_sheet.startswith("'"):
        if len(raw_sheet) < 2 or not raw_sheet.endswith("'"):
            raise BadFile("bad sheet quote")
        sheet = raw_sheet[1:-1].replace("''", "'")
    else:
        sheet = raw_sheet
    if not is_sheet_name(sheet):
        raise BadFile("bad sheet name")
    if "$" in rest:
        if rest.count("$") > 4:
            raise BadFile("bad name ref")
    parts = rest.split(":")
    if len(parts) > 2:
        raise BadFile("bad name ref")
    coords = []
    for part in parts:
        m = re.fullmatch(r"\$?([A-Za-z]+)\$?([0-9]+)", part)
        if not m:
            raise BadFile("bad name cell")
        try:
            col, row = parse_cell_letters(m.group(1), int(m.group(2)))
        except ParseError:
            raise BadFile("bad name cell")
        coords.append((col, row))
    if len(coords) == 1:
        return (sheet, coords[0][0], coords[0][1], coords[0][0], coords[0][1])
    c1, r1 = coords[0]
    c2, r2 = coords[1]
    return (sheet, min(c1, c2), min(r1, r2), max(c1, c2), max(r1, r2))


# ---------------- Вычисление ----------------

def is_range_arg(arg):
    while arg[0] == "paren":
        arg = arg[1]
    return arg[0] in ("ref", "range", "name")


class Evaluator:
    def __init__(self, wb):
        self.wb = wb

    def cell_value(self, sheet_name, row, col):
        sheet = self.wb.sheets.get(sheet_name)
        if sheet is None:
            raise Fail("#REF!")
        cell = sheet.cells.get((row, col))
        if cell is None:
            return None
        return cell.value

    def eval(self, node, formula_sheet):
        t = node[0]
        if t == "num":
            return node[1]
        if t == "str":
            return node[1]
        if t == "bool":
            return node[1]
        if t == "err":
            raise Fail(node[1])
        if t == "paren":
            return self.eval(node[1], formula_sheet)
        if t == "ref":
            _, sheet, col, row = node
            target = sheet if sheet is not None else formula_sheet
            v = self.cell_value(target, row, col)
            if is_err(v):
                raise Fail(v.code)
            return v
        if t == "range":
            raise Fail("#VALUE!")
        if t == "name":
            meta = self.wb.names.get(node[1], "missing")
            if meta == "missing":
                raise Fail("#NAME?")
            if meta is None:
                raise Fail("#REF!")
            sheet, c1, r1, c2, r2 = meta
            if sheet not in self.wb.sheets:
                raise Fail("#REF!")
            if c1 != c2 or r1 != r2:
                raise Fail("#VALUE!")
            v = self.cell_value(sheet, r1, c1)
            if is_err(v):
                raise Fail(v.code)
            return v
        if t == "unary":
            _, op, arg = node
            v = to_number(self.eval(arg, formula_sheet))
            if op == "-":
                r = -v
                if not in_range(r):
                    raise Fail("#NUM!")
                return r
            return v
        if t == "binary":
            _, ops, args = node
            vals = [self.eval(a, formula_sheet) for a in args]
            acc = vals[0]
            for i, op in enumerate(ops):
                acc = self.binary_value(op, acc, vals[i + 1])
            return acc
        if t == "call":
            return self.call(node[1], node[2], formula_sheet)
        raise ParseError("unknown node")

    def binary_value(self, op, a, b):
        if op in ("+", "-"):
            x = to_number(a)
            y = to_number(b)
            r = x + y if op == "+" else x - y
            if not in_range(r):
                raise Fail("#NUM!")
            return r
        if op == "*":
            r = div_round(to_number(a) * to_number(b), SCALE)
            if not in_range(r):
                raise Fail("#NUM!")
            return r
        if op == "/":
            x = to_number(a)
            y = to_number(b)
            if y == 0:
                raise Fail("#DIV/0!")
            r = div_round(x * SCALE, y)
            if not in_range(r):
                raise Fail("#NUM!")
            return r
        if op == "&":
            return to_text(a) + to_text(b)
        if op == "=":
            return compare_values(a, b) == 0
        if op == "<>":
            return compare_values(a, b) != 0
        if op == "<":
            return compare_values(a, b) < 0
        if op == "<=":
            return compare_values(a, b) <= 0
        if op == ">":
            return compare_values(a, b) > 0
        if op == ">=":
            return compare_values(a, b) >= 0
        raise ParseError("unknown op")

    def range_from_node(self, node, formula_sheet):
        while node[0] == "paren":
            node = node[1]
        t = node[0]
        if t == "ref":
            _, sheet, col, row = node
            target = sheet if sheet is not None else formula_sheet
            if target not in self.wb.sheets:
                raise Fail("#REF!")
            return (target, row, col, row, col)
        if t == "range":
            _, sheet, r1, c1, r2, c2 = node
            target = sheet if sheet is not None else formula_sheet
            if target not in self.wb.sheets:
                raise Fail("#REF!")
            return (target, r1, c1, r2, c2)
        if t == "name":
            meta = self.wb.names.get(node[1], "missing")
            if meta == "missing":
                raise Fail("#NAME?")
            if meta is None:
                raise Fail("#REF!")
            sheet, c1, r1, c2, r2 = meta
            if sheet not in self.wb.sheets:
                raise Fail("#REF!")
            return (sheet, r1, c1, r2, c2)
        raise Fail("#VALUE!")

    def range_size(self, r):
        return (r[3] - r[1] + 1, r[4] - r[2] + 1)

    def range_entries(self, r):
        sheet_name, r1, c1, r2, c2 = r
        sheet = self.wb.sheets.get(sheet_name)
        if sheet is None:
            raise Fail("#REF!")
        for row, col, cell in sheet.iter_rect(r1, c1, r2, c2):
            yield cell.value, row, col

    def cell_at(self, r, row, col):
        return self.cell_value(r[0], row, col)

    def call(self, name, args, formula_sheet):
        fn = getattr(self, "fn_" + name, None)
        if fn is None:
            raise Fail("#NAME?")
        return fn(args, formula_sheet)

    def eval_scalar(self, node, formula_sheet):
        while node[0] == "paren":
            node = node[1]
        return self.eval(node, formula_sheet)

    def _numbers_of(self, args, sheet):
        out = []
        for arg in args:
            if is_range_arg(arg):
                r = self.range_from_node(arg, sheet)
                for v, _row, _col in self.range_entries(r):
                    if is_err(v):
                        raise Fail(v.code)
                    if type(v) is int:
                        out.append(v)
            else:
                v = self.eval_scalar(arg, sheet)
                if is_err(v):
                    raise Fail(v.code)
                out.append(to_number(v))
        return out

    def fn_SUM(self, args, sheet):
        total = 0
        for x in self._numbers_of(args, sheet):
            total += x
        if not in_range(total):
            raise Fail("#NUM!")
        return total

    def fn_MIN(self, args, sheet):
        vals = self._numbers_of(args, sheet)
        return min(vals) if vals else 0

    def fn_MAX(self, args, sheet):
        vals = self._numbers_of(args, sheet)
        return max(vals) if vals else 0

    def fn_AVERAGE(self, args, sheet):
        vals = self._numbers_of(args, sheet)
        if not vals:
            raise Fail("#DIV/0!")
        r = div_round(sum(vals), len(vals))
        if not in_range(r):
            raise Fail("#NUM!")
        return r

    def fn_COUNT(self, args, sheet):
        count = 0
        for arg in args:
            try:
                if is_range_arg(arg):
                    r = self.range_from_node(arg, sheet)
                    res = 0
                    for v, _row, _col in self.range_entries(r):
                        if type(v) is int:
                            res += 1
                    count += res
                else:
                    v = self.eval_scalar(arg, sheet)
                    if type(v) is int:
                        count += 1
            except Fail:
                pass
        return count * SCALE

    def fn_IF(self, args, sheet):
        cond = self.eval_scalar(args[0], sheet)
        if to_condition(cond):
            return self.eval_scalar(args[1], sheet)
        if len(args) > 2:
            return self.eval_scalar(args[2], sheet)
        return False

    def fn_IFERROR(self, args, sheet):
        try:
            return self.eval_scalar(args[0], sheet)
        except Fail:
            return self.eval_scalar(args[1], sheet)

    def fn_AND(self, args, sheet):
        return self._and_or(args, sheet, True)

    def fn_OR(self, args, sheet):
        return self._and_or(args, sheet, False)

    def _and_or(self, args, sheet, is_and):
        values = 0
        result = is_and
        first_error = None
        for arg in args:
            if is_range_arg(arg):
                try:
                    r = self.range_from_node(arg, sheet)
                except Fail as e:
                    if first_error is None:
                        first_error = e.code
                    continue
                for v, _row, _col in self.range_entries(r):
                    if is_err(v):
                        if first_error is None:
                            first_error = v.code
                        continue
                    if v is None or isinstance(v, str):
                        continue
                    values += 1
                    truth = v is True or (type(v) is int and v != 0)
                    if is_and:
                        if not truth:
                            result = False
                    elif truth:
                        result = True
            else:
                try:
                    v = self.eval_scalar(arg, sheet)
                    if is_err(v):
                        if first_error is None:
                            first_error = v.code
                    elif isinstance(v, str):
                        if first_error is None:
                            first_error = "#VALUE!"
                    else:
                        values += 1
                        truth = False if v is None else (v is True or (type(v) is int and v != 0))
                        if is_and:
                            if not truth:
                                result = False
                        elif truth:
                            result = True
                except Fail as e:
                    if first_error is None:
                        first_error = e.code
        if first_error is not None:
            raise Fail(first_error)
        if values == 0:
            raise Fail("#VALUE!")
        return result

    def fn_NOT(self, args, sheet):
        return not to_condition(self.eval_scalar(args[0], sheet))

    def fn_ROUND(self, args, sheet):
        x = to_number(self.eval_scalar(args[0], sheet))
        digits = 0
        if len(args) > 1:
            digits = to_number(self.eval_scalar(args[1], sheet))
        if digits % SCALE != 0:
            raise Fail("#NUM!")
        d = digits // SCALE
        if d < -12 or d > 12:
            raise Fail("#NUM!")
        unit = 10 ** (SCALE_DIGITS - d)
        r = div_round(x, unit) * unit
        if not in_range(r):
            raise Fail("#NUM!")
        return r

    def fn_ABS(self, args, sheet):
        return abs(to_number(self.eval_scalar(args[0], sheet)))

    def fn_LEN(self, args, sheet):
        return len(to_text(self.eval_scalar(args[0], sheet))) * SCALE

    def fn_CONCAT(self, args, sheet):
        out = []
        for arg in args:
            if is_range_arg(arg):
                r = self.range_from_node(arg, sheet)
                for v, _row, _col in self.range_entries(r):
                    if is_err(v):
                        raise Fail(v.code)
                    out.append(to_text(v))
            else:
                v = self.eval_scalar(arg, sheet)
                if is_err(v):
                    raise Fail(v.code)
                out.append(to_text(v))
        return "".join(out)

    def fn_SUMIF(self, args, sheet):
        where = self.range_from_node(args[0], sheet)
        criterion = self.eval_scalar(args[1], sheet)
        if is_err(criterion):
            raise Fail(criterion.code)
        what = self.range_from_node(args[2], sheet) if len(args) > 2 else where
        rw = self.range_size(where)
        rt = self.range_size(what)
        if rw != rt:
            raise Fail("#VALUE!")
        match = matcher_for(criterion)
        total = 0
        for v, row, col in self.range_entries(where):
            if not match(v):
                continue
            wv = self.cell_at(what, what[1] + (row - where[1]), what[2] + (col - where[2]))
            if is_err(wv):
                raise Fail(wv.code)
            if type(wv) is int:
                total += wv
        if not in_range(total):
            raise Fail("#NUM!")
        return total

    def fn_MATCH(self, args, sheet):
        x = self.eval_scalar(args[0], sheet)
        if is_err(x):
            raise Fail(x.code)
        if x is None:
            x = 0
        r = self.range_from_node(args[1], sheet)
        rows, cols = self.range_size(r)
        if rows != 1 and cols != 1:
            raise Fail("#VALUE!")
        found = 0
        for v, row, col in self.range_entries(r):
            if found:
                break
            if is_err(v) or v is None:
                continue
            if not same_type_value(v, x):
                continue
            if compare_values(v, x) != 0:
                continue
            found = (row - r[1]) * cols + (col - r[2]) + 1
        if not found:
            raise Fail("#N/A")
        return found * SCALE

    def fn_INDEX(self, args, sheet):
        r = self.range_from_node(args[0], sheet)
        rows, cols = self.range_size(r)
        rv = to_number(self.eval_scalar(args[1], sheet))
        cv = to_number(self.eval_scalar(args[2], sheet)) if len(args) > 2 else SCALE
        if rv % SCALE != 0 or cv % SCALE != 0:
            raise Fail("#REF!")
        row = rv // SCALE
        col = cv // SCALE
        if row < 1 or row > rows or col < 1 or col > cols:
            raise Fail("#REF!")
        v = self.cell_at(r, r[1] + row - 1, r[2] + col - 1)
        if is_err(v):
            raise Fail(v.code)
        return v


def parse_criterion_operand(rem):
    if rem == "":
        return ""
    if rem.startswith("'"):
        return rem[1:]
    if NUMBER_RE.match(rem):
        n = parse_decimal(rem, limit=False)
        if n is not None:
            return n
    up = rem.upper()
    if up == "TRUE":
        return True
    if up == "FALSE":
        return False
    return rem


def matcher_for(criterion):
    op = "="
    operand = criterion
    if isinstance(criterion, str):
        found = None
        for cand in ("<=", ">=", "<>", "=", "<", ">"):
            if criterion.startswith(cand):
                found = cand
                break
        if found is not None:
            op = found
            operand = parse_criterion_operand(criterion[len(found):])
        elif criterion == "":
            op = "="
            operand = 0
        else:
            op = "="
            operand = criterion
    elif criterion is None:
        op = "="
        operand = 0
    def match(v):
        if v is None or is_err(v):
            return False
        if op == "=":
            return same_type_value(v, operand)
        if op == "<>":
            if isinstance(v, bool) != isinstance(operand, bool) or type(v) is not type(operand):
                return True
            return compare_values(v, operand) != 0
        if isinstance(v, bool) != isinstance(operand, bool) or type(v) is not type(operand):
            return False
        c = compare_values(v, operand)
        if op == "<":
            return c < 0
        if op == "<=":
            return c <= 0
        if op == ">":
            return c > 0
        return c >= 0
    return match


# ---------------- Книга и граф ----------------

class Cell:
    __slots__ = ("kind", "ast", "value", "input")

    def __init__(self, kind, ast=None, value=None, inp=None):
        self.kind = kind
        self.ast = ast
        self.value = value
        self.input = inp


class Sheet:
    def __init__(self, name):
        self.name = name
        self.cells = {}  # (row,col) -> Cell
        self.entries = []  # sorted (row,col,cell)

    def build_entries(self):
        self.entries = [(r, c, self.cells[(r, c)]) for (r, c) in sorted(self.cells)]
        self.entry_rows = [e[0] for e in self.entries]

    def iter_rect(self, r1, c1, r2, c2):
        import bisect
        i = bisect.bisect_left(self.entry_rows, r1)
        n = len(self.entries)
        while i < n:
            row, col, cell = self.entries[i]
            if row > r2:
                break
            if c1 <= col <= c2:
                yield row, col, cell
            i += 1


class Workbook:
    def __init__(self):
        self.sheets = {}
        self.names = {}
        self.mismatches = []
        self.cell_count = 0
        self.formula_count = 0


def parse_sheet_ref(text):
    if not isinstance(text, str):
        raise BadFile("bad ref")
    return parse_name_ref(text)


def load_workbook(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        raise BadFile("cannot read")
    if not isinstance(data, dict):
        raise BadFile("root")
    if data.get("v") != 2 or isinstance(data.get("v"), bool):
        raise BadFile("version")
    sheets_data = data.get("sheets")
    if not isinstance(sheets_data, list) or not sheets_data:
        raise BadFile("sheets")
    names_data = data.get("names", {})
    if not isinstance(names_data, dict):
        raise BadFile("names")
    wb = Workbook()
    for sd in sheets_data:
        if not isinstance(sd, dict) or not isinstance(sd.get("name"), str):
            raise BadFile("sheet")
        name = sd["name"]
        if not is_sheet_name(name) or name in wb.sheets:
            raise BadFile("sheet name")
        cells_data = sd.get("cells")
        if not isinstance(cells_data, dict):
            raise BadFile("cells")
        sheet = Sheet(name)
        for addr, rec in cells_data.items():
            m = re.fullmatch(r"([A-Z]+)([0-9]+)", addr) if isinstance(addr, str) else None
            if not m:
                raise BadFile("cell address")
            try:
                col, row = parse_cell_letters(m.group(1), int(m.group(2)))
            except ParseError:
                raise BadFile("cell address")
            if cell_name(row, col) != addr:
                raise BadFile("cell address")
            if not isinstance(rec, dict) or not isinstance(rec.get("input"), str):
                raise BadFile("cell")
            if "type" not in rec or "value" not in rec:
                raise BadFile("cell")
            inp = rec["input"]
            if inp.startswith("="):
                try:
                    ast = parse_formula(inp)
                except ParseError:
                    raise BadFile("formula")
                cell = Cell("formula", ast=ast, value=None)
                wb.formula_count += 1
                if inp != "":
                    wb.cell_count += 1
            else:
                typ, val = parse_input_value(inp)
                cell = Cell("value", value=val, inp=inp)
                if typ != "empty":
                    wb.cell_count += 1
            sheet.cells[(row, col)] = cell
        sheet.build_entries()
        wb.sheets[name] = sheet
    for nname, ref in names_data.items():
        if not isinstance(ref, str):
            raise BadFile("name ref")
        wb.names[nname] = parse_name_ref(ref)
    return wb, data


def formula_cells(wb):
    out = []
    for sheet in wb.sheets.values():
        for (r, c), cell in sheet.cells.items():
            if cell.kind == "formula":
                out.append((sheet.name, r, c, cell))
    return out


def collect_dep_indices(wb, formula_sheet, ast, cell_index):
    deps = []
    def walk(node):
        t = node[0]
        if t == "ref":
            _, sheet, col, row = node
            target = sheet if sheet is not None else formula_sheet
            sh = wb.sheets.get(target)
            if sh is None:
                return
            idx = cell_index.get((target, row, col))
            if idx is not None:
                deps.append(idx)
        elif t == "range":
            _, sheet, r1, c1, r2, c2 = node
            target = sheet if sheet is not None else formula_sheet
            sh = wb.sheets.get(target)
            if sh is None:
                return
            for row, col, cell in sh.iter_rect(r1, c1, r2, c2):
                if cell.kind == "formula":
                    idx = cell_index.get((target, row, col))
                    if idx is not None:
                        deps.append(idx)
        elif t == "name":
            meta = wb.names.get(node[1], "missing")
            if meta == "missing" or meta is None:
                return
            sheet, c1, r1, c2, r2 = meta
            sh = wb.sheets.get(sheet)
            if sh is None:
                return
            for row, col, cell in sh.iter_rect(r1, c1, r2, c2):
                if cell.kind == "formula":
                    idx = cell_index.get((sheet, row, col))
                    if idx is not None:
                        deps.append(idx)
        elif t == "paren":
            walk(node[1])
        elif t == "unary":
            walk(node[2])
        elif t == "binary":
            for a in node[2]:
                walk(a)
        elif t == "call":
            for a in node[2]:
                walk(a)
    walk(ast)
    return deps


def evaluate_workbook(wb):
    cells = formula_cells(wb)
    n = len(cells)
    cell_index = {}
    for i, (sheet_name, r, c, cell) in enumerate(cells):
        cell_index[(sheet_name, r, c)] = i
    adj = []
    for i, (sheet_name, r, c, cell) in enumerate(cells):
        deps = collect_dep_indices(wb, sheet_name, cell.ast, cell_index)
        seen = set()
        arr = []
        for d in deps:
            if d not in seen:
                seen.add(d)
                arr.append(d)
        adj.append(arr)
    # Косараджу итеративно: порядок завершения
    visited = bytearray(n)
    order = []
    for start in range(n):
        if visited[start]:
            continue
        stack = [(start, 0)]
        visited[start] = 1
        while stack:
            v, ni = stack[-1]
            if ni < len(adj[v]):
                w = adj[v][ni]
                stack[-1] = (v, ni + 1)
                if not visited[w]:
                    visited[w] = 1
                    stack.append((w, 0))
            else:
                stack.pop()
                order.append(v)
    radj = [[] for _ in range(n)]
    for v, arr in enumerate(adj):
        for w in arr:
            radj[w].append(v)
    assigned = bytearray(n)
    comps = []
    for start in reversed(order):
        if assigned[start]:
            continue
        comp = []
        st = [start]
        assigned[start] = 1
        while st:
            v = st.pop()
            comp.append(v)
            for w in radj[v]:
                if not assigned[w]:
                    assigned[w] = 1
                    st.append(w)
        comps.append(comp)
    # comps в порядке от зависимых к зависимостям; разворачиваем
    comps.reverse()
    cyclic = [False] * n
    for comp in comps:
        if len(comp) > 1 or comp[0] in adj[comp[0]]:
            for i in comp:
                cyclic[i] = True
    for i, (sheet_name, r, c, cell) in enumerate(cells):
        if cyclic[i]:
            cell.value = Err("#CYCLE!")
    ev = Evaluator(wb)
    for comp in comps:
        if len(comp) > 1 or comp[0] in adj[comp[0]]:
            continue
        i = comp[0]
        sheet_name, r, c, cell = cells[i]
        try:
            v = ev.eval(cell.ast, sheet_name)
            if is_err(v):
                raise Fail(v.code)
            if v is None:
                v = 0
            cell.value = v
        except Fail as e:
            cell.value = Err(e.code)
        except ParseError:
            raise BadFile("formula")


def compare_workbook(wb, data):
    mismatches = []
    for sd in data["sheets"]:
        sheet_name = sd["name"]
        sheet = wb.sheets[sheet_name]
        cells_data = sd["cells"]
        entries = []
        for addr, rec in cells_data.items():
            m = re.fullmatch(r"([A-Z]+)([0-9]+)", addr)
            col, row = parse_cell_letters(m.group(1), int(m.group(2)))
            entries.append((row, col, addr, rec))
        entries.sort(key=lambda e: (e[0], e[1]))
        for row, col, addr, rec in entries:
            cell = sheet.cells.get((row, col))
            exp_type = value_type(cell.value)
            exp_value = value_to_json(cell.value)
            stored = {"type": rec.get("type"), "value": rec.get("value")}
            if stored["type"] != exp_type or stored["value"] != exp_value or isinstance(stored["value"], bool) != isinstance(exp_value, bool):
                mismatches.append({
                    "at": addr,
                    "expected": {"type": exp_type, "value": exp_value},
                    "sheet": sheet_name,
                    "stored": stored,
                })
    return mismatches


def check(path):
    try:
        wb, data = load_workbook(path)
        evaluate_workbook(wb)
    except BadFile:
        return {"error": "BAD_FILE"}
    mismatches = compare_workbook(wb, data)
    result = {"cells": wb.cell_count, "formulas": wb.formula_count}
    if mismatches:
        result["ok"] = False
        result["mismatches"] = mismatches
    else:
        result["ok"] = True
    return result


def canonical_json(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def run(path):
    result = check(path)
    sys.stdout.write(canonical_json(result) + "\n")
    if "error" in result:
        return 2
    return 0 if result.get("ok") else 1
