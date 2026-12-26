"""Независимая сверка файла книги gridbook версии 2."""
import bisect
import json
import math
import re
import sys
import unicodedata

sys.setrecursionlimit(20000)

SCALE = 10 ** 12
LIMIT = 10 ** 18 * SCALE
MAX_ROW = 100000
MAX_COL = 702

ERROR_CODES = {"#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!"}
ARITY = {
    "SUM": (1, None), "MIN": (1, None), "MAX": (1, None), "AVERAGE": (1, None),
    "COUNT": (1, None), "CONCAT": (1, None), "AND": (1, None), "OR": (1, None),
    "IF": (2, 3), "IFERROR": (2, 2), "NOT": (1, 1), "ROUND": (1, 2),
    "ABS": (1, 1), "LEN": (1, 1), "SUMIF": (2, 3), "MATCH": (2, 2), "INDEX": (2, 3),
}


class BadFile(Exception):
    pass


class ParseError(Exception):
    pass


class Fail(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class CellError:
    __slots__ = ("code",)

    def __init__(self, code):
        self.code = code


def is_error(v):
    return isinstance(v, CellError)


def is_num(v):
    return type(v) is int


# ---------- числа ----------

DEC_RE = re.compile(r"^([+-]?)([0-9]+)(?:\.([0-9]+))?$")


def parse_decimal(text):
    m = DEC_RE.match(text)
    if not m:
        return None
    neg = m.group(1) == "-"
    int_part = m.group(2)
    frac = m.group(3) or ""
    digits = int_part + frac
    n = int(digits)
    if len(frac) <= 12:
        units = n * (10 ** (12 - len(frac)))
    else:
        pow10 = 10 ** (len(frac) - 12)
        units, rem = divmod(n, pow10)
        if rem * 2 >= pow10:
            units += 1
    if neg and units:
        units = -units
    return units


def in_limit(n):
    return -LIMIT < n < LIMIT


def check_limit(n):
    if not in_limit(n):
        raise Fail("#NUM!")
    return n


def format_number(n):
    if n == 0:
        return "0"
    neg = n < 0
    a = -n if neg else n
    int_part, frac = divmod(a, SCALE)
    fs = "" if frac == 0 else str(frac).rjust(12, "0").rstrip("0")
    return ("-" if neg else "") + str(int_part) + ("." + fs if fs else "")


def round_half_away(num, den):
    if den == 0:
        raise Fail("#DIV/0!")
    sign = 1
    if num < 0:
        sign = -sign
        num = -num
    if den < 0:
        sign = -sign
        den = -den
    q, r = divmod(num, den)
    if r * 2 >= den:
        q += 1
    return -q if sign < 0 and q else q


def add_num(a, b):
    return check_limit(a + b)


def sub_num(a, b):
    return check_limit(a - b)


def mul_num(a, b):
    return check_limit(round_half_away(a * b, SCALE))


def div_num(a, b):
    if b == 0:
        raise Fail("#DIV/0!")
    return check_limit(round_half_away(a * SCALE, b))


def neg_num(a):
    return check_limit(-a)


def abs_num(a):
    return check_limit(-a if a < 0 else a)


def average_num(total, count):
    if count == 0:
        raise Fail("#DIV/0!")
    return check_limit(round_half_away(total, count))


def round_num(n, digits):
    if digits >= 12:
        return check_limit(n)
    factor = 10 ** (12 - digits)
    neg = n < 0
    a = -n if neg else n
    q, r = divmod(a, factor)
    if r * 2 >= factor:
        q += 1
    res = (-q if neg and q else q) * factor
    return check_limit(res)


# ---------- значения ----------

def to_number(v):
    if v is None:
        return 0
    if type(v) is bool:
        return SCALE if v else 0
    if type(v) is int:
        return v
    if is_error(v):
        raise Fail(v.code)
    raise Fail("#VALUE!")


def to_text(v):
    if v is None:
        return ""
    if type(v) is bool:
        return "TRUE" if v else "FALSE"
    if type(v) is int:
        return format_number(v)
    if is_error(v):
        return v.code
    return str(v)


def to_condition(v):
    if v is None:
        return False
    if type(v) is bool:
        return v
    if type(v) is int:
        return v != 0
    if is_error(v):
        raise Fail(v.code)
    raise Fail("#VALUE!")


def type_of(v):
    if v is None:
        return "empty"
    if type(v) is bool:
        return "bool"
    if type(v) is int:
        return "number"
    if is_error(v):
        return "error"
    return "text"


def public_value(v):
    if v is None:
        return None
    if type(v) is bool:
        return v
    if type(v) is int:
        return format_number(v)
    if is_error(v):
        return v.code
    return v


def same_value(a, b):
    if a is None or b is None:
        return a is None and b is None
    if type(a) is not type(b):
        return False
    if is_error(a):
        return a.code == b.code
    return a == b


def compare_values(a, b):
    if a is None and b is None:
        return 0
    if a is None:
        if type(b) is int:
            a = 0
        elif type(b) is str:
            a = ""
        elif type(b) is bool:
            a = False
    elif b is None:
        if type(a) is int:
            b = 0
        elif type(a) is str:
            b = ""
        elif type(a) is bool:
            b = False
    def rank(v):
        if type(v) is int:
            return 0
        if type(v) is str:
            return 1
        return 2
    ra, rb = rank(a), rank(b)
    if ra != rb:
        return -1 if ra < rb else 1
    if ra == 0 or ra == 1:
        return 0 if a == b else (-1 if a < b else 1)
    if a == b:
        return 0
    return 1 if a else -1


def parse_input(input_text):
    if input_text == "":
        return None
    if input_text[0] == "'":
        return input_text[1:]
    if re.match(r"^[+-]?[0-9]+(?:\.[0-9]+)?$", input_text):
        n = parse_decimal(input_text)
        if n is None or not in_limit(n):
            raise BadFile()
        return n
    up = input_text.upper()
    if up == "TRUE":
        return True
    if up == "FALSE":
        return False
    return input_text


def parse_condition_input(text):
    if text == "":
        return ""
    if text[0] == "'":
        return text[1:]
    if re.match(r"^[+-]?[0-9]+(?:\.[0-9]+)?$", text):
        n = parse_decimal(text)
        if n is None:
            return text
        if not in_limit(n):
            raise Fail("#NUM!")
        return n
    up = text.upper()
    if up == "TRUE":
        return True
    if up == "FALSE":
        return False
    return text


# ---------- адреса и имена ----------

def is_letter(ch):
    return unicodedata.category(ch).startswith("L")


def is_ndigit(ch):
    return unicodedata.category(ch).startswith("Nd")


def is_ident_char(ch):
    return ch == "_" or is_letter(ch) or is_ndigit(ch)


def is_identifier(name):
    if not name:
        return False
    if not (name[0] == "_" or is_letter(name[0])):
        return False
    for ch in name[1:]:
        if not is_ident_char(ch):
            return False
    if re.match(r"^[A-Za-z]{1,3}[0-9]+$", name):
        return False
    return True


def is_range_name(name):
    return is_identifier(name) and name.upper() not in ("TRUE", "FALSE")


def valid_sheet_name(name):
    return isinstance(name, str) and 1 <= len(name) <= 64 and all(ord(ch) > 0x1F for ch in name)


def col_number(name):
    n = 0
    for ch in name.upper():
        if ch < "A" or ch > "Z":
            return -1
        n = n * 26 + ord(ch) - 64
    return n


def col_name(col):
    s = ""
    n = col
    while n > 0:
        s = chr(65 + ((n - 1) % 26)) + s
        n = (n - 1) // 26
    return s


def parse_cell(addr, allow_dollar=False):
    pat = r"^\$?([A-Za-z]{1,3})\$?([1-9][0-9]*)$" if allow_dollar else r"^([A-Za-z]{1,3})([1-9][0-9]*)$"
    m = re.match(pat, addr)
    if not m:
        raise ParseError("bad cell")
    col = col_number(m.group(1))
    row = int(m.group(2))
    if not (1 <= row <= MAX_ROW and 1 <= col <= MAX_COL):
        raise ParseError("cell out of range")
    return row, col


def format_sheet_name(name):
    if is_identifier(name):
        return name
    return "'" + name.replace("'", "''") + "'"


def format_name_ref(sheet, r1, c1, r2, c2, is_range):
    head = format_sheet_name(sheet) + "!"
    if not is_range or (r1 == r2 and c1 == c2):
        return head + "$" + col_name(c1) + "$" + str(r1)
    return head + "$" + col_name(c1) + "$" + str(r1) + ":$" + col_name(c2) + "$" + str(r2)


def parse_canonical_name_ref(s):
    d = parse_ref_string(s)
    if d[0] == "ref_error":
        if s != "#REF!":
            raise BadFile()
        return d
    _, sheet, r1, c1, r2, c2, is_range = d
    if format_name_ref(sheet, r1, c1, r2, c2, is_range) != s:
        raise BadFile()
    return d


def parse_ref_string(s):
    if s == "#REF!":
        return ("ref_error",)
    sheet = None
    rest = None
    if s.startswith("'"):
        i = 1
        name = []
        closed = False
        while i < len(s):
            if s[i] == "'":
                if i + 1 < len(s) and s[i + 1] == "'":
                    name.append("'")
                    i += 2
                    continue
                closed = True
                i += 1
                break
            name.append(s[i])
            i += 1
        if not closed or i >= len(s) or s[i] != "!":
            raise BadFile()
        sheet = "".join(name)
        rest = s[i + 1:]
    else:
        idx = s.find("!")
        if idx < 1:
            raise BadFile()
        sheet = s[:idx]
        rest = s[idx + 1:]
    if not valid_sheet_name(sheet):
        raise BadFile()
    parts = rest.split(":")
    if len(parts) > 2:
        raise BadFile()
    r1, c1 = parse_cell(parts[0], allow_dollar=True)
    if len(parts) == 1:
        return ("ref", sheet, r1, c1, r1, c1, False)
    r2, c2 = parse_cell(parts[1], allow_dollar=True)
    return ("ref", sheet, min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2), True)


# ---------- лексер и парсер формул ----------

def cell_at(src, pos):
    i = pos
    if i < len(src) and src[i] == "$":
        i += 1
    start = i
    while i < len(src) and ("A" <= src[i] <= "Z" or "a" <= src[i] <= "z"):
        i += 1
    letters = src[start:i]
    if not 1 <= len(letters) <= 3:
        return None
    if i < len(src) and src[i] == "$":
        i += 1
    digit_start = i
    while i < len(src) and "0" <= src[i] <= "9":
        i += 1
    if i == digit_start:
        return None
    if i < len(src) and (is_ident_char(src[i]) or src[i] == "$"):
        return None
    return i, letters, src[digit_start:i]


def tokenize(src):
    out = []
    pos = 0
    n = len(src)
    while pos < n:
        ch = src[pos]
        if ch.isspace():
            pos += 1
            continue
        if ch == '"':
            i = pos + 1
            text = []
            closed = False
            while i < n:
                if src[i] == '"':
                    if i + 1 < n and src[i + 1] == '"':
                        text.append('"')
                        i += 2
                        continue
                    closed = True
                    i += 1
                    break
                text.append(src[i])
                i += 1
            if not closed:
                raise ParseError()
            out.append(("string", "".join(text)))
            pos = i
            continue
        if ch == "'":
            i = pos + 1
            name = []
            closed = False
            while i < n:
                if src[i] == "'":
                    if i + 1 < n and src[i + 1] == "'":
                        name.append("'")
                        i += 2
                        continue
                    closed = True
                    i += 1
                    break
                name.append(src[i])
                i += 1
            if not closed or i >= n or src[i] != "!":
                raise ParseError()
            nm = "".join(name)
            if not valid_sheet_name(nm):
                raise ParseError()
            out.append(("sheet", nm))
            pos = i + 1
            continue
        if ch == "#":
            if src.startswith("#REF!", pos):
                out.append(("error", "#REF!"))
                pos += 5
                continue
            raise ParseError()
        if "0" <= ch <= "9":
            i = pos
            while i < n and "0" <= src[i] <= "9":
                i += 1
            if i < n and src[i] == ".":
                i += 1
                st = i
                while i < n and "0" <= src[i] <= "9":
                    i += 1
                if i == st:
                    raise ParseError()
            val = parse_decimal(src[pos:i])
            if val is None or not in_limit(val):
                raise ParseError()
            out.append(("number", val))
            pos = i
            continue
        if ch == "$" or ("A" <= ch <= "Z") or ("a" <= ch <= "z"):
            cell = cell_at(src, pos)
            if cell:
                end, letters, row_text = cell
                if len(row_text) > 1 and row_text[0] == "0":
                    raise ParseError()
                col = col_number(letters)
                row = int(row_text)
                if not (1 <= row <= MAX_ROW and 1 <= col <= MAX_COL):
                    raise ParseError()
                out.append(("cell", (row, col)))
                pos = end
                continue
            if ch == "$":
                raise ParseError()
            i = pos
            while i < n and is_ident_char(src[i]):
                i += 1
            word = src[pos:i]
            if i < n and src[i] == "!":
                if not is_identifier(word) or not valid_sheet_name(word):
                    raise ParseError()
                out.append(("sheet", word))
                pos = i + 1
                continue
            out.append(("word", word))
            pos = i
            continue
        if ch == "_" or is_letter(ch):
            i = pos
            while i < n and is_ident_char(src[i]):
                i += 1
            word = src[pos:i]
            if i < n and src[i] == "!":
                if not is_identifier(word) or not valid_sheet_name(word):
                    raise ParseError()
                out.append(("sheet", word))
                pos = i + 1
                continue
            out.append(("word", word))
            pos = i
            continue
        two = src[pos:pos + 2]
        if two in ("<>", "<=", ">="):
            out.append(("symbol", two))
            pos += 2
            continue
        if ch in "=<>&+-*/(),:":
            out.append(("symbol", ch))
            pos += 1
            continue
        raise ParseError()
    return out


class Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.pos = 0

    def tok(self):
        if self.pos < len(self.tokens):
            return self.tokens[self.pos]
        return ("end", "")

    def is_sym(self, v):
        t = self.tok()
        return t[0] == "symbol" and t[1] == v

    def eat(self, v):
        if not self.is_sym(v):
            raise ParseError()
        self.pos += 1

    def chain(self, ops, nxt, depth):
        args = [nxt(depth)]
        syms = []
        while self.tok()[0] == "symbol" and self.tok()[1] in ops:
            syms.append(self.tok()[1])
            self.pos += 1
            args.append(nxt(depth))
        if not syms:
            return args[0]
        return ("chain", syms, args)

    def comparison(self, depth):
        return self.chain(("=", "<>", "<", "<=", ">", ">="), self.concat, depth)

    def concat(self, depth):
        return self.chain(("&",), self.sum, depth)

    def sum(self, depth):
        return self.chain(("+", "-"), self.product, depth)

    def product(self, depth):
        return self.chain(("*", "/"), self.unary, depth)

    def unary(self, depth):
        if self.is_sym("-") or self.is_sym("+"):
            if depth + 1 > 64:
                raise ParseError()
            op = self.tok()[1]
            self.pos += 1
            return ("unary", op, self.unary(depth + 1))
        return self.primary(depth)

    def cell_token(self):
        t = self.tok()
        if t[0] != "cell":
            raise ParseError()
        self.pos += 1
        return t[1]

    def reference(self, sheet):
        r1, c1 = self.cell_token()
        if not self.is_sym(":"):
            return ("ref", sheet, r1, c1)
        self.pos += 1
        r2, c2 = self.cell_token()
        return ("range", sheet, min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2))

    def call(self, name, depth):
        if depth + 1 > 64:
            raise ParseError()
        self.eat("(")
        args = []
        if not self.is_sym(")"):
            args.append(self.comparison(depth + 1))
            while self.is_sym(","):
                self.pos += 1
                args.append(self.comparison(depth + 1))
        self.eat(")")
        if name in ARITY:
            lo, hi = ARITY[name]
            if len(args) < lo or (hi is not None and len(args) > hi):
                raise ParseError()
        return ("call", name, args)

    def primary(self, depth):
        t = self.tok()
        if t[0] == "number":
            self.pos += 1
            return ("lit", t[1])
        if t[0] == "string":
            self.pos += 1
            return ("lit", t[1])
        if t[0] == "error":
            self.pos += 1
            return ("err", t[1])
        if t[0] == "sheet":
            self.pos += 1
            return self.reference(t[1])
        if t[0] == "cell":
            return self.reference(None)
        if t[0] == "word":
            self.pos += 1
            word = t[1]
            if self.is_sym("("):
                return self.call(word.upper(), depth)
            up = word.upper()
            if up == "TRUE":
                return ("lit", True)
            if up == "FALSE":
                return ("lit", False)
            if not is_identifier(word):
                raise ParseError()
            return ("name", word)
        if self.is_sym("("):
            if depth + 1 > 64:
                raise ParseError()
            self.pos += 1
            inner = self.comparison(depth + 1)
            self.eat(")")
            return ("group", inner)
        raise ParseError()


def parse_formula(text):
    if not isinstance(text, str) or not text.startswith("="):
        raise ParseError()
    if len(text) > 8192:
        raise ParseError()
    tokens = tokenize(text[1:])
    if not tokens:
        raise ParseError()
    p = Parser(tokens)
    tree = p.comparison(0)
    if p.tok()[0] != "end":
        raise ParseError()
    return tree


# ---------- книга и вычисление ----------

class RangeVal:
    __slots__ = ("sheet_name", "sheet", "r1", "c1", "r2", "c2")

    def __init__(self, sheet_name, sheet, r1, c1, r2, c2):
        self.sheet_name = sheet_name
        self.sheet = sheet
        self.r1 = r1
        self.c1 = c1
        self.r2 = r2
        self.c2 = c2


class Cell:
    __slots__ = ("input", "ast", "formula", "value", "row", "col", "addr")

    def __init__(self, input_text, ast, formula, value, row, col, addr):
        self.input = input_text
        self.ast = ast
        self.formula = formula
        self.value = value
        self.row = row
        self.col = col
        self.addr = addr


class Sheet:
    def __init__(self, name):
        self.name = name
        self.cells = {}
        self._sorted = None
        self._version = 0

    def set(self, addr, cell):
        self.cells[addr] = cell
        self._sorted = None
        self._version += 1

    def sorted_entries(self):
        if self._sorted is None:
            arr = sorted(
                ((c.row, c.col, addr, c) for addr, c in self.cells.items()),
                key=lambda x: (x[0], x[1]),
            )
            self._sorted = arr
        return self._sorted

    def query_rect(self, r1, c1, r2, c2):
        if r1 > r2 or c1 > c2 or not self.cells:
            return []
        arr = self.sorted_entries()
        lo, hi = 0, len(arr)
        while lo < hi:
            mid = (lo + hi) // 2
            if arr[mid][0] < r1:
                lo = mid + 1
            else:
                hi = mid
        out = []
        for i in range(lo, len(arr)):
            row, col, addr, cell = arr[i]
            if row > r2:
                break
            if c1 <= col <= c2:
                out.append((row, col, addr, cell))
        return out


def unwrap_group(node):
    while node[0] == "group":
        node = node[1]
    return node


def is_range_node(node):
    t = unwrap_group(node)[0]
    return t in ("ref", "range", "name")


class Evaluator:
    def __init__(self, sheets, names):
        self.sheets = sheets
        self.names = names

    def cell_value(self, sheet_name, row, col):
        sh = self.sheets.get(sheet_name)
        if sh is None:
            raise Fail("#REF!")
        cell = sh.cells.get(col_name(col) + str(row))
        return cell.value if cell is not None else None

    def resolve_range(self, node, formula_sheet):
        n = unwrap_group(node)
        if n[0] == "ref":
            sheet_name = n[1] if n[1] is not None else formula_sheet
            sh = self.sheets.get(sheet_name)
            if sh is None:
                raise Fail("#REF!")
            return RangeVal(sheet_name, sh, n[2], n[3], n[2], n[3])
        if n[0] == "range":
            sheet_name = n[1] if n[1] is not None else formula_sheet
            sh = self.sheets.get(sheet_name)
            if sh is None:
                raise Fail("#REF!")
            return RangeVal(sheet_name, sh, n[2], n[3], n[4], n[5])
        if n[0] == "name":
            d = self.names.get(n[1])
            if d is None:
                raise Fail("#NAME?")
            if d[0] == "ref_error":
                raise Fail("#REF!")
            _, sheet_name, r1, c1, r2, c2, _is_range = d
            sh = self.sheets.get(sheet_name)
            if sh is None:
                raise Fail("#REF!")
            return RangeVal(sheet_name, sh, r1, c1, r2, c2)
        raise Fail("#VALUE!")

    def range_arg(self, node, formula_sheet):
        if not is_range_node(node):
            raise Fail("#VALUE!")
        return self.resolve_range(node, formula_sheet)

    def eval_scalar(self, node, formula_sheet):
        v = self.eval_node(node, formula_sheet)
        if isinstance(v, RangeVal):
            raise Fail("#VALUE!")
        if is_error(v):
            raise Fail(v.code)
        return v

    def eval_node(self, node, formula_sheet):
        t = node[0]
        if t == "lit":
            return node[1]
        if t == "err":
            raise Fail(node[1])
        if t == "ref":
            sheet_name = node[1] if node[1] is not None else formula_sheet
            return self.cell_value(sheet_name, node[2], node[3])
        if t == "range":
            return self.resolve_range(node, formula_sheet)
        if t == "name":
            d = self.names.get(node[1])
            if d is None:
                raise Fail("#NAME?")
            if d[0] == "ref_error":
                raise Fail("#REF!")
            _, sheet_name, r1, c1, r2, c2, is_range = d
            if is_range:
                return self.resolve_range(node, formula_sheet)
            return self.cell_value(sheet_name, r1, c1)
        if t == "group":
            return self.eval_node(node[1], formula_sheet)
        if t == "unary":
            v = to_number(self.eval_scalar(node[2], formula_sheet))
            return neg_num(v) if node[1] == "-" else v
        if t == "chain":
            args = node[2]
            acc = self.eval_scalar(args[0], formula_sheet)
            for i, op in enumerate(node[1]):
                right = self.eval_scalar(args[i + 1], formula_sheet)
                acc = self.apply_binary(op, acc, right)
            return acc
        if t == "call":
            return self.call(node[1], node[2], formula_sheet)
        raise Fail("#VALUE!")

    def apply_binary(self, op, a, b):
        if op == "+":
            return add_num(to_number(a), to_number(b))
        if op == "-":
            return sub_num(to_number(a), to_number(b))
        if op == "*":
            return mul_num(to_number(a), to_number(b))
        if op == "/":
            x = to_number(a)
            y = to_number(b)
            if y == 0:
                raise Fail("#DIV/0!")
            return div_num(x, y)
        if op == "&":
            return to_text(a) + to_text(b)
        cmp = compare_values(a, b)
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

    def numbers_from_args(self, args, sheet):
        out = []
        for arg in args:
            if is_range_node(arg):
                rg = self.resolve_range(arg, sheet)
                for _r, _c, _a, cell in rg.sheet.query_rect(rg.r1, rg.c1, rg.r2, rg.c2):
                    v = cell.value
                    if is_error(v):
                        raise Fail(v.code)
                    if is_num(v):
                        out.append(v)
            else:
                out.append(to_number(self.eval_scalar(arg, sheet)))
        return out

    def call(self, name, args, sheet):
        if name == "SUM":
            total = 0
            for v in self.numbers_from_args(args, sheet):
                total += v
            return check_limit(total)
        if name == "MIN":
            lst = self.numbers_from_args(args, sheet)
            return min(lst) if lst else 0
        if name == "MAX":
            lst = self.numbers_from_args(args, sheet)
            return max(lst) if lst else 0
        if name == "AVERAGE":
            lst = self.numbers_from_args(args, sheet)
            total = 0
            for v in lst:
                total += v
            if not lst:
                raise Fail("#DIV/0!")
            return average_num(total, len(lst))
        if name == "COUNT":
            count = 0
            for arg in args:
                if is_range_node(arg):
                    rg = self.resolve_range(arg, sheet)
                    for _r, _c, _a, cell in rg.sheet.query_rect(rg.r1, rg.c1, rg.r2, rg.c2):
                        if is_num(cell.value):
                            count += 1
                else:
                    try:
                        v = self.eval_scalar(arg, sheet)
                        if is_num(v):
                            count += 1
                    except Fail:
                        pass
            return check_limit(count * SCALE)
        if name == "CONCAT":
            parts = []
            for arg in args:
                if is_range_node(arg):
                    rg = self.resolve_range(arg, sheet)
                    for _r, _c, _a, cell in rg.sheet.query_rect(rg.r1, rg.c1, rg.r2, rg.c2):
                        if is_error(cell.value):
                            raise Fail(cell.value.code)
                        parts.append(to_text(cell.value))
                else:
                    parts.append(to_text(self.eval_scalar(arg, sheet)))
            return "".join(parts)
        if name in ("AND", "OR"):
            vals = []
            for arg in args:
                if is_range_node(arg):
                    rg = self.resolve_range(arg, sheet)
                    for _r, _c, _a, cell in rg.sheet.query_rect(rg.r1, rg.c1, rg.r2, rg.c2):
                        v = cell.value
                        if is_error(v):
                            raise Fail(v.code)
                        if v is None or type(v) is str:
                            continue
                        vals.append(to_condition(v))
                else:
                    vals.append(to_condition(self.eval_scalar(arg, sheet)))
            if not vals:
                raise Fail("#VALUE!")
            return all(vals) if name == "AND" else any(vals)
        if name == "IF":
            cond = to_condition(self.eval_scalar(args[0], sheet))
            if cond:
                return self.eval_scalar(args[1], sheet)
            if len(args) == 3:
                return self.eval_scalar(args[2], sheet)
            return False
        if name == "IFERROR":
            try:
                return self.eval_scalar(args[0], sheet)
            except Fail:
                return self.eval_scalar(args[1], sheet)
        if name == "NOT":
            return not to_condition(self.eval_scalar(args[0], sheet))
        if name == "ROUND":
            x = to_number(self.eval_scalar(args[0], sheet))
            digits = 0
            if len(args) > 1:
                n = to_number(self.eval_scalar(args[1], sheet))
                if n % SCALE != 0:
                    raise Fail("#NUM!")
                d = n // SCALE
                if d < -12 or d > 12:
                    raise Fail("#NUM!")
                digits = d
            return round_num(x, digits)
        if name == "ABS":
            return abs_num(to_number(self.eval_scalar(args[0], sheet)))
        if name == "LEN":
            return check_limit(len(to_text(self.eval_scalar(args[0], sheet))) * SCALE)
        if name == "SUMIF":
            return self.call_sumif(args, sheet)
        if name == "MATCH":
            return self.call_match(args, sheet)
        if name == "INDEX":
            return self.call_index(args, sheet)
        raise Fail("#NAME?")

    def call_sumif(self, args, sheet):
        where = self.range_arg(args[0], sheet)
        condition = self.eval_scalar(args[1], sheet)
        what = self.range_arg(args[2], sheet) if len(args) == 3 else where
        rows = where.r2 - where.r1 + 1
        cols = where.c2 - where.c1 + 1
        if rows != what.r2 - what.r1 + 1 or cols != what.c2 - what.c1 + 1:
            raise Fail("#VALUE!")
        if condition is None:
            condition = 0
        elif type(condition) is str and condition == "":
            condition = 0
        op = "="
        sample = condition
        if type(condition) is str:
            for prefix in ("<>", "<=", ">=", "=", "<", ">"):
                if condition.startswith(prefix):
                    op = prefix
                    sample = parse_condition_input(condition[len(prefix):])
                    break
        sample_type = type_of(sample)
        total = 0
        for row, col, _addr, cell in where.sheet.query_rect(where.r1, where.c1, where.r2, where.c2):
            cv = cell.value
            if cv is None or is_error(cv):
                continue
            ct = type_of(cv)
            if op == "=":
                match = ct == sample_type and same_value(cv, sample)
            elif op == "<>":
                match = True if ct != sample_type else not same_value(cv, sample)
            elif ct != sample_type:
                match = False
            else:
                cmp = compare_values(cv, sample)
                if op == "<":
                    match = cmp < 0
                elif op == "<=":
                    match = cmp <= 0
                elif op == ">":
                    match = cmp > 0
                else:
                    match = cmp >= 0
            if not match:
                continue
            tr = what.r1 + (row - where.r1)
            tc = what.c1 + (col - where.c1)
            target_cell = what.sheet.cells.get(col_name(tc) + str(tr))
            v = target_cell.value if target_cell is not None else None
            if is_error(v):
                raise Fail(v.code)
            if is_num(v):
                total += v
        return check_limit(total)

    def call_match(self, args, sheet):
        x = self.eval_scalar(args[0], sheet)
        rg = self.range_arg(args[1], sheet)
        if x is None:
            x = 0
        rows = rg.r2 - rg.r1 + 1
        cols = rg.c2 - rg.c1 + 1
        if rows != 1 and cols != 1:
            raise Fail("#VALUE!")
        xt = type_of(x)
        for row, col, _addr, cell in rg.sheet.query_rect(rg.r1, rg.c1, rg.r2, rg.c2):
            v = cell.value
            if is_error(v):
                continue
            if type_of(v) == xt and same_value(v, x):
                idx = col - rg.c1 + 1 if rows == 1 else row - rg.r1 + 1
                return idx * SCALE
        raise Fail("#N/A")

    def call_index(self, args, sheet):
        rg = self.range_arg(args[0], sheet)
        rv = to_number(self.eval_scalar(args[1], sheet))
        cv = to_number(self.eval_scalar(args[2], sheet)) if len(args) == 3 else SCALE
        if rv % SCALE != 0 or cv % SCALE != 0:
            raise Fail("#REF!")
        r = rv // SCALE
        c = cv // SCALE
        rows = rg.r2 - rg.r1 + 1
        cols = rg.c2 - rg.c1 + 1
        if r < 1 or r > rows or c < 1 or c > cols:
            raise Fail("#REF!")
        cell = rg.sheet.cells.get(col_name(rg.c1 + c - 1) + str(rg.r1 + r - 1))
        return cell.value if cell is not None else None


def evaluate_formula(sheets, names, ast, sheet_name):
    ev = Evaluator(sheets, names)
    try:
        value = ev.eval_scalar(ast, sheet_name)
        if value is None:
            value = 0
        return value
    except Fail as e:
        return CellError(e.code)


def analyze_ast(sheets, names, ast, formula_sheet):
    cells = []
    ranges = []
    used_names = set()
    referenced_sheets = set()

    def walk(node):
        t = node[0]
        if t == "ref":
            if node[1] is not None:
                referenced_sheets.add(node[1])
            cells.append((node[1] if node[1] is not None else formula_sheet, node[2], node[3]))
        elif t == "range":
            if node[1] is not None:
                referenced_sheets.add(node[1])
            ranges.append((node[1] if node[1] is not None else formula_sheet, node[2], node[3], node[4], node[5]))
        elif t == "name":
            used_names.add(node[1])
            d = names.get(node[1])
            if d is not None and d[0] != "ref_error":
                _, sheet_name, r1, c1, r2, c2, is_range = d
                referenced_sheets.add(sheet_name)
                if is_range:
                    ranges.append((sheet_name, r1, c1, r2, c2))
                else:
                    cells.append((sheet_name, r1, c1))
        elif t == "group":
            walk(node[1])
        elif t == "unary":
            walk(node[2])
        elif t == "chain":
            for a in node[2]:
                walk(a)
        elif t == "call":
            for a in node[2]:
                walk(a)

    walk(ast)
    return cells, ranges, used_names, referenced_sheets


def evaluate_book(sheets, names):
    nodes = []
    for sh in sheets.values():
        for addr, cell in sh.cells.items():
            if cell.formula:
                cells, ranges, used, refs = analyze_ast(sheets, names, cell.ast, sh.name)
                nodes.append({
                    "idx": len(nodes), "sheet": sh, "sheet_name": sh.name,
                    "addr": addr, "cell": cell, "cells": cells, "ranges": ranges,
                    "used": used, "refs": refs,
                })
    n = len(nodes)
    adj = [[] for _ in range(n)]
    cell_to_node = {id(nd["cell"]): nd["idx"] for nd in nodes}
    for nd in nodes:
        i = nd["idx"]
        deps = set()
        for sheet_name, row, col in nd["cells"]:
            sh = sheets.get(sheet_name)
            if sh is None:
                continue
            target = sh.cells.get(col_name(col) + str(row))
            if target is not None and target.formula:
                j = cell_to_node.get(id(target))
                if j is not None:
                    deps.add(j)
        for sheet_name, r1, c1, r2, c2 in nd["ranges"]:
            sh = sheets.get(sheet_name)
            if sh is None:
                continue
            for _r, _c, _a, target in sh.query_rect(r1, c1, r2, c2):
                if target.formula:
                    j = cell_to_node.get(id(target))
                    if j is not None:
                        deps.add(j)
        adj[i] = list(deps)
    radj = [[] for _ in range(n)]
    for i in range(n):
        for j in adj[i]:
            radj[j].append(i)
    # Таржан итеративно
    is_cycle = [False] * n
    idxs = [-1] * n
    low = [0] * n
    on = [False] * n
    st = []
    timer = 0
    for root in range(n):
        if idxs[root] != -1:
            continue
        call = [[root, 0]]
        idxs[root] = low[root] = timer
        timer += 1
        st.append(root)
        on[root] = True
        while call:
            v, pi = call[-1]
            if pi < len(adj[v]):
                to = adj[v][pi]
                call[-1][1] += 1
                if idxs[to] == -1:
                    idxs[to] = low[to] = timer
                    timer += 1
                    st.append(to)
                    on[to] = True
                    call.append([to, 0])
                elif on[to]:
                    low[v] = min(low[v], idxs[to])
            else:
                call.pop()
                if call:
                    parent = call[-1][0]
                    low[parent] = min(low[parent], low[v])
                if low[v] == idxs[v]:
                    members = []
                    while True:
                        w = st.pop()
                        on[w] = False
                        members.append(w)
                        if w == v:
                            break
                    self_loop = len(members) == 1 and v in adj[v]
                    if len(members) > 1 or self_loop:
                        for m in members:
                            is_cycle[m] = True
    for nd in nodes:
        if is_cycle[nd["idx"]]:
            nd["cell"].value = CellError("#CYCLE!")
    # топологический порядок ациклических
    dep_count = [0] * n
    for i in range(n):
        if is_cycle[i]:
            continue
        dep_count[i] = sum(1 for j in adj[i] if not is_cycle[j])
    queue = [i for i in range(n) if not is_cycle[i] and dep_count[i] == 0]
    topo = []
    head = 0
    while head < len(queue):
        v = queue[head]
        head += 1
        topo.append(v)
        for dep in radj[v]:
            if is_cycle[dep]:
                continue
            dep_count[dep] -= 1
            if dep_count[dep] == 0:
                queue.append(dep)
    for i in topo:
        nd = nodes[i]
        nd["cell"].value = evaluate_formula(sheets, names, nd["cell"].ast, nd["sheet_name"])


def validate_stored_cell(raw):
    if not isinstance(raw, dict):
        raise BadFile()
    if set(raw.keys()) != {"input", "type", "value"}:
        raise BadFile()
    inp = raw["input"]
    typ = raw["type"]
    val = raw["value"]
    if not isinstance(inp, str) or not isinstance(typ, str):
        raise BadFile()
    if typ == "number":
        if not isinstance(val, str):
            raise BadFile()
        n = parse_decimal(val)
        if n is None or not in_limit(n) or format_number(n) != val:
            raise BadFile()
    elif typ == "text":
        if not isinstance(val, str):
            raise BadFile()
    elif typ == "bool":
        if type(val) is not bool:
            raise BadFile()
    elif typ == "error":
        if not isinstance(val, str) or val not in ERROR_CODES:
            raise BadFile()
    elif typ == "empty":
        if val is not None:
            raise BadFile()
    else:
        raise BadFile()
    if inp == "":
        if typ != "empty":
            raise BadFile()
    elif typ == "empty":
        raise BadFile()
    return typ


def build_sheets(data):
    sheets_data = data.get("sheets")
    if not isinstance(sheets_data, list) or not sheets_data:
        raise BadFile()
    sheets = {}
    order = []
    for sd in sheets_data:
        if not isinstance(sd, dict) or set(sd.keys()) != {"name", "cells"}:
            raise BadFile()
        name = sd.get("name")
        if not valid_sheet_name(name) or name in sheets:
            raise BadFile()
        cells_raw = sd.get("cells")
        if not isinstance(cells_raw, dict):
            raise BadFile()
        sh = Sheet(name)
        for addr, raw in cells_raw.items():
            if not isinstance(addr, str):
                raise BadFile()
            m = re.match(r"^([A-Z]{1,2})([1-9][0-9]*)$", addr)
            if not m:
                raise BadFile()
            col = col_number(m.group(1))
            row = int(m.group(2))
            if not (1 <= col <= MAX_COL and 1 <= row <= MAX_ROW):
                raise BadFile()
            stored_type = validate_stored_cell(raw)
            if stored_type == "empty":
                continue
            inp = raw["input"]
            if inp.startswith("="):
                ast = parse_formula(inp)
                cell = Cell(inp, ast, True, None, row, col, addr)
            else:
                value = parse_input(inp)
                cell = Cell(inp, None, False, value, row, col, addr)
            sh.cells[addr] = cell
        sh._sorted = None
        sheets[name] = sh
        order.append(name)
    return sheets, order


def validate_history_history(hist):
    if not isinstance(hist, dict):
        raise BadFile()
    if any(k not in {"log", "states", "undo", "redo"} for k in hist):
        raise BadFile()
    if "log" in hist:
        log = hist["log"]
        if not isinstance(log, list):
            raise BadFile()
        for entry in log:
            if not isinstance(entry, dict):
                raise BadFile()
            if any(k not in {"actions", "order"} for k in entry):
                raise BadFile()
            if not isinstance(entry.get("actions"), list):
                raise BadFile()
            if "order" in entry:
                order = entry["order"]
                if not isinstance(order, list) or any(not isinstance(x, str) for x in order):
                    raise BadFile()
    if "states" in hist:
        states = hist["states"]
        if not isinstance(states, list):
            raise BadFile()
        for sd in states:
            if not isinstance(sd, dict) or set(sd.keys()) != {"names", "sheets"}:
                raise BadFile()
            ss = sd["sheets"]
            if not isinstance(ss, list) or not ss:
                raise BadFile()
            seen = set()
            for s in ss:
                if not isinstance(s, dict) or set(s.keys()) != {"name", "cells"}:
                    raise BadFile()
                if not valid_sheet_name(s["name"]) or s["name"] in seen:
                    raise BadFile()
                seen.add(s["name"])
                if not isinstance(s["cells"], dict):
                    raise BadFile()
                for addr, raw in s["cells"].items():
                    if not isinstance(addr, str):
                        raise BadFile()
                    validate_stored_cell(raw)
            nn = sd["names"]
            if not isinstance(nn, dict):
                raise BadFile()
            for name, ref in nn.items():
                if not isinstance(name, str) or not is_range_name(name):
                    raise BadFile()
                if not isinstance(ref, str):
                    raise BadFile()
                d = parse_canonical_name_ref(ref)
                if d[0] != "ref_error" and d[1] not in seen:
                    raise BadFile()
    for stack in ("undo", "redo"):
        if stack not in hist:
            continue
        arr = hist[stack]
        if not isinstance(arr, list):
            raise BadFile()
        states_len = len(hist["states"]) if "states" in hist else 0
        for rec in arr:
            if not isinstance(rec, dict) or not isinstance(rec.get("ops"), list):
                raise BadFile()
            before = rec.get("before")
            after = rec.get("after")
            if type(before) is not int or type(after) is not int:
                raise BadFile()
            if before < 0 or after < 0 or before >= states_len or after >= states_len:
                raise BadFile()


def build_names(data, sheets):
    names_raw = data.get("names")
    if not isinstance(names_raw, dict):
        raise BadFile()
    names = {}
    for name, ref in names_raw.items():
        if not isinstance(name, str) or not is_range_name(name):
            raise BadFile()
        if not isinstance(ref, str):
            raise BadFile()
        d = parse_canonical_name_ref(ref)
        if d[0] != "ref_error" and d[1] not in sheets:
            raise BadFile()
        names[name] = d
    return names


def strict_eq(a, b):
    if type(a) is not type(b):
        return False
    if isinstance(a, (dict, list)):
        return a == b
    return a == b


def run_check(path):
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
        if not isinstance(data, dict):
            raise BadFile()
        if any(k not in {"v", "rev", "sheets", "names", "history"} for k in data):
            raise BadFile()
        if type(data.get("v")) is not int or data.get("v") != 2:
            raise BadFile()
        rev = data.get("rev")
        if type(rev) is not int or rev < 0:
            raise BadFile()
        if "sheets" not in data or "names" not in data:
            raise BadFile()
        if "history" in data:
            validate_history_history(data["history"])
        if rev > 0:
            if "history" not in data or not isinstance(data["history"], dict):
                raise BadFile()
            hist = data["history"]
            log = hist.get("log")
            if not isinstance(log, list) or len(log) < rev + 1:
                raise BadFile()
            for r in range(1, rev + 1):
                entry = log[r]
                if not isinstance(entry, dict) or not isinstance(entry.get("actions"), list) or not entry["actions"]:
                    raise BadFile()
        sheets, order = build_sheets(data)
        names = build_names(data, sheets)
        evaluate_book(sheets, names)
    except (OSError, ValueError, json.JSONDecodeError, BadFile, ParseError):
        return 2, {"error": "BAD_FILE"}
    except Fail:
        return 2, {"error": "BAD_FILE"}
    cells_count = 0
    formulas_count = 0
    mismatches = []
    for sheet_name in order:
        sh = sheets[sheet_name]
        entries = sorted(sh.cells.values(), key=lambda c: (c.row, c.col))
        # восстановим исходные сохранённые значения из файла
        for cell in entries:
            cells_count += 1
            if cell.formula:
                formulas_count += 1
        # raw по адресам
    # Соберём raw для сравнения
    raw_cells = {}
    for sd in data["sheets"]:
        raw_cells[sd["name"]] = sd["cells"]
    for sheet_name in order:
        sh = sheets[sheet_name]
        raw_map = raw_cells[sheet_name]
        entries = sorted(sh.cells.values(), key=lambda c: (c.row, c.col))
        for cell in entries:
            raw = raw_map.get(cell.addr)
            stored_type = raw.get("type") if isinstance(raw, dict) else None
            stored_value = raw.get("value") if isinstance(raw, dict) else None
            exp_type = type_of(cell.value)
            exp_value = public_value(cell.value)
            if not (strict_eq(exp_type, stored_type) and strict_eq(exp_value, stored_value)):
                mismatches.append({
                    "at": cell.addr,
                    "expected": {"type": exp_type, "value": exp_value},
                    "sheet": sheet_name,
                    "stored": {"type": stored_type, "value": stored_value},
                })
    if mismatches:
        return 1, {"cells": cells_count, "formulas": formulas_count, "mismatches": mismatches, "ok": False}
    return 0, {"cells": cells_count, "formulas": formulas_count, "ok": True}


def check(path):
    _code, result = run_check(path)
    return json.dumps(result, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
