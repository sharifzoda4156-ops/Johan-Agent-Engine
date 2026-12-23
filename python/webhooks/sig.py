"""Подпись и проверка вебхуков: отправитель на Python.

Протокол общий с Node.js (js/webhooks.js): канонический JSON, HMAC-SHA256
над ``"<timestamp>." + тело``, заголовок ``t=<ts>,v1=<hex>``.
"""
import hashlib
import hmac
import json
import re
import time

TOLERANCE = 300

_HEX_SIG = re.compile(r"\A[0-9a-f]{64}\Z")
_DIGITS = re.compile(r"\A[0-9]+\Z")


class VerifyError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def _check(value):
    """Проверяет, что payload представим каноническим JSON, и возвращает строку."""
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if isinstance(value, int) and not isinstance(value, bool):
        if not -(2**53 - 1) <= value <= 2**53 - 1:
            raise ValueError("integer out of range")
        return str(value)
    if isinstance(value, float):
        raise ValueError("floats are not allowed")
    if isinstance(value, str):
        return _quote(value)
    if isinstance(value, list):
        return "[" + ",".join(_check(item) for item in value) + "]"
    if isinstance(value, dict):
        # Сначала проверяем типы ключей: sorted() на смешанных типах упал бы
        # TypeError вместо требуемого ValueError.
        for key in value:
            if not isinstance(key, str):
                raise ValueError("object keys must be strings")
        items = []
        for key in sorted(value):
            items.append(_quote(key) + ":" + _check(value[key]))
        return "{" + ",".join(items) + "}"
    raise ValueError("unsupported type: %s" % type(value).__name__)


def _quote(text):
    out = ['"']
    for ch in text:
        code = ord(ch)
        if ch == '"':
            out.append('\\"')
        elif ch == "\\":
            out.append("\\\\")
        elif ch == "\b":
            out.append("\\b")
        elif ch == "\f":
            out.append("\\f")
        elif ch == "\n":
            out.append("\\n")
        elif ch == "\r":
            out.append("\\r")
        elif ch == "\t":
            out.append("\\t")
        elif code < 0x20:
            out.append("\\u%04x" % code)
        else:
            out.append(ch)
    out.append('"')
    return "".join(out)


def canonical(payload):
    return _check(payload).encode("utf-8")


def _mac(secret, ts, body):
    if isinstance(secret, str):
        secret = secret.encode("utf-8")
    return hmac.new(secret, b"%d." % ts + body, hashlib.sha256).hexdigest()


_MAX_SAFE = 2**53 - 1


def sign(payload, secret, timestamp=None):
    ts = int(time.time()) if timestamp is None else timestamp
    if isinstance(ts, bool) or not isinstance(ts, int):
        raise TypeError("timestamp must be an int")
    if not -_MAX_SAFE <= ts <= _MAX_SAFE:
        raise ValueError("timestamp out of range")
    body = canonical(payload)
    return body, "t=%d,v1=%s" % (ts, _mac(secret, ts, body))


def _parse_header(header):
    if not isinstance(header, str):
        raise VerifyError("BAD_HEADER")
    ts = None
    sigs = []
    for raw in header.split(","):
        part = raw.strip()
        if not part:
            raise VerifyError("BAD_HEADER")
        key, sep, value = part.partition("=")
        if not sep:
            raise VerifyError("BAD_HEADER")
        key = key.strip()
        value = value.strip()
        if key == "t":
            if ts is not None or not _DIGITS.match(value):
                raise VerifyError("BAD_HEADER")
            ts = int(value)
        elif key == "v1":
            if not _HEX_SIG.match(value):
                raise VerifyError("BAD_HEADER")
            sigs.append(value)
    if ts is None or not sigs:
        raise VerifyError("BAD_HEADER")
    return ts, sigs


def verify(body, header, secrets, now=None, tolerance=TOLERANCE):
    ts, sigs = _parse_header(header)
    now = int(time.time()) if now is None else int(now)
    if abs(now - ts) > tolerance:
        raise VerifyError("STALE")
    if isinstance(body, str):
        body = body.encode("utf-8")
    elif isinstance(body, (bytes, bytearray, memoryview)):
        body = bytes(body)
    else:
        raise TypeError("body must be bytes or str")
    if isinstance(secrets, (str, bytes, bytearray)):
        secrets = [secrets]
    expected = {_mac(secret, ts, body) for secret in secrets}
    if not any(hmac.compare_digest(sig, exp) for sig in sigs for exp in expected):
        raise VerifyError("BAD_SIGNATURE")
    try:
        return json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise VerifyError("BAD_BODY")
