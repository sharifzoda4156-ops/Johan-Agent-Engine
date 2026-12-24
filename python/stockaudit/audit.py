"""Независимая сверка истории stockd на Python: архив + журнал v2, без Node.js и без снимка."""
import json
import os
import re
import time

from .canonical import ZERO_HASH, canonical_json, record_hash
from .state import InvalidHistory, State, apply_event, is_fresh, expires_at_ms

ARCHIVE_RE = re.compile(r"^(\d{12})-(\d{12})\.jsonl$")
JOURNAL = "journal.jsonl"
ARCHIVE = "archive"
SNAPSHOT = "snapshot.json"


class AuditError(Exception):
    """Ошибка сверки: код и номер записи."""

    def __init__(self, code, seq=None):
        super().__init__(code)
        self.code = code
        self.seq = seq


def _read(path):
    try:
        with open(path, "rb") as handle:
            return handle.read()
    except FileNotFoundError:
        return b""


def _split_lines(raw):
    """Строки файла и оборванный хвост: всё после последнего \\n не подтверждено."""
    text = raw.decode("utf-8", errors="replace")
    last = text.rfind("\n")
    if last < 0:
        return [], text
    body = text[:last]
    return (body.split("\n") if body else []), text[last + 1:]


def _archive_files(directory):
    folder = os.path.join(directory, ARCHIVE)
    try:
        names = os.listdir(folder)
    except FileNotFoundError:
        return []
    good = [n for n in names if ARCHIVE_RE.match(n)]
    good.sort(key=lambda n: (int(ARCHIVE_RE.match(n).group(1)), int(ARCHIVE_RE.match(n).group(2)), n))
    return [os.path.join(folder, n) for n in good]


def _peek_seq(line):
    """Номер записи из строки, если её вообще можно разобрать (иначе None)."""
    try:
        rec = json.loads(line)
    except (ValueError, TypeError):
        return None
    if not isinstance(rec, dict) or not isinstance(rec.get("seq"), int) or isinstance(rec.get("seq"), bool):
        return None
    return rec["seq"]


def _parse_records(lines):
    """Проверка целостности цепочки: {seq, hash, prev} и JSON.

    История обязана начинаться с seq 1 (вывезенное начало — HISTORY_GONE).
    """
    if not lines:
        return []
    first_seq = _peek_seq(lines[0])
    if first_seq is None:
        raise AuditError("JOURNAL_CORRUPT", 1)
    if first_seq != 1:
        raise AuditError("HISTORY_GONE")
    records = []
    prev = ZERO_HASH
    last_at = None
    for line in lines:
        seq = len(records) + 1
        try:
            rec = json.loads(line)
        except (ValueError, TypeError):
            raise AuditError("JOURNAL_CORRUPT", seq)
        if not isinstance(rec, dict) or rec.get("v") != 2 or rec.get("seq") != seq:
            raise AuditError("JOURNAL_CORRUPT", seq)
        if rec.get("prev") != prev:
            raise AuditError("JOURNAL_CORRUPT", seq)
        if not isinstance(rec.get("hash"), str) or not isinstance(rec.get("at"), int) or isinstance(rec.get("at"), bool):
            raise AuditError("JOURNAL_CORRUPT", seq)
        if not isinstance(rec.get("type"), str) or not isinstance(rec.get("data"), dict):
            raise AuditError("JOURNAL_CORRUPT", seq)
        if last_at is not None and rec["at"] < last_at:
            raise AuditError("JOURNAL_CORRUPT", seq)
        if record_hash(rec) != rec["hash"]:
            raise AuditError("JOURNAL_CORRUPT", seq)
        records.append(rec)
        prev = rec["hash"]
        last_at = rec["at"]
    return records


def _is_v1(lines):
    if not lines:
        return False
    try:
        rec = json.loads(lines[0])
    except (ValueError, TypeError):
        return False
    return isinstance(rec, dict) and "v" not in rec and isinstance(rec.get("type"), str)


def load_history(directory):
    """Все записи истории по порядку: архив, затем журнал."""
    journal_raw = _read(os.path.join(directory, JOURNAL))
    journal_lines, _tail = _split_lines(journal_raw)

    archive_lines = []
    for path in _archive_files(directory):
        raw = _read(path)
        lines, tail = _split_lines(raw)
        if tail:
            # Архив пишется только целыми строками: хвост — порча.
            raise AuditError("JOURNAL_CORRUPT", len(archive_lines) + 1)
        archive_lines.extend(lines)

    if _is_v1(journal_lines) or _is_v1(archive_lines):
        raise AuditError("NOT_UPGRADED")

    # Обрыв сжатия между шагами 2 и 3: журнал может повторять записи архива.
    # Такие строки пропускаем, но они обязаны совпасть с архивом.
    if archive_lines and journal_lines:
        archived_end = (_peek_seq(archive_lines[0]) or 1) + len(archive_lines) - 1
        skip = 0
        while skip < len(journal_lines):
            seq = _peek_seq(journal_lines[skip])
            if seq is None or seq > archived_end:
                break
            if archive_lines[seq - (_peek_seq(archive_lines[0]) or 1)] != journal_lines[skip]:
                raise AuditError("JOURNAL_CORRUPT", seq)
            skip += 1
        journal_lines = journal_lines[skip:]

    all_lines = archive_lines + journal_lines
    if not all_lines:
        # Записей нет: если есть снимок, значит историю вывезли.
        if os.path.exists(os.path.join(directory, SNAPSHOT)):
            raise AuditError("HISTORY_GONE")
        return []

    return _parse_records(all_lines)


def _audit_report(state, at):
    lots = []
    for lot in state.lots.values():
        if lot["on_hand"] == 0:
            continue
        reserved = state.reserved_by(lot, at)
        available = max(0, lot["on_hand"] - reserved) if is_fresh(lot, at) else 0
        lots.append({
            "warehouse": lot["warehouse"],
            "sku": lot["sku"],
            "lot": lot["lot"],
            "expires": lot["expires"],
            "onHand": lot["on_hand"],
            "reserved": reserved,
            "available": available,
            "cost": lot["cost"],
        })
    lots.sort(key=lambda l: (l["warehouse"], l["sku"], l["lot"]))
    on_hand = sum(lot["cost"] for lot in state.lots.values())
    return {
        "at": at,
        "seq": state.seq,
        "head": state.head,
        "lots": lots,
        "money": {
            "received": state.received,
            "onHand": on_hand,
            "shipped": state.shipped,
            "writtenOff": state.written_off,
        },
    }


def audit(directory, at=None):
    """Отчёт сверки на момент at (по умолчанию — сейчас, но не раньше последнего события).

    Бросает AuditError(code, seq) при порче или негодной истории.
    """
    records = load_history(directory)
    # Всю историю проверяем на возможность, даже позже --at.
    whole = State()
    for rec in records:
        try:
            apply_event(whole, rec)
        except InvalidHistory:
            raise AuditError("INVALID_HISTORY", rec["seq"])

    last_at = records[-1]["at"] if records else 0
    if at is None:
        at = max(int(time.time() * 1000), last_at)

    state = State()
    for rec in records:
        if rec["at"] > at:
            break
        try:
            apply_event(state, rec)
        except InvalidHistory:
            raise AuditError("INVALID_HISTORY", rec["seq"])

    # Состояние на момент at: проиграть заново до at уже сделано, но отчёт
    # должен помнить seq/head последнего учтённого события.
    report = _audit_report(state, at)
    return report


def audit_checked(directory, at=None):
    """Как audit, но при ошибке возвращает код выхода и готовую строку ответа."""
    try:
        return 0, canonical_json(audit(directory, at))
    except AuditError as error:
        payload = {"error": error.code}
        if error.seq is not None:
            payload["seq"] = error.seq
        # Журнал ещё v1 — не порча истории, а «сначала перенесите».
        code = 2 if error.code == "NOT_UPGRADED" else 1
        return code, canonical_json(payload)
