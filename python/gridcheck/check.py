"""Независимая сверка файла книги gridbook версии 2.

Модуль читает только стандартную библиотеку Python, не использует код Node.js,
не доверяет сохранённым значениям и ничего не пишет на диск.
"""
from __future__ import annotations

import bisect
import json
import re
import sys
import unicodedata
from collections import deque

sys.setrecursionlimit(10000)

SCALE = 10 ** 12
SCALE_HALF = SCALE // 2
LIMIT = 10 ** 30
MAX_ROW = 100000
MAX_COL = 702
MAX_FORMULA_LENGTH = 8192
MAX_DEPTH = 64
ERROR_CODES = {'#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#NUM!', '#N/A', '#CYCLE!'}
SIGNED_DECIMAL_RE = re.compile(r'[+-]?[0-9]+(?:\.[0-9]+)?\Z')
PLAIN_NUMBER_RE = re.compile(r'-?[0-9]+(?:\.[0-9]+)?\Z')
CELL_RE = re.compile(r'([A-Za-z]{1,3})([0-9]+)')
ADDR_RE = re.compile(r'([A-Z]{1,3})([0-9]+)\Z')


class BadFile(Exception):
    pass


class Fail(Exception):
    __slots__ = ('code',)

    def __init__(self, code):
        super().__init__(code)
        self.code = code


class Error:
    __slots__ = ('code',)

    def __init__(self, code):
        self.code = code


def is_error(v):
    return isinstance(v, Error)


def type_of(v):
    if v is None:
        return 'empty'
    t = type(v)
    if t is bool:
        return 'bool'
    if t is int:
        return 'number'
    if t is str:
        return 'text'
    if isinstance(v, Error):
        return 'error'
    return 'empty'


# ---- точные десятичные числа


def _pow10(n):
    return 10 ** n


def parse_decimal_raw(s, exponent=False):
    if exponent:
        m = re.fullmatch(r'([+-]?)([0-9]+)(?:\.([0-9]*))?(?:[eE]([+-]?[0-9]+))?', s)
    else:
        m = re.fullmatch(r'([+-]?)([0-9]+)(?:\.([0-9]+))?', s)
    if not m:
        return None
    sign = -1 if m.group(1) == '-' else 1
    int_part = m.group(2)
    frac_part = m.group(3) or ''
    if exponent:
        exp = int(m.group(4)) if m.group(4) is not None else 0
    else:
        exp = 0
    if abs(exp) > 100000:
        if exp > 0:
            if re.fullmatch(r'0+', int_part + frac_part):
                return 0
            return None
        return 0
    digits = int_part + frac_part
    point_pos = len(int_part) + exp
    stripped = digits.lstrip('0')
    lead = len(digits) - len(stripped)
    if not stripped:
        return 0
    digits = stripped
    point_pos -= lead
    if point_pos > 18:
        return None
    if point_pos < -100000:
        return 0
    e = point_pos + 12 - len(digits)
    if e >= 0:
        mag = int(digits) * _pow10(e)
    else:
        k = -e
        if k > len(digits) + 1:
            return 0
        den = _pow10(k)
        num = int(digits)
        q, r = divmod(num, den)
        if r * 2 >= den:
            q += 1
        mag = q
    if mag == 0:
        return 0
    return -mag if sign < 0 else mag


def in_limit(n):
    return -LIMIT < n < LIMIT


def format_number(n):
    if n == 0:
        return '0'
    neg = n < 0
    a = -n if neg else n
    int_part = a // SCALE
    frac = a % SCALE
    s = str(int_part)
    if frac != 0:
        f = str(frac).rjust(12, '0').rstrip('0')
        if f:
            s += '.' + f
    return '-' + s if neg else s


def check_num(n):
    return n if in_limit(n) else None


def add_num(a, b):
    return check_num(a + b)


def sub_num(a, b):
    return check_num(a - b)


def mul_num(a, b):
    if a == 0 or b == 0:
        return 0
    neg = (a < 0) != (b < 0)
    p = abs(a) * abs(b)
    q, r = divmod(p, SCALE)
    if r * 2 >= SCALE:
        q += 1
    if q == 0:
        return 0
    if neg:
        q = -q
    return check_num(q)


def div_num(a, b):
    if b == 0:
        return None
    if a == 0:
        return 0
    neg = (a < 0) != (b < 0)
    num = abs(a) * SCALE
    den = abs(b)
    q, r = divmod(num, den)
    if r * 2 >= den:
        q += 1
    if q == 0:
        return 0
    if neg:
        q = -q
    return check_num(q)


def round_num(a, n):
    if n < -12 or n > 12:
        return None
    if a == 0:
        return 0
    neg = a < 0
    ab = abs(a)
    unit = _pow10(12 - n)
    q, r = divmod(ab, unit)
    if r * 2 >= unit:
        q += 1
    res = q * unit
    if res == 0:
        return 0
    if neg:
        res = -res
    return check_num(res)


def to_integer(a):
    rest = a % SCALE
    if rest != 0:
        return None
    return a // SCALE


# ---- адреса и имена


COL_NAMES = ['']
for _c in range(1, MAX_COL + 1):
    _x = _c
    _s = ''
    while _x > 0:
        _s = chr(65 + ((_x - 1) % 26)) + _s
        _x = (_x - 1) // 26
    COL_NAMES.append(_s)


def col_number(name):
    if not re.fullmatch(r'[A-Za-z]{1,3}', name):
        return None
    n = 0
    for ch in name.upper():
        n = n * 26 + (ord(ch) - 64)
    if n < 1 or n > MAX_COL:
        return None
    return n


def is_identifier(s):
    if not isinstance(s, str) or not s:
        return False
    cps = list(s)
    if not _id_start(cps[0]):
        return False
    for ch in cps[1:]:
        if not _id_part(ch):
            return False
    if re.fullmatch(r'[A-Za-z]{1,3}[0-9]+', s):
        return False
    return True


def _id_start(ch):
    return ch == '_' or unicodedata.category(ch).startswith('L')


def _id_part(ch):
    return _id_start(ch) or unicodedata.category(ch) == 'Nd'


def is_sheet_name(s):
    if not isinstance(s, str):
        return False
    if len(s) < 1 or len(s) > 64:
        return False
    return all(ord(ch) > 0x1f for ch in s)


def parse_canonical_addr(addr):
    if not isinstance(addr, str):
        raise BadFile('адрес')
    m = ADDR_RE.fullmatch(addr)
    if not m:
        raise BadFile('адрес')
    col = col_number(m.group(1))
    if col is None:
        raise BadFile('адрес')
    row = int(m.group(2))
    if row < 1 or row > MAX_ROW:
        raise BadFile('адрес')
    if COL_NAMES[col] + str(row) != addr:
        raise BadFile('адрес')
    return row, col


# ---- разбор формулы


def tokenize(src):
    out = []
    pos = 0
    n = len(src)
    while pos < n:
        ch = src[pos]
        if ch.isspace() or ch == '\ufeff':
            pos += 1
            continue
        if ch == '"':
            pos += 1
            parts = []
            closed = False
            while pos < n:
                c = src[pos]
                if c == '"':
                    if pos + 1 < n and src[pos + 1] == '"':
                        parts.append('"')
                        pos += 2
                    else:
                        pos += 1
                        closed = True
                        break
                else:
                    parts.append(c)
                    pos += 1
            if not closed:
                raise BadFile('строка')
            out.append(('string', ''.join(parts)))
            continue
        if ch == "'":
            pos += 1
            parts = []
            closed = False
            while pos < n:
                c = src[pos]
                if c == "'":
                    if pos + 1 < n and src[pos + 1] == "'":
                        parts.append("'")
                        pos += 2
                    else:
                        pos += 1
                        closed = True
                        break
                else:
                    parts.append(c)
                    pos += 1
            if not closed:
                raise BadFile('имя листа')
            name = ''.join(parts)
            if not is_sheet_name(name):
                raise BadFile('имя листа')
            out.append(('qsheet', name))
            continue
        if '0' <= ch <= '9':
            start = pos
            while pos < n and '0' <= src[pos] <= '9':
                pos += 1
            if pos + 1 < n and src[pos] == '.' and '0' <= src[pos + 1] <= '9':
                pos += 1
                while pos < n and '0' <= src[pos] <= '9':
                    pos += 1
            text = src[start:pos]
            val = parse_decimal_raw(text)
            if val is None or val <= -LIMIT or val >= LIMIT:
                raise BadFile('число')
            out.append(('number', val))
            continue
        if ch == '#':
            if src[pos:pos + 5].upper() == '#REF!':
                out.append(('error', '#REF!'))
                pos += 5
                continue
            raise BadFile('ошибка')
        two = src[pos:pos + 2]
        if two in ('<>', '<=', '>='):
            out.append(('sym', two))
            pos += 2
            continue
        if ch in '=<>+-*/&(),:!':
            out.append(('sym', ch))
            pos += 1
            continue
        if ch == '$' or ('A' <= ch <= 'Z') or ('a' <= ch <= 'z'):
            m = re.match(r'(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)', src[pos:])
            if m:
                end = pos + m.end()
                next_ch = src[end] if end < n else ''
                boundary = next_ch == '' or not _id_part(next_ch)
                if boundary:
                    col = col_number(m.group(2))
                    row = int(m.group(4))
                    if col is None or row < 1 or row > MAX_ROW:
                        raise BadFile('адрес за краем')
                    out.append(('cell', row, col))
                    pos = end
                    continue
            if ch == '$':
                raise BadFile('ссылка')
        if _id_start(ch):
            start = pos
            while pos < n and _id_part(src[pos]):
                pos += 1
            out.append(('word', src[start:pos]))
            continue
        raise BadFile('символ')
    return out


ARITY = {
    'SUM': (1, None),
    'COUNT': (1, None),
    'AVERAGE': (1, None),
    'MIN': (1, None),
    'MAX': (1, None),
    'IF': (2, 3),
    'IFERROR': (2, 2),
    'AND': (1, None),
    'OR': (1, None),
    'NOT': (1, 1),
    'ROUND': (1, 2),
    'ABS': (1, 1),
    'LEN': (1, 1),
    'CONCAT': (1, None),
    'SUMIF': (2, 3),
    'MATCH': (2, 2),
    'INDEX': (2, 3),
}


class Parser:
    __slots__ = ('tokens', 'pos', 'depth')

    def __init__(self, tokens):
        self.tokens = tokens
        self.pos = 0
        self.depth = 0

    def tok(self):
        if self.pos < len(self.tokens):
            return self.tokens[self.pos]
        return ('end', None)

    def peek(self, k=1):
        i = self.pos + k
        if i < len(self.tokens):
            return self.tokens[i]
        return ('end', None)

    def is_sym(self, text):
        t = self.tok()
        return t[0] == 'sym' and t[1] == text

    def eat_sym(self, text):
        if not self.is_sym(text):
            raise BadFile('ожидался символ')
        self.pos += 1

    def enter(self):
        self.depth += 1
        if self.depth > MAX_DEPTH:
            raise BadFile('глубина')

    def leave(self):
        self.depth -= 1

    def binary(self, ops, nxt):
        first = nxt()
        items = None
        while True:
            t = self.tok()
            if t[0] != 'sym' or t[1] not in ops:
                break
            op = t[1]
            self.pos += 1
            right = nxt()
            if items is None:
                items = [(None, first)]
            items.append((op, right))
        return ('chain', items) if items is not None else first

    def comparison(self):
        return self.binary(('=', '<>', '<', '<=', '>', '>='), self.concat)

    def concat(self):
        return self.binary(('&',), self.sum)

    def sum(self):
        return self.binary(('+', '-'), self.product)

    def product(self):
        return self.binary(('*', '/'), self.unary)

    def unary(self):
        if self.is_sym('-') or self.is_sym('+'):
            op = self.tok()[1]
            self.pos += 1
            self.enter()
            arg = self.unary()
            self.leave()
            return ('unary', op, arg)
        return self.primary()

    def primary(self):
        t = self.tok()
        tag = t[0]
        if tag == 'number':
            self.pos += 1
            return ('number', t[1])
        if tag == 'string':
            self.pos += 1
            return ('string', t[1])
        if tag == 'error':
            self.pos += 1
            return ('error', t[1])
        if tag == 'cell':
            self.pos += 1
            return self.finish_ref(None, t[1], t[2])
        if tag == 'qsheet':
            self.pos += 1
            self.eat_sym('!')
            c = self.tok()
            if c[0] != 'cell':
                raise BadFile('адрес')
            self.pos += 1
            return self.finish_ref(t[1], c[1], c[2])
        if tag == 'word':
            nxt = self.peek()
            if nxt[0] == 'sym' and nxt[1] == '!':
                if not is_sheet_name(t[1]):
                    raise BadFile('имя листа')
                self.pos += 2
                c = self.tok()
                if c[0] != 'cell':
                    raise BadFile('адрес')
                self.pos += 1
                return self.finish_ref(t[1], c[1], c[2])
            if nxt[0] == 'sym' and nxt[1] == '(':
                self.pos += 2
                name = t[1].upper()
                self.enter()
                args = []
                if not self.is_sym(')'):
                    args.append(self.comparison())
                    while self.is_sym(','):
                        self.pos += 1
                        args.append(self.comparison())
                self.eat_sym(')')
                self.leave()
                ar = ARITY.get(name)
                if ar is not None:
                    lo, hi = ar
                    if len(args) < lo or (hi is not None and len(args) > hi):
                        raise BadFile('аргументы')
                return ('call', name, args)
            self.pos += 1
            up = t[1].upper()
            if up == 'TRUE':
                return ('bool', True)
            if up == 'FALSE':
                return ('bool', False)
            return ('name', t[1])
        if tag == 'sym' and t[1] == '(':
            self.pos += 1
            self.enter()
            inner = self.comparison()
            self.leave()
            self.eat_sym(')')
            return ('paren', inner)
        raise BadFile('формула')

    def finish_ref(self, sheet, row, col):
        if self.is_sym(':'):
            self.pos += 1
            c = self.tok()
            if c[0] != 'cell':
                raise BadFile('адрес')
            self.pos += 1
            row2, col2 = c[1], c[2]
            return ('range', sheet,
                    min(row, row2), min(col, col2),
                    max(row, row2), max(col, col2))
        return ('ref', sheet, row, col)


def parse_formula(text):
    if not isinstance(text, str) or not text.startswith('='):
        raise BadFile('формула')
    if len(text) > MAX_FORMULA_LENGTH:
        raise BadFile('длина формулы')
    tokens = tokenize(text[1:])
    p = Parser(tokens)
    tree = p.comparison()
    if p.tok()[0] != 'end':
        raise BadFile('конец формулы')
    return tree


def parse_name_ref(ref):
    if not isinstance(ref, str) or not ref:
        raise BadFile('имя')
    try:
        ast = parse_formula('=' + ref)
    except BadFile:
        raise BadFile('имя')
    if ast[0] == 'ref' and ast[1] is not None:
        return (ast[1], ast[2], ast[3], ast[2], ast[3])
    if ast[0] == 'range' and ast[1] is not None:
        return (ast[1], ast[2], ast[3], ast[4], ast[5])
    raise BadFile('имя')


# ---- значения и ввод


def to_number(v):
    if v is None:
        return 0
    if type(v) is int:
        return v
    if type(v) is bool:
        return SCALE if v else 0
    if is_error(v):
        raise Fail(v.code)
    raise Fail('#VALUE!')


def to_text(v):
    if v is None:
        return ''
    if type(v) is int:
        return format_number(v)
    if type(v) is bool:
        return 'TRUE' if v else 'FALSE'
    if type(v) is str:
        return v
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
    raise Fail('#VALUE!')


def _null_as(other):
    if other is None:
        return None
    if type(other) is int:
        return 0
    if type(other) is str:
        return ''
    if type(other) is bool:
        return False
    return None


_RANK = {'number': 0, 'text': 1, 'bool': 2, 'error': 3, 'empty': -1}


def compare_values(a, b):
    if a is None and b is None:
        return 0
    if a is None:
        a = _null_as(b)
    elif b is None:
        b = _null_as(a)
    ta = type_of(a)
    tb = type_of(b)
    if ta != tb:
        return -1 if _RANK[ta] < _RANK[tb] else 1
    if ta == 'number':
        return -1 if a < b else 1 if a > b else 0
    if ta == 'text':
        return -1 if a < b else 1 if a > b else 0
    if ta == 'bool':
        if a == b:
            return 0
        return 1 if a else -1
    if ta == 'error':
        return -1 if a.code < b.code else 1 if a.code > b.code else 0
    return 0


def compare_same_type(a, b):
    ta = type_of(a)
    if ta != type_of(b) or ta in ('empty', 'error'):
        return None
    if ta == 'number':
        return -1 if a < b else 1 if a > b else 0
    if ta == 'text':
        return -1 if a < b else 1 if a > b else 0
    if ta == 'bool':
        if a == b:
            return 0
        return 1 if a else -1
    return None


def parse_input_value(inp):
    if inp == '':
        return None
    if inp[0] == "'":
        return inp[1:]
    if SIGNED_DECIMAL_RE.fullmatch(inp):
        n = parse_decimal_raw(inp)
        if n is None or not in_limit(n):
            raise BadFile('число ввода')
        return n
    up = inp.upper()
    if up == 'TRUE':
        return True
    if up == 'FALSE':
        return False
    return inp


def parse_condition_value(text):
    if text == '':
        return ''
    if text[0] == "'":
        return text[1:]
    if SIGNED_DECIMAL_RE.fullmatch(text):
        n = parse_decimal_raw(text)
        if n is None or not in_limit(n):
            raise Fail('#VALUE!')
        return n
    up = text.upper()
    if up == 'TRUE':
        return True
    if up == 'FALSE':
        return False
    return text


def format_stored_value(v):
    t = type_of(v)
    if t == 'number':
        return 'number', format_number(v)
    if t == 'text':
        return 'text', v
    if t == 'bool':
        return 'bool', v
    if t == 'error':
        return 'error', v.code
    return 'empty', None


def validate_stored(type_name, value):
    if type_name == 'number':
        if not isinstance(value, str) or not PLAIN_NUMBER_RE.fullmatch(value):
            raise BadFile('значение')
        n = parse_decimal_raw(value)
        if n is None or not in_limit(n) or format_number(n) != value:
            raise BadFile('значение')
    elif type_name == 'text':
        if not isinstance(value, str):
            raise BadFile('значение')
    elif type_name == 'bool':
        if type(value) is not bool:
            raise BadFile('значение')
    elif type_name == 'error':
        if not isinstance(value, str) or value not in ERROR_CODES:
            raise BadFile('значение')
    elif type_name == 'empty':
        if value is not None:
            raise BadFile('значение')
    else:
        raise BadFile('значение')


# ---- вычислитель


class RangeDesc:
    __slots__ = ('sheet', 'from_row', 'from_col', 'to_row', 'to_col', 'rows', 'cols')

    def __init__(self, sheet, r1, c1, r2, c2):
        self.sheet = sheet
        self.from_row = r1 if r1 <= r2 else r2
        self.to_row = r2 if r1 <= r2 else r1
        self.from_col = c1 if c1 <= c2 else c2
        self.to_col = c2 if c1 <= c2 else c1
        self.rows = self.to_row - self.from_row + 1
        self.cols = self.to_col - self.from_col + 1


class Cell:
    __slots__ = ('addr', 'row', 'col', 'input', 'formula', 'expected',
                 'sheet', 'fid', 'stored_type', 'stored_value')

    def __init__(self, addr, row, col, inp, formula, expected, sheet, stored_type, stored_value):
        self.addr = addr
        self.row = row
        self.col = col
        self.input = inp
        self.formula = formula
        self.expected = expected
        self.sheet = sheet
        self.fid = None
        self.stored_type = stored_type
        self.stored_value = stored_value


class Sheet:
    __slots__ = ('name', 'cells', 'coord', 'entries', 'row_values')

    def __init__(self, name):
        self.name = name
        self.cells = {}
        self.coord = {}
        self.entries = []
        self.row_values = []

    def finish(self):
        self.entries.sort(key=lambda e: (e[0], e[1]))
        self.row_values = [e[0] for e in self.entries]

    def entries_in_rect(self, r1, c1, r2, c2):
        lo = bisect.bisect_left(self.row_values, r1)
        hi = bisect.bisect_right(self.row_values, r2)
        entries = self.entries
        for i in range(lo, hi):
            row, col, cell = entries[i]
            if c1 <= col <= c2:
                yield row, col, cell


class Book:
    __slots__ = ('sheets', 'sheet_by_name', 'names', 'engine', 'formula_cells', 'total_cells')

    def __init__(self):
        self.sheets = []
        self.sheet_by_name = {}
        self.names = {}
        self.engine = None
        self.formula_cells = []
        self.total_cells = 0


def unwrap(node):
    while node[0] == 'paren':
        node = node[1]
    return node


class Engine:
    __slots__ = ('book',)

    def __init__(self, book):
        self.book = book

    def scalar(self, v):
        if isinstance(v, RangeDesc):
            raise Fail('#VALUE!')
        if is_error(v):
            raise Fail(v.code)
        return v

    def cell_value(self, sheet, row, col):
        cell = sheet.coord.get((row, col))
        return None if cell is None else cell.expected

    def resolve_name_range(self, name):
        if name not in self.book.names:
            raise Fail('#NAME?')
        d = self.book.names[name]
        if d == '#REF!':
            raise Fail('#REF!')
        sheet = self.book.sheet_by_name.get(d[0])
        if sheet is None:
            raise Fail('#REF!')
        return RangeDesc(sheet, d[1], d[2], d[3], d[4])

    def as_range(self, node, owner_sheet):
        n = unwrap(node)
        tag = n[0]
        if tag == 'ref':
            sheet = owner_sheet if n[1] is None else self.book.sheet_by_name.get(n[1])
            if sheet is None:
                raise Fail('#REF!')
            return RangeDesc(sheet, n[2], n[3], n[2], n[3])
        if tag == 'range':
            sheet = owner_sheet if n[1] is None else self.book.sheet_by_name.get(n[1])
            if sheet is None:
                raise Fail('#REF!')
            return RangeDesc(sheet, n[2], n[3], n[4], n[5])
        if tag == 'name':
            return self.resolve_name_range(n[1])
        return None

    def require_range(self, node, owner_sheet):
        r = self.as_range(node, owner_sheet)
        if r is not None:
            return r
        self.scalar(self.eval_node(node, owner_sheet))
        raise Fail('#VALUE!')

    def arg_range_or_scalar(self, node, owner_sheet):
        n = unwrap(node)
        if n[0] in ('ref', 'range', 'name'):
            r = self.as_range(node, owner_sheet)
            if r is not None:
                return True, r
        return False, self.scalar(self.eval_node(node, owner_sheet))

    def range_values(self, range_desc):
        sheet = range_desc.sheet
        for _row, _col, cell in sheet.entries_in_rect(
                range_desc.from_row, range_desc.from_col,
                range_desc.to_row, range_desc.to_col):
            yield cell.expected

    def range_cell_entries(self, range_desc):
        sheet = range_desc.sheet
        return sheet.entries_in_rect(
            range_desc.from_row, range_desc.from_col,
            range_desc.to_row, range_desc.to_col)

    def evaluate_formula(self, ast, owner_sheet):
        try:
            v = self.eval_node(ast, owner_sheet)
            if isinstance(v, RangeDesc):
                raise Fail('#VALUE!')
            if is_error(v):
                raise Fail(v.code)
            if v is None:
                return 0
            return v
        except Fail as f:
            return Error(f.code)

    def eval_node(self, node, owner_sheet):
        tag = node[0]
        if tag == 'number':
            return node[1]
        if tag == 'string':
            return node[1]
        if tag == 'bool':
            return node[1]
        if tag == 'error':
            raise Fail(node[1])
        if tag == 'paren':
            return self.eval_node(node[1], owner_sheet)
        if tag == 'ref':
            r = self.as_range(node, owner_sheet)
            return self.cell_value(r.sheet, r.from_row, r.from_col)
        if tag == 'range':
            return self.as_range(node, owner_sheet)
        if tag == 'name':
            r = self.as_range(node, owner_sheet)
            if r.rows == 1 and r.cols == 1:
                return self.cell_value(r.sheet, r.from_row, r.from_col)
            return r
        if tag == 'unary':
            v = self.scalar(self.eval_node(node[2], owner_sheet))
            n = to_number(v)
            res = -n if node[1] == '-' else n
            if not in_limit(res):
                raise Fail('#NUM!')
            return res
        if tag == 'chain':
            items = node[1]
            left = self.scalar(self.eval_node(items[0][1], owner_sheet))
            for i in range(1, len(items)):
                op, child = items[i]
                right = self.scalar(self.eval_node(child, owner_sheet))
                left = self.binary(op, left, right)
            return left
        if tag == 'call':
            return self.call(node, owner_sheet)
        raise Fail('#VALUE!')

    def binary(self, op, a, b):
        if op == '+':
            r = add_num(to_number(a), to_number(b))
            if r is None:
                raise Fail('#NUM!')
            return r
        if op == '-':
            r = sub_num(to_number(a), to_number(b))
            if r is None:
                raise Fail('#NUM!')
            return r
        if op == '*':
            r = mul_num(to_number(a), to_number(b))
            if r is None:
                raise Fail('#NUM!')
            return r
        if op == '/':
            x = to_number(a)
            y = to_number(b)
            if y == 0:
                raise Fail('#DIV/0!')
            r = div_num(x, y)
            if r is None:
                raise Fail('#NUM!')
            return r
        if op == '&':
            return to_text(a) + to_text(b)
        if op in ('=', '<>'):
            eq = compare_values(a, b) == 0 and self.same_compare_type(a, b)
            return eq if op == '=' else not eq
        c = compare_values(a, b)
        if op == '<':
            return c < 0
        if op == '<=':
            return c <= 0
        if op == '>':
            return c > 0
        if op == '>=':
            return c >= 0
        raise Fail('#VALUE!')

    @staticmethod
    def same_compare_type(a, b):
        if a is None or b is None:
            return True
        return type_of(a) == type_of(b)

    # ---- функции

    def number_list(self, args, owner_sheet):
        out = []
        for arg in args:
            isrange, val = self.arg_range_or_scalar(arg, owner_sheet)
            if isrange:
                for v in self.range_values(val):
                    if is_error(v):
                        raise Fail(v.code)
                    if type(v) is int:
                        out.append(v)
            else:
                out.append(to_number(val))
        return out

    @staticmethod
    def _round_div_int(total, count):
        neg = (total < 0) != (count < 0)
        a = abs(total)
        b = abs(count)
        q, r = divmod(a, b)
        if r * 2 >= b:
            q += 1
        if q == 0:
            return 0
        return -q if neg else q

    def call(self, node, owner_sheet):
        name = node[1]
        args = node[2]
        if name == 'IF':
            cond = to_condition(self.scalar(self.eval_node(args[0], owner_sheet)))
            if cond:
                return self.eval_node(args[1], owner_sheet)
            return self.eval_node(args[2], owner_sheet) if len(args) > 2 else False
        if name == 'IFERROR':
            try:
                v = self.eval_node(args[0], owner_sheet)
                if isinstance(v, RangeDesc):
                    raise Fail('#VALUE!')
                if is_error(v):
                    return self.scalar(self.eval_node(args[1], owner_sheet))
                return v
            except Fail:
                return self.scalar(self.eval_node(args[1], owner_sheet))
        if name == 'SUM':
            nums = self.number_list(args, owner_sheet)
            total = sum(nums)
            if not in_limit(total):
                raise Fail('#NUM!')
            return total
        if name == 'COUNT':
            count = 0
            for arg in args:
                try:
                    isrange, val = self.arg_range_or_scalar(arg, owner_sheet)
                except Fail:
                    continue
                if isrange:
                    for v in self.range_values(val):
                        if type(v) is int:
                            count += 1
                elif type(val) is int:
                    count += 1
            res = count * SCALE
            if not in_limit(res):
                raise Fail('#NUM!')
            return res
        if name == 'AVERAGE':
            nums = self.number_list(args, owner_sheet)
            if not nums:
                raise Fail('#DIV/0!')
            total = sum(nums)
            avg = self._round_div_int(total, len(nums))
            if not in_limit(avg):
                raise Fail('#NUM!')
            return avg
        if name == 'MIN':
            nums = self.number_list(args, owner_sheet)
            return min(nums) if nums else 0
        if name == 'MAX':
            nums = self.number_list(args, owner_sheet)
            return max(nums) if nums else 0
        if name == 'AND' or name == 'OR':
            vals = []
            for arg in args:
                isrange, val = self.arg_range_or_scalar(arg, owner_sheet)
                if isrange:
                    for v in self.range_values(val):
                        if is_error(v):
                            raise Fail(v.code)
                        if v is None or type(v) is str:
                            continue
                        vals.append(to_condition(v))
                else:
                    vals.append(to_condition(val))
            if not vals:
                raise Fail('#VALUE!')
            return all(vals) if name == 'AND' else any(vals)
        if name == 'NOT':
            return not to_condition(self.scalar(self.eval_node(args[0], owner_sheet)))
        if name == 'ROUND':
            x = to_number(self.scalar(self.eval_node(args[0], owner_sheet)))
            n = 0
            if len(args) > 1:
                nv = to_number(self.scalar(self.eval_node(args[1], owner_sheet)))
                ni = to_integer(nv)
                if ni is None:
                    raise Fail('#NUM!')
                n = ni
            if type(n) is not int or n < -12 or n > 12:
                raise Fail('#NUM!')
            r = round_num(x, n)
            if r is None:
                raise Fail('#NUM!')
            return r
        if name == 'ABS':
            v = to_number(self.scalar(self.eval_node(args[0], owner_sheet)))
            return -v if v < 0 else v
        if name == 'LEN':
            s = to_text(self.scalar(self.eval_node(args[0], owner_sheet)))
            return len(s) * SCALE
        if name == 'CONCAT':
            parts = []
            for arg in args:
                isrange, val = self.arg_range_or_scalar(arg, owner_sheet)
                if isrange:
                    for v in self.range_values(val):
                        if is_error(v):
                            raise Fail(v.code)
                        parts.append(to_text(v))
                else:
                    parts.append(to_text(val))
            return ''.join(parts)
        if name == 'SUMIF':
            return self._sumif(args, owner_sheet)
        if name == 'MATCH':
            return self._match(args, owner_sheet)
        if name == 'INDEX':
            return self._index(args, owner_sheet)
        raise Fail('#NAME?')

    def _sumif(self, args, owner_sheet):
        where = self.require_range(args[0], owner_sheet)
        cond = self.scalar(self.eval_node(args[1], owner_sheet))
        what = self.require_range(args[2], owner_sheet) if len(args) > 2 else where
        if where.rows != what.rows or where.cols != what.cols:
            raise Fail('#VALUE!')
        if cond is None or cond == '':
            op, sample = '=', 0
        elif type(cond) is str:
            op = None
            rest = None
            for cand in ('<>', '<=', '>=', '=', '<', '>'):
                if cond.startswith(cand):
                    op = cand
                    rest = cond[len(cand):]
                    break
            if op is None:
                op, sample = '=', cond
            else:
                sample = parse_condition_value(rest)
        else:
            op, sample = '=', cond
        total = 0
        for row, col, cell in self.range_cell_entries(where):
            v = cell.expected
            if is_error(v) or v is None:
                continue
            if not self._sumif_match(v, op, sample):
                continue
            tr = what.from_row + (row - where.from_row)
            tc = what.from_col + (col - where.from_col)
            tv = self.cell_value(what.sheet, tr, tc)
            if tv is None:
                continue
            if is_error(tv):
                raise Fail(tv.code)
            if type(tv) is int:
                total += tv
        if not in_limit(total):
            raise Fail('#NUM!')
        return total

    @staticmethod
    def _sumif_match(cell_v, op, sample):
        ct = type_of(cell_v)
        st = type_of(sample)
        if op == '<>':
            if ct != st:
                return True
            cmp = compare_same_type(cell_v, sample)
            return True if cmp is None else cmp != 0
        if ct != st:
            return False
        cmp = compare_same_type(cell_v, sample)
        if cmp is None:
            return False
        if op == '=':
            return cmp == 0
        if op == '<':
            return cmp < 0
        if op == '<=':
            return cmp <= 0
        if op == '>':
            return cmp > 0
        if op == '>=':
            return cmp >= 0
        return False

    def _match(self, args, owner_sheet):
        x = self.scalar(self.eval_node(args[0], owner_sheet))
        if x is None:
            x = 0
        rng = self.require_range(args[1], owner_sheet)
        if rng.rows != 1 and rng.cols != 1:
            raise Fail('#VALUE!')
        xt = type_of(x)
        for row, col, cell in self.range_cell_entries(rng):
            v = cell.expected
            if is_error(v):
                continue
            if type_of(v) != xt:
                continue
            if compare_same_type(v, x) == 0:
                pos = (col - rng.from_col + 1) if rng.rows == 1 else (row - rng.from_row + 1)
                return pos * SCALE
        raise Fail('#N/A')

    def _index(self, args, owner_sheet):
        rng = self.require_range(args[0], owner_sheet)
        rv = to_number(self.scalar(self.eval_node(args[1], owner_sheet)))
        r = to_integer(rv)
        if r is None or r < 1 or r > rng.rows:
            raise Fail('#REF!')
        c = 1
        if len(args) > 2:
            cv = to_number(self.scalar(self.eval_node(args[2], owner_sheet)))
            ci = to_integer(cv)
            if ci is None or ci < 1 or ci > rng.cols:
                raise Fail('#REF!')
            c = ci
        return self.cell_value(rng.sheet, rng.from_row + r - 1, rng.from_col + c - 1)


# ---- загрузка файла и сверка


def _reject_constant(_x):
    raise ValueError('NaN/Infinity')


def load_book(path):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            text = f.read()
    except Exception as e:
        raise BadFile('файл') from e
    try:
        data = json.loads(text, parse_constant=_reject_constant)
    except Exception as e:
        raise BadFile('json') from e
    if not isinstance(data, dict):
        raise BadFile('json')
    v = data.get('v')
    if isinstance(v, bool) or v != 2:
        raise BadFile('версия')
    sheets_raw = data.get('sheets')
    if not isinstance(sheets_raw, list) or not sheets_raw:
        raise BadFile('листы')
    book = Book()
    seen_names = set()
    for raw_sheet in sheets_raw:
        if not isinstance(raw_sheet, dict):
            raise BadFile('лист')
        name = raw_sheet.get('name')
        if not is_sheet_name(name):
            raise BadFile('имя листа')
        if name in seen_names:
            raise BadFile('лист')
        seen_names.add(name)
        cells_raw = raw_sheet.get('cells')
        if not isinstance(cells_raw, dict):
            raise BadFile('ячейки')
        sheet = Sheet(name)
        for addr, raw_cell in cells_raw.items():
            row, col = parse_canonical_addr(addr)
            if not isinstance(raw_cell, dict):
                raise BadFile('ячейка')
            if 'input' not in raw_cell or 'type' not in raw_cell or 'value' not in raw_cell:
                raise BadFile('ячейка')
            inp = raw_cell['input']
            typ = raw_cell['type']
            val = raw_cell['value']
            if not isinstance(inp, str) or not isinstance(typ, str):
                raise BadFile('ячейка')
            validate_stored(typ, val)
            formula = None
            expected = None
            if inp.startswith('='):
                formula = parse_formula(inp)
            else:
                expected = parse_input_value(inp)
            cell = Cell(addr, row, col, inp, formula, expected, sheet, typ, val)
            sheet.cells[addr] = cell
            sheet.coord[(row, col)] = cell
            sheet.entries.append((row, col, cell))
            book.total_cells += 1
        sheet.finish()
        book.sheets.append(sheet)
        book.sheet_by_name[name] = sheet
    names_raw = data.get('names', {})
    if not isinstance(names_raw, dict):
        raise BadFile('имена')
    for name, ref in names_raw.items():
        if not is_identifier(name) or name.upper() in ('TRUE', 'FALSE'):
            raise BadFile('имя')
        if not isinstance(ref, str):
            raise BadFile('имя')
        if ref == '#REF!':
            book.names[name] = '#REF!'
        else:
            book.names[name] = parse_name_ref(ref)
    # Идентификаторы формул
    fid = 0
    for sheet in book.sheets:
        for _row, _col, cell in sheet.entries:
            if cell.formula is not None:
                cell.fid = fid
                fid += 1
                book.formula_cells.append(cell)
    book.engine = Engine(book)
    return book


def _collect_deps(ast, owner_sheet, book, deps):
    stack = [ast]
    sheet_by_name = book.sheet_by_name
    while stack:
        node = stack.pop()
        tag = node[0]
        if tag == 'paren':
            stack.append(node[1])
        elif tag == 'unary':
            stack.append(node[2])
        elif tag == 'chain':
            for _op, child in reversed(node[1]):
                stack.append(child)
        elif tag == 'call':
            for child in reversed(node[2]):
                stack.append(child)
        elif tag == 'ref':
            sheet = owner_sheet if node[1] is None else sheet_by_name.get(node[1])
            if sheet is not None:
                cell = sheet.coord.get((node[2], node[3]))
                if cell is not None and cell.fid is not None:
                    deps.add(cell.fid)
        elif tag == 'range':
            sheet = owner_sheet if node[1] is None else sheet_by_name.get(node[1])
            if sheet is not None:
                for _r, _c, cell in sheet.entries_in_rect(node[2], node[3], node[4], node[5]):
                    if cell.fid is not None:
                        deps.add(cell.fid)
        elif tag == 'name':
            d = book.names.get(node[1])
            if d is not None and d != '#REF!':
                sheet = sheet_by_name.get(d[0])
                if sheet is not None:
                    for _r, _c, cell in sheet.entries_in_rect(d[1], d[2], d[3], d[4]):
                        if cell.fid is not None:
                            deps.add(cell.fid)


def evaluate_book(book):
    m = len(book.formula_cells)
    if m == 0:
        return
    adj = [None] * m
    for i, cell in enumerate(book.formula_cells):
        deps = set()
        _collect_deps(cell.formula, cell.sheet, book, deps)
        adj[i] = list(deps)
    rev = [[] for _ in range(m)]
    self_loop = bytearray(m)
    for v in range(m):
        for w in adj[v]:
            rev[w].append(v)
            if w == v:
                self_loop[v] = 1
    # Косараджу итеративно: первый проход
    visited = bytearray(m)
    order = []
    for s in range(m):
        if visited[s]:
            continue
        visited[s] = 1
        stack = [(s, 0)]
        while stack:
            v, idx = stack[-1]
            av = adj[v]
            if idx < len(av):
                w = av[idx]
                stack[-1] = (v, idx + 1)
                if not visited[w]:
                    visited[w] = 1
                    stack.append((w, 0))
            else:
                order.append(v)
                stack.pop()
    comp = [-1] * m
    comp_sizes = []
    for s in reversed(order):
        if comp[s] != -1:
            continue
        cid = len(comp_sizes)
        size = 0
        stack = [s]
        comp[s] = cid
        while stack:
            v = stack.pop()
            size += 1
            for w in rev[v]:
                if comp[w] == -1:
                    comp[w] = cid
                    stack.append(w)
        comp_sizes.append(size)
    cycle = bytearray(m)
    for v in range(m):
        if comp_sizes[comp[v]] > 1 or self_loop[v]:
            cycle[v] = 1
            book.formula_cells[v].expected = Error('#CYCLE!')
    # Топологический порядок нецикловых формул
    indeg = [0] * m
    dependents = [[] for _ in range(m)]
    for v in range(m):
        if cycle[v]:
            continue
        c = 0
        for w in adj[v]:
            if not cycle[w]:
                c += 1
                dependents[w].append(v)
        indeg[v] = c
    q = deque(v for v in range(m) if not cycle[v] and indeg[v] == 0)
    engine = book.engine
    while q:
        v = q.popleft()
        cell = book.formula_cells[v]
        cell.expected = engine.evaluate_formula(cell.formula, cell.sheet)
        for d in dependents[v]:
            indeg[d] -= 1
            if indeg[d] == 0:
                q.append(d)


def check_result(path):
    try:
        book = load_book(path)
        evaluate_book(book)
        mismatches = []
        for sheet in book.sheets:
            cells = sorted(sheet.cells.values(), key=lambda c: (c.row, c.col))
            for cell in cells:
                exp_type, exp_value = format_stored_value(cell.expected)
                stored_type = cell.stored_type
                stored_value = cell.stored_value
                if stored_type != exp_type or stored_value != exp_value:
                    mismatches.append({
                        'at': cell.addr,
                        'expected': {'type': exp_type, 'value': exp_value},
                        'sheet': sheet.name,
                        'stored': {'type': stored_type, 'value': stored_value},
                    })
        formulas = len(book.formula_cells)
        cells_count = book.total_cells
        if mismatches:
            return {
                'cells': cells_count,
                'formulas': formulas,
                'mismatches': mismatches,
                'ok': False,
            }, 1
        return {'cells': cells_count, 'formulas': formulas, 'ok': True}, 0
    except Exception:
        return {'error': 'BAD_FILE'}, 2


def canonical_json(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def check(path):
    result, _code = check_result(path)
    return canonical_json(result)
