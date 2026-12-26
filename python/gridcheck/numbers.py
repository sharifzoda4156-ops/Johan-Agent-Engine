"""Точные десятичные числа: целое масштаба 10^12, половина от нуля, |x| < 10^18."""

import re

SCALE = 12
ONE = 10**SCALE
LIMIT = 10**18 * ONE
ZERO = 0
DEC_RE = re.compile(r"[+-]?[0-9]+(\.[0-9]+)?")


def abs_scaled(x):
    return -x if x < 0 else x


def div_round_half_away(n, d):
    """Округляет рациональное n/d до целого, половина от нуля; d > 0."""
    neg = n < 0
    an = abs_scaled(n)
    q, r = divmod(an, d)
    if r * 2 >= d:
        q += 1
    return -q if neg else q


def _from_parts(neg, int_part, frac_all):
    frac = (frac_all + "0" * SCALE)[:SCALE]
    n = int(int_part or "0") * ONE + int(frac or "0")
    rest = frac_all[SCALE:]
    if rest and rest[0] >= "5":
        n += 1
    return -n if neg else n


def to_scaled(text):
    """«цифры[.цифры]» со знаком -> целое масштаба, лишние знаки округляются; None если не число."""
    if not isinstance(text, str) or text == "":
        return None
    neg = text[0] == "-"
    body = text[1:] if text[0] in "+-" else text
    if body == "":
        return None
    if "." in body:
        ip, _, fp = body.partition(".")
        if fp == "" or not (ip + fp).isdigit() or not (ip + fp).isascii():
            return None
    else:
        ip, fp = body, ""
        if ip == "" or not ip.isdigit() or not ip.isascii():
            return None
    return _from_parts(neg, ip, fp)


def number_to_scaled(value):
    """Число JSON (int/float) -> кратчайшая десятичная запись -> целое масштаба; None если не число."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return _from_parts(value < 0, str(abs(value)), "")
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            return None
        # repr даёт кратчайшую запись, которая читается обратно тем же числом
        t = repr(value)
        return to_scaled(t)
    return None


def scaled_to_string(x):
    if x == 0:
        return "0"
    neg = x < 0
    a = abs_scaled(x)
    fp = str(a % ONE).rjust(SCALE, "0").rstrip("0")
    return ("-" if neg else "") + str(a // ONE) + ("." + fp if fp else "")


def in_limit(x):
    return abs_scaled(x) < LIMIT


def add(a, b):
    return a + b


def sub(a, b):
    return a - b


def negate(a):
    return -a


def mul(a, b):
    return div_round_half_away(a * b, ONE)


def div(a, b):
    if b == 0:
        return None
    neg = (a < 0) != (b < 0)
    q = div_round_half_away(abs_scaled(a) * ONE, abs_scaled(b))
    return -q if neg else q


def round_to(a, n):
    if n >= SCALE:
        return a
    step = 10 ** (SCALE - n)
    return div_round_half_away(a, step) * step


def cmp_scaled(a, b):
    return -1 if a < b else (1 if a > b else 0)
