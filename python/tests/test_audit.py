import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from stockaudit import audit, audit_checked, canonical_json
from stockaudit.audit import ZERO_HASH, record_hash

PYTHON_DIR = Path(__file__).resolve().parents[1]


def make_journal(events, start_seq=1, prev_hash=ZERO_HASH):
    """Собирает журнал v2 из событий: seq, at, type, data; prev и hash подставляются."""
    lines = []
    prev = prev_hash
    for index, event in enumerate(events):
        rec = {
            "v": 2,
            "seq": start_seq + index,
            "at": event["at"],
            "type": event["type"],
            "data": event["data"],
            "key": event.get("key"),
            "fp": None,
            "prev": prev,
        }
        rec["hash"] = record_hash(rec)
        lines.append(canonical_json(rec))
        prev = rec["hash"]
    return "".join(line + "\n" for line in lines)


def receive(at, warehouse, lines):
    return {"at": at, "type": "received",
            "data": {"warehouse": warehouse,
                     "lines": [{"sku": s, "lot": l, "qty": q, "cost": c, "expires": e}
                               for s, l, q, c, e in lines]}}


def reserve(at, order_id, allocations, expires_at=None):
    return {"at": at, "type": "reserved",
            "data": {"orderId": order_id, "expiresAt": expires_at,
                     "allocations": [{"sku": s, "warehouse": w, "lot": l, "qty": q}
                                     for s, w, l, q in allocations]}}


def ship(at, order_id, items):
    return {"at": at, "type": "shipped",
            "data": {"orderId": order_id,
                     "items": [{"sku": s, "warehouse": w, "lot": l, "qty": q, "cost": c}
                               for s, w, l, q, c in items]}}


def returned(at, order_id, items):
    return {"at": at, "type": "returned",
            "data": {"orderId": order_id,
                     "items": [{"sku": s, "warehouse": w, "lot": l, "qty": q, "cost": c}
                               for s, w, l, q, c in items]}}


def adjusted(at, warehouse, sku, lot, delta, cost, reason="r"):
    return {"at": at, "type": "adjusted",
            "data": {"warehouse": warehouse, "sku": sku, "lot": lot, "delta": delta,
                     "reason": reason, "cost": cost}}


def transferred(at, source, target, sku, items):
    return {"at": at, "type": "transferred",
            "data": {"from": source, "to": target, "sku": sku,
                     "items": [{"lot": l, "qty": q, "cost": c} for l, q, c in items]}}


def cancelled(at, order_id):
    return {"at": at, "type": "cancelled", "data": {"orderId": order_id}}


class AuditBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = self._tmp.name

    def tearDown(self):
        self._tmp.cleanup()

    def write(self, events, text=None):
        content = text if text is not None else make_journal(events)
        Path(self.dir, "journal.jsonl").write_text(content)

    def append(self, events):
        """Дописывает события в журнал, продолжая цепочку от архива и журнала."""
        lines = []
        folder = Path(self.dir, "archive")
        if folder.exists():
            for path in sorted(folder.glob("*.jsonl")):
                lines += path.read_text().splitlines()
        path = Path(self.dir, "journal.jsonl")
        if path.exists():
            lines += path.read_text().splitlines()
        if lines:
            last = json.loads(lines[-1])
            prev_hash, start = last["hash"], last["seq"] + 1
        else:
            prev_hash, start = ZERO_HASH, 1
        path.write_text(make_journal(events, start_seq=start, prev_hash=prev_hash))

    def archive(self, events, first_seq=1):
        folder = Path(self.dir, "archive")
        folder.mkdir(exist_ok=True)
        last = first_seq + len(events) - 1
        path = folder / f"{first_seq:012d}-{last:012d}.jsonl"
        path.write_text(make_journal(events, first_seq))
        return path

    def cli(self, *args):
        return subprocess.run(
            [sys.executable, "-m", "stockaudit", self.dir, *args],
            cwd=str(PYTHON_DIR), capture_output=True, text=True, check=False,
        )


class AuditV2Test(AuditBase):
    def test_report_success_and_canonical_json(self):
        self.write([
            receive(1_000, "main", [("tea", "L1", 10, 2500, None)]),
            reserve(2_000, "o1", [("tea", "main", "L1", 4)], 1_000_000),
            ship(3_000, "o1", [("tea", "main", "L1", 1, 250)]),
        ])
        report = audit(self.dir, 5_000)
        self.assertEqual(report["at"], 5_000)
        self.assertEqual(report["seq"], 3)
        self.assertEqual(len(report["head"]), 64)
        self.assertEqual(report["lots"], [{
            "warehouse": "main", "sku": "tea", "lot": "L1", "expires": None,
            "onHand": 9, "reserved": 3, "available": 6, "cost": 2250,
        }])
        self.assertEqual(report["money"],
                         {"received": 2500, "onHand": 2250, "shipped": 250, "writtenOff": 0})
        # Канонический JSON: ключи по кодовым точкам, без пробелов.
        line = canonical_json(report)
        self.assertEqual(line.split(",")[0], '{"at":5000')
        self.assertNotIn(" ", line)

    def test_reservation_expires_at_as_of(self):
        self.write([
            receive(1_000, "main", [("tea", "L1", 10, 1000, None)]),
            reserve(2_000, "o1", [("tea", "main", "L1", 4)], 3_000),
        ])
        before = audit(self.dir, 2_999)
        self.assertEqual(before["lots"][0]["reserved"], 4)
        self.assertEqual(before["lots"][0]["available"], 6)
        after = audit(self.dir, 3_000)
        self.assertEqual(after["lots"][0]["reserved"], 0)
        self.assertEqual(after["lots"][0]["available"], 10)

    def test_lot_expiry_and_available(self):
        self.write([receive(1_000, "main", [("tea", "L1", 5, 500, "2030-05-01")])])
        # 2030-05-01 включительно: годна до 00:00 UTC 2030-05-02.
        import datetime
        cutoff = int(datetime.datetime(2030, 5, 2, tzinfo=datetime.timezone.utc).timestamp()) * 1000
        self.assertEqual(audit(self.dir, cutoff - 1)["lots"][0]["available"], 5)
        self.assertEqual(audit(self.dir, cutoff)["lots"][0]["available"], 0)

    def test_sorted_lots_and_skips_zero(self):
        self.write([
            receive(1_000, "b", [("x", "L1", 2, 200, None)]),
            receive(2_000, "a", [("y", "L1", 1, 50, None), ("x", "L1", 3, 30, None)]),
            adjusted(3_000, "b", "x", "L1", -2, 200),
        ])
        report = audit(self.dir, 4_000)
        self.assertEqual([(l["warehouse"], l["sku"]) for l in report["lots"]],
                         [("a", "x"), ("a", "y")])
        self.assertEqual(report["money"]["writtenOff"], 200)

    def test_rounding_half_up_and_big_numbers(self):
        # 5 штук за 5 центов: 1/5 = 1; половина цента вверх на 6 штук по 5 — round(5/6) = 1.
        self.write([
            receive(1_000, "main", [("a", "L1", 6, 5, None)]),
            adjusted(2_000, "main", "a", "L1", -1, 1),
            receive(3_000, "main", [("big", "L1", 1_000_000, 1_000_000_000_000_000, None)]),
        ])
        report = audit(self.dir, 4_000)
        lots = {l["sku"]: l for l in report["lots"]}
        self.assertEqual(lots["a"]["cost"], 4)
        self.assertEqual(lots["big"]["cost"], 1_000_000_000_000_000)

    def test_transfer_and_return(self):
        self.write([
            receive(1_000, "m1", [("a", "L1", 10, 1000, None)]),
            transferred(2_000, "m1", "m2", "a", [("L1", 3, 300)]),
            reserve(3_000, "o1", [("a", "m2", "L1", 2)], None),
            ship(4_000, "o1", [("a", "m2", "L1", 2, 200)]),
            returned(5_000, "o1", [("a", "m2", "L1", 1, 100)]),
        ])
        report = audit(self.dir, 6_000)
        by_wh = {(l["warehouse"], l["lot"]): l for l in report["lots"]}
        self.assertEqual(by_wh[("m1", "L1")]["onHand"], 7)
        self.assertEqual(by_wh[("m1", "L1")]["cost"], 700)
        self.assertEqual(by_wh[("m2", "L1")]["onHand"], 2)  # 3 перенесено - 2 отгружено + 1 возврат
        self.assertEqual(report["money"]["shipped"], 100)

    def test_return_after_full_ship_is_valid(self):
        self.write([
            receive(1_000, "m", [("a", "L1", 5, 500, None)]),
            reserve(2_000, "o1", [("a", "m", "L1", 5)], None),
            ship(3_000, "o1", [("a", "m", "L1", 5, 500)]),
            returned(4_000, "o1", [("a", "m", "L1", 2, 200)]),
        ])
        report = audit(self.dir, 5_000)
        self.assertEqual(report["lots"][0]["onHand"], 2)
        self.assertEqual(report["money"]["shipped"], 300)

    def test_default_at_is_not_earlier_than_last_event(self):
        future = 4_000_000_000_000  # далеко впереди времени машины
        self.write([receive(future, "main", [("a", "L1", 1, 100, None)])])
        report = audit(self.dir)
        self.assertGreaterEqual(report["at"], future)
        self.assertEqual(report["seq"], 1)

    def test_empty_store(self):
        report = audit(self.dir, 123)
        self.assertEqual(report["seq"], 0)
        self.assertEqual(report["head"], ZERO_HASH)
        self.assertEqual(report["lots"], [])

    def test_events_after_at_are_ignored(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 2, 200, None)]),
            receive(2_000, "main", [("b", "L1", 1, 100, None)]),
        ])
        early = audit(self.dir, 1_500)
        self.assertEqual(early["seq"], 1)
        self.assertEqual(len(early["lots"]), 1)

    def test_archive_plus_journal(self):
        self.archive([receive(1_000, "main", [("a", "L1", 4, 400, None)])], 1)
        self.append([receive(2_000, "main", [("b", "L1", 2, 200, None)])])
        report = audit(self.dir, 3_000)
        self.assertEqual(report["seq"], 2)
        self.assertEqual([l["sku"] for l in report["lots"]], ["a", "b"])


class AuditCorruptTest(AuditBase):
    def corrupt_second_record(self, mutate):
        self.write([
            receive(1_000, "main", [("a", "L1", 1, 100, None)]),
            receive(2_000, "main", [("b", "L1", 1, 100, None)]),
        ])
        path = Path(self.dir, "journal.jsonl")
        lines = path.read_text().splitlines()
        rec = json.loads(lines[1])
        mutate(rec)
        lines[1] = canonical_json(rec)
        path.write_text("\n".join(lines) + "\n")

    def test_bad_hash_gives_corrupt_with_seq(self):
        self.corrupt_second_record(lambda rec: rec["data"].__setitem__("warehouse", "hack"))
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"JOURNAL_CORRUPT","seq":2}'))

    def test_seq_gap(self):
        self.corrupt_second_record(lambda rec: rec.__setitem__("seq", 5))
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"JOURNAL_CORRUPT","seq":2}'))

    def test_prev_break(self):
        self.write([receive(1_000, "main", [("a", "L1", 1, 100, None)])])
        path = Path(self.dir, "journal.jsonl")
        rec = json.loads(path.read_text())
        rec["prev"] = "b" * 64
        rec["hash"] = record_hash(rec)
        path.write_text(canonical_json(rec) + "\n")
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"JOURNAL_CORRUPT","seq":1}'))

    def test_non_monotonic_at_is_corrupt(self):
        self.corrupt_second_record(lambda rec: rec.__setitem__("at", 500))
        rec = None  # hash must still match: пересчитаем после подмены
        path = Path(self.dir, "journal.jsonl")
        lines = path.read_text().splitlines()
        rec = json.loads(lines[1])
        rec["hash"] = record_hash(rec)
        lines[1] = canonical_json(rec)
        path.write_text("\n".join(lines) + "\n")
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"JOURNAL_CORRUPT","seq":2}'))

    def test_torn_tail_is_not_corruption(self):
        self.write([receive(1_000, "main", [("a", "L1", 1, 100, None)])])
        path = Path(self.dir, "journal.jsonl")
        path.write_text(path.read_text() + '{"v":2,"seq":2,"at":')
        code, line = audit_checked(self.dir, 2_000)
        self.assertEqual(code, 0)
        self.assertTrue(line.startswith("{"))

    def test_not_json_line_is_corrupt(self):
        self.write([receive(1_000, "main", [("a", "L1", 1, 100, None)])])
        path = Path(self.dir, "journal.jsonl")
        path.write_text(path.read_text() + "не json\n")
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"JOURNAL_CORRUPT","seq":2}'))

    def test_corrupt_in_archive(self):
        self.archive([receive(1_000, "main", [("a", "L1", 1, 100, None)]),
                      receive(2_000, "main", [("b", "L1", 1, 100, None)])], 1)
        self.append([receive(3_000, "main", [("c", "L1", 1, 100, None)])])
        code, _ = audit_checked(self.dir, 4_000)
        self.assertEqual(code, 0)
        path = Path(self.dir, "archive", "000000000001-000000000002.jsonl")
        lines = path.read_text().splitlines()
        rec = json.loads(lines[0])
        rec["at"] = 5
        lines[0] = canonical_json(rec)
        path.write_text("\n".join(lines) + "\n")
        self.assertEqual(audit_checked(self.dir, 4_000), (1, '{"error":"JOURNAL_CORRUPT","seq":1}'))


class AuditHistoryTest(AuditBase):
    def test_invalid_history_negative_stock(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 2, 200, None)]),
            reserve(2_000, "o1", [("a", "main", "L1", 5)], None),
        ])
        self.assertEqual(audit_checked(self.dir, 3_000), (1, '{"error":"INVALID_HISTORY","seq":2}'))

    def test_invalid_history_ship_more_than_reserved(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 5, 500, None)]),
            reserve(2_000, "o1", [("a", "main", "L1", 2)], None),
            ship(3_000, "o1", [("a", "main", "L1", 3, 300)]),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":3}'))

    def test_invalid_history_return_more_than_shipped(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 5, 500, None)]),
            reserve(2_000, "o1", [("a", "main", "L1", 2)], None),
            ship(3_000, "o1", [("a", "main", "L1", 2, 200)]),
            returned(4_000, "o1", [("a", "main", "L1", 3, 300)]),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":4}'))

    def test_invalid_history_missing_order_or_lot(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 5, 500, None)]),
            ship(2_000, "nope", [("a", "main", "L1", 1, 100)]),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":2}'))
        self.write([adjusted(1_000, "main", "x", "L1", 1, 0)])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":1}'))

    def test_invalid_history_cost_left_with_zero_or_negative(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 2, 200, None)]),
            adjusted(2_000, "main", "a", "L1", -2, 150),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":2}'))
        self.write([
            receive(1_000, "main", [("a", "L1", 2, 200, None)]),
            adjusted(2_000, "main", "a", "L1", -1, 300),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":2}'))

    def test_whole_history_checked_even_after_at(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 1, 100, None)]),
            reserve(5_000, "o1", [("a", "main", "L1", 5)], None),
        ])
        # --at раньше плохого события — всё равно INVALID_HISTORY.
        self.assertEqual(audit_checked(self.dir, 2_000), (1, '{"error":"INVALID_HISTORY","seq":2}'))

    def test_history_gone_when_only_snapshot(self):
        Path(self.dir, "snapshot.json").write_text("{}")
        Path(self.dir, "journal.jsonl").write_text("")
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"HISTORY_GONE"}'))

    def test_history_gone_when_archive_removed(self):
        # Журнал продолжает нумерацию с 3, а начала истории в файлах нет.
        self.write([receive(3_000, "main", [("b", "L1", 1, 100, None)])],
                   text=make_journal([receive(3_000, "main", [("b", "L1", 1, 100, None)])], start_seq=3))
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"HISTORY_GONE"}'))

    def test_not_upgraded_exit_code_2(self):
        v1 = json.dumps({"seq": 1, "at": "2026-01-05T10:00:00.000Z", "type": "receive", "warehouse": "main",
                         "lines": [{"sku": "tea", "lot": "L1", "qty": 10, "price": 2.5}]}) + "\n"
        Path(self.dir, "journal.jsonl").write_text(v1)
        result = self.cli()
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stdout, '{"error":"NOT_UPGRADED"}\n')
        self.assertEqual(audit_checked(self.dir), (2, '{"error":"NOT_UPGRADED"}'))

    def test_cli_prints_one_canonical_line(self):
        self.write([receive(1_000, "main", [("tea", "L1", 10, 2500, None)])])
        result = self.cli("--at", "2000")
        self.assertEqual(result.returncode, 0)
        self.assertTrue(result.stdout.endswith("\n"))
        self.assertEqual(result.stdout.count("\n"), 1)
        self.assertEqual(result.stdout, canonical_json(audit(self.dir, 2000)) + "\n")

    def test_overlapping_archive_and_journal_is_not_doubled(self):
        # Обрыв сжатия перед очисткой: архив 1..2, и журнал 1..2 повторяет их целиком.
        content = make_journal([
            receive(1_000, "main", [("a", "L1", 5, 500, None)]),
            receive(2_000, "main", [("b", "L1", 5, 500, None)]),
        ])
        folder = Path(self.dir, "archive")
        folder.mkdir()
        (folder / "000000000001-000000000002.jsonl").write_text(content)
        Path(self.dir, "journal.jsonl").write_text(content)
        report = audit(self.dir, 3_000)
        self.assertEqual(len(report["lots"]), 2)
        self.assertEqual(report["lots"][0]["onHand"], 5)
        self.assertEqual(report["seq"], 2)
        self.assertEqual(report["money"]["received"], 1000)

    def test_cancelled_order_then_cancel_again_invalid(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 5, 500, None)]),
            reserve(2_000, "o1", [("a", "main", "L1", 2)], None),
            cancelled(3_000, "o1"),
            cancelled(4_000, "o1"),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":4}'))

    def test_duplicate_order_invalid(self):
        self.write([
            receive(1_000, "main", [("a", "L1", 10, 1000, None)]),
            reserve(2_000, "o1", [("a", "main", "L1", 2)], None),
            reserve(3_000, "o1", [("a", "main", "L1", 2)], None),
        ])
        self.assertEqual(audit_checked(self.dir), (1, '{"error":"INVALID_HISTORY","seq":3}'))


if __name__ == "__main__":
    unittest.main()
