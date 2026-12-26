"""Адреса ячеек, имена листов и идентификаторы по правилам раздела 3."""

import re
import unicodedata

MAX_ROW = 100000
MAX_COL = 702  # ZZ

_ADDR_LIKE_RE = re.compile(r"^[A-Za-z]{1,3}[0-9]+\Z")
_CELL_PART_RE = re.compile(r"^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)\Z")


class ParseError(Exception):
    pass


def is_unicode_letter(ch: str) -> bool:
    return unicodedata.category(ch)[0] == "L"


def is_ident_start(ch: str) -> bool:
    return ch == "_" or is_unicode_letter(ch)


def is_ident_part(ch: str) -> bool:
    return ch == "_" or ("0" <= ch <= "9") or is_unicode_letter(ch)


def is_identifier(s: str) -> bool:
    if not isinstance(s, str) or not s:
        return False
    if not is_ident_start(s[0]):
        return False
    for ch in s[1:]:
        if not is_ident_part(ch):
            return False
    return _ADDR_LIKE_RE.match(s) is None


def is_valid_name(s: str) -> bool:
    if not is_identifier(s):
        return False
    up = s.upper()
    return up != "TRUE" and up != "FALSE"


def is_valid_sheet_name(s: str) -> bool:
    if not isinstance(s, str):
        return False
    n = len(s)
    if n < 1 or n > 64:
        return False
    for ch in s:
        if ord(ch) <= 0x1F:
            return False
    return True


def col_name(col: int) -> str:
    chars = []
    n = col
    while n > 0:
        n, rem = divmod(n - 1, 26)
        chars.append(chr(65 + rem))
    chars.reverse()
    return "".join(chars)


def col_number(name: str) -> int:
    n = 0
    for ch in name:
        n = n * 26 + (ord(ch) - 64)
    return n


def cell_name(r: int, c: int) -> str:
    return f"{col_name(c)}{r}"


def parse_cell_part(s: str, allow_dollar: bool = False):
    if not isinstance(s, str):
        raise ParseError("address must be string")
    m = _CELL_PART_RE.match(s)
    if not m:
        raise ParseError(f"bad cell: {s}")
    c_abs = m.group(1) == "$"
    r_abs = m.group(3) == "$"
    if not allow_dollar and (c_abs or r_abs):
        raise ParseError(f"dollar not allowed: {s}")
    c = col_number(m.group(2).upper())
    r = int(m.group(4))
    if r < 1 or r > MAX_ROW or c < 1 or c > MAX_COL:
        raise ParseError(f"out of bounds: {s}")
    return r, c, r_abs, c_abs


def parse_sheet_prefix(s: str):
    if not isinstance(s, str) or len(s) < 2:
        raise ParseError("bad ref")
    if s[0] == "'":
        i = 1
        chars = []
        n = len(s)
        while i < n:
            ch = s[i]
            if ch == "'":
                if i + 1 < n and s[i + 1] == "'":
                    chars.append("'")
                    i += 2
                    continue
                if i + 1 >= n or s[i + 1] != "!":
                    raise ParseError("bad quoted sheet")
                sheet = "".join(chars)
                if not is_valid_sheet_name(sheet):
                    raise ParseError("invalid sheet name")
                return sheet, s[i + 2 :]
            chars.append(ch)
            i += 1
        raise ParseError("unclosed quote")
    bang = s.find("!")
    if bang < 1:
        raise ParseError("missing !")
    sheet = s[:bang]
    if not is_identifier(sheet) or not is_valid_sheet_name(sheet):
        raise ParseError("invalid unquoted sheet name")
    return sheet, s[bang + 1 :]


def parse_qualified_ref(s: str, allow_range: bool = True, allow_dollar: bool = True):
    sheet, rest = parse_sheet_prefix(s)
    colon = rest.find(":")
    if colon == -1:
        r, c, _, _ = parse_cell_part(rest, allow_dollar=allow_dollar)
        return ("cell", sheet, r, c)
    if not allow_range:
        raise ParseError("range not allowed")
    r1, c1, _, _ = parse_cell_part(rest[:colon], allow_dollar=allow_dollar)
    r2, c2, _, _ = parse_cell_part(rest[colon + 1 :], allow_dollar=allow_dollar)
    return ("range", sheet, min(r1, r2), min(c1, c2), max(r1, r2), max(c1, c2))
