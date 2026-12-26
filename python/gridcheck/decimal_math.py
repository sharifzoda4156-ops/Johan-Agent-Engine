"""Точная десятичная арифметика на Python int: масштаб 10^12, |x| < 10^18, половина от нуля."""

import re

DECIMALS = 12
SCALE = 10**12
LIMIT = 10**30
ZERO = 0
ONE = SCALE

_DEC_SIGNED_RE = re.compile(r"^([+-]?)([0-9]+)(?:\.([0-9]+))?\Z")
_DEC_UNSIGNED_RE = re.compile(r"^()([0-9]+)(?:\.([0-9]+))?\Z")


def in_limit(v: int) -> bool:
    return -LIMIT < v < LIMIT


def div_round_half_away(num: int, den: int) -> int:
    """Точное деление int с округлением «половина от нуля» (den > 0)."""
    neg = num < 0
    abs_num = -num if neg else num
    q, r = divmod(abs_num, den)
    if r * 2 >= den:
        q += 1
    return -q if (neg and q != 0) else q


def parse_decimal_string(s: str, allow_sign: bool = True):
    """Разбирает строку цифр/цифр.цифр. Возвращает (True, int_val) или (False, 'format'|'overflow')."""
    m = (_DEC_SIGNED_RE if allow_sign else _DEC_UNSIGNED_RE).match(s)
    if not m:
        return False, "format"
    neg = m.group(1) == "-"
    int_raw = m.group(2).lstrip("0") or "0"
    frac_raw = m.group(3) or ""
    if len(int_raw) > 18:
        return False, "overflow"

    if len(frac_raw) <= DECIMALS:
        frac12 = frac_raw.ljust(DECIMALS, "0")
        round_up = False
    else:
        frac12 = frac_raw[:DECIMALS]
        round_up = ord(frac_raw[DECIMALS]) >= ord("5")

    mag = int(int_raw) * SCALE + int(frac12)
    if round_up:
        mag += 1
    if mag >= LIMIT:
        return False, "overflow"
    val = -mag if (neg and mag != 0) else mag
    return True, val


def format_decimal(v: int) -> str:
    """Обычная запись без экспоненты, лишних нулей и -0."""
    if v == 0:
        return "0"
    neg = v < 0
    abs_v = -v if neg else v
    int_part, frac_part = divmod(abs_v, SCALE)
    out = str(int_part)
    if frac_part != 0:
        frac = f"{frac_part:012d}".rstrip("0")
        out = f"{out}.{frac}"
    return f"-{out}" if neg else out


def dec_mul(a: int, b: int) -> int:
    return div_round_half_away(a * b, SCALE)


def dec_div(a: int, b: int):
    if b == 0:
        return None
    neg = (a < 0) != (b < 0)
    abs_a = -a if a < 0 else a
    abs_b = -b if b < 0 else b
    q = div_round_half_away(abs_a * SCALE, abs_b)
    return -q if (neg and q != 0) else q


def dec_round(v: int, n_scaled: int):
    if n_scaled % SCALE != 0:
        return None
    n = n_scaled // SCALE
    if n < -12 or n > 12:
        return None
    if n == 12:
        return v
    step = 10 ** (12 - n)
    res = div_round_half_away(v, step) * step
    return res if in_limit(res) else None
