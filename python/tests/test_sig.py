import hashlib
import hmac
import unittest

from webhooks import VerifyError, canonical, sign, verify


class SigTest(unittest.TestCase):
    def test_roundtrip(self):
        body, header = sign({"event": "paid", "id": 7}, "s3cret", timestamp=1_700_000_000)
        self.assertEqual(verify(body, header, "s3cret", now=1_700_000_010), {"event": "paid", "id": 7})

    def test_tampered(self):
        body, header = sign({"amount": 100}, "s3cret", timestamp=1_700_000_000)
        with self.assertRaises(VerifyError) as ctx:
            verify(body.replace(b"100", b"999"), header, "s3cret", now=1_700_000_000)
        self.assertEqual(ctx.exception.code, "BAD_SIGNATURE")

    def test_old(self):
        body, header = sign({}, "s3cret", timestamp=1_700_000_000)
        with self.assertRaises(VerifyError) as ctx:
            verify(body, header, "s3cret", now=1_700_001_000)
        self.assertEqual(ctx.exception.code, "STALE")


class CanonicalTest(unittest.TestCase):
    def test_sorted_compact_utf8(self):
        self.assertEqual(canonical({"b": 1, "a": 2}), b'{"a":2,"b":1}')
        self.assertEqual(canonical({"b": 1, "a": {"d": 2, "c": 3}}), b'{"a":{"c":3,"d":2},"b":1}')
        self.assertEqual(canonical({"\U0001F600": 1, "\ue000": 2, "z": 3}), '{"z":3,"\ue000":2,"\U0001F600":1}'.encode())
        self.assertEqual(canonical([1, "a", True, False, None]), b'[1,"a",true,false,null]')

    def test_escapes_only_quote_backslash_and_controls(self):
        self.assertEqual(canonical({"s": '"\b\f\n\r\t\x00\x1f'}), b'{"s":"\\"\\b\\f\\n\\r\\t\\u0000\\u001f"}')
        self.assertEqual(canonical("\u00e9\u4e2d\U0001F600"), '"\u00e9\u4e2d\U0001F600"'.encode())
        self.assertEqual(canonical("\x7f\x80"), '"\x7f\x80"'.encode())

    def test_integers(self):
        self.assertEqual(canonical(2**53 - 1), b"9007199254740991")
        self.assertEqual(canonical(-(2**53 - 1)), b"-9007199254740991")
        self.assertEqual(canonical(0), b"0")

    def test_unsupported_values(self):
        for bad in (1.5, 1.0, float("nan"), float("inf"), 2**53, -(2**53), {1: "a"}, {1: "a", "b": 2}, ("t",), b"x", {1, 2}):
            with self.assertRaises(ValueError, msg=repr(bad)):
                canonical(bad)


class ProtocolTest(unittest.TestCase):
    def test_sign_returns_bytes_and_header(self):
        body, header = sign({"event": "paid", "id": 7}, "s3cret", timestamp=1_700_000_000)
        self.assertIsInstance(body, bytes)
        self.assertEqual(body, b'{"event":"paid","id":7}')
        self.assertTrue(header.startswith("t=1700000000,v1="))
        self.assertEqual(len(header.split("v1=")[1]), 64)

    def test_header_spaces_unknown_keys_and_several_v1(self):
        body, header = sign({"a": 1}, "s3cret", timestamp=1_700_000_000)
        sig = header.split("v1=")[1]
        for candidate in (
            " t=1700000000 , v1=%s " % sig,
            "v1=%s,t=1700000000" % sig,
            "t=1700000000,v0=deadbeef,v1=%s" % sig,
            "t=1700000000,v1=%s,v1=%s" % ("0" * 64, sig),
        ):
            self.assertEqual(verify(body, candidate, "s3cret", now=1_700_000_000), {"a": 1})

    def test_bad_header(self):
        body, header = sign({"a": 1}, "s3cret", timestamp=1_700_000_000)
        sig = header.split("v1=")[1]
        for candidate in (
            "",
            "garbage",
            "t=abc,v1=%s" % sig,
            "t=-1,v1=%s" % sig,
            "t=1700000000",
            "v1=%s" % sig,
            "t=1700000000,v1=%s" % sig[:-1],
            "t=1700000000,v1=%s" % sig.upper(),
            "t=1700000000,v1=zz%s" % sig[2:],
            "t=1700000000,t=1700000001,v1=%s" % sig,
            "t=1700000000,v1=%s," % sig,
            "t=1700000000,v1=",
            "t=1700000000;v1=%s" % sig,
        ):
            with self.assertRaises(VerifyError, msg=repr(candidate)) as ctx:
                verify(body, candidate, "s3cret", now=1_700_000_000)
            self.assertEqual(ctx.exception.code, "BAD_HEADER")

    def test_checks_run_in_order(self):
        body, header = sign({"a": 1}, "s3cret", timestamp=1_700_000_000)
        cases = [
            ("not json", "t=abc", "s3cret", 1_700_000_000, "BAD_HEADER"),
            ("not json", header, "s3cret", 1_700_001_000, "STALE"),
            ("not json", header, "wrong", 1_700_000_000, "BAD_SIGNATURE"),
        ]
        for raw, hd, secret, now, code in cases:
            with self.assertRaises(VerifyError) as ctx:
                verify(raw, hd, secret, now=now)
            self.assertEqual(ctx.exception.code, code)

    def test_tolerance_is_symmetric(self):
        body, header = sign({}, "s3cret", timestamp=1_700_000_000)
        for now in (1_700_000_300, 1_699_999_700):
            self.assertEqual(verify(body, header, "s3cret", now=now), {})
        for now in (1_700_000_301, 1_699_999_699):
            with self.assertRaises(VerifyError) as ctx:
                verify(body, header, "s3cret", now=now)
            self.assertEqual(ctx.exception.code, "STALE")

    def test_rotation(self):
        old_body, old_header = sign({"e": 1}, "old", timestamp=1_700_000_000)
        _, new_header = sign({"e": 1}, "new", timestamp=1_700_000_000)
        combined = new_header + "," + old_header.split(",")[1]
        self.assertEqual(verify(old_body, combined, ["old", "new"], now=1_700_000_000), {"e": 1})
        self.assertEqual(verify(old_body, combined, ["wrong", "new"], now=1_700_000_000), {"e": 1})
        with self.assertRaises(VerifyError) as ctx:
            verify(old_body, combined, ["wrong", "bad"], now=1_700_000_000)
        self.assertEqual(ctx.exception.code, "BAD_SIGNATURE")

    def test_bad_body(self):
        body, header = sign({"a": 1}, "s3cret", timestamp=1_700_000_000)
        with self.assertRaises(VerifyError) as ctx:
            verify('{ "a" : 1 }', header, "s3cret", now=1_700_000_000)
        self.assertEqual(ctx.exception.code, "BAD_SIGNATURE")
        raw = b"not json"
        raw_header = "t=1700000000,v1=" + hmac.new(b"s3cret", b"1700000000." + raw, hashlib.sha256).hexdigest()
        with self.assertRaises(VerifyError) as ctx:
            verify(raw, raw_header, "s3cret", now=1_700_000_000)
        self.assertEqual(ctx.exception.code, "BAD_BODY")


if __name__ == "__main__":
    unittest.main()
