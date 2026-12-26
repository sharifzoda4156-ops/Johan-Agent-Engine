"""Значения: число (int масштаба 10^-12), строка, bool, Err (ошибка), None (пусто)."""
import re

from .numbers import DEC_RE, in_limit, scaled_to_string, to_scaled

ERRORS = ["#DIV/0!", "#VALUE!", "#REF!", "#NAME?", "#NUM!", "#N/A", "#CYCLE!"]
ERROR_SET = set(ERRORS)


class Err:
    __slots__ = ("code",)

    def __init__(self, code):
        self.code = code

    def __repr__(self):
        return f"Err({self.code})"

    def __eq__(self, other):
        return isinstance(other, Err) and other.code == self.code

    def __hash__(self):
        return hash(("Err", self.code))


ERR = {c: Err(c) for c in ERRORS}
is_err = lambda v: isinstance(v, Err)  # noqa: E731


class Fail(Exception):
    """Прерывает вычисление ошибкой (в глубину)."""

    def __init__(self, code):
        super().__init__(code)
        self.code = code


def fail(code):
    raise Fail(code)


def to_number(v):
    """«Как число»: true 1, false 0, пусто 0, текст — #VALUE!, ошибка — её код."""
    if v is None:
        return 0
    if isinstance(v, bool):
        return 10**12 if v else 0
    if isinstance(v, int):
        return v
    if isinstance(v, Err):
        raise Fail(v.code)
    raise Fail("#VALUE!")


def to_text(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, int):
        return scaled_to_string(v)
    if isinstance(v, Err):
        return v.code
    return v


def to_condition(v):
    """«Как условие»: ноль и пусто — ложь, другое число — истина, текст — #VALUE!."""
    if v is None:
        return False
    if isinstance(v, bool):
        return v
    if isinstance(v, int):
        return v != 0
    if isinstance(v, Err):
        raise Fail(v.code)
    raise Fail("#VALUE!")


def type_of(v):
    if v is None:
        return "empty"
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, int):
        return "number"
    if isinstance(v, Err):
        return "error"
    return "text"


def value_out(v):
    if isinstance(v, bool):
        return v
    if isinstance(v, int):
        return scaled_to_string(v)
    if isinstance(v, Err):
        return v.code
    return v


def _rank(v):
    if v is None:
        return 0
    if isinstance(v, bool):
        return 3
    if isinstance(v, int):
        return 1
    if isinstance(v, Err):
        return 4
    return 2


def compare(a, b):
    """Сравнение по docs/functions.md (ошибки уже распространены)."""
    if a is None and b is None:
        return 0
    if a is None:
        if b is False:
            return 0
        if b is True:
            return -1
        if isinstance(b, int) and not isinstance(b, bool):
            return 0 if b == 0 else (-1 if b > 0 else 1)
        return -1
    if b is None:
        return -compare(b, a)
    if type(a) is int and type(b) is int:
        return -1 if a < b else (1 if a > b else 0)
    ta, tb = _rank(a), _rank(b)
    if ta != tb:
        return ta - tb
    if isinstance(a, bool):
        return 0 if a == b else (1 if a else -1)
    return 0 if a == b else (-1 if a < b else 1)


def parse_input(text):
    """Ввод человека (не формула): (type, value) либо Fail(VALIDATION) при числе вне предела."""
    if text[:1] == "'":
        return "text", text[1:]
    if DEC_RE.fullmatch(text):
        n = to_scaled(text)
        if not in_limit(n):
            fail("VALIDATION")
        return "number", n
    if text.upper() == "TRUE":
        return "bool", True
    if text.upper() == "FALSE":
        return "bool", False
    return "text", text
