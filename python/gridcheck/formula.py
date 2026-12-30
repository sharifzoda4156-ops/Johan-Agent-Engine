"""Formula syntax and values for the standalone verifier."""

import re
import unicodedata
from dataclasses import dataclass

SCALE = 10**12
LIMIT = 10**18 * SCALE
DECIMAL = re.compile(r"[+-]?[0-9]+(?:\.[0-9]+)?")
CELL = re.compile(r"\$?([A-Za-z]{1,3})\$?([0-9]+)")
ADDRESS_LIKE = re.compile(r"[A-Za-z]{1,3}[0-9]+")
NUMBER = re.compile(r"[0-9]+(?:\.[0-9]+)?")
STRING = re.compile(r'"(?:[^"]|"")*"')
SHEET = re.compile(r"'(?:[^']|'')+'")
PRECEDENCE = {"=": 1, "<>": 1, "<": 1, "<=": 1, ">": 1, ">=": 1,
              "&": 2, "+": 3, "-": 3, "*": 4, "/": 4}
AGGREGATES = {"SUM", "MIN", "MAX", "AVERAGE", "COUNT", "AND", "OR", "CONCAT"}
RANGE_POSITIONS = {"SUMIF": {0, 2}, "MATCH": {1}, "INDEX": {0}}
ARITY = {name: (1, float("inf")) for name in AGGREGATES}
ARITY.update({name: (1, 1) for name in ("ABS", "LEN", "NOT")})
ARITY.update({name: (2, 2) for name in ("IFERROR", "MATCH")})
ARITY.update({name: (2, 3) for name in ("IF", "INDEX", "SUMIF")})
ARITY["ROUND"] = (1, 2)


class FormulaError(ValueError):
    """The input is outside the formula grammar."""


@dataclass(frozen=True)
class Error:
    code: str


class EvaluationError(Exception):
    pass


def fail(code):
    raise EvaluationError(code)


def checked(value):
    if not -LIMIT < value < LIMIT:
        fail("#NUM!")
    return value


def rounded(numerator, denominator):
    if denominator == 0:
        fail("#DIV/0!")
    quotient, remainder = divmod(abs(numerator), abs(denominator))
    magnitude = quotient + (remainder * 2 >= abs(denominator))
    return -magnitude if (numerator < 0) != (denominator < 0) else magnitude


def decimal(text):
    whole, _, fraction = text.lstrip("+-").partition(".")
    significant = whole.lstrip("0") or "0"
    if len(significant) > 18:
        fail("#NUM!")
    magnitude = int(significant) * SCALE + int(fraction[:12].ljust(12, "0"))
    if fraction[12:13] and fraction[12] >= "5":
        magnitude += 1
    return checked(-magnitude if text.startswith("-") else magnitude)


def literal(text):
    if text.startswith("'"):
        return text[1:]
    if DECIMAL.fullmatch(text):
        return decimal(text)
    if text.lower() == "true":
        return True
    if text.lower() == "false":
        return False
    return text


def kind(value):
    if value is None:
        return "empty"
    if type(value) is int:
        return "number"
    if type(value) is bool:
        return "bool"
    if isinstance(value, Error):
        return "error"
    return "text"


def display(value):
    if value is None:
        return ""
    if type(value) is int:
        whole, fraction = divmod(abs(value), SCALE)
        tail = f"{fraction:012d}".rstrip("0")
        return ("-" if value < 0 else "") + str(whole) + ("." + tail if tail else "")
    if type(value) is bool:
        return "TRUE" if value else "FALSE"
    if isinstance(value, Error):
        return value.code
    return value


def number(value):
    if value is None or value is False:
        return 0
    if value is True:
        return SCALE
    if type(value) is int:
        return value
    fail("#VALUE!")


def compare(a, b):
    defaults = {"number": 0, "text": "", "bool": False, "empty": None}
    if a is None:
        a = defaults[kind(b)]
    if b is None:
        b = defaults[kind(a)]
    left, right = kind(a), kind(b)
    if left != right:
        ranks = {"number": 0, "text": 1, "bool": 2}
        return ranks[left] - ranks[right]
    if a == b:
        return 0
    return -1 if a < b else 1


def relation(operator, order):
    return {"=": order == 0, "<>": order != 0, "<": order < 0,
            ">": order > 0, "<=": order <= 0, ">=": order >= 0}[operator]


def letter(char):
    return char == "_" or unicodedata.category(char).startswith("L")


def identifier_tail(char):
    return letter(char) or unicodedata.category(char) == "Nd"


def identifier(word):
    return bool(word and letter(word[0]) and all(map(identifier_tail, word[1:]))
                and not ADDRESS_LIKE.fullmatch(word))


def valid_sheet(sheet):
    return isinstance(sheet, str) and 1 <= len(sheet) <= 64 and all(ord(c) >= 32 for c in sheet)


def point(text):
    match = CELL.fullmatch(text)
    if not match:
        raise FormulaError("invalid cell")
    col = 0
    for char in match[1].upper():
        col = col * 26 + ord(char) - ord("A") + 1
    digits = match[2].lstrip("0") or "0"
    if len(digits) > 6:
        raise FormulaError("address outside sheet")
    row = int(digits)
    if not (1 <= row <= 100000 and 1 <= col <= 702):
        raise FormulaError("address outside sheet")
    return row, col


def address_text(position):
    row, col = position
    label = ""
    while col:
        col, part = divmod(col - 1, 26)
        label = chr(ord("A") + part) + label
    return label + str(row)


# ECMAScript whitespace, including BOM and excluding NEL (U+0085).
SPACE = frozenset("\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff")


def tokenize(text):
    i = 0
    while i < len(text):
        char = text[i]
        if char in SPACE:
            i += 1
            continue
        if text.startswith("#REF!", i):
            yield "broken", "#REF!"
            i += 5
            continue
        if char == '"':
            match = STRING.match(text, i)
            if not match:
                raise FormulaError("unclosed string")
            yield "literal", match[0][1:-1].replace('""', '"')
            i = match.end()
            continue
        if char == "'":
            match = SHEET.match(text, i)
            if not match or text[match.end():match.end() + 1] != "!":
                raise FormulaError("invalid quoted sheet")
            yield "sheet", match[0][1:-1].replace("''", "'")
            i = match.end() + 1
            continue
        if "0" <= char <= "9":
            match = NUMBER.match(text, i)
            yield "number", match[0]
            i = match.end()
            continue
        if letter(char) or char == "$":
            end = i
            if char != "$":
                end = i + 1
                while end < len(text) and identifier_tail(text[end]):
                    end += 1
                if text[end:end + 1] == "!":
                    word = text[i:end]
                    if not identifier(word):
                        raise FormulaError("invalid sheet identifier")
                    yield "sheet", word
                    i = end + 1
                    continue
            match = CELL.match(text, i)
            if match and (match.end() == len(text) or not identifier_tail(text[match.end()])):
                yield "cell", match[0]
                i = match.end()
                continue
            if end > i:
                yield "word", text[i:end]
                i = end
                continue
        if char in "=<>&+-*/(),:":
            pair = text[i:i + 2]
            symbol = pair if pair in ("<>", "<=", ">=") else char
            yield "symbol", symbol
            i += len(symbol)
            continue
        raise FormulaError("unexpected character")
    yield "end", ""


@dataclass(frozen=True)
class Reference:
    sheet: str | None
    start: tuple[int, int]
    end: tuple[int, int] | None = None


class Parser:
    def __init__(self, source):
        self.tokens = iter(tokenize(source))
        self.current = next(self.tokens)

    def advance(self):
        token = self.current
        self.current = next(self.tokens, ("end", ""))
        return token

    def symbol(self, text):
        return self.current == ("symbol", text)

    def expect(self, text):
        if not self.symbol(text):
            raise FormulaError(f"expected {text}")
        self.advance()

    def expression(self, depth=0, minimum=1):
        first = self.atom(depth)
        terms = []
        while self.current[0] == "symbol":
            op = self.current[1]
            priority = PRECEDENCE.get(op, 0)
            if priority < minimum:
                break
            self.advance()
            terms.append((op, self.expression(depth, priority + 1)))
        return ("chain", first, terms) if terms else first

    def reference(self, sheet, start=None):
        if sheet is not None and not valid_sheet(sheet):
            raise FormulaError("invalid sheet")
        if start is None:
            token, start = self.advance()
            if token != "cell":
                raise FormulaError("expected cell")
        first = point(start)
        if not self.symbol(":"):
            return "ref", Reference(sheet, first)
        self.advance()
        token, end = self.advance()
        if token != "cell":
            raise FormulaError("expected cell")
        last = point(end)
        return ("ref", Reference(sheet, (min(first[0], last[0]), min(first[1], last[1])),
                                 (max(first[0], last[0]), max(first[1], last[1]))))

    def atom(self, depth):
        if depth > 64:
            raise FormulaError("formula nested too deeply")
        token, text = self.advance()
        if token == "number":
            try:
                return "literal", decimal(text)
            except EvaluationError as error:
                raise FormulaError("number outside limits") from error
        if token == "literal":
            return token, text
        if token == "broken":
            return "literal", Error(text)
        if token == "sheet":
            return self.reference(text)
        if token == "cell":
            return self.reference(None, text)
        if token == "word":
            upper = text.upper()
            if self.symbol("("):
                if depth == 64:
                    raise FormulaError("formula nested too deeply")
                self.advance()
                args = []
                if not self.symbol(")"):
                    args.append(self.expression(depth + 1))
                    while self.symbol(","):
                        self.advance()
                        args.append(self.expression(depth + 1))
                self.expect(")")
                if upper in ARITY and not ARITY[upper][0] <= len(args) <= ARITY[upper][1]:
                    raise FormulaError("invalid argument count")
                return "call", upper, args
            if upper in ("TRUE", "FALSE"):
                return "literal", upper == "TRUE"
            return "name", text
        if token == "symbol" and text in ("+", "-"):
            return "unary", text, self.atom(depth + 1)
        if token == "symbol" and text == "(":
            result = self.expression(depth + 1)
            self.expect(")")
            return result
        raise FormulaError("expected value")


def parse(source):
    parser = Parser(source[1:])
    tree = parser.expression()
    if parser.current[0] != "end":
        raise FormulaError("trailing formula tokens")
    return tree


def references(tree, names):
    pending = [tree]
    while pending:
        tag, *parts = pending.pop()
        if tag == "ref":
            yield parts[0]
        elif tag == "name":
            ref = names.get(parts[0])
            if isinstance(ref, Reference):
                yield ref
        elif tag in ("call", "chain"):
            if tag == "chain":
                pending.append(parts[0])
                pending.extend(node for _, node in parts[1])
            else:
                pending.extend(parts[1])
        elif tag == "unary":
            pending.append(parts[1])
