import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, sign, verify, VerifyError, TOLERANCE } from '../webhooks.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

function pickPython() {
  const candidates = [process.env.PYTHON, 'python3', 'python'].filter(Boolean);
  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['-c', 'import sys'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // пробуем следующий
    }
  }
  return 'python3';
}

let resolvedPython;

function python(code, payload) {
  resolvedPython ??= pickPython();
  const proc = execFileSync(resolvedPython, ['-c', code], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: path.join(ROOT, 'python') },
  });
  return JSON.parse(proc);
}

const PY_SIGN = `
import json, sys
from webhooks import sign
p = json.load(sys.stdin)
body, header = sign(p, "s3cret", timestamp=1700000000)
print(json.dumps({"body": body.decode("utf-8"), "header": header}))
`;

const PY_VERIFY = `
import json, sys
from webhooks import verify, VerifyError
p = json.load(sys.stdin)
try:
    print(json.dumps({"ok": verify(p["body"], p["header"], "s3cret", now=1700000000)}))
except VerifyError as e:
    print(json.dumps({"code": e.code}))
`;

const PAYLOADS = [
  { event: 'paid', id: 7 },
  { b: 1, a: { d: 2, c: [1, 2, { f: 3, e: 4 }] } },
  {},
  [],
  [true, false, null, 0, -1, 9007199254740991, -9007199254740991],
  { s: 'quote " back \\ slash' },
  { s: 'tab\t newline\n cr\r bs\b ff\f nul\u0000 one\u0001 us\u001f' },
  { s: '\u007f\u0080\u00e9\u4e2d😀' },
  { '\u{1F600}': 1, '\ue000': 2, z: 3, '\u00e9': 4, A: 5, a: 6 },
  { nested: { 'ключ': { 'ещё': ['значение', { deep: true }] } } },
  { emoji: '🚀🎉👍🏽' },
  { empty_str: '', empty_arr: [], empty_obj: {} },
];

test('canonical: object keys sorted by code points, compact, UTF-8 as is', () => {
  assert.equal(canonical({ b: 1, a: 2 }), '{"a":2,"b":1}');
  assert.equal(canonical({ b: 1, a: { d: 2, c: 3 } }), '{"a":{"c":3,"d":2},"b":1}');
  assert.equal(canonical({ '\u{1F600}': 1, '\ue000': 2, z: 3 }), '{"z":3,"\ue000":2,"\u{1F600}":1}');
  assert.equal(canonical({ s: '\u00e9\u4e2d😀' }), '{"s":"\u00e9\u4e2d😀"}');
  assert.equal(canonical({ s: '\u007f\u0080' }), '{"s":"\u007f\u0080"}');
});

test('canonical: only ", \\ and control chars are escaped', () => {
  assert.equal(canonical({ s: '"\\\b\f\n\r\t\u0000\u001f' }), '{"s":"\\"\\\\\\b\\f\\n\\r\\t\\u0000\\u001f"}');
  assert.equal(canonical('plain'), '"plain"');
  assert.equal(canonical(1), '1');
  assert.equal(canonical(-9007199254740991), '-9007199254740991');
  assert.equal(canonical(null), 'null');
  assert.equal(canonical([]), '[]');
});

test('canonical: rejects unsupported values with TypeError', () => {
  for (const bad of [1.5, 0.1, NaN, Infinity, 2 ** 53, -(2 ** 53) - 1, undefined, () => {}, new Date(), new Map(), new Set(), Symbol('x')]) {
    assert.throws(() => canonical(bad), TypeError, `expected TypeError for ${String(bad)}`);
  }
  assert.throws(() => canonical({ a: 1.0 + 0.5 }), TypeError);
  assert.throws(() => canonical([1, { b: NaN }]), TypeError);
});

test('canonical matches Python byte for byte', () => {
  for (const payload of PAYLOADS) {
    const py = python(
      'import json, sys; from webhooks import canonical; print(json.dumps(canonical(json.load(sys.stdin)).decode("utf-8")))',
      payload,
    );
    assert.equal(canonical(payload), py, `canonical mismatch for ${JSON.stringify(payload)}`);
  }
});

test('JS signature verifies in Python', () => {
  for (const payload of PAYLOADS) {
    const { body, header } = sign(payload, 's3cret', 1_700_000_000);
    const out = python(PY_VERIFY, { body, header });
    assert.deepEqual(out, { ok: payload });
  }
});

test('Python signature verifies in JS', () => {
  for (const payload of PAYLOADS) {
    const { body, header } = python(PY_SIGN, payload);
    assert.deepEqual(verify(body, header, 's3cret', { now: 1_700_000_000 }), payload);
  }
});

test('full signature bytes are identical in both languages', () => {
  for (const payload of PAYLOADS) {
    const { body, header } = sign(payload, 's3cret', 1_700_000_000);
    const py = python(PY_SIGN, payload);
    assert.equal(body, py.body);
    assert.equal(header, py.header);
  }
});

test('header parsing: spaces, unknown keys, several v1', () => {
  const { body, header } = sign({ a: 1 }, 's3cret', 1_700_000_000);
  const sig = header.split(',')[1].slice(3);
  const now = { now: 1_700_000_000 };
  assert.deepEqual(verify(body, ` t=1700000000 , v1=${sig} `, 's3cret', now), { a: 1 });
  assert.deepEqual(verify(body, `v1=${sig},t=1700000000`, 's3cret', now), { a: 1 });
  assert.deepEqual(verify(body, `t=1700000000,v0=deadbeef,v1=${sig}`, 's3cret', now), { a: 1 });
  assert.deepEqual(verify(body, `t=1700000000,v1=${'0'.repeat(64)},v1=${sig}`, 's3cret', now), { a: 1 });
});

test('BAD_HEADER cases', () => {
  const { body, header } = sign({ a: 1 }, 's3cret', 1_700_000_000);
  const sig = header.split(',')[1].slice(3);
  const now = { now: 1_700_000_000 };
  const bad = [
    '',
    'garbage',
    `t=abc,v1=${sig}`,
    `t=-1,v1=${sig}`,
    't=1700000000',
    `v1=${sig}`,
    `t=1700000000,v1=${sig.slice(0, 63)}`,
    `t=1700000000,v1=${sig.toUpperCase()}`,
    `t=1700000000,v1=zz${sig.slice(2)}`,
    `t=1700000000,t=1700000001,v1=${sig}`,
    `t=1700000000,v1=${sig},`,
    't=1700000000,v1=',
  ];
  for (const h of bad) {
    assert.throws(() => verify(body, h, 's3cret', now), (err) => err instanceof VerifyError && err.code === 'BAD_HEADER', JSON.stringify(h));
  }
});

test('checks run in order: header, time, signature, body', () => {
  // Подписываем сырое тело "not json" — оно не JSON, но подпись верная.
  const body = 'not json';
  const header = rawHeader(Buffer.from(body, 'utf8'));
  assert.throws(() => verify(body, 't=abc', 's3cret', { now: 1_700_000_000 }), { code: 'BAD_HEADER' });
  assert.throws(() => verify(body, header, 's3cret', { now: 1_700_001_000 }), { code: 'STALE' });
  assert.throws(() => verify(body, header, 'wrong', { now: 1_700_000_000 }), { code: 'BAD_SIGNATURE' });
  assert.throws(() => verify(body, header, 's3cret', { now: 1_700_000_000 }), { code: 'BAD_BODY' });
});

test('tolerance is symmetric and defaults to 300', () => {
  assert.equal(TOLERANCE, 300);
  const { body, header } = sign({ a: 1 }, 's3cret', 1_700_000_000);
  for (const now of [1_700_000_300, 1_699_999_700]) {
    assert.deepEqual(verify(body, header, 's3cret', { now }), { a: 1 });
  }
  for (const now of [1_700_000_301, 1_699_999_699]) {
    assert.throws(() => verify(body, header, 's3cret', { now }), { code: 'STALE' });
  }
});

test('secret rotation: any of the secrets and any v1 matches', () => {
  const oldSign = sign({ e: 1 }, 'old', 1_700_000_000);
  const newSign = sign({ e: 1 }, 'new', 1_700_000_000);
  const combined = `${newSign.header},${oldSign.header.split(',')[1]}`;
  const now = { now: 1_700_000_000 };
  assert.deepEqual(verify(oldSign.body, combined, ['old', 'new'], now), { e: 1 });
  assert.deepEqual(verify(oldSign.body, combined, ['wrong', 'new'], now), { e: 1 });
  assert.throws(() => verify(oldSign.body, combined, ['wrong', 'bad'], now), { code: 'BAD_SIGNATURE' });
});

test('default now is the current time, not milliseconds', () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const { body, header } = sign({ a: 1 }, 's3cret', nowSec);
  assert.deepEqual(verify(body, header, 's3cret'), { a: 1 });
});

test('body is verified as raw bytes; result is parsed JSON', () => {
  const { body, header } = sign({ a: 1 }, 's3cret', 1_700_000_000);
  const now = { now: 1_700_000_000 };
  assert.deepEqual(verify(body, header, 's3cret', now), { a: 1 });
  // Другие байты при той же подписи — BAD_SIGNATURE: JSON не пересобирается.
  assert.throws(() => verify('{ "a" : 1 }', header, 's3cret', now), { code: 'BAD_SIGNATURE' });
  // Строка и Buffer-байты одного содержания взаимозаменяемы.
  assert.deepEqual(verify(Buffer.from(body, 'utf8'), header, 's3cret', now), { a: 1 });
  // Другие бинарные представления (Uint8Array) тоже дают те же байты.
  assert.deepEqual(verify(new TextEncoder().encode(body), header, 's3cret', now), { a: 1 });
});

function rawHeader(raw, ts = 1_700_000_000, secret = 's3cret') {
  const hex = crypto.createHmac('sha256', secret).update(`${ts}.`).update(raw).digest('hex');
  return `t=${ts},v1=${hex}`;
}

test('BAD_BODY for non-JSON and non-UTF-8 bodies with a valid signature', () => {
  const now = { now: 1_700_000_000 };
  const raw = Buffer.from('not json', 'utf8');
  assert.throws(() => verify(raw, rawHeader(raw), 's3cret', now), { code: 'BAD_BODY' });
  const badUtf8 = Buffer.from([0xff, 0xfe]);
  assert.throws(() => verify(badUtf8, rawHeader(badUtf8), 's3cret', now), { code: 'BAD_BODY' });
  // Валидный JSON, подписанный как есть (не канонический) — принимается.
  const spaced = Buffer.from('{ "a" : 1 }', 'utf8');
  assert.deepEqual(verify(spaced, rawHeader(spaced), 's3cret', now), { a: 1 });
});
