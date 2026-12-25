"""Разбор формулы: рекурсивный спуск с приоритетами, печать канонического вида."""
import re
import unicodedata

from .lexer import FormulaError, tokenize
from .numbers import in_limit, scaled_to_string, to_scaled

MAX_FORMULA_LENGTH = 8192
MAX_FORMULA_DEPTH = 64
MAX_ROW = 100000
MAX_COL = 702  # ZZ

ARITY = {
    "SUM": (1, None), "MIN": (1, None), "MAX": (1, None), "AVERAGE": (1, None), "COUNT": (1, None),
    "IF": (2, 3), "IFERROR": (2, 2), "AND": (1, None), "OR": (1, None), "NOT": (1, 1), "ROUND": (1, 2),
    "ABS": (1, 1), "LEN": (1, 1), "CONCAT": (1, None), "SUMIF": (2, 3), "MATCH": (2, 2), "INDEX": (2, 3),
}


def bad(why):
    raise FormulaError(why)


def col_name(col):
    s = ""
    while col > 0:
        s = chr(65 + (col - 1) % 26) + s
        col = (col - 1) // 26
    return s


def col_number(name):
    n = 0
    for ch in name:
        n = n * 26 + ord(ch) - 64
    return n


def cell_name(row, col):
    return col_name(col) + str(row)


def is_cell_like(s):
    return re.fullmatch(r"[A-Za-z]{1,3}[0-9]+", s) is not None


def _letter(ch):
    return unicodedata.category(ch).startswith("L")


def _name_ok(s):
    if not s:
        return False
    for i, ch in enumerate(s):
        if _letter(ch) or ch == "_":
            continue
        if i > 0 and unicodedata.category(ch).startswith("N"):
            continue
        return False
    return True


def sheet_needs_quotes(name):
    return (not _name_ok(name)) or is_cell_like(name) or name.lower() in ("true", "false")


def sheet_text(name):
    if not sheet_needs_quotes(name):
        return name
    return "'" + name.replace("'", "''") + "'"


def order_corners(a, b):
    p, q = a, b
    if p["row"] > q["row"]:
        p = dict(p, row=q["row"], abs_row=q["abs_row"])
        q = dict(q, row=a["row"], abs_row=a["abs_row"])
    if p["col"] > q["col"]:
        p = dict(p, col=q["col"], abs_col=q["abs_col"])
        q = dict(q, col=a["col"], abs_col=a["abs_col"])
    return p, q


def _cell_text(c):
    return ("$" if c["abs_col"] else "") + col_name(c["col"]) + ("$" if c["abs_row"] else "") + str(c["row"])


def print_tree(tree):
    """Дерево -> канонический текст формулы (с ведущим `=`)."""
    return "=" + print_node(tree)


def print_node(node):
    t = node["type"]
    if t == "literal":
        v = node["value"]
        if isinstance(v, str):
            return '"' + v.replace('"', '""') + '"'
        if isinstance(v, bool):
            return "TRUE" if v else "FALSE"
        return scaled_to_string(v)
    if t == "error":
        return node["code"]
    if t == "ref":
        return ("" if node["sheet"] is None else sheet_text(node["sheet"]) + "!") + _cell_text(node["a"])
    if t == "range":
        p, q = order_corners(node["a"], node["b"])
        return ("" if node["sheet"] is None else sheet_text(node["sheet"]) + "!") + _cell_text(p) + ":" + _cell_text(q)
    if t == "name":
        return node["name"]
    if t == "paren":
        return "(" + print_node(node["inner"]) + ")"
    if t == "unary":
        return node["op"] + print_node(node["arg"])
    if t == "binary":
        return print_node(node["left"]) + node["op"] + print_node(node["right"])
    if t == "call":
        return node["name"] + "(" + ",".join(print_node(a) for a in node["args"]) + ")"
    raise ValueError(t)


def number_node(text):
    if not re.fullmatch(r"[0-9]+(\.[0-9]+)?", text):
        bad(f"неверное число {text}")
    v = to_scaled(text)
    if not in_limit(v):
        bad(f"число вне предела: {text}")
    return {"type": "literal", "value": v}


class Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.pos = 0
        self.depth = 0

    @property
    def token(self):
        if self.pos < len(self.tokens):
            return self.tokens[self.pos]
        return ("end", "")

    def is_(self, text):
        t = self.token
        return t[0] == "symbol" and t[1] == text

    def eat(self, text):
        if not self.is_(text):
            bad(f"ожидалось «{text}»")
        self.pos += 1

    def enter(self):
        self.depth += 1
        if self.depth > MAX_FORMULA_DEPTH:
            bad("слишком глубоко")

    def leave(self):
        self.depth -= 1

    def binary(self, operators, nxt):
        left = nxt()
        while True:
            t = self.token
            if t[0] == "symbol" and t[1] in operators:
                op = t[1]
                self.pos += 1
                left = {"type": "binary", "op": op, "left": left, "right": nxt()}
            else:
                return left

    def comparison(self):
        return self.binary(("=", "<>", "<", "<=", ">", ">="), self.concat)

    def concat(self):
        return self.binary(("&",), self.sum)

    def sum(self):
        return self.binary(("+", "-"), self.product)

    def product(self):
        return self.binary(("*", "/"), self.unary)

    def unary(self):
        if self.is_("-") or self.is_("+"):
            op = self.token[1]
            self.pos += 1
            self.enter()
            arg = self.unary()
            self.leave()
            return {"type": "unary", "op": op, "arg": arg}
        return self.primary()

    def primary(self):
        typ, text = self.token
        if typ == "number":
            self.pos += 1
            return number_node(text)
        if typ == "string":
            self.pos += 1
            return {"type": "literal", "value": text}
        if typ == "error":
            self.pos += 1
            if text != "#REF!":
                bad(f"неизвестная ошибка {text}")
            return {"type": "error", "code": text}
        if typ in ("quoted", "sheet"):
            self.pos += 1
            return self.reference(text)
        if typ == "cell":
            return self.reference(None)
        if typ == "word":
            self.pos += 1
            if self.is_("("):
                return self.call(text.upper())
            if text.upper() in ("TRUE", "FALSE"):
                return {"type": "literal", "value": text.upper() == "TRUE"}
            return {"type": "name", "name": text}
        if text == "(":
            self.pos += 1
            self.enter()
            inner = self.comparison()
            self.leave()
            self.eat(")")
            if inner["type"] == "range":
                return inner
            return {"type": "paren", "inner": inner}
        bad(f"неожиданное «{text}»" if text else "формула оборвана")

    def cell_token(self):
        typ, text = self.token
        if typ != "cell":
            bad("ожидался адрес")
        m = re.fullmatch(r"(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)", text)
        if not m or not re.match(r"[1-9]", m.group(4)):
            bad(f"неверный адрес: {text}")
        col = col_number(m.group(2).upper())
        row = int(m.group(4))
        if row < 1 or row > MAX_ROW or col > MAX_COL:
            bad(f"адрес за краем листа: {text}")
        self.pos += 1
        return {"row": row, "col": col, "abs_row": m.group(3) == "$", "abs_col": m.group(1) == "$"}

    def reference(self, sheet):
        a = self.cell_token()
        if not self.is_(":"):
            return {"type": "ref", "sheet": sheet, "a": a}
        self.pos += 1
        b = self.cell_token()
        p, q = order_corners(a, b)
        return {"type": "range", "sheet": sheet, "a": p, "b": q}

    def call(self, name):
        self.eat("(")
        self.enter()
        args = []
        if not self.is_(")"):
            args.append(self.comparison())
            while self.is_(","):
                self.pos += 1
                args.append(self.comparison())
        self.leave()
        self.eat(")")
        ar = ARITY.get(name)
        if ar is not None and (len(args) < ar[0] or (ar[1] is not None and len(args) > ar[1])):
            bad(f"неверное число аргументов {name}")
        return {"type": "call", "name": name, "args": args}


def parse(formula):
    """Разбор формулы целиком (с ведущим `=`)."""
    if not isinstance(formula, str) or formula[:1] != "=":
        raise FormulaError("формула должна начинаться с =")
    if len(formula) > MAX_FORMULA_LENGTH:
        bad("формула длиннее 8192 символов")
    return parse_body(formula[1:])


def parse_body(body):
    p = Parser(tokenize(body))
    tree = p.comparison()
    if p.token[0] != "end":
        bad("лишнее в конце формулы")
    return tree
