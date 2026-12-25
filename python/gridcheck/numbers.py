"""Десятичные числа с 12 знаками после запятой: целые, умноженные на 10**12."""

import re

PLACES = 12
SCALE = 10**PLACES
LIMIT = 10**30
PLAIN = re.compile(r"([+-]?)([0-9]+)(?:\.([0-9]+))?")


def div_round(n, d):
    """n / d, половина от нуля."""
    q, r = divmod(abs(n), abs(d))
    if 2 * r >= abs(d):
        q += 1
    return q if (n < 0) == (d < 0) else -q


def parse_decimal(text):
    """Возвращает (это число, значение); значение None — вне предела."""
    m = PLAIN.fullmatch(text)
    if not m:
        return False, None
    sign, whole, frac = m.group(1), m.group(2).lstrip("0"), m.group(3) or ""
    if len(whole) > 18:
        return True, None
    value = int(whole or "0") * SCALE + int(frac[:PLACES].ljust(PLACES, "0"))
    if len(frac) > PLACES and frac[PLACES] >= "5":
        value += 1
    if value >= LIMIT:
        return True, None
    return True, -value if sign == "-" else value


def format_decimal(value):
    whole, frac = divmod(abs(value), SCALE)
    tail = "." + str(frac).rjust(PLACES, "0").rstrip("0") if frac else ""
    return ("-" if value < 0 else "") + str(whole) + tail
