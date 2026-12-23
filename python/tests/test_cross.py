"""Кросс-совместимость Python <-> Node.js: подписи должны совпадать байт в байт.

Тесты не требуют зависимостей: Node.js вызывается через subprocess, а модуль
js/webhooks.js лежит рядом в корне рабочего репозитория.
"""
import json
import os
import subprocess
import unittest

from webhooks import VerifyError, canonical, sign, verify

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
WEBHOOKS_JS = os.path.join(ROOT, "js", "webhooks.js")

PAYLOADS = [
    {"event": "paid", "id": 7},
    {"b": 1, "a": {"d": 2, "c": [1, 2, {"f": 3, "e": 4}]}},
    {},
    [],
    [True, False, None, 0, -1, 9007199254740991, -9007199254740991],
    {"s": 'quote " back \\ slash'},
    {"s": "tab\t newline\n cr\r bs\b ff\f nul\x00 one\x01 us\x1f"},
    {"s": "\x7f\x80\xe9\u4e2d\U0001F600"},
    {"\U0001F600": 1, "\ue000": 2, "z": 3, "\u00e9": 4, "A": 5, "a": 6},
    {"nested": {"ключ": {"ещё": ["значение", {"deep": True}]}}},
    {"emoji": "🚀🎉👍🏽"},
    {"empty_str": "", "empty_arr": [], "empty_obj": {}},
]

TS = 1_700_000_000

NODE_HELPER = r"""
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const { canonical, sign, verify } = await import(pathToFileURL(process.argv[2]).href);
const input = JSON.parse(fs.readFileSync(0, 'utf8'));
const { mode, payload, body, header, secrets, timestamp, now } = input;
if (mode === 'sign') {
  process.stdout.write(JSON.stringify(sign(payload, secrets, timestamp)));
} else if (mode === 'canonical') {
  process.stdout.write(JSON.stringify(canonical(payload)));
} else if (mode === 'verify') {
  try {
    const value = verify(Buffer.from(body, 'utf8'), header, secrets, { now });
    process.stdout.write(JSON.stringify({ ok: value }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ code: err.code, name: err.name }));
  }
}
"""


class CrossTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not os.path.exists(WEBHOOKS_JS):
            raise unittest.SkipTest("js/webhooks.js not found next to python/")
        try:
            subprocess.run(["node", "--version"], capture_output=True, check=True)
        except (OSError, subprocess.CalledProcessError):
            raise unittest.SkipTest("node is not available")
        cls.helper = os.path.join(ROOT, ".cross-helper-%d.mjs" % os.getpid())

    @classmethod
    def tearDownClass(cls):
        try:
            os.remove(cls.helper)
        except OSError:
            pass

    def _node(self, request):
        with open(self.helper, "w", encoding="utf-8") as fh:
            fh.write(NODE_HELPER)
        proc = subprocess.run(
            ["node", self.helper, WEBHOOKS_JS],
            input=json.dumps(request),
            capture_output=True,
            text=True,
            check=True,
        )
        return json.loads(proc.stdout)

    def test_canonical_matches_byte_for_byte(self):
        for payload in PAYLOADS:
            js_text = self._node({"mode": "canonical", "payload": payload})
            self.assertEqual(
                canonical(payload).decode("utf-8"),
                js_text,
                msg="canonical mismatch for %r" % (payload,),
            )

    def test_python_signature_verifies_in_node(self):
        for payload in PAYLOADS:
            body, header = sign(payload, "s3cret", timestamp=TS)
            out = self._node(
                {
                    "mode": "verify",
                    "body": body.decode("utf-8"),
                    "header": header,
                    "secrets": "s3cret",
                    "now": TS,
                }
            )
            self.assertEqual(out, {"ok": payload})

    def test_node_signature_verifies_in_python(self):
        for payload in PAYLOADS:
            signed = self._node(
                {"mode": "sign", "payload": payload, "secrets": "s3cret", "timestamp": TS}
            )
            self.assertEqual(verify(signed["body"], signed["header"], "s3cret", now=TS), payload)

    def test_full_signature_bytes_equal(self):
        for payload in PAYLOADS:
            py_body, py_header = sign(payload, "s3cret", timestamp=TS)
            signed = self._node(
                {"mode": "sign", "payload": payload, "secrets": "s3cret", "timestamp": TS}
            )
            self.assertEqual(py_body, signed["body"].encode("utf-8"))
            self.assertEqual(py_header, signed["header"])

    def test_rotation_header_accepted_by_both(self):
        payload = {"event": "rotated"}
        old_body, old_header = sign(payload, "old-secret", timestamp=TS)
        new_body, new_header = sign(payload, "new-secret", timestamp=TS)
        self.assertEqual(old_body, new_body)
        combined = new_header + "," + old_header.split(",")[1]
        self.assertEqual(verify(old_body, combined, ["wrong", "new-secret"], now=TS), payload)
        out = self._node(
            {
                "mode": "verify",
                "body": old_body.decode("utf-8"),
                "header": combined,
                "secrets": ["wrong", "new-secret"],
                "now": TS,
            }
        )
        self.assertEqual(out, {"ok": payload})

    def test_signature_is_over_raw_body_bytes(self):
        # Получатель не пересобирает JSON: подпись считается над сырыми байтами
        # тела. Тело с другими пробелами — уже BAD_SIGNATURE, в обоих языках.
        payload = {"a": 1}
        body, header = sign(payload, "s3cret", timestamp=TS)
        self.assertEqual(body, b'{"a":1}')
        with self.assertRaises(VerifyError) as ctx:
            verify('{ "a" : 1 }', header, "s3cret", now=TS)
        self.assertEqual(ctx.exception.code, "BAD_SIGNATURE")
        out = self._node(
            {
                "mode": "verify",
                "body": '{ "a" : 1 }',
                "header": header,
                "secrets": "s3cret",
                "now": TS,
            }
        )
        self.assertEqual(out, {"code": "BAD_SIGNATURE", "name": "VerifyError"})


if __name__ == "__main__":
    unittest.main()
