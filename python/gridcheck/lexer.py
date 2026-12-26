"""Лексер формулы (без ведущего `=`): как в JavaScript-версии."""
import re
import unicodedata

from .values import ERRORS

SYMBOLS = ["<=", ">=", "<>", "=", "&", "+", "-", "*", "/", "(", ")", ",", ":", "<", ">", "!"]
SYMBOLS.sort(key=len, reverse=True)

ADDR_RE = re.compile(r"\$?[A-Za-z]{1,3}\$?[0-9]+")
ERROR_RE = re.compile(r"#[A-Z0-9_/]+!")
NUMBER_RE = re.compile(r"[0-9]+(\.[0-9]+)?")
WORD_CHARS = re.compile(r"[0-9A-Za-z_]+")


class FormulaError(Exception):
    """Формула не разбирается (BAD_FORMULA)."""


def is_ws(ch):
    return ch.isspace()


def is_letter(ch):
    cat = unicodedata.category(ch)
    return cat.startswith("L")


def is_digit_unicode(ch):
    return unicodedata.category(ch).startswith("N")


def is_name_char(ch):
    if ch is None:
        return False
    return is_letter(ch) or is_digit_unicode(ch) or ch == "_"


def is_cell_like(s):
    return re.fullmatch(r"[A-Za-z]{1,3}[0-9]+", s) is not None


def _is_ident_start(ch):
    return ch == "_" or is_letter(ch)


def tokenize(src):
    """Режет формулу на лексемы (type, text):
    string, quoted, sheet, cell, word, number, error, symbol."""
    out = []
    pos = 0
    n = len(src)

    def bad(why):
        raise FormulaError(f"{why} в позиции {pos + 1}")

    while pos < n:
        ch = src[pos]
        if is_ws(ch):
            pos += 1
            continue
        if ch == '"' or ch == "'":
            i = pos + 1
            text = ""
            while True:
                if i >= n:
                    bad("незакрытая строка")
                if src[i] == ch:
                    if i + 1 < n and src[i + 1] == ch:
                        text += ch
                        i += 2
                        continue
                    i += 1
                    break
                text += src[i]
                i += 1
            if ch == '"':
                out.append(("string", text))
                pos = i
                continue
            if i >= n or src[i] != "!":
                bad("ожидалось «!» после имени листа")
            out.append(("quoted", text))
            pos = i + 1
            continue
        rest = src[pos:]
        if ch == "#":
            m = ERROR_RE.match(rest)
            if not m:
                bad("непонятная ошибка")
            out.append(("error", m.group(0)))
            pos += len(m.group(0))
            continue
        if ch.isascii() and ch.isdigit():
            m = NUMBER_RE.match(rest)
            after = src[pos + len(m.group(0))] if pos + len(m.group(0)) < n else None
            if is_name_char(after):
                bad("непонятное число")
            out.append(("number", m.group(0)))
            pos += len(m.group(0))
            continue
        if ch == "$" or ch == "_" or is_letter(ch):
            addr = ADDR_RE.match(rest)
            if addr:
                after_pos = pos + len(addr.group(0))
                after = src[after_pos] if after_pos < n else None
                if not is_name_char(after):
                    out.append(("cell", addr.group(0)))
                    pos = after_pos
                    continue
                if after == "!":
                    out.append(("sheet", addr.group(0)))
                    pos = after_pos + 1
                    continue
            # идентификатор: буква/цифра/подчёркивание
            i = pos
            word = ""
            while i < n:
                c = src[i]
                if is_letter(c) or is_digit_unicode(c) or c == "_":
                    word += c
                    i += 1
                else:
                    break
            if not word:
                bad("непонятный символ")
            tail = src[i] if i < n else None
            if tail == "!":
                out.append(("sheet", word))
                pos = i + 1
                continue
            if is_cell_like(word):
                out.append(("cell", word))
            else:
                out.append(("word", word))
            pos = i
            continue
        sym = None
        for s in SYMBOLS:
            if rest.startswith(s):
                sym = s
                break
        if sym:
            out.append(("symbol", sym))
            pos += len(sym)
            continue
        bad("непонятный символ")
    return out
