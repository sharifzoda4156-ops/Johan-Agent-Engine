"""Лексер и парсер формул (раздел 3) с плоскими цепочками chain и контролем лимитов."""

import re

from .address import (
    ParseError,
    is_ident_part,
    is_ident_start,
    is_identifier,
    is_valid_sheet_name,
    parse_cell_part,
)
from .decimal_math import parse_decimal_string

MAX_FORMULA_LEN = 8192
MAX_NESTING = 64

KNOWN_ARITY = {
    "SUM": (1, None),
    "MIN": (1, None),
    "MAX": (1, None),
    "AVERAGE": (1, None),
    "COUNT": (1, None),
    "IF": (2, 3),
    "IFERROR": (2, 2),
    "AND": (1, None),
    "OR": (1, None),
    "NOT": (1, 1),
    "ROUND": (1, 2),
    "ABS": (1, 1),
    "LEN": (1, 1),
    "CONCAT": (1, None),
    "SUMIF": (2, 3),
    "MATCH": (2, 2),
    "INDEX": (2, 3),
}

_NUMBER_RE = re.compile(r"[0-9]+(?:\.[0-9]+)?")
_CELL_RE = re.compile(r"\$?[A-Za-z]{1,3}\$?[0-9]+")


def tokenize(formula: str):
    if not isinstance(formula, str) or not formula.startswith("="):
        raise ParseError("formula must start with =")
    if len(formula) > MAX_FORMULA_LEN:
        raise ParseError("formula too long")

    src = formula[1:]
    n = len(src)
    pos = 0
    tokens = []

    while pos < n:
        ch = src[pos]
        if ch.isspace():
            pos += 1
            continue

        # Число
        if "0" <= ch <= "9":
            m = _NUMBER_RE.match(src, pos)
            text = m.group(0)
            ok, val = parse_decimal_string(text, allow_sign=False)
            if not ok:
                raise ParseError("number out of range")
            tokens.append(("number", val))
            pos = m.end()
            continue

        # Строковый литерал "..." ("" -> ")
        if ch == '"':
            i = pos + 1
            chars = []
            closed = False
            while i < n:
                c = src[i]
                if c == '"':
                    if i + 1 < n and src[i + 1] == '"':
                        chars.append('"')
                        i += 2
                        continue
                    closed = True
                    i += 1
                    break
                chars.append(c)
                i += 1
            if not closed:
                raise ParseError("unclosed string")
            tokens.append(("string", "".join(chars)))
            pos = i
            continue

        # Имя листа в апострофах '...'!
        if ch == "'":
            i = pos + 1
            chars = []
            closed = False
            while i < n:
                c = src[i]
                if c == "'":
                    if i + 1 < n and src[i + 1] == "'":
                        chars.append("'")
                        i += 2
                        continue
                    if i + 1 < n and src[i + 1] == "!":
                        closed = True
                        i += 2
                        break
                    raise ParseError("expected ! after sheet quote")
                chars.append(c)
                i += 1
            if not closed:
                raise ParseError("unclosed sheet quote")
            sheet = "".join(chars)
            if not is_valid_sheet_name(sheet):
                raise ParseError("invalid sheet name")
            tokens.append(("sheet", sheet))
            pos = i
            continue

        # Ошибка #REF!
        if ch == "#":
            if src.startswith("#REF!", pos):
                tokens.append(("error", "#REF!"))
                pos += 5
                continue
            raise ParseError("unknown error literal")

        # Ссылка на ячейку с ведущим $
        if ch == "$":
            m = _CELL_RE.match(src, pos)
            if not m:
                raise ParseError("bad cell ref")
            end = m.end()
            if end < n and is_ident_part(src[end]):
                raise ParseError("bad cell ref suffix")
            r, c, _, _ = parse_cell_part(m.group(0), allow_dollar=True)
            tokens.append(("cell", (r, c)))
            pos = end
            continue

        # Слово, имя листа без апострофов или адрес без $
        if is_ident_start(ch):
            i = pos + 1
            while i < n and is_ident_part(src[i]):
                i += 1
            word = src[pos:i]
            if i < n and src[i] == "!":
                if not is_identifier(word) or not is_valid_sheet_name(word):
                    raise ParseError("invalid unquoted sheet")
                tokens.append(("sheet", word))
                pos = i + 1
                continue
            # Проверяем, не адрес ли (или похожее на адрес)
            m = _CELL_RE.match(src, pos)
            if m and m.end() == i:
                r, c, _, _ = parse_cell_part(word, allow_dollar=True)
                tokens.append(("cell", (r, c)))
                pos = i
                continue
            # Проверка, не содержит ли слово вида A$1 (часть до $)
            if i < n and src[i] == "$":
                m = _CELL_RE.match(src, pos)
                if m:
                    end = m.end()
                    if end == n or not is_ident_part(src[end]):
                        r, c, _, _ = parse_cell_part(m.group(0), allow_dollar=True)
                        tokens.append(("cell", (r, c)))
                        pos = end
                        continue
            tokens.append(("word", word))
            pos = i
            continue

        # Операторы и пунктуация
        two = src[pos : pos + 2]
        if two in ("<>", "<=", ">="):
            tokens.append(("symbol", two))
            pos += 2
            continue
        if ch in "=<>&+-*/(),:":
            tokens.append(("symbol", ch))
            pos += 1
            continue

        raise ParseError(f"unexpected char at {pos}")

    return tokens


class _Parser:
    def __init__(self, tokens):
        self.tokens = tokens
        self.n = len(tokens)
        self.pos = 0
        self.depth = 0

    def peek(self):
        return self.tokens[self.pos] if self.pos < self.n else ("end", "")

    def is_sym(self, s: str) -> bool:
        tok = self.peek()
        return tok[0] == "symbol" and tok[1] == s

    def eat(self, s: str):
        if not self.is_sym(s):
            raise ParseError(f"expected {s}")
        self.pos += 1

    def enter(self):
        self.depth += 1
        if self.depth > MAX_NESTING:
            raise ParseError("nesting too deep")

    def leave(self):
        self.depth -= 1

    def binary_chain(self, ops, next_fn):
        first = next_fn()
        tok = self.peek()
        if not (tok[0] == "symbol" and tok[1] in ops):
            return first
        rest = []
        while True:
            tok = self.peek()
            if tok[0] == "symbol" and tok[1] in ops:
                self.pos += 1
                rest.append((tok[1], next_fn()))
            else:
                break
        return ("chain", first, rest)

    def comparison(self):
        return self.binary_chain(("=", "<>", "<", "<=", ">", ">="), self.concat)

    def concat(self):
        return self.binary_chain(("&",), self.sum_expr)

    def sum_expr(self):
        return self.binary_chain(("+", "-"), self.product)

    def product(self):
        return self.binary_chain(("*", "/"), self.unary)

    def unary(self):
        if self.is_sym("-") or self.is_sym("+"):
            op = self.peek()[1]
            self.pos += 1
            self.enter()
            arg = self.unary()
            self.leave()
            return ("unary", op, arg)
        return self.primary()

    def primary(self):
        tok_type, tok_val = self.peek()
        self.pos += 1
        if tok_type == "number":
            return ("number", tok_val)
        if tok_type == "string":
            return ("text", tok_val)
        if tok_type == "error":
            return ("error", tok_val)
        if tok_type == "sheet":
            return self.reference(tok_val)
        if tok_type == "cell":
            self.pos -= 1
            return self.reference(None)
        if tok_type == "word":
            if self.is_sym("("):
                return self.call(tok_val.upper())
            up = tok_val.upper()
            if up == "TRUE":
                return ("bool", True)
            if up == "FALSE":
                return ("bool", False)
            return ("name", tok_val)
        if tok_type == "symbol" and tok_val == "(":
            self.enter()
            expr = self.comparison()
            self.eat(")")
            self.leave()
            return ("paren", expr)
        raise ParseError("unexpected token")

    def cell(self):
        tok_type, tok_val = self.peek()
        if tok_type != "cell":
            raise ParseError("expected cell")
        self.pos += 1
        return tok_val

    def reference(self, sheet):
        r1, c1 = self.cell()
        if not self.is_sym(":"):
            return ("ref", sheet, r1, c1)
        self.pos += 1
        r2, c2 = self.cell()
        return ("range", sheet, min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2))

    def call(self, name: str):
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
        arity = KNOWN_ARITY.get(name)
        if arity is not None:
            lo, hi = arity
            if len(args) < lo or (hi is not None and len(args) > hi):
                raise ParseError(f"wrong arity for {name}")
        return ("call", name, args)


def parse_formula(formula: str):
    parser = _Parser(tokenize(formula))
    ast = parser.comparison()
    if parser.peek()[0] != "end":
        raise ParseError("trailing tokens")
    return ast


def extract_deps(ast, owner_sheet: str):
    """Статические зависимости формулы (включая невыбранные ветки)."""
    refs = []
    ranges = []
    names = set()

    def visit(node):
        kind = node[0]
        if kind == "ref":
            sh = node[1] if node[1] is not None else owner_sheet
            refs.append((sh, node[2], node[3]))
        elif kind == "range":
            sh = node[1] if node[1] is not None else owner_sheet
            ranges.append((sh, node[2], node[3], node[4], node[5]))
        elif kind == "name":
            names.add(node[1])
        elif kind == "paren":
            visit(node[1])
        elif kind == "unary":
            visit(node[2])
        elif kind == "chain":
            visit(node[1])
            for _, right in node[2]:
                visit(right)
        elif kind == "call":
            for arg in node[2]:
                visit(arg)

    visit(ast)
    return refs, ranges, names
