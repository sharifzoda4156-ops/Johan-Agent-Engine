"""Разбор формул и адресов.

Узлы — кортежи: ("const", значение), ("err",), ("name", имя), ("ref", лист, угол, угол),
("group", узел), ("un", знак, узел), ("chain", первый, [(оператор, узел)]), ("call", имя, аргументы).
Угол — (строка, столбец). Цепочка операторов плоская, поэтому длинная формула не уводит в рекурсию.
"""

import re
import unicodedata

from .numbers import parse_decimal

MAX_ROW = 100000
MAX_COL = 702

LEVELS = (("=", "<>", "<", "<=", ">", ">="), ("&",), ("+", "-"), ("*", "/"))
ARITY = {
    "SUM": (1, None), "MIN": (1, None), "MAX": (1, None), "AVERAGE": (1, None), "COUNT": (1, None),
    "AND": (1, None), "OR": (1, None), "CONCAT": (1, None), "IF": (2, 3), "IFERROR": (2, 2),
    "NOT": (1, 1), "ROUND": (1, 2), "ABS": (1, 1), "LEN": (1, 1), "SUMIF": (2, 3), "MATCH": (2, 2),
    "INDEX": (2, 3),
}

NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?")
STRING = re.compile(r'"(?:[^"]|"")*"')
QUOTED = re.compile(r"'((?:[^']|'')*)'!")
CELL = re.compile(r"\$?([A-Za-z]{1,3})\$?([0-9]+)")
SYMBOL = re.compile(r"<>|<=|>=|[=<>&+\-*/(),:!]")
ADDRESS_LIKE = re.compile(r"[A-Za-z]{1,3}[0-9]+")


class FormulaError(Exception):
    pass


def _letter(ch):
    # Cn — буквы из версий Unicode новее той, что знает этот Python.
    return ch == "_" or unicodedata.category(ch)[0] == "L" or unicodedata.category(ch) == "Cn"


def _word_char(ch):
    return _letter(ch) or unicodedata.category(ch) == "Nd"


def _word_end(text, pos):
    while pos < len(text) and _word_char(text[pos]):
        pos += 1
    return pos


def is_identifier(text):
    return bool(text) and _letter(text[0]) and _word_end(text, 0) == len(text) and not ADDRESS_LIKE.fullmatch(text)


def column_number(letters):
    number = 0
    for ch in letters.upper():
        number = number * 26 + ord(ch) - 64
    return number


def corner(text):
    """'$B7' -> (7, 2); None, если это не адрес внутри листа."""
    m = CELL.fullmatch(text)
    if not m or len(m.group(2)) > 7:
        return None
    row, col = int(m.group(2)), column_number(m.group(1))
    return (row, col) if 1 <= row <= MAX_ROW and col <= MAX_COL else None


def tokenize(text, pos):
    tokens = []
    while pos < len(text):
        ch = text[pos]
        start = pos
        if ch.isspace():
            pos += 1
            continue
        if ch == '"' and (m := STRING.match(text, pos)):
            kind, pos = "str", m.end()
        elif ch == "'" and (m := QUOTED.match(text, pos)):
            kind, pos = "sheet", m.end()
        elif (m := CELL.match(text, pos)) and (m.end() == len(text) or not _word_char(text[m.end()])):
            kind, pos = "cell", m.end()
        elif _letter(ch):
            kind, pos = "word", _word_end(text, pos)
        elif m := NUMBER.match(text, pos):
            kind, pos = "num", m.end()
        elif text.startswith("#REF!", pos):
            kind, pos = "err", pos + 5
        elif m := SYMBOL.match(text, pos):
            kind, pos = "sym", m.end()
        else:
            raise FormulaError(f"непонятный символ в позиции {pos + 1}")
        tokens.append((kind, text[start:pos], start, pos))
    return tokens


class Parser:
    def __init__(self, formula):
        self.tokens = tokenize(formula, 1)
        self.pos = 0
        self.depth = 0

    def peek(self):
        return self.tokens[self.pos] if self.pos < len(self.tokens) else ("end", "", -1, -1)

    def take(self, symbol):
        kind, text = self.peek()[:2]
        if kind == "sym" and text == symbol:
            self.pos += 1
            return True
        return False

    def expect(self, symbol):
        if not self.take(symbol):
            raise FormulaError(f"ожидалось {symbol}")

    def nest(self):
        self.depth += 1
        if self.depth > 64:
            raise FormulaError("слишком глубокая вложенность")

    def expression(self, level=0):
        if level == len(LEVELS):
            return self.unary()
        first = self.expression(level + 1)
        rest = []
        while self.peek()[0] == "sym" and self.peek()[1] in LEVELS[level]:
            op = self.peek()[1]
            self.pos += 1
            rest.append((op, self.expression(level + 1)))
        return ("chain", first, rest) if rest else first

    def unary(self):
        for sign in "+-":
            if self.take(sign):
                self.nest()
                node = ("un", sign, self.unary())
                self.depth -= 1
                return node
        return self.primary()

    def primary(self):
        kind, text, _, end = self.peek()
        self.pos += 1
        if kind == "num":
            value = parse_decimal(text)[1]
            if value is None:
                raise FormulaError("число вне предела")
            return ("const", value)
        if kind == "str":
            return ("const", text[1:-1].replace('""', '"'))
        if kind == "err":
            return ("err",)
        if kind == "sheet":
            return self.reference(text[1:-2].replace("''", "'"))
        if kind == "cell":
            self.pos -= 1
            return self.reference(None)
        if kind == "word":
            return self.word(text, end)
        if text != "(":
            raise FormulaError("неожиданный конец или знак")
        self.nest()
        node = self.expression()
        self.expect(")")
        self.depth -= 1
        return ("group", node)

    def word(self, text, end):
        kind, symbol, start, _ = self.peek()
        if kind == "sym" and symbol == "!" and start == end:
            if not is_identifier(text):
                raise FormulaError("имя листа без апострофов")
            self.pos += 1
            return self.reference(text)
        if self.take("("):
            return self.call(text.upper())
        if re.fullmatch("true|false", text, re.IGNORECASE | re.ASCII):
            return ("const", text.upper() == "TRUE")
        if not is_identifier(text):
            raise FormulaError(f"неверный адрес {text}")
        return ("name", text)

    def corner(self):
        kind, text = self.peek()[:2]
        found = corner(text) if kind == "cell" else None
        if found is None:
            raise FormulaError("ожидался адрес внутри листа")
        self.pos += 1
        return found

    def reference(self, sheet):
        first = self.corner()
        if not self.take(":"):
            return ("ref", sheet, first, None)
        second = self.corner()
        return ("ref", sheet, tuple(map(min, first, second)), tuple(map(max, first, second)))

    def call(self, name):
        self.nest()
        args = []
        if not self.take(")"):
            args.append(self.expression())
            while self.take(","):
                args.append(self.expression())
            self.expect(")")
        self.depth -= 1
        if name in ARITY:
            low, high = ARITY[name]
            if len(args) < low or (high is not None and len(args) > high):
                raise FormulaError(f"неверное число аргументов {name}")
        return ("call", name, args)


def parse(formula):
    parser = Parser(formula)
    tree = parser.expression()
    if parser.peek()[0] != "end":
        raise FormulaError("лишнее в конце формулы")
    return tree


def references(tree):
    """Все ссылки и имена формулы, включая невыбранные ветки."""
    stack = [tree]
    while stack:
        node = stack.pop()
        kind = node[0]
        if kind in ("ref", "name"):
            yield node
        elif kind == "group":
            stack.append(node[1])
        elif kind == "un":
            stack.append(node[2])
        elif kind == "chain":
            stack.append(node[1])
            stack.extend(x for _, x in node[2])
        elif kind == "call":
            stack.extend(node[2])


def name_reference(text):
    """'Лист!$A$1:$B$2' -> узел ref; '#REF!' -> None."""
    if text == "#REF!":
        return None
    sheet, bang, cells = text.rpartition("!")
    if sheet.startswith("'") and sheet.endswith("'"):
        sheet = sheet[1:-1].replace("''", "'")
    corners = [corner(part) for part in cells.split(":")]
    if not bang or not sheet or len(corners) > 2 or None in corners:
        raise FormulaError(f"неверная ссылка имени {text}")
    if len(corners) == 1:
        return ("ref", sheet, corners[0], None)
    return ("ref", sheet, tuple(map(min, *corners)), tuple(map(max, *corners)))
