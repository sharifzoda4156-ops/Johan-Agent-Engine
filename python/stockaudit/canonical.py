"""Канонический JSON и хеши журнала stockd v2 — независимая реализация на Python."""
import hashlib
import json

ZERO_HASH = "0" * 64

_SHORT = {
    8: "\\b",
    9: "\\t",
    10: "\\n",
    12: "\\f",
    13: "\\r",
}


def escape_string(value):
    out = ['"']
    for ch in value:
        code = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif code < 0x20:
            out.append(_SHORT.get(code) or "\\u%04x" % code)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def _scalar(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int):
        return str(value)
    if isinstance(value, float):
        if value != value or value in (float("inf"), float("-inf")):
            raise ValueError("нечисловое значение")
        if value.is_integer():
            return str(int(value))
        return repr(value)
    if isinstance(value, str):
        return escape_string(value)
    raise TypeError("канонический JSON не умеет %s" % type(value).__name__)


def canonical_json(value):
    """Ключи по кодовым точкам Unicode, без пробелов, не-ASCII как есть."""
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value.keys(), key=_code_points)
        return "{" + ",".join(escape_string(k) + ":" + canonical_json(value[k]) for k in keys) + "}"
    return _scalar(value)


def _code_points(text):
    """Ключ сортировки по кодовым точкам Unicode (в Python строки и так сравниваются по ним)."""
    return tuple(ord(ch) for ch in text)


def record_hash(record):
    rest = {k: v for k, v in record.items() if k != "hash"}
    payload = canonical_json(rest).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def dumps(value):
    return canonical_json(value)
